"""Compare frozen learned predictors using audited actual trajectories and outcomes."""
import argparse
import csv
import hashlib
import itertools
import json
import math
from pathlib import Path
import statistics


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); audit = read(args.audit); p = read(args.run/'config.json')['baseline_protocol']
    assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    assert len(audit['episodes']) == p['expected_episodes']
    assert p['methods'] == ['response', 'segmented_response', 'observed_tree']
    cases = []; indexed = {}; groups = {}
    for entry in audit['episodes']:
        folder = args.run/entry['episode_id']; initial = read(folder/'initial_state.json'); summary = read(folder/'summary.json')
        assert sha(folder/'steps.jsonl') == entry['steps_sha256'] and sha(folder/'plans.jsonl') == entry['plans_sha256']
        rows = lines(folder/'steps.jsonl'); key = (initial['initial_variant'], entry['post_handoff_controller'], entry['method'])
        case = {k: entry[k] for k in ['episode_id', 'status', 'method', 'post_handoff_controller', 'ego_goal_time_s', 'other_start_time_s',
                                     'other_goal_time_s', 'both_goals_time_s', 'minimum_clearance_m', 'peak_overlap_m2', 'collision',
                                     'candidate_dependent_plans', 'planning_mean_ms', 'planning_p95_ms']}
        case.update(variant=key[0], safety_tail_observed_s=summary['post_completion_observed_s'],
                    safety_tail_required_s=summary['post_completion_required_s'], simulation_duration_s=summary['simulation_duration_s'])
        cases.append(case); indexed[key] = {'case': case, 'rows': rows}; groups.setdefault(key[:2], []).append(case)
    assert len(indexed) == len(cases) and all(len(v) == 3 for v in groups.values())
    comparisons = []
    for (variant, controller), group in groups.items():
        for left_method, right_method in itertools.combinations(p['methods'], 2):
            a, b = [indexed[variant, controller, method] for method in [left_method, right_method]]
            paired = [(x, y) for x, y in zip(a['rows'], b['rows']) if set(x['actors']) == set(y['actors']) == {'ego', 'other'}]
            trajectory = {}
            for role in ['ego', 'other']:
                squared = [math.dist(x[role]['position_m'], y[role]['position_m'])**2 for x, y in paired]
                trajectory[role] = {'matched_frames': len(squared), 'position_RMSE_m': math.sqrt(statistics.mean(squared)),
                                    'maximum_position_difference_m': math.sqrt(max(squared))}
            actions = [(x, y) for x, y in paired if not x['terminal_without_actions'] and not y['terminal_without_actions']]
            changed = [(x['step'], x['ego_target_speed_mps'], y['ego_target_speed_mps']) for x, y in actions if abs(x['ego_target_speed_mps']-y['ego_target_speed_mps']) > 1e-6]
            command_differences = [abs(x['ego_control'][field]-y['ego_control'][field]) for x, y in actions for field in ['throttle', 'brake', 'steer']]
            def delta(field):
                x, y = a['case'][field], b['case'][field]
                return None if x is None or y is None else y-x
            comparisons.append({'variant': variant, 'controller': controller, 'left_method': left_method, 'right_method': right_method,
                                'trajectory': trajectory, 'maximum_control_difference': max(command_differences),
                                'changed_target_frames': len(changed), 'first_target_difference': changed[0] if changed else None,
                                'both_goals_time_difference_s': delta('both_goals_time_s'), 'NPC_start_difference_s': delta('other_start_time_s'),
                                'statuses': [a['case']['status'], b['case']['status']], 'collision_cases': [a['case']['collision'], b['case']['collision']]})
    methods = []
    for method in p['methods']:
        selected = [x for x in cases if x['method'] == method]
        methods.append({'method': method, 'cases': len(selected), 'completed': sum(x['status'] == 'completed' for x in selected),
                        'timeouts': sum(x['status'] == 'timeout' for x in selected), 'collision_cases': sum(x['collision'] for x in selected),
                        'minimum_clearance_m': min(x['minimum_clearance_m'] for x in selected),
                        'mean_case_planning_ms': statistics.mean(x['planning_mean_ms'] for x in selected),
                        'candidate_dependent_plans': sum(x['candidate_dependent_plans'] for x in selected)})
    result = {'status': 'passed', 'run_id': args.run.name, 'audit_sha256': sha(args.audit), 'cases': cases,
              'method_summaries': methods, 'paired_comparisons': comparisons,
              'analysis_script_sha256': sha(Path(__file__)),
              'task_completion_definition': 'Task status includes the registered post-goal safety tail; goal arrival times are reported separately.'}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'tree_comparison.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', 'utf-8')
    with (args.out/'tree_metrics.csv').open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, list(cases[0])); writer.writeheader(); writer.writerows(cases)
    print(json.dumps({'status': 'passed', 'cases': len(cases), 'pairs': len(comparisons), 'methods': methods}))


if __name__ == '__main__':
    main()
