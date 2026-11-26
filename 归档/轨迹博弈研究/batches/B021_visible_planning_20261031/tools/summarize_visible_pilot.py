"""Separate controlled occlusion, later loss of view and method effects."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import statistics
import sys

BATCH = Path(__file__).resolve().parents[1]


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True); args = parser.parse_args()
    audit_path = args.audit_dir / 'visible_planning_audit.json'; audit = read(audit_path)
    assert audit['checks']['status'] == 'passed' and audit['run_id'] == args.run.name
    manifest_path = BATCH / 'records/receipts' / args.run.name / 'raw_manifest.json'
    manifest = read(manifest_path)
    for item in manifest:
        path = args.run / item['path']; assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256']
    protocol = read(args.run / 'config.json')['baseline_protocol']
    sys.path.insert(0, str(args.run / 'source'))
    from observer import ShapeMeasurement, observed_actor, project_actor
    from visibility import Observation
    from pair_model import Controller
    entries = {}; metrics = []
    for proof in audit['episodes']:
        folder = args.run / proof['episode_id']; initial = read(folder / 'initial_state.json')
        rows, plans = lines(folder / 'steps.jsonl'), lines(folder / 'plans.jsonl')
        assert sha(folder / 'steps.jsonl') == proof['steps_sha256'] and sha(folder / 'plans.jsonl') == proof['plans_sha256']
        groups = {'controlled_blink_hidden_motion': [], 'other_hidden_motion': []}
        commit = next(r['time_s'] for r in rows if r['NPC_decision']['mode'] in ['cross', 'hurry'])
        dependent = precommit = 0
        for plan in plans:
            signatures = []
            for option in plan['options']:
                signatures.append(json.dumps([[branch['weight'], [row['other'] for row in branch['trajectory']]]
                                             for branch in option['forecasts']], sort_keys=True))
            changed = any(value != signatures[0] for value in signatures[1:])
            dependent += changed; precommit += changed and plan['time_s'] < commit
        for row in rows:
            obs = row['observation']; sample = obs['sample']
            active = row['other_goal_time_s'] is None
            if not active or obs['visible'] or not obs['valid_for_planning'] or sample is None:
                continue
            if math.hypot(sample['v_s_mps'], sample['v_lateral_mps']) <= protocol['movement_threshold_mps']:
                continue
            measurement = ShapeMeasurement(**sample)
            truth = project_actor(row['actors']['crosser'], initial['route_start'], initial['road_yaw_deg'], 'crosser', initial['crossing_kind'])
            estimates = [observed_actor(measurement, obs['age_s'], flag) for flag in [False, True]]
            errors = [math.hypot(e.s_m - truth.s_m, e.lateral_m - truth.lateral_m) for e in estimates]
            group = 'controlled_blink_hidden_motion' if initial['case'] == 'blink' and protocol['blink_start_s'] <= row['time_s'] < protocol['blink_end_s'] else 'other_hidden_motion'
            groups[group].append({'time_s': row['time_s'], 'age_s': obs['age_s'], 'stale_error_m': errors[0], 'compensated_error_m': errors[1]})
        observation_errors = {}
        for label, samples in groups.items():
            observation_errors[label] = {'frames': len(samples),
                'stale_MAE_m': statistics.mean(s['stale_error_m'] for s in samples) if samples else None,
                'compensated_MAE_m': statistics.mean(s['compensated_error_m'] for s in samples) if samples else None,
                'maximum_age_s': max((s['age_s'] for s in samples), default=None)}
        metric = {**proof, 'NPC_commit_time_s': commit, 'candidate_dependent_other_forecast_plans': dependent,
                  'candidate_dependent_plans_before_actual_commit': precommit, 'active_hidden_observation_errors': observation_errors}
        metrics.append(metric); entries[(initial['case'], initial['method'])] = {'metric': metric, 'rows': rows, 'initial': initial}
    pairs = []
    comparisons = [(case, a, case, b, 'age_compensation') for case in ['clear', 'blink']
                   for a, b in [('cv', 'cv_compensated'), ('response', 'response_compensated')]]
    comparisons += [('clear', method, 'blink', method, 'visibility') for method in protocol['methods']]
    for ca, ma, cb, mb, factor in comparisons:
        left, right = entries[(ca, ma)], entries[(cb, mb)]; a, b = left['metric'], right['metric']
        first = next((i for i, (x, y) in enumerate(zip(left['rows'], right['rows']))
                      if abs(x['ego_target_speed_mps'] - y['ego_target_speed_mps']) > 1e-8), None)
        witness = None
        if first is not None:
            x, y = left['rows'][first], right['rows'][first]
            witness = {'step': first, 'time_s': x['time_s'], 'recorded_targets_mps': [x['ego_target_speed_mps'], y['ego_target_speed_mps']],
                       'actual_position_differences_m': {role: math.dist(x['actors'][role]['position_m'], y['actors'][role]['position_m'])
                                                         for role in ['ego', 'crosser']},
                       'observation_ages_s': [x['observation']['age_s'], y['observation']['age_s']]}
            if factor == 'age_compensation':
                controllers = [Controller(protocol['planning'], method, .05, protocol['prefix_duration_s'], protocol['prefix_target_speed_mps'], protocol['cold_start_target_speed_mps']) for method in [ma, mb]]
                for row in left['rows'][:first + 1]:
                    values = dict(row['observation']); values['sample'] = ShapeMeasurement(**values['sample']) if values['sample'] is not None else None
                    observation = Observation(**values)
                    own = project_actor(row['actors']['ego'], left['initial']['route_start'], left['initial']['road_yaw_deg'], 'ego', 'vehicle')
                    choices = [controller.advance(own, observation, row['step'], row['frame']) for controller in controllers]
                witness['common_history_target_choices_mps'] = [c[0] for c in choices]
                witness['common_history_matches_recorded_targets'] = all(abs(c[0] - target) < 1e-8 for c, target in zip(choices, witness['recorded_targets_mps']))
        errors = {}
        for role in ['ego', 'crosser']:
            distances = [math.dist(x['actors'][role]['position_m'], y['actors'][role]['position_m']) for x, y in zip(left['rows'], right['rows'])]
            errors[role] = math.sqrt(statistics.mean(v * v for v in distances))
        pairs.append({'factor': factor, 'left': [ca, ma], 'right': [cb, mb],
                      'goal_time_difference_s': b['both_goals_time_s'] - a['both_goals_time_s'],
                      'minimum_clearance_difference_m': b['minimum_clearance_m'] - a['minimum_clearance_m'],
                      'common_window_position_RMSE_m': errors, 'first_different_target': witness})
    result = {'status': 'passed', 'run_id': args.run.name, 'all_raw_files_verified': len(manifest),
              'physical_checks': audit['checks'], 'episodes': metrics, 'pairs': pairs,
              'error_window': 'Valid cached moving observations before the crossing actor reaches its goal.',
              'audit_sha256': sha(audit_path), 'analysis_script_sha256': sha(Path(__file__))}
    (args.audit_dir / 'visibility_comparison.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'episodes': len(metrics), 'paired_comparisons': len(pairs),
                      'raw_files_verified': len(manifest)}))


if __name__ == '__main__': main()
