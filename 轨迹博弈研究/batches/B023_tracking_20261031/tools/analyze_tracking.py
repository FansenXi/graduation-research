"""Quantify matched P/holding prefixes and recorded acceleration timing after audit."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def rmse(values): return math.sqrt(statistics.mean(v * v for v in values))


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); audit = json.loads(args.audit.read_text('utf-8'))
    assert audit['status'] == 'passed' and audit['run_id'] == args.run.name; args.out.mkdir(exist_ok=False)
    entries = {}; telemetry = []
    for proof in audit['episodes']:
        folder = args.run / proof['episode_id']; path = folder / 'frames.jsonl'; assert sha(path) == proof['frames_sha256']
        rows = [json.loads(line) for line in path.read_text('utf-8').splitlines()]
        initial = json.loads((folder / 'initial_state.json').read_text('utf-8')); theta = math.radians(initial['road_yaw_deg'])
        acceleration_errors = []
        for a, b in zip(rows, rows[1:]):
            dt = b['time_s'] - a['time_s']; finite_difference = [(v - u) / dt for u, v in zip(a['state']['velocity_mps'], b['state']['velocity_mps'])]
            error = [(v - u) for u, v in zip(finite_difference, b['world_acceleration_mps2'])]
            acceleration_errors.append(error[0] * math.cos(theta) + error[1] * math.sin(theta))
        moving = [r for r in rows if r['time_s'] < 8.]; stop = [r for r in rows if r['time_s'] >= 8.]
        telemetry.append({'controller': proof['controller'], 'target_mps': proof['target_speed_mps'],
                          'readback_gear_values': proof['applied_gear_values'],
                          'acceleration_vs_same_frame_finite_difference_longitudinal_RMSE_mps2': rmse(acceleration_errors),
                          'maximum_integral_absolute': max(abs(r['controller_state']['integral_after']) for r in rows),
                          'last_moving_sample': {k: moving[-1][k] for k in ['time_s', 'projection', 'issued_control', 'applied_control', 'controller_state']},
                          'first_stop_samples': [{k: r[k] for k in ['time_s', 'projection', 'world_acceleration_mps2', 'issued_control', 'applied_control']} for r in stop[:8]]})
        entries[(proof['controller'], proof['target_speed_mps'])] = rows
    prefix_pairs = []
    for target in [1.5, 3., 6.]:
        p, holding = entries[('p', target)], entries[('p_hold', target)]
        pairs = [(a, b) for a, b in zip(p, holding) if a['time_s'] <= 8.]
        positions = [math.dist(a['state']['position_m'], b['state']['position_m']) for a, b in pairs]
        speeds = [a['projection']['speed_mps'] - b['projection']['speed_mps'] for a, b in pairs]
        controls = max(abs(a['issued_control'][k] - b['issued_control'][k]) for a, b in pairs if a['time_s'] < 8. for k in ['throttle', 'brake', 'steer'])
        assert max(positions) < 1e-5 and max(abs(v) for v in speeds) < 1e-5 and controls < 1e-5
        prefix_pairs.append({'target_mps': target, 'common_state_frames_through_stop_request': len(pairs),
                             'position_RMSE_m': rmse(positions), 'speed_RMSE_mps': rmse(speeds), 'maximum_positive_target_control_difference': controls,
                             'full_episode_position_RMSE_m': rmse([math.dist(a['state']['position_m'], b['state']['position_m']) for a, b in zip(p, holding)]),
                             'full_episode_velocity_RMSE_mps': rmse([math.dist(a['state']['velocity_mps'], b['state']['velocity_mps']) for a, b in zip(p, holding)]),
                             'maximum_issued_brake_difference': max(abs(a['issued_control']['brake'] - b['issued_control']['brake']) for a, b in zip(p, holding))})
    result = {'status': 'passed', 'audit_sha256': sha(args.audit), 'matched_prefix_pairs': prefix_pairs,
              'telemetry': telemetry, 'gear_source': 'Vehicle.get_control().gear'}
    (args.out / 'tracking_diagnosis.json').write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'matched_prefix_pairs': prefix_pairs,
                      'acceleration_RMSE_range_mps2': [min(r['acceleration_vs_same_frame_finite_difference_longitudinal_RMSE_mps2'] for r in telemetry),
                                                     max(r['acceleration_vs_same_frame_finite_difference_longitudinal_RMSE_mps2'] for r in telemetry)]}))


if __name__ == '__main__': main()
