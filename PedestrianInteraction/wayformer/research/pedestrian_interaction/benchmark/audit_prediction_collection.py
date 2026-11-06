"""Verify every frozen prediction chunk and its released source identity."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save

EXPECTED = {}


def validate_identity(arrays, expected_indexes, expected):
    indexes = arrays['index']
    if not np.array_equal(indexes, expected_indexes):
        raise ValueError('Prediction indices repeat, skip or reorder released inputs')
    for key in ('clip_code', 'receipt_row', 'track_id', 'timestamp_us', 'role_code'):
        if not np.array_equal(arrays[key], expected[key][indexes]):
            raise ValueError('Prediction source identity differs: ' + key)
    valid, bits = arrays['input_valid'], arrays['input_nonfinite_bits']
    if valid.shape != indexes.shape or bits.shape != indexes.shape or not np.array_equal(valid, bits == 0):
        raise ValueError('Input validity and feature diagnostics differ')
    return Counter(total=len(indexes), valid=int(valid.sum()), invalid=int((~valid.astype(bool)).sum()))


def validate_values(arrays, model_steps):
    n = len(arrays['index']);valid = arrays['input_valid'].astype(bool)
    for key, shape in [('target_history', (n, 20, 12)), ('history_mask', (n, 20)),
                       ('gt', (n, 80, 2)), ('gt_mask', (n, 80))]:
        if arrays[key].shape != shape:raise ValueError('Unexpected shape: ' + key)
    if not np.all(arrays['history_mask'] == 1) or not np.all(arrays['gt_mask'][:, :10] == 1):
        raise ValueError('Released observed history or one-second target is missing')
    if not np.isfinite(arrays['gt'][:, :10]).all():raise ValueError('Nonfinite observed one-second target')
    for name, steps in model_steps.items():
        xy, logits = arrays['trajectories_' + name], arrays['logits_' + name]
        if xy.shape != (n, 6, steps, 2) or logits.shape != (n, 6):raise ValueError('Native output shape changed')
        if not np.isfinite(xy[valid]).all() or not np.isfinite(logits[valid]).all():
            raise ValueError('Valid input has nonfinite native outputs')
        if not np.isnan(xy[~valid]).all() or not np.isnan(logits[~valid]).all():
            raise ValueError('Invalid input has an unexpected model prediction')


def audit_rank(args):
    root, rank, world, total, model_steps = args
    folder = Path(root) / ('rank_' + str(rank))
    summary = json.loads((folder / 'summary.json').read_text())
    protocol = json.loads((folder / 'protocol.json').read_text())
    if summary['status'] != 'COMPLETE' or summary['rank'] != rank or summary['world_size'] != world:
        raise ValueError('Unfinished or misidentified prediction rank')
    if summary['optimizer_steps'] or not all(summary['weights_unchanged'].values()):
        raise ValueError('Prediction model weights changed')
    if set(summary['weights_unchanged']) != set(model_steps):raise ValueError('Model collection changed')
    for name, steps in model_steps.items():
        if protocol['models'][name]['native_future_steps'] != steps:raise ValueError('Native prediction duration differs')
    expected_indexes = np.arange(rank, total, world, dtype=np.int64)
    count = Counter();chunk_hashes = [];position = 0
    for line in (folder / 'chunks.jsonl').open():
        entry = json.loads(line);path = Path(entry['path'])
        if not path.resolve().is_relative_to((folder / 'chunks').resolve()):raise ValueError('Foreign prediction chunk')
        if digest(path) != entry['sha256']:raise ValueError('Prediction bytes changed')
        with np.load(path, allow_pickle=False) as data:
            arrays = {key: data[key] for key in data.files}
        size = entry['count'];selected = expected_indexes[position:position + size]
        if size <= 0 or len(selected) != size:raise ValueError('Invalid prediction chunk size')
        count.update(validate_identity(arrays, selected, EXPECTED));validate_values(arrays, model_steps)
        if entry['first_index'] != selected[0] or entry['last_index'] != selected[-1]:raise ValueError('Chunk ledger endpoints differ')
        position += size;chunk_hashes.append(dict(path=str(path), sha256=entry['sha256'], count=size))
    if position != len(expected_indexes) or len(chunk_hashes) != summary['chunks']:raise ValueError('Incomplete prediction rank')
    if count['valid'] != summary['valid_inputs'] or count['invalid'] != summary['invalid_inputs'] or position != summary['processed']:
        raise ValueError('Prediction rank counters differ')
    return dict(rank=rank, counts=dict(count), chunks=len(chunk_hashes), chunk_hashes=chunk_hashes,
                weights_unchanged=summary['weights_unchanged'], protocol_sha256=digest(folder / 'protocol.json'),
                summary_sha256=digest(folder / 'summary.json'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--collection', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args();args.output.mkdir(parents=True, exist_ok=False);started = time.time()
    save(args.output / 'status.json', dict(status='PREFLIGHT', training_enabled=False, physical_gpus=[]))
    root = args.collection;release = json.loads((root / 'inputs/release.json').read_text())
    exit_record = json.loads((root / 'exit.json').read_text());launcher = json.loads((root / 'launcher.json').read_text())
    if exit_record['exit_code'] or any(exit_record['rank_exit_codes'].values()):raise ValueError('Collection exited unsuccessfully')
    for path, expected_hash in launcher['source_hashes'].items():
        if digest(root / '_sources' / path) != expected_hash:raise ValueError('Frozen inference source changed: ' + path)
    if not release['released'] or digest(Path(release['manifest']['path'])) != release['manifest']['sha256']:
        raise ValueError('Released source manifest changed')
    if digest(Path(release['registry_path'])) != release['registry_sha256']:raise ValueError('Anchor registry changed')
    registry = json.loads(Path(release['registry_path']).read_text())
    shards = [dict(e, global_offset=release['role_offsets'][e['role']] + e['role_manifest_offset'])
              for e in registry['shards'] if e['role'] in release['role_offsets'] and e['samples']]
    shards.sort(key=lambda e: e['global_offset']);total = release['manifest']['samples'];offset = 0
    EXPECTED.update({key: np.empty(total, dtype=np.int64) for key in ('clip_code', 'receipt_row', 'track_id', 'timestamp_us', 'role_code')})
    role_codes = {'development': 0, 'reserved_test': 1}
    for code, shard in enumerate(shards):
        if shard['global_offset'] != offset:raise ValueError('Released source shards overlap or leave a gap')
        if digest(Path(shard['sidecar_path'])) != shard['sidecar_sha256']:raise ValueError('Source anchor sidecar changed')
        end = offset + shard['samples'];part = slice(offset, end)
        with np.load(shard['sidecar_path'], allow_pickle=False) as z:
            rows = z['natural_receipt_rows']
            if len(rows) != shard['samples']:raise ValueError('Sidecar count differs')
            EXPECTED['receipt_row'][part] = rows;EXPECTED['track_id'][part] = z['track_id'][rows]
            EXPECTED['timestamp_us'][part] = z['timestamp_us'][rows]
        EXPECTED['clip_code'][part] = code;EXPECTED['role_code'][part] = role_codes[shard['role']];offset = end
    if offset != total:raise ValueError('Incomplete released source coverage')
    first_protocol = json.loads((root / 'rank_0/protocol.json').read_text())
    model_steps = {k: v['native_future_steps'] for k, v in first_protocol['models'].items()}
    world = first_protocol['world_size']
    if set(exit_record['rank_exit_codes']) != {str(i) for i in range(world)}:raise ValueError('Prediction rank exit record incomplete')
    save(args.output / 'status.json', dict(status='RUNNING', expected=total, workers=args.workers, training_enabled=False, physical_gpus=[]))
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        ranks = list(pool.map(audit_rank, [(str(root), rank, world, total, model_steps) for rank in range(world)]))
    counts = Counter()
    for rank in ranks:counts.update(rank['counts'])
    if counts['total'] != total:raise ValueError('Global input coverage differs')
    save(args.output / 'chunk_audit.json', ranks)
    result = dict(status='COMPLETE', collection=str(root), release_sha256=digest(root / 'inputs/release.json'),
                  counts=dict(counts), role_counts={role: int((EXPECTED['role_code'] == code).sum()) for role, code in role_codes.items()},
                  chunks=sum(r['chunks'] for r in ranks), source_shards=len(shards),
                  index_coverage='Every released input exactly once; exact interleaved rank order and source identities verified',
                  all_prediction_values_checked=True, model_steps=model_steps, weights_unchanged=True,
                  optimizer_steps=0, training_enabled=False, physical_gpus=[], elapsed_s=time.time() - started)
    save(args.output / 'summary.json', result);save(args.output / 'status.json', result);print(json.dumps(result))


if __name__ == '__main__':main()
