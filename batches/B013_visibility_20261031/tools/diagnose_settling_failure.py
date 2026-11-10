"""Preserve a failed partial calibration and inspect its recorded suspension motion."""
from pathlib import Path
import argparse
import datetime
import hashlib
import json
import math


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parents[1]
    manifest_path = batch / 'records/receipts' / args.run.name / 'raw_manifest.json'
    manifest = read(manifest_path)
    for item in manifest:
        path = args.run / item['path']
        assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256']
    assert read(args.run / 'status.json')['stage'] == 'failed'
    protocol = read(args.run / 'config.json')['baseline_protocol']
    summary = read(args.run / 'pilot_summary.json')
    assert summary['completed'] == 1 and summary['expected'] == 3
    failed = args.run / 'visible_static_pedestrian_s113_scripted'
    attempts = read(failed / 'occluder_freeze_attempts.json')
    trace = read(failed / 'occluder_settling_trace.json')
    assert len(trace) == protocol['occluder_settle_frames'] == 30 and len(attempts) == 1
    last = attempts[0]
    assert not last['accepted'] and last['speed_mps'] > protocol['maximum_settling_speed_mps']
    series = []
    longest = consecutive = 0
    for i, row in enumerate(trace):
        assert row['setup_step'] == i and (not i or row['world_frame'] == trace[i - 1]['world_frame'] + 1)
        speed = math.sqrt(sum(v * v for v in row['state']['velocity_mps']))
        assert abs(speed - row['speed_mps']) < 1e-12
        below = speed <= protocol['maximum_settling_speed_mps']
        consecutive = consecutive + 1 if below else 0
        longest = max(longest, consecutive)
        series.append({'setup_step': i, 'time_since_spawn_s': (i + 1) * .05,
                       'speed_mps': speed, 'vertical_velocity_mps': row['state']['velocity_mps'][2],
                       'height_m': row['state']['position_m'][2], 'below_speed_threshold': below})
    assert last['state'] == trace[-1]['state'] and last['world_frame'] == trace[-1]['world_frame']
    cleanups = []
    for path in args.run.glob('*/cleanup_receipt.json'):
        receipt = read(path)
        assert receipt['status'] == 'passed' and not receipt['errors'] and receipt['requested_world_tick'] is False
        cleanups.append({'episode_id': path.parent.name, 'status': receipt['status']})
    result = {'status': 'diagnosed_failed_incomplete_run',
              'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'run_id': args.run.name, 'all_raw_files_verified': len(manifest),
              'completed_episodes': summary['completed'], 'expected_episodes': summary['expected'],
              'settling_frames': len(trace), 'maximum_settling_speed_mps': protocol['maximum_settling_speed_mps'],
              'rejected_speed_mps': last['speed_mps'], 'rejected_velocity_mps': last['state']['velocity_mps'],
              'vertical_speed_fraction': abs(last['state']['velocity_mps'][2]) / last['speed_mps'],
              'longest_consecutive_below_threshold_frames': longest, 'settling_series': series,
              'cleanup_receipts': cleanups, 'raw_manifest_sha256': sha(manifest_path),
              'closed_loop_source_sha256': sha(args.run / 'source/closed_loop.py'),
              'analysis_script_sha256': sha(Path(__file__))}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: result[k] for k in ['status', 'all_raw_files_verified', 'rejected_speed_mps',
                                           'vertical_speed_fraction', 'longest_consecutive_below_threshold_frames']}))


if __name__ == '__main__':
    main()
