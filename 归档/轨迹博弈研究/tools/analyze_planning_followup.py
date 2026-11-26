"""Score selected nominal policies on audited pre-risk receding-horizon followup."""
import argparse
import hashlib
import itertools
import json
import math
from pathlib import Path
import statistics
from game_metrics import risk

HORIZONS = [.2, .4, .8, 1., 2., 4., 6.]
FIELDS = ['weighted_NPC_position_error_m', 'weighted_ego_progress_error_m', 'weighted_ego_speed_error_mps']


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(x) for x in path.read_text(encoding='utf8').splitlines()]


def mean(values):
    return statistics.mean(values) if values else None


def numeric_history(plan):
    value = plan['planner_metadata'].get('public_response_history')
    return None if value is None else {k: value[k] for k in ['values', 'family', 'conflict_s_m']}


def branches(option):
    tree = option.get('policy_tree')
    if tree:
        mapping = {x['forecast']['hypothesis']: x for x in tree['leaves']}
        assert len(mapping) == len(tree['leaves']) == len(option['forecasts'])
    result = []
    for forecast in option['forecasts']:
        candidate = mapping[forecast['hypothesis']]['candidate'] if tree else option['candidate']
        if tree:
            assert mapping[forecast['hypothesis']]['forecast'] == forecast
            assert candidate['states'][:len(option['candidate']['states'])] == option['candidate']['states']
        assert len(candidate['states']) == len(forecast['states'])
        assert math.isfinite(forecast['weight']) and forecast['weight'] >= 0
        result.append((candidate, forecast))
    assert abs(sum(f['weight'] for _, f in result)-1.) < 1e-6
    return result


