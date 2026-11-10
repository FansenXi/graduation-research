"""Summarize all sixteen outcomes and the pre-registered prior/gate contrasts."""
import argparse
import csv
import hashlib
import itertools
import json
from pathlib import Path
import statistics
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from game_metrics import outcome, prefix_difference, response_effect, difference


def read(path): return json.loads(path.read_text(encoding='utf8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(x) for x in path.read_text(encoding='utf8').splitlines()]


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); audit = read(args.audit)
    assert audit['status'] == 'passed' and audit['run_fully_audited'] and audit['scope'] == 'complete_registered_run'
    assert audit['run_id'] == args.run.name and len(audit['episodes']) == audit['registered_episode_count'] == 16
    cfg = read(args.run/'config.json'); p = cfg['baseline_protocol']; dt = cfg['simulation_dt_s']
    frozen = read(args.run/'source_sha256.json')
    evaluation_path = args.run/'source/configs/evaluation_v1.json'; factor_path = args.run/'source/configs/factor_analysis_v1.json'
    for path in [evaluation_path, factor_path]: assert sha(path) == frozen[path.relative_to(args.run/'source').as_posix()]
    evaluation, definition = read(evaluation_path), read(factor_path)
    assert definition['factors'] == p['method_factors'] and len(p['methods']) == 4 and p['expected_episodes'] == 16
    results, groups, inputs = [], {}, {}
    for entry in audit['episodes']:
        folder = args.run/entry['episode_id']; summary = read(folder/'summary.json'); initial = read(folder/'initial_state.json')
        assert sha(folder/'steps.jsonl') == entry['steps_sha256'] and sha(folder/'plans.jsonl') == entry['plans_sha256']
        rows, plans = lines(folder/'steps.jsonl'), lines(folder/'plans.jsonl')
        handoff_s = initial['protocol']['ego_prefix_duration_s']; factors = definition['factors'][entry['method']]
        case = {'episode_id': entry['episode_id'], 'variant': entry['initial_variant'], 'controller': entry['post_handoff_controller'],
                'method': entry['method'], 'factors': factors,
                **outcome(summary, rows, handoff_s, dt, evaluation['waiting_speed_threshold_mps'])}
        active, reasons = [], {}
        prior_target_changes = gate_target_changes = 0
        for plan in plans:
            metadata = plan['planner_metadata']
            targets = {o['candidate']['name']: o['candidate']['target_speed_mps'] for o in plan['options']}
            if factors['motion_prior']:
                prior = metadata['motion_prior']; assert prior['active'] and prior['selection_sha256'] == p['planning']['motion_prior']['selection_sha256']
                assert prior['tau_s'] == 1. and len(prior['forecast_records']) == 4
                prior_target_changes += abs(targets[prior['original_learned_choice']]-targets[prior['blended_choice']]) > 1e-6
            else:
                assert 'motion_prior' not in metadata
            if factors['CV_fallback']:
                gate = metadata['fallback']; reasons[gate['reason']] = reasons.get(gate['reason'], 0)+1
                assert len(gate['source_candidate_forecasts']) == 4
                if gate['active']:
                    selected = next(o for o in plan['options'] if o['candidate']['name'] == plan['selected'])
                    assert all(h['collision_exposure_s'] == 0. for h in selected['cost']['hypotheses'])
                    active.append({'time_s': plan['step']*dt, 'source_choice': gate['original_learned_choice'],
                                   'chosen': plan['selected'], 'target_mps': selected['candidate']['target_speed_mps']})
                    gate_target_changes += abs(targets[gate['original_learned_choice']]-targets[plan['selected']]) > 1e-6
            else:
                assert 'fallback' not in metadata
        case.update(plans=len(plans), fallback_active_plans=len(active), fallback_first_time_s=active[0]['time_s'] if active else None,
                    fallback_reason_counts=reasons, fallback_choices=active,
                    prior_changes_pre_gate_target_plans=prior_target_changes, gate_changes_target_plans=gate_target_changes)
        results.append(case)
        key = (summary['seed'], case['variant'], case['controller'])
        group = groups.setdefault(key, {}); assert case['method'] not in group
        group[case['method']] = {'case': case, 'rows': rows, 'handoff': round(handoff_s/dt)}
        inputs[entry['episode_id']] = {'steps': entry['steps_sha256'], 'plans': entry['plans_sha256'], 'summary': sha(folder/'summary.json')}
    pairs, contrasts, interactions = [], [], []
    for key, group in groups.items():
        assert set(group) == set(p['methods'])
        pair_map = {}
        for left, right in itertools.combinations(p['methods'], 2):
            a, b = group[left], group[right]; assert a['handoff'] == b['handoff']
            prefix = prefix_difference(a['rows'], b['rows'], a['handoff'])
            assert prefix['maximum_actor_position_difference_m'] <= evaluation['matched_position_tolerance_m']
            assert prefix['maximum_actor_velocity_difference_mps'] <= evaluation['matched_velocity_tolerance_mps']
            assert prefix['maximum_prefix_control_difference'] <= evaluation['matched_control_tolerance']
            first = next(({'time_s': x['time_s'], 'left_target_mps': x['ego_target_speed_mps'], 'right_target_mps': y['ego_target_speed_mps']}
                          for x, y in zip(a['rows'], b['rows']) if not x['terminal_without_actions'] and not y['terminal_without_actions']
                          and abs(x['ego_target_speed_mps']-y['ego_target_speed_mps']) > 1e-6), None)
            both_completed = a['case']['completed'] and b['case']['completed']
            row = {'group': list(key), 'methods': [left, right], 'statuses': [a['case']['status'], b['case']['status']],
                   'both_completed': both_completed, 'right_minus_left_contact': int(b['case']['collision'])-int(a['case']['collision']),
                   'right_minus_left_completed': int(b['case']['completed'])-int(a['case']['completed']),
                   'right_minus_left_both_goals_s_when_completed': difference(a['case']['both_goals_time_s'], b['case']['both_goals_time_s']) if both_completed else None,
                   'first_target_difference': first, 'prefix': prefix,
                   'NPC_response': response_effect(a['rows'], b['rows'], a['handoff'], evaluation['NPC_position_difference_threshold_m'], evaluation['NPC_speed_difference_threshold_mps'])}
            pairs.append(row); pair_map[left, right] = row
        for contrast in definition['within_group_contrasts']:
            row = pair_map[contrast['left'], contrast['right']]
            contrasts.append({**contrast, **row})
        order, weights = definition['interaction']['method_order'], definition['interaction']['coefficients']
        all_completed = all(group[m]['case']['completed'] for m in order)
        interactions.append({'group': list(key), 'method_order': order, 'coefficients': weights,
                             'statuses': [group[m]['case']['status'] for m in order], 'all_completed': all_completed,
                             'contact_indicator_interaction': sum(w*int(group[m]['case']['collision']) for m, w in zip(order, weights)),
                             'completion_indicator_interaction': sum(w*int(group[m]['case']['completed']) for m, w in zip(order, weights)),
                             'both_goals_time_interaction_s_when_completed': sum(w*group[m]['case']['both_goals_time_s'] for m, w in zip(order, weights)) if all_completed else None})
    assert len(groups) == p['paired_groups'] == 4 and len(pairs) == 24 and len(contrasts) == 16
    aggregates = []
    for method in p['methods']:
        subset = [c for c in results if c['method'] == method]; successful = [c for c in subset if c['completed']]
        aggregates.append({'method': method, 'factors': definition['factors'][method], 'cases': len(subset),
                           'completed': len(successful), 'contacts': sum(c['collision'] for c in subset),
                           'statuses': {s: sum(c['status'] == s for c in subset) for s in sorted({c['status'] for c in subset})},
                           'mean_both_goals_completed_only_s': statistics.mean(c['both_goals_time_s'] for c in successful) if successful else None,
                           'minimum_clearance_m': min(c['minimum_clearance_m'] for c in subset),
                           'mean_planning_ms': statistics.mean(c['planning_mean_ms'] for c in subset),
                           'prior_changes_pre_gate_target_plans': sum(c['prior_changes_pre_gate_target_plans'] for c in subset),
                           'gate_changes_target_plans': sum(c['gate_changes_target_plans'] for c in subset),
                           'fallback_active_plans': sum(c['fallback_active_plans'] for c in subset)})
    result = {'status': 'passed', 'run_id': args.run.name, 'cases': results, 'method_summaries': aggregates,
              'paired_comparisons': pairs, 'factor_contrasts': contrasts, 'factor_interactions': interactions,
              'input_sha256': inputs, 'audit_sha256': sha(args.audit), 'evaluation_sha256': sha(evaluation_path),
              'factor_definition_sha256': sha(factor_path), 'analysis_source_sha256': sha(Path(__file__)),
              'metrics_source_sha256': sha(ROOT/'tools/game_metrics.py')}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'factorial_comparison.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf8')
    names = ['episode_id', 'variant', 'controller', 'method', 'status', 'completed', 'collision', 'both_goals_time_s', 'minimum_clearance_m', 'ego_waiting_after_handoff_s', 'NPC_waiting_after_handoff_s', 'planning_mean_ms', 'fallback_active_plans', 'fallback_first_time_s']
    with (args.out/'factorial_metrics.csv').open('w', newline='', encoding='utf8') as file:
        writer = csv.DictWriter(file, names, extrasaction='ignore'); writer.writeheader(); writer.writerows(results)
    print(json.dumps({'status': 'passed', 'cases': len(results), 'pairs': len(pairs), 'contrasts': len(contrasts), 'interactions': len(interactions)}))


if __name__ == '__main__': main()
