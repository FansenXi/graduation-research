"""Separate readiness, accepted-gap and combined effects in the complete24-case grid."""
import argparse
import csv
import hashlib
import itertools
import json
import math
from pathlib import Path


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


METRICS = ['ego_goal_time_s', 'other_start_time_s', 'other_goal_time_s', 'both_goals_time_s', 'minimum_clearance_m']


def difference(a, b):
    return None if a is None or b is None else b-a


def pair(a, b, factor):
    first = next((x['step'] for x, y in zip(a['rows'], b['rows'])
                  if x.get('ego_target_speed_mps') is not None and y.get('ego_target_speed_mps') is not None
                  and abs(x['ego_target_speed_mps']-y['ego_target_speed_mps']) > 1e-6), None)
    proposal = next((x['step'] for x, y in zip(a['rows'], b['rows'])
                    if x.get('model_proposal_speed_mps') is not None and y.get('model_proposal_speed_mps') is not None
                    and abs(x['model_proposal_speed_mps']-y['model_proposal_speed_mps']) > 1e-6), None)
    return {'factor': factor, 'left': a['entry']['episode_id'], 'right': b['entry']['episode_id'],
            'right_minus_left': {k: difference(a['entry'][k], b['entry'][k]) for k in METRICS},
            'statuses': [x['entry']['status'] for x in [a, b]], 'collisions': [x['entry']['collision'] for x in [a, b]],
            'first_target_difference_step': first, 'first_model_proposal_difference_step': proposal}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); audit = read(args.audit); config = read(args.run/'config.json'); p = config['baseline_protocol']
    assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    assert len(audit['episodes']) == p['expected_episodes'] == 24 and len(p['seeds']) == 1
    variants = {v['id']: v for v in p['initial_variants']}
    assert set(variants) == {'early_small', 'early_large', 'late_small', 'late_large'}
    levels = {(v['npc_parameter_overrides']['decision_start_s'], v['npc_parameter_overrides']['time_margin_s']) for v in variants.values()}
    assert levels == {(t, m) for t in [7.1, 7.5] for m in [.8, 1.8]}
    entries = {}; metrics = []; prefix = []
    for entry in audit['episodes']:
        folder = args.run/entry['episode_id']; initial = read(folder/'initial_state.json'); effective = initial['protocol']
        assert sha(folder/'steps.jsonl') == entry['steps_sha256'] and sha(folder/'plans.jsonl') == entry['plans_sha256']
        rows = lines(folder/'steps.jsonl'); plans = lines(folder/'plans.jsonl')
        key = (initial['initial_variant'], entry['post_handoff_controller'], entry['method'])
        assert key not in entries; entries[key] = {'entry': entry, 'rows': rows, 'plans': plans, 'initial': initial}
        stop = entry['handoff']['step']; assert stop == 140
        if not prefix:
            prefix = rows[:stop+1]
        differences = []
        for a, b in zip(prefix, rows[:stop+1]):
            for role in ['ego', 'other']:
                differences.extend([math.dist(a[role]['position_m'], b[role]['position_m']), math.dist(a[role]['velocity_mps'], b[role]['velocity_mps'])])
            if a['step'] < stop:
                differences.extend(abs(a['ego_control'][k]-b['ego_control'][k]) for k in ['throttle', 'brake', 'steer'])
        assert max(differences) < 1e-4
        first = plans[0]; assert first['step'] == stop
        y0 = rows[stop]['executed_snapshot']['other_lateral_m']
        first_lateral = next((r['time_s'] for r in rows[stop:] if 'executed_snapshot' in r and abs(r['executed_snapshot']['other_lateral_m']-y0) > .05), None)
        metrics.append({**{k: entry[k] for k in ['episode_id', 'post_handoff_controller', 'method', 'status', 'collision', 'peak_overlap_m2', *METRICS]},
                        'variant': key[0], 'decision_start_s': effective['npc_parameter_overrides']['decision_start_s'],
                        'accepted_gap_s': effective['npc_parameter_overrides']['merge_time_s']+effective['npc_parameter_overrides']['time_margin_s'],
                        'first_lateral_movement_over5cm_s': first_lateral, 'first_selected': first['selected'],
                        'initial_candidate_costs': {x['candidate']['name']: x['cost'] for x in first['options']},
                        'maximum_common_prefix_difference': max(differences)})
    expected = set(itertools.product(variants, p['ego_post_handoff_controllers'], p['methods']))
    assert entries.keys() == expected
    comparisons = []; effects = []
    for controller, method in itertools.product(p['ego_post_handoff_controllers'], p['methods']):
        group = {v: entries[v, controller, method] for v in variants}
        for gap in ['small', 'large']:
            comparisons.append(pair(group['early_'+gap], group['late_'+gap], 'readiness'))
        for ready in ['early', 'late']:
            comparisons.append(pair(group[ready+'_small'], group[ready+'_large'], 'accepted_gap'))
        values = {}
        for metric in METRICS:
            es, el, ls, ll = [group[v]['entry'][metric] for v in ['early_small', 'early_large', 'late_small', 'late_large']]
            values[metric] = None if any(x is None for x in [es, el, ls, ll]) else {
                'late_minus_early_averaged_over_gap': ((ls-es)+(ll-el))*.5,
                'large_minus_small_averaged_over_readiness': ((el-es)+(ll-ls))*.5,
                'readiness_gap_interaction': ll-el-ls+es}
        effects.append({'controller': controller, 'method': method, 'metrics': values,
                        'completed_cases': sum(x['entry']['status'] == 'completed' for x in group.values()),
                        'collision_cases': sum(x['entry']['collision'] for x in group.values())})
    method_pairs = []
    for variant, controller in itertools.product(variants, p['ego_post_handoff_controllers']):
        for left, right in itertools.combinations(p['methods'], 2):
            method_pairs.append(pair(entries[variant, controller, left], entries[variant, controller, right], 'predictor'))
    result = {'status': 'passed', 'run_id': args.run.name, 'audit_sha256': sha(args.audit), 'cases': metrics,
              'factor_pairs': comparisons, 'factor_effects': effects, 'prediction_pairs': method_pairs,
              'missing_completion_values': 'Recorded as null; no replacement by timeout limit.',
              'effect_definition': 'Interaction = late_large - early_large - late_small + early_small.',
              'analysis_script_sha256': sha(Path(__file__))}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'factorial_comparison.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', 'utf-8')
    columns = ['variant', 'post_handoff_controller', 'method', 'status', 'collision', *METRICS, 'first_selected', 'first_lateral_movement_over5cm_s']
    with (args.out/'factorial_metrics.csv').open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, columns, extrasaction='ignore'); writer.writeheader(); writer.writerows(metrics)
    print(json.dumps({'status': 'passed', 'cases': len(metrics), 'factor_pairs': len(comparisons), 'effects': len(effects), 'prediction_pairs': len(method_pairs)}))


if __name__ == '__main__':
    main()