def case_followup(folder, entry, dt, planning_dt):
    assert sha(folder/'steps.jsonl') == entry['steps_sha256']
    assert sha(folder/'plans.jsonl') == entry['plans_sha256']
    rows, plans = lines(folder/'steps.jsonl'), lines(folder/'plans.jsonl')
    summary = read(folder/'summary.json')
    by_step = {row['step']: row for row in rows}
    cutoff = next((r['step'] for r in rows if risk(r)), len(rows))
    risk_step = cutoff
    goal = summary['both_goals_time_s']
    if goal is not None:
        cutoff = min(cutoff, round(goal/dt))
    records, indexed, skipped = [], {}, 0
    for plan in plans:
        if plan['step'] >= cutoff:
            continue
        selected = next(o for o in plan['options'] if o['candidate']['name'] == plan['selected'])
        if not selected['forecasts']:
            skipped += 1
            continue
        hypotheses = branches(selected)
        scores = {}
        for horizon in HORIZONS:
            k = round(horizon/planning_dt)
            assert abs(k*planning_dt-horizon) < 1e-8
            step = plan['step']+round(horizon/dt)
            if step >= cutoff or step not in by_step:
                continue
            actual = by_step[step]['executed_snapshot']
            target = [actual['other_s_m'], actual['other_lateral_m']]
            leaves = []
            for candidate, forecast in hypotheses:
                leaves.append({'hypothesis': forecast['hypothesis'], 'weight': forecast['weight'],
                               'NPC_position_error_m': math.dist(forecast['states'][k], target),
                               'ego_progress_error_m': abs(candidate['states'][k][0]-actual['ego_s_m']),
                               'ego_speed_error_mps': abs(candidate['states'][k][1]-actual['ego_speed_mps'])})
            target_held = all(abs(by_step[i]['ego_target_speed_mps']-selected['candidate']['target_speed_mps']) < 1e-6
                              for i in range(plan['step'], step))
            result = {'episode_id': entry['episode_id'], 'step': plan['step'], 'time_s': plan['step']*dt,
                      'horizon_s': horizon, 'candidate': plan['selected'], 'hypotheses': leaves,
                      'actual_NPC_position_m': target,
                      'query_motion_phase': 'waiting' if math.hypot(plan['scene']['other_v_s_mps'], plan['scene']['other_v_lateral_mps']) < .2 else 'moving',
                      'policy_tree': bool(selected.get('policy_tree')), 'initial_target_held_until_endpoint': target_held,
                      **{'weighted_'+key: sum(x['weight']*x[key] for x in leaves)
                         for key in ['NPC_position_error_m', 'ego_progress_error_m', 'ego_speed_error_mps']}}
            records.append(result)
            scores[horizon] = result
        indexed[plan['step']] = {'plan': plan, 'scores': scores, 'branches': hypotheses}
    horizons = {str(h): {'samples': sum(x['horizon_s'] == h for x in records),
                         **{field: mean([x[field] for x in records if x['horizon_s'] == h]) for field in FIELDS}}
                for h in HORIZONS}
    case = {'episode_id': entry['episode_id'], 'method': summary['method'], 'status': summary['status'],
            'seed': summary['seed'], 'variant': summary['initial_variant'],
            'NPC_style': summary.get('npc_style', 'legacy_rule'), 'controller': summary['post_handoff_controller'],
            'first_risk_s': risk_step*dt if risk_step < len(rows) else None,
            'forecast_label_cutoff_s': cutoff*dt, 'horizons': horizons,
            'motion_phase_horizons': {phase: {str(h): {'samples': sum(x['horizon_s'] == h and x['query_motion_phase'] == phase for x in records),
                                                     **{f: mean([x[f] for x in records if x['horizon_s'] == h and x['query_motion_phase'] == phase]) for f in FIELDS}}
                                              for h in HORIZONS} for phase in ['waiting', 'moving']},
            'queries_without_forecast': skipped, 'task_pre_risk_forecast_queries': len(indexed),
            'scored_queries': sum(bool(q['scores']) for q in indexed.values()),
            'forecast_queries_with_no_valid_endpoint': sum(not q['scores'] for q in indexed.values())}
    return case, records, indexed


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args()
    audit = read(args.audit)
    assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    assert audit.get('scope', 'complete_registered_run') == 'complete_registered_run'
    assert read(args.run/'status.json')['stage'] == 'passed'
    cfg = read(args.run/'config.json'); p = cfg['baseline_protocol']
    assert len(audit['episodes']) == p['expected_episodes']
    dt, planning_dt = cfg['simulation_dt_s'], p['planning']['dt_s']
    assert planning_dt == .2 and dt == .05
    cases, detail, indexed, inputs = [], [], {}, {}
    for entry in audit['episodes']:
        case, records, queries = case_followup(args.run/entry['episode_id'], entry, dt, planning_dt)
        cases.append(case); detail.extend(records)
        key = (case['seed'], case['variant'], case['NPC_style'], case['controller'])
        indexed.setdefault(key, []).append({'case': case, 'queries': queries})
        inputs[entry['episode_id']] = {'steps': entry['steps_sha256'], 'plans': entry['plans_sha256']}
    paired, aggregate = [], []
    for key, group in indexed.items():
        for left, right in itertools.combinations(group, 2):
            records = []
            for step in sorted(left['queries'].keys() & right['queries'].keys()):
                a, b = [x['queries'][step] for x in [left, right]]
                if a['plan']['scene'] != b['plan']['scene']:
                    continue
                if numeric_history(a['plan']) != numeric_history(b['plan']):
                    continue
                proposal_difference = abs(a['plan']['model_proposal_speed_mps']-b['plan']['model_proposal_speed_mps'])
                for h in sorted(a['scores'].keys() & b['scores'].keys()):
                    k = round(h/planning_dt)
                    prefixes = {json.dumps(c['states'][:k+1], separators=(',', ':')) for q in [a, b] for c, _ in q['branches']}
                    records.append({'step': step, 'horizon_s': h,
                                    'model_proposal_difference_mps': proposal_difference,
                                    'common_nominal_ego_prefix': len(prefixes) == 1,
                                    'actual_NPC_followup_difference_m': math.dist(a['scores'][h]['actual_NPC_position_m'], b['scores'][h]['actual_NPC_position_m']),
                                    **{f: [a['scores'][h][f], b['scores'][h][f]] for f in FIELDS}})
            paired.append({'group': list(key), 'methods': [x['case']['method'] for x in [left, right]],
                           'episodes': [x['case']['episode_id'] for x in [left, right]],
                           'shared_public_state_scores': len(records),
                           'exact_shared_input_scores': sum(x['model_proposal_difference_mps'] == 0 for x in records),
                           'maximum_model_proposal_difference_mps': max((x['model_proposal_difference_mps'] for x in records), default=None),
                           'horizons': {str(h): {'samples': sum(x['horizon_s'] == h for x in records),
                                                'common_nominal_ego_prefix_samples': sum(x['horizon_s'] == h and x['common_nominal_ego_prefix'] for x in records),
                                                'common_nominal_ego_prefix_errors': {f: [mean([x[f][i] for x in records if x['horizon_s'] == h and x['common_nominal_ego_prefix']]) for i in range(2)] for f in FIELDS},
                                                'maximum_actual_NPC_followup_difference_m': max((x['actual_NPC_followup_difference_m'] for x in records if x['horizon_s'] == h), default=None),
                                                **{f: [mean([x[f][i] for x in records if x['horizon_s'] == h]) for i in range(2)] for f in FIELDS}} for h in HORIZONS}})
    for method in p['methods']:
        subset = [x for x in cases if x['method'] == method]
        aggregate.append({'method': method, 'cases': len(subset),
                          'case_macro_horizons': {str(h): {f: mean([x['horizons'][str(h)][f] for x in subset if x['horizons'][str(h)][f] is not None]) for f in FIELDS} for h in HORIZONS}})
    args.out.mkdir(parents=True, exist_ok=False)
    path = args.out/'planning_followup_detail.jsonl'
    path.write_text(''.join(json.dumps(x, allow_nan=False)+'\n' for x in detail), encoding='utf8')
    result = {'status': 'passed', 'run_id': args.run.name, 'audit_sha256': sha(args.audit),
              'scope': 'complete_audited_run_selected_nominal_policy_on_pre_risk_executed_followup',
              'definitions': {'error': 'Hypothesis-weighted position error against actual receding-horizon followup; ego progress and speed execution errors accompany it',
                              'branches': 'Every registered leaf uses its original weight and its own complete ego trajectory',
                              'paired': 'Exact scene and numeric model history; proposal difference recorded; absolute frame identifiers remain in audited raw inputs',
                              'common_nominal_ego_prefix': 'Every registered leaf in both selected policies has an identical nominal ego trajectory through the scored horizon',
                              'cutoff': 'First contact, projected overlap, missing actor or completion of both goals; endpoints strictly before cutoff',
                              'motion_phase': 'Waiting when measured query speed is below0.2m/s; moving otherwise',
                              'case_macro': 'Equal weight per case with available labels at that horizon'},
              'cases': cases, 'method_summaries': aggregate, 'paired_comparisons': paired,
              'input_sha256': inputs, 'detail_sha256': sha(path), 'analysis_source_sha256': sha(Path(__file__)),
              'risk_source_sha256': sha(Path(__file__).with_name('game_metrics.py'))}
    (args.out/'planning_followup.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf8')
    print(json.dumps({'status': 'passed', 'cases': len(cases), 'queries': sum(x['scored_queries'] for x in cases),
                      'horizon_scores': len(detail), 'paired_groups': len(paired)}))


if __name__ == '__main__':
    main()
