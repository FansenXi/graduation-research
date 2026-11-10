"""Measure initial forecast motion and pre-risk followup on every audited case."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'tools'))
from game_metrics import risk


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(line) for line in path.read_text(encoding='utf8').splitlines()]


def describe(values):
    return {'samples': len(values), 'mean': statistics.mean(values) if values else None,
            'maximum': max(values) if values else None}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args()
    audit = read(args.audit)
    assert audit['status'] == 'passed'
    assert audit['scope'] in ['complete_registered_run', 'finished_case_snapshot']
    if audit['scope'] == 'complete_registered_run':
        assert audit['run_id'] == args.run.name
    cfg = read(args.run/'config.json')
    dt = cfg['simulation_dt_s']
    frozen = read(args.run/'source_sha256.json')
    for name, digest in frozen.items():
        assert sha(args.run/'source'/name) == digest
    cases, detail, inputs, indexed = [], [], {}, {}
    for entry in audit['episodes']:
        folder = args.run/entry['episode_id']
        assert sha(folder/'steps.jsonl') == entry['steps_sha256']
        assert sha(folder/'plans.jsonl') == entry['plans_sha256']
        inputs[entry['episode_id']] = {'steps': entry['steps_sha256'], 'plans': entry['plans_sha256']}
        rows, plans = lines(folder/'steps.jsonl'), lines(folder/'plans.jsonl')
        initial = read(folder/'initial_state.json')
        planning_dt = initial['protocol']['planning']['dt_s']
        assert abs(planning_dt/dt-round(planning_dt/dt)) < 1e-8
        by_step = {row['step']: row for row in rows}
        first_risk = next((r['step'] for r in rows if risk(r)), len(rows))
        option_residuals, selected_residuals, moving_stops = [], [], []
        errors = {str(h): [] for h in [.2, .4, .8, 1., 2., 4., 6.]}
        query_count = selected_count = 0
        for plan in plans:
            if plan['step'] >= first_risk:
                continue
            query_count += 1
            selected = next(o for o in plan['options'] if o['candidate']['name'] == plan['selected'])
            scene = plan['scene']
            assert selected['forecasts'] and all(len(o['forecasts']) == 1 for o in plan['options'])
            for option in plan['options']:
                forecast = option['forecasts'][0]['states']
                assert len(forecast) == len(option['candidate']['states'])
                initial_offset = math.dist(forecast[0], [scene['other_s_m'], scene['other_lateral_m']])
                interval_v = [(forecast[1][k]-forecast[0][k])/planning_dt for k in range(2)]
                measured_v = [scene['other_v_s_mps'], scene['other_v_lateral_mps']]
                residual = math.dist(interval_v, measured_v)
                chosen = option is selected
                moving_stop = measured_v[0] > .5 and abs(interval_v[0]) <= .05
                option_residuals.append(residual)
                moving_stops.append(moving_stop)
                if chosen:
                    selected_count += 1
                    selected_residuals.append(residual)
                detail.append({'episode_id': entry['episode_id'], 'kind': 'initial_motion',
                               'step': plan['step'], 'time_s': plan['step']*dt,
                               'candidate': option['candidate']['name'], 'selected': chosen,
                               'forecast_initial_position_offset_m': initial_offset,
                               'current_NPC_velocity_mps': measured_v,
                               'first_interval_NPC_velocity_mps': interval_v,
                               'initial_velocity_residual_mps': residual,
                               'moving_NPC_predicted_stationary_longitudinally': moving_stop})
            for horizon in [.2, .4, .8, 1., 2., 4., 6.]:
                future_step = plan['step']+round(horizon/dt)
                k = round(horizon/planning_dt)
                if future_step >= first_risk or future_step not in by_step:
                    continue
                actual = by_step[future_step]['executed_snapshot']
                predicted = selected['forecasts'][0]['states'][k]
                npc_error = math.dist(predicted, [actual['other_s_m'], actual['other_lateral_m']])
                ego_error = selected['candidate']['states'][k][0]-actual['ego_s_m']
                errors[str(horizon)].append(npc_error)
                detail.append({'episode_id': entry['episode_id'], 'kind': 'executed_followup',
                               'step': plan['step'], 'horizon_s': horizon,
                               'NPC_position_error_m': npc_error,
                               'nominal_ego_minus_actual_progress_m': ego_error})
        assert query_count == selected_count
        cases.append({'episode_id': entry['episode_id'], 'method': entry['method'],
                      'variant': entry['initial_variant'], 'controller': entry['post_handoff_controller'],
                      'status': read(folder/'summary.json')['status'], 'pre_risk_queries': query_count,
                      'first_risk_s': first_risk*dt if first_risk < len(rows) else None,
                      'all_option_initial_velocity_residual_mps': describe(option_residuals),
                      'selected_initial_velocity_residual_mps': describe(selected_residuals),
                      'moving_NPC_predicted_stationary_options': sum(moving_stops),
                      'selected_NPC_error_on_executed_followup_m': {h: describe(v) for h, v in errors.items()}})
        indexed[entry['initial_variant'], entry['post_handoff_controller'], entry['method']] = {
            'plans': {p['step']: p for p in plans}, 'rows': by_step, 'risk_step': first_risk,
            'episode_id': entry['episode_id']}
    matched = []
    for (variant, controller, method), item in indexed.items():
        if method == 'cv' or (variant, controller, 'cv') not in indexed:
            continue
        reference = indexed[variant, controller, 'cv']
        paired = []
        for step in sorted(item['plans'].keys() & reference['plans'].keys()):
            a, b = reference['plans'][step], item['plans'][step]
            if a['scene'] != b['scene']:
                continue
            future_step = step+round(.2/dt)
            if future_step >= min(item['risk_step'], reference['risk_step']):
                continue
            if any(future_step not in x['rows'] for x in [reference, item]):
                continue
            selected = [next(o for o in p['options'] if o['candidate']['name'] == p['selected']) for p in [a, b]]
            states = [x['rows'][future_step]['executed_snapshot'] for x in [reference, item]]
            actual = [[s['other_s_m'], s['other_lateral_m']] for s in states]
            errors = [math.dist(o['forecasts'][0]['states'][1], target) for o, target in zip(selected, actual)]
            paired.append({'step': step, 'time_s': step*dt, 'NPC_error_at_0_2s_m': errors,
                           'actual_NPC_followup_difference_m': math.dist(*actual),
                           'selected_targets_mps': [o['candidate']['target_speed_mps'] for o in selected]})
        matched.append({'variant': variant, 'controller': controller, 'methods': ['cv', method],
                        'episodes': [reference['episode_id'], item['episode_id']], 'exact_same_scene_queries': len(paired),
                        'mean_NPC_error_at_0_2s_m': [statistics.mean(p['NPC_error_at_0_2s_m'][i] for p in paired) if paired else None for i in range(2)],
                        'maximum_actual_NPC_followup_difference_m': max((p['actual_NPC_followup_difference_m'] for p in paired), default=None),
                        'queries': paired})
    args.out.mkdir(parents=True, exist_ok=False)
    path = args.out/'forecast_consistency_detail.jsonl'
    path.write_text(''.join(json.dumps(v, allow_nan=False)+'\n' for v in detail), encoding='utf8')
    result = {'status': 'passed', 'run_id': audit['run_id'], 'input_path': str(args.run.resolve()), 'scope': audit['scope'],
              'run_fully_audited': audit['run_fully_audited'], 'audit_sha256': sha(args.audit),
              'analysis_kind': 'exploratory_initial_motion_and_selected_executed_followup',
              'definitions': {'initial_velocity_residual': 'Euclidean difference between first forecast interval average velocity and measured query velocity',
                              'moving_stationary_screen': 'Current longitudinal velocity >0.5 m/s and absolute first interval forecast velocity <=0.05 m/s',
                              'followup_interval': 'Query and endpoint strictly before the first contact, projected overlap or missing actor',
                              'followup': 'Selected nominal-conditioned prediction against actual receding-horizon outcome; nominal ego progress error accompanies each sample'},
              'cases': cases, 'exact_same_scene_comparisons': matched, 'input_sha256': inputs, 'detail_sha256': sha(path),
              'analysis_source_sha256': sha(Path(__file__)), 'risk_source_sha256': sha(ROOT/'tools/game_metrics.py')}
    (args.out/'forecast_consistency.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf8')
    print(json.dumps({'status': 'passed', 'cases': len(cases), 'pre_risk_queries': sum(c['pre_risk_queries'] for c in cases),
                      'details': len(detail), 'stationary_options': sum(c['moving_NPC_predicted_stationary_options'] for c in cases)}))


if __name__ == '__main__':
    main()
