"""Fit execution dynamics on one run and evaluate frozen run-level groups."""
from pathlib import Path
from dataclasses import asdict
import argparse
import csv
import datetime
import hashlib
import json
import math
import statistics
import sys
import traceback

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
from execution_model import ActuatorModel, fit_nonnegative, nominal_states, interpolate


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]
def save(path, value): path.write_text(json.dumps(value, indent=2, allow_nan=False) + '\n', 'utf-8')


def run(protocol, output):
    import numpy as np
    dt = protocol['simulation_dt_s']; filters = protocol['filters']
    episodes = []; source_checks = []; matrices = []; labels = []; reconstruction_count = 0
    controller_hash = None; max_readback = max_projection = 0.
    for source in protocol['source_runs']:
        raw = ROOT / source['run']; audit_path = ROOT / source['audit']; manifest_path = ROOT / source['raw_manifest']
        assert sha(audit_path) == source['audit_sha256'] and sha(manifest_path) == source['raw_manifest_sha256']
        proof = read(audit_path); assert proof['checks']['status'] == 'passed' and proof['run_id'] == source['run_id']
        manifest = read(manifest_path)
        for item in manifest:
            path = raw / item['path']; assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256']
        hashes = read(raw / 'source_sha256.json')
        current = hashes['trajectory_game/response_rules.py']
        if controller_hash is None: controller_hash = current
        assert current == controller_hash
        assert read(raw / 'config.json')['simulation_dt_s'] == dt and read(raw / 'status.json')['stage'] == 'passed'
        count = 0
        for case in read(raw / 'pilot_summary.json')['episodes']:
            folder = raw / case['episode_id']; initial = read(folder / 'initial_state.json')
            rows, plans = lines(folder / 'steps.jsonl'), lines(folder / 'plans.jsonl')
            assert all(row['ego']['type'] == protocol['vehicle_type'] for row in rows)
            yaw = initial['ego']['rotation_deg'][2]; angle = math.radians(yaw); origin = initial['route_start']
            valid = []; features = []; accelerations = []
            for row in rows:
                x, y = row['ego']['position_m'][:2]; dx, dy = x - origin[0], y - origin[1]
                position = dx * math.cos(angle) + dy * math.sin(angle)
                lateral = -dx * math.sin(angle) + dy * math.cos(angle)
                error = abs(position - row['ego_progress_m']); max_projection = max(max_projection, error)
                assert error < 1e-4
                heading = abs((row['ego']['rotation_deg'][2] - yaw + 180) % 360 - 180)
                acceptable = abs(lateral) <= filters['maximum_lateral_m'] and heading <= filters['maximum_heading_error_deg']
                acceptable &= row['ego_speed_mps'] <= filters['maximum_speed_mps']
                if filters['exclude_after_ego_goal'] and case['ego_goal_time_s'] is not None:
                    acceptable &= row['time_s'] < case['ego_goal_time_s']
                if filters['exclude_collision_or_overlap']:
                    acceptable &= not any(row['collisions'].values()) and row['footprint_intersection_area_m2'] == 0.
                valid.append(bool(acceptable))
            for i, (left, right) in enumerate(zip(rows, rows[1:])):
                assert right['frame'] == left['frame'] + 1 and left['action_applies_from_frame'] == right['frame']
                difference = max(abs(left['ego_control'][k] - right['ego_control_at_frame'][k]) for k in ['throttle', 'brake', 'steer'])
                max_readback = max(max_readback, difference)
                assert difference <= filters['maximum_control_readback_error']
                if not valid[i] or not valid[i + 1] or left['ego_speed_mps'] < filters['fit_minimum_speed_mps']:
                    continue
                v = left['ego_speed_mps']; u = left['ego_control']
                policy = protocol['controller']; error = left['ego_target_speed_mps'] - v
                assert abs(u['throttle'] - max(0., min(policy['maximum_throttle'], policy['throttle_gain'] * error))) < 1e-5
                assert abs(u['brake'] - max(0., min(policy['maximum_brake'], -policy['brake_gain'] * error))) < 1e-5
                feature = [u['throttle'], -u['brake'], -v, -v * v, -1.]
                acceleration = (right['ego_speed_mps'] - v) / dt
                features.append(feature); accelerations.append(acceleration)
                if source['split'] == 'fit': matrices.append(feature); labels.append(acceleration)
            cfg = initial['protocol']['planning']
            for plan in plans:
                for option in plan['options']:
                    candidate = option['candidate']; scene = plan['scene']
                    nominal = nominal_states(scene['ego_s_m'], scene['ego_speed_mps'], candidate['target_speed_mps'],
                                             cfg['dt_s'], cfg['horizon_steps'], cfg['maximum_acceleration_mps2'], cfg['maximum_braking_mps2'])
                    assert np.max(np.abs(np.asarray(nominal) - np.asarray(candidate['states']))) < 1e-9
                    reconstruction_count += 1
            episodes.append({'split': source['split'], 'run': raw, 'case': case, 'initial': initial, 'rows': rows,
                             'plans': plans, 'valid': valid, 'features': features, 'accelerations': accelerations})
            count += len(rows)
        source_checks.append({**source, 'raw_files_verified': len(manifest), 'frames': count, 'controller_source_sha256': current})
    coefficients, solver = fit_nonnegative(matrices, labels)
    model = ActuatorModel(coefficients, dt, protocol['maximum_candidate_speed_mps'], **protocol['controller'])
    save(output / 'model.json', {'coefficients': list(coefficients), 'coefficient_order': protocol['fit_features'],
                                'model': asdict(model), 'fitted_split': 'fit', 'solver': solver})
    acceleration_groups = []
    for split in ['fit', 'validation', 'mechanism']:
        errors = [float(np.dot(x, coefficients) - y) for episode in episodes if episode['split'] == split
                  for x, y in zip(episode['features'], episode['accelerations'])]
        acceleration_groups.append({'split': split, 'samples': len(errors),
                                    'RMSE_mps2': math.sqrt(statistics.mean(e * e for e in errors))})
    samples = []; candidate_dt = protocol['candidate_dt_s']
    horizon_steps = math.ceil(max(protocol['rollout_horizons_s']) / candidate_dt)
    for episode in episodes:
        rows, valid = episode['rows'], episode['valid']; cfg = episode['initial']['protocol']['planning']
        for i in range(0, len(rows), protocol['anchor_stride_steps']):
            if not valid[i]: continue
            first = rows[i]; target = first['ego_target_speed_mps']
            nominal = nominal_states(first['ego_progress_m'], first['ego_speed_mps'], target, candidate_dt, horizon_steps,
                                     cfg['maximum_acceleration_mps2'], cfg['maximum_braking_mps2'])
            identified = model.rollout(first['ego_progress_m'], first['ego_speed_mps'], [target] * horizon_steps, candidate_dt)
            v = first['ego_speed_mps']; phase = 'near_zero' if v < .3 else 'accelerating' if target - v > .2 else 'braking' if v - target > .2 else 'steady'
            for horizon in protocol['rollout_horizons_s']:
                end = i + round(horizon / dt)
                if end >= len(rows) or not all(valid[i:end + 1]): continue
                if any(abs(row['ego_target_speed_mps'] - target) > 1e-8 for row in rows[i:end]): continue
                n, c = interpolate(nominal, horizon, candidate_dt), interpolate(identified, horizon, candidate_dt)
                truth = rows[end]
                samples.append({'split': episode['split'], 'run_id': episode['run'].name, 'episode_id': episode['case']['episode_id'],
                    'step': i, 'time_s': first['time_s'], 'phase': phase, 'target_speed_mps': target,
                    'horizon_s': horizon, 'initial_speed_mps': v,
                    'nominal_position_error_m': n[0] - truth['ego_progress_m'], 'identified_position_error_m': c[0] - truth['ego_progress_m'],
                    'nominal_speed_error_mps': n[1] - truth['ego_speed_mps'], 'identified_speed_error_mps': c[1] - truth['ego_speed_mps']})
    with (output / 'rollout_errors.csv').open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, fieldnames=list(samples[0])); writer.writeheader(); writer.writerows(samples)
    groups = []
    for split in ['fit', 'validation', 'mechanism']:
        for horizon in protocol['rollout_horizons_s']:
            for phase in ['all', 'near_zero', 'accelerating', 'braking', 'steady']:
                selected = [s for s in samples if s['split'] == split and s['horizon_s'] == horizon and (phase == 'all' or s['phase'] == phase)]
                if not selected: continue
                group = {'split': split, 'horizon_s': horizon, 'phase': phase, 'samples': len(selected)}
                for version in ['nominal', 'identified']:
                    for field, unit in [('position', 'm'), ('speed', 'mps')]:
                        values = [s[f'{version}_{field}_error_{unit}'] for s in selected]
                        group[f'{version}_{field}_MAE_{unit}'] = statistics.mean(abs(v) for v in values)
                groups.append(group)
    mechanism = []
    source = next(e for e in episodes if e['split'] == 'mechanism')['run']
    sys.path.insert(0, str(source / 'source'))
    from trajectory_game.response_rules import Participant, Observation
    for episode in episodes:
        if episode['split'] != 'mechanism': continue
        plan = episode['plans'][0]; settings = episode['initial']['npc_parameters']
        gate_step = round(settings['decision_start_s'] / dt); row = episode['rows'][gate_step]
        elapsed = (gate_step - plan['step']) * dt
        candidate = next(o['candidate'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])
        predicted = model.rollout(plan['scene']['ego_s_m'], plan['scene']['ego_speed_mps'],
                                  [candidate['target_speed_mps']] * protocol['candidate_horizon_steps'], candidate_dt)
        n, c = interpolate(candidate['states'], elapsed, candidate_dt), interpolate(predicted, elapsed, candidate_dt)
        snapshot = row['executed_snapshot']
        def decide(position, speed):
            npc = Participant(episode['initial']['family'], episode['initial']['condition'], plan['scene']['conflict_s_m'], settings)
            return asdict(npc.decide(Observation(row['time_s'], position, speed, snapshot['other_s_m'], snapshot['other_lateral_m'], snapshot['other_speed_mps'])))
        actual = decide(snapshot['ego_s_m'], snapshot['ego_speed_mps']); assert actual == row['npc_decision']
        mechanism.append({'method': episode['case']['method'], 'elapsed_s': elapsed,
                          'target_speed_mps': candidate['target_speed_mps'], 'nominal_motion': n, 'identified_motion': c,
                          'actual_motion': [snapshot['ego_s_m'], snapshot['ego_speed_mps']],
                          'nominal_NPC_decision': decide(*n), 'identified_NPC_decision': decide(*c), 'actual_NPC_decision': actual,
                          'first_target_held_to_gate': all(abs(r['ego_target_speed_mps'] - candidate['target_speed_mps']) < 1e-8
                                                         for r in episode['rows'][plan['step']:gate_step])})
    result = {'status': 'passed', 'recorded_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'protocol_sha256': sha(BATCH / 'configs/fit_protocol.json'), 'source_runs': source_checks,
              'episodes': len(episodes), 'frames': sum(len(e['rows']) for e in episodes),
              'constant_candidates_exactly_reconstructed': reconstruction_count,
              'maximum_control_readback_error': max_readback, 'maximum_projection_error_m': max_projection,
              'model': asdict(model), 'solver': solver, 'acceleration_groups': acceleration_groups,
              'rollout_groups': groups, 'mechanism_gate': mechanism, 'rollout_samples': len(samples),
              'execution': 'CPU; coefficients fitted on fit split only', 'numpy_version': np.__version__,
              'analysis_script_sha256': sha(Path(__file__)), 'model_source_sha256': sha(BATCH / 'execution_model.py'),
              'rollout_errors_sha256': sha(output / 'rollout_errors.csv')}
    save(output / 'fit_summary.json', result)
    return {'status': 'passed', 'episodes': len(episodes), 'frames': result['frames'],
            'fit_samples': solver['samples'], 'rollout_samples': len(samples), 'coefficients': coefficients}


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--out', type=Path, required=True); args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=False)
    try:
        summary = run(read(BATCH / 'configs/fit_protocol.json'), args.out)
        save(args.out / 'status.json', summary); print(json.dumps(summary))
    except Exception:
        save(args.out / 'status.json', {'status': 'failed', 'error': traceback.format_exc()}); raise


if __name__ == '__main__': main()
