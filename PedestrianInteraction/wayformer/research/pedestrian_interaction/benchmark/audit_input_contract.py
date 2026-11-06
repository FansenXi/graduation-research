"""Audit immutable input sources, causal extractor checks and checkpoint lineage."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import sys
import time
import traceback


def sha256(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(data)
    return h.hexdigest()


def save(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + '.partial')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n')
    temporary.replace(path)


def checkpoint_metadata(snapshot):
    import torch
    from torch._subclasses.fake_tensor import FakeTensorMode
    output = []
    for row in snapshot['candidates']:
        path = Path(row['path'])
        before = sha256(path)
        if before != row['sha256']:
            raise ValueError('Frozen checkpoint hash differs: ' + str(path))
        with FakeTensorMode():
            checkpoint = torch.load(path, map_location='cpu', weights_only=True)
        top_keys = list(checkpoint)
        lineage_keys = [key for key in top_keys if any(
            word in key.lower() for word in ('manifest', 'dataset', 'config', 'args', 'split', 'source'))]
        output.append({'name': row['name'], 'path': str(path), 'sha256': before,
                       'epoch': checkpoint.get('epoch'), 'top_keys': top_keys,
                       'possible_lineage_keys': lineage_keys,
                       'dataset_overlap_status': 'UNKNOWN_WITHOUT_IMMUTABLE_PRETRAIN_MANIFEST'})
        if sha256(path) != before:
            raise ValueError('Frozen checkpoint changed during metadata audit')
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-root', type=Path, required=True)
    parser.add_argument('--generator-project', type=Path, required=True)
    parser.add_argument('--generator-python', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    started = time.time()
    save(args.output / 'status.json', {'status': 'RUNNING', 'stage': 'input_contract'})
    try:
        generator_files = [
            'wayformer_data_process/pedestrian_generate.py',
            'wayformer_data_process/vendor/desay_wayformer_json_generator.py',
            'configs/pedestrian_generate_full_v1.json',
            'tests/test_pedestrian_generate.py',
        ]
        source_hashes = {str(args.generator_project / name): sha256(args.generator_project / name)
                         for name in generator_files}
        test_command = [args.generator_python, '-m', 'pytest', '-q', '-p', 'no:cacheprovider',
                        'tests/test_pedestrian_generate.py', '--basetemp', str(args.output / 'pytest_tmp')]
        with (args.output / 'pytest.log').open('w') as log:
            tests = subprocess.run(test_command, cwd=args.generator_project,
                                   stdout=log, stderr=subprocess.STDOUT)
        if tests.returncode != 0:
            raise RuntimeError('Causal extractor checks failed; see pytest.log')
        for path, expected in source_hashes.items():
            if sha256(path) != expected:
                raise ValueError('Generator source changed: ' + path)
        snapshot_path = args.project_root / 'archives/coordination_20261030/legacy_remote/zero_shot_checkpoint_snapshots_v1.json'
        snapshot = json.loads(snapshot_path.read_text())
        checkpoints = checkpoint_metadata(snapshot)
        quality_path = args.project_root / 'batches/B024_20261030_quality_selection/artifacts/quality_manifests_20261030_v1/summary.json'
        quality = json.loads(quality_path.read_text())
        profile_path = args.project_root / 'batches/B024_20261030_quality_selection/artifacts/quality_profile_20261030_v1/summary.json'
        profile = json.loads(profile_path.read_text())
        zero_path = args.project_root / 'batches/B030_20261030_zero_shot/artifacts/zero_shot_20261030_v1/summary.json'
        zero = json.loads(zero_path.read_text())
        assert quality['sample_accounting_matches']
        assert quality['counts']['total'] == 21608913
        assert quality['counts']['retained'] == 21340003
        assert zero['windows'] == 167651
        assert zero['weights_unchanged'] and zero['index_coverage_exactly_once']
        result = {
            'status': 'PASSED', 'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'python': sys.version, 'platform': platform.platform(),
            'source_hashes': source_hashes, 'test_command': test_command,
            'causal_extractor_checks_exit_code': tests.returncode,
            'checkpoints': checkpoints,
            'quality_summary_sha256': sha256(quality_path), 'quality_counts': quality['counts'],
            'quality_retained_by_split': quality['retained_by_split'],
            'profile_summary_sha256': sha256(profile_path),
            'cached_target_observations': profile['key_numbers']['target_observations'],
            'cached_clip_track_pairs': profile['key_numbers']['clip_track_pairs'],
            'zero_summary_sha256': sha256(zero_path), 'zero_windows': zero['windows'],
            'zero_weights_unchanged': zero['weights_unchanged'],
            'zero_coverage_exactly_once': zero['index_coverage_exactly_once'],
            'upstream_annotation_velocity_causality': 'UNRESOLVED',
            'upstream_box_and_map_online_availability': 'OFFLINE_ANNOTATION_CONTRACT',
            'new_training_or_inference_started': False, 'elapsed_s': time.time() - started,
        }
        save(args.output / 'audit.json', result)
        save(args.output / 'status.json', {'status': 'COMPLETE', 'elapsed_s': time.time() - started,
                                          'result': str(args.output / 'audit.json')})
        print(json.dumps({'status': result['status'], 'checkpoints': len(checkpoints),
                          'zero_windows': result['zero_windows'], 'elapsed_s': result['elapsed_s']}))
    except Exception:
        save(args.output / 'status.json', {'status': 'FAILED', 'error': traceback.format_exc(),
                                          'elapsed_s': time.time() - started})
        raise


if __name__ == '__main__':
    main()
