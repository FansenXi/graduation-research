"""Fit the B047 walker response and evaluate frozen CARLA feedback runs."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import statistics

BATCH = Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def trace(path):
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def walker(row):
    return row['world_frame']['feedback']['ped_01']


def speed(row):
    return math.hypot(*walker(row)['own_state']['velocity_sl_m'])


def metrics(errors):
    return {'frames': len(errors), 'mean_abs_error': statistics.mean(errors), 'max_error': max(errors)}


def fit(base):
    groups = {'fit': [], 'holdout': []}
    for path in sorted(base.glob('core/*/*/steps.jsonl')):
        target = groups['fit' if path.parent.name.endswith('1841') else 'holdout']
        rows = trace(path)
        for previous, current in zip(rows, rows[1:]):
            feedback = walker(current)
            target.append((speed(previous), feedback['control_readback']['speed_mps'],
                           speed(current), feedback['tracking_error']['speed_mps']))
    eligible = [(v, u, y) for v, u, y, _ in groups['fit'] if u > v+.005 and y < u-.005]
    gain = sum(u*(y-v) for v, u, y in eligible)/sum(u*u for v, u, y in eligible)
    return {
        'model': 'min(command, measured_previous + gain * command)', 'physics_step_ns': 50_000_000,
        'gain': gain, 'fit_seed': 1841, 'holdout_seed': 2963,
        'unsaturated_acceleration_fit_frames': len(eligible),
        'source_batch': 'B047_carla_mvp_20261103', 'source_run': base.name,
        'groups': {
            name: {
                'frames': len(rows),
                'old_reference_max_error_mps': max(abs(e) for _, _, _, e in rows),
                'replay_model_mean_abs_error_mps': statistics.mean(abs(min(u, v+gain*u)-y) for v, u, y, _ in rows),
                'replay_model_max_error_mps': max(abs(min(u, v+gain*u)-y) for v, u, y, _ in rows),
                'startup_frames': sum(u > v+.005 and v < .5 for v, u, _, _ in rows),
                'startup_max_error_mps': max(abs(min(u, v+gain*u)-y) for v, u, y, _ in rows if u > v+.005 and v < .5),
            } for name, rows in groups.items()
        },
    }


def forecast_errors(rows, horizon):
    speed_errors, position_errors = [], []
    for i, row in enumerate(rows[:-horizon]):
        plan = row['plans']['ped_01']
        if plan['generated_frame'] != i:
            continue
        future = rows[i+horizon]
        if future['plans']['ped_01']['intent_id'] != plan['intent_id']:
            continue
        sample = plan['samples'][horizon-1]
        assert sample['frame'] == i+horizon
        speed_errors.append(abs(sample['speed_mps']-speed(future)))
        position_errors.append(math.dist(sample['position_sl_m'],
                                         walker(future)['own_state']['position_sl_m']))
    return {'speed_mps': metrics(speed_errors), 'position_m': metrics(position_errors)}


def audit(base, run):
    settings = read(BATCH / 'batch.json')
    suite = read(BATCH / 'configs/holdout.json')
    assert read(run/'status.json')['stage'] == 'passed'
    assert not read(run/'cleanup.log')['remaining']
    gpu = read(run/'renderer_gpu_attribution.json')
    assert gpu and all(row['gpu_uuid'] == settings['physical_gpu_uuid'] for row in gpu)
    for name, digest in read(run/'source_sha256.json').items():
        assert hashlib.sha256((run/'source'/name).read_bytes()).hexdigest() == digest, name
    results = []
    for name in suite['cases']:
        episode = run/'core'/name/name
        old = trace(base/'core'/name/name/'steps.jsonl')
        new = trace(episode/'steps.jsonl')
        summary = read(episode/'episode_summary.json')
        cleanup = summary['artifact_manifest']['cleanup']
        assert summary['fault'] is None and len(new) == summary['frame_count']
        assert not cleanup['errors'] and not cleanup['world_ticks_requested']
        assert set(cleanup['owned_actor_ids']) == set(cleanup['destroyed_actor_ids'])
        errors = []
        for i, (previous, current) in enumerate(zip(new, new[1:])):
            plan = previous['plans']['ped_01']
            assert plan['generated_frame'] == i and current['world_frame']['frame'] == i+1
            sample = plan['samples'][0]
            feedback = walker(current)
            command = next(c for c in previous['issued_commands'] if c['actor_id'] == 'ped_01')
            assert sample['frame'] == i+1 and feedback['applied_command_id'] == command['command_id']
            assert abs(sample['walker_command_speed_mps']-feedback['control_readback']['speed_mps']) <= 1e-5
            error = abs(sample['speed_mps']-speed(current))
            assert abs(error-abs(feedback['tracking_error']['speed_mps'])) <= 1e-9
            errors.append(error)
        results.append({
            'case': name, 'task_outcome': summary['task_outcome'], 'frames': len(new),
            'contacts': dict(Counter(e['event_kind'] for row in new for e in row['world_frame']['contact_events'])),
            'reference_speed_error_before_mps': metrics([abs(walker(r)['tracking_error']['speed_mps']) for r in old[1:]]),
            'reference_speed_error_after_mps': metrics(errors),
            'forecast_before': {str(h): forecast_errors(old, h) for h in (5, 10)},
            'forecast_after': {str(h): forecast_errors(new, h) for h in (5, 10)},
        })
    limit = settings['gate']['max_one_step_speed_error_mps']
    passed = all(r['reference_speed_error_after_mps']['max_error'] <= limit for r in results)
    return {'status': 'passed' if passed else 'failed', 'episodes': results, 'gpu': gpu}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--baseline', type=Path, required=True)
    parser.add_argument('--run', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    result = audit(args.baseline, args.run) if args.run else fit(args.baseline)
    args.out.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(result.get('status') == 'failed')
