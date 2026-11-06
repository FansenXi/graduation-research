"""Collect unchanged native model predictions once for all frozen benchmark inputs."""
import argparse
import json
from pathlib import Path
import sys
import time
import traceback
import numpy as np
import torch
from torch.utils.data import DataLoader, Subset

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'benchmark'))
from prediction_inputs import FrozenPredictionInputs, file_digest
from evaluate_zero_shot import adapt_history, load_models, state_digest
from data_and_metrics import index_manifest, save_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('config', 'input-release', 'evidence', 'core', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--rank', type=int, required=True);parser.add_argument('--world-size', type=int, required=True)
    args = parser.parse_args()
    config, release, evidence = (json.loads(p.read_text()) for p in (args.config, args.input_release, args.evidence))
    if not release['released'] or args.world_size != len(config['physical_gpus']) or not 0 <= args.rank < args.world_size:
        raise ValueError('Invalid frozen input release or rank')
    if file_digest(release['registry_path']) != release['registry_sha256']:raise ValueError('Anchor registry changed')
    args.output.mkdir(parents=True, exist_ok=False);(args.output / 'chunks').mkdir()
    started = time.time();processed = valid_count = invalid_count = 0;chunk_id = 0;buffers = []
    def progress(state, **extra):
        save_json(args.output / 'status.json', {'status': state, 'rank': args.rank, 'world_size': args.world_size,
            'processed': processed, 'valid_inputs': valid_count, 'invalid_inputs': invalid_count,
            'elapsed_s': time.time() - started, 'optimizer_steps': 0, 'training_enabled': False, **extra})
    progress('STARTING')
    try:
        index = index_manifest(release['manifest']['path'], args.output / 'manifest_index', release['manifest'])
        dataset = FrozenPredictionInputs(config['data_root'], index, release['registry_path'], release['role_offsets'])
        selected = np.arange(args.rank, len(dataset), args.world_size, dtype=np.int64)
        torch.set_num_threads(2);torch.cuda.set_device(0)
        torch.cuda.set_per_process_memory_fraction(config['gpu_memory_fraction'], 0)
        torch.backends.cuda.matmul.allow_tf32 = False;torch.backends.cudnn.allow_tf32 = False
        models, metadata = load_models(config, evidence, args.core, torch.device('cuda:0'))
        for name, expected in evidence.get('expected_state_sha256_before', {}).items():
            if metadata[name]['state_sha256_before'] != expected:raise ValueError('Native model state differs from the previous frozen baseline: ' + name)
        loader = DataLoader(Subset(dataset, selected), batch_size=config['batch_size'], shuffle=False,
                            num_workers=config['data_workers'], pin_memory=True,
                            persistent_workers=config['data_workers'] > 0)
        save_json(args.output / 'protocol.json', {'config': config, 'input_release': release, 'models': metadata,
            'manifest_index': index, 'input_shards': dataset.shards, 'global_inputs': len(dataset),
            'rank_inputs': len(selected), 'rank': args.rank, 'world_size': args.world_size,
            'torch_version': torch.__version__, 'precision': 'float32', 'physical_gpu': config['physical_gpus'][args.rank],
            'optimizer_steps': 0, 'mode': 'frozen_predictions_only',
            'invalid_input_policy': 'Keep every input index; record nonfinite input feature bits and leave all model outputs unknown for that common input'})
        progress('RUNNING', expected=len(selected))
        with (args.output / 'chunks.jsonl').open('x') as chunks, torch.inference_mode():
            def flush():
                nonlocal chunk_id
                if not buffers:return
                arrays = {name: np.concatenate([b[name] for b in buffers]) for name in buffers[0]}
                path = args.output / 'chunks' / f'chunk_{chunk_id:05d}.npz'
                np.savez_compressed(path, **arrays)
                chunks.write(json.dumps({'path': str(path), 'sha256': file_digest(path), 'count': len(arrays['index']),
                    'first_index': int(arrays['index'][0]), 'last_index': int(arrays['index'][-1])}) + '\n');chunks.flush()
                buffers.clear();chunk_id += 1
            for batch in loader:
                inputs = batch['inputs'];valid = batch['input_valid'].bool();n = len(valid)
                saved = {key: batch[key].numpy() for key in ['index', 'clip_code', 'receipt_row', 'track_id', 'timestamp_us',
                                                            'role_code', 'input_valid', 'input_nonfinite_bits']}
                saved.update(target_history=inputs[0][:, :, 0].numpy(), history_mask=inputs[1][:, :, 0].numpy(),
                             gt=inputs[8].numpy(), gt_mask=inputs[9].numpy())
                device_inputs = [value[valid].to('cuda:0', non_blocking=True) for value in inputs[:8]] if valid.any() else None
                for name, (model, history) in models.items():
                    steps = metadata[name]['native_future_steps']
                    xy = np.full((n, 6, steps, 2), np.nan, dtype=np.float32)
                    logits = np.full((n, 6), np.nan, dtype=np.float32)
                    if device_inputs is not None:
                        mode_logits, trajectories, uncertainty = model(*adapt_history(device_inputs, history))
                        if not all(torch.isfinite(v).all() for v in [mode_logits, trajectories, uncertainty]):
                            raise FloatingPointError('Nonfinite native prediction: ' + name)
                        if trajectories.shape[1:] != (6, steps, 2) or mode_logits.shape[1:] != (6,):
                            raise ValueError('Unexpected native candidate shape: ' + name)
                        xy[valid.numpy()] = trajectories.cpu().numpy();logits[valid.numpy()] = mode_logits.cpu().numpy()
                    saved['trajectories_' + name] = xy;saved['logits_' + name] = logits
                buffers.append(saved);processed += n;valid_count += int(valid.sum());invalid_count += int((~valid).sum())
                if sum(len(b['index']) for b in buffers) >= config['chunk_inputs']:flush()
                if processed % config['progress_every_inputs'] < n:progress('RUNNING', expected=len(selected))
            flush()
        unchanged = {name: state_digest(model) == metadata[name]['state_sha256_before'] for name, (model, _) in models.items()}
        if processed != len(selected) or not all(unchanged.values()):raise ValueError('Coverage or weight integrity changed')
        save_json(args.output / 'summary.json', {'status': 'COMPLETE', 'processed': processed, 'expected_rank_inputs': len(selected),
            'global_inputs': len(dataset), 'valid_inputs': valid_count, 'invalid_inputs': invalid_count,
            'rank': args.rank, 'world_size': args.world_size, 'chunks': chunk_id, 'weights_unchanged': unchanged,
            'model_order': list(models), 'optimizer_steps': 0, 'elapsed_s': time.time() - started})
        progress('COMPLETE', expected=len(selected))
    except Exception:
        progress('FAILED', error=traceback.format_exc());raise


if __name__ == '__main__':main()
