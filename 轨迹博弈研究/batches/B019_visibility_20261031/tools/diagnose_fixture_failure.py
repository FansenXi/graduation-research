"""Verify the failed fixture run and isolate its before-tick actor readback."""
from pathlib import Path
import argparse
import datetime
import hashlib
import json
import math
import sys


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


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
    assert summary['completed'] == 2 and summary['expected'] == 3
    sys.path.insert(0, str(args.run / 'source'))
    from settlement import StabilitySettings, evaluate_window
    preparations = []
    for folder in sorted(args.run.glob('visible_*')):
        trace = read(folder / 'occluder_settling_trace.json')
        fixture = read(folder / 'occluder_fixture.json')
        stability = evaluate_window(trace, StabilitySettings.from_protocol(protocol))
        assert len(trace) == 60 and stability['accepted'] and fixture['stability'] == stability
        cleanup = read(folder / 'cleanup_receipt.json')
        assert cleanup['status'] == 'passed' and not cleanup['errors'] and cleanup['requested_world_tick'] is False
        preparations.append({'episode_id': folder.name, 'stability': stability, 'cleanup_status': cleanup['status']})
    failed = args.run / 'visible_blink_pedestrian_s113_scripted'
    fixture = read(failed / 'occluder_fixture.json'); reuse = read(failed / 'grounded_spawn_receipt.json')
    assert reuse['source_actor_id'] == fixture['source_actor_id'] and reuse['actor_id'] != reuse['source_actor_id']
    assert reuse['state']['position_m'] == reuse['state']['rotation_deg'] == [0., 0., 0.]
    position_error = math.dist(reuse['state']['position_m'], fixture['state']['position_m'])
    assert abs(position_error - reuse['position_error_m']) < 1e-9
    rows = [json.loads(line) for line in (failed / 'steps.jsonl').read_text('utf-8').splitlines()]
    assert len(rows) == round(protocol['blink_start_s'] / .05) == 40
    assert abs(rows[-1]['time_s'] - (protocol['blink_start_s'] - .05)) < 1e-8
    assert 'Grounded pose reuse differs' in (args.run / 'client.log').read_text('utf-8')
    result = {'status': 'diagnosed_failed_incomplete_run', 'run_id': args.run.name,
              'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'all_raw_files_verified': len(manifest), 'runtime_completed_calibration_cases': summary['completed'],
              'continuous_grounded_preparations': preparations,
              'blink_physical_frames_before_failure': len(rows), 'last_blink_recorded_time_s': rows[-1]['time_s'],
              'reused_actor_id': reuse['actor_id'], 'before_tick_position_m': reuse['state']['position_m'],
              'expected_grounded_position_m': fixture['state']['position_m'], 'position_error_m': position_error,
              'raw_manifest_sha256': sha(manifest_path), 'runtime_source_sha256': sha(args.run / 'source/closed_loop.py'),
              'analysis_script_sha256': sha(Path(__file__))}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: result[k] for k in ['status', 'all_raw_files_verified', 'runtime_completed_calibration_cases',
                                           'blink_physical_frames_before_failure', 'position_error_m']}))


if __name__ == '__main__': main()
