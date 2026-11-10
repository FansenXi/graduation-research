"""Compare two fully audited runs without imposing outcome equality."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def first_difference(left, right, field, tolerance=0.):
    for a, b in zip(left, right):
        x, y = a.get(field), b.get(field)
        different = (abs(x-y) > tolerance) if isinstance(x, (float, int)) and isinstance(y, (float, int)) else x != y
        if different:
            return {'step': a['step'], 'time_s': a['time_s'], 'first': x, 'repeat': y}
    return None


def main():
    parser = argparse.ArgumentParser()
    for name in ['first', 'repeat', 'first-audit', 'repeat-audit', 'out']:
        parser.add_argument('--'+name, required=True, type=Path)
    args = parser.parse_args()
    audits = [read(args.first_audit), read(args.repeat_audit)]
    assert all(x['status'] == 'passed' and x['raw_files_verified'] == 139 for x in audits)
    assert read(args.first/'source_sha256.json') == read(args.repeat/'source_sha256.json')
    assert read(args.first/'config.json') == read(args.repeat/'config.json')
    entries = [{x['episode_id']: x for x in a['episodes']} for a in audits]
    assert entries[0].keys() == entries[1].keys() and len(entries[0]) == 6
    cases = []
    for name, a in entries[0].items():
        b = entries[1][name]
        rows = [lines(root/name/'steps.jsonl') for root in [args.first, args.repeat]]
        prefix = a['handoff']['step']
        differences = []
        for left, right in zip(rows[0][:prefix+1], rows[1][:prefix+1]):
            differences.extend(abs(left['executed_snapshot'][k]-right['executed_snapshot'][k]) for k in left['executed_snapshot'] if k != 'frame')
            differences.extend(abs(left['ego_control'][k]-right['ego_control'][k]) for k in left['ego_control'])
        assert max(differences) < 1e-9
        metric_names = ['ego_goal_time_s', 'other_start_time_s', 'other_goal_time_s', 'both_goals_time_s', 'minimum_clearance_m']
        metrics = {k: {'first': a[k], 'repeat': b[k], 'difference': b[k]-a[k] if a[k] is not None and b[k] is not None else None} for k in metric_names}
        trajectory = {}
        for role in ['ego', 'other']:
            paired = [(x[role], y[role]) for x, y in zip(*rows) if role in x and role in y]
            delta = np.asarray([[x['position_m'][i]-y['position_m'][i] for i in range(3)] for x, y in paired])
            trajectory[role] = {'matched_frames': len(paired), 'position_RMSE_m': float(np.sqrt(np.mean(np.sum(delta**2, axis=1)))),
                                'maximum_position_difference_m': float(np.linalg.norm(delta, axis=1).max())}
        plans = [lines(root/name/'plans.jsonl') for root in [args.first, args.repeat]]
        indexed = [{x['step']: x for x in p} for p in plans]
        shared = sorted(indexed[0].keys() & indexed[1].keys())
        changed = [k for k in shared if indexed[0][k]['selected'] != indexed[1][k]['selected']]
        cases.append({'episode_id': name, 'method': a['method'], 'controller': a['post_handoff_controller'],
                      'first_status': a['status'], 'repeat_status': b['status'],
                      'first_collision': a['collision'], 'repeat_collision': b['collision'],
                      'maximum_prefix_state_control_difference': max(differences),
                      'metrics': metrics, 'trajectory': trajectory,
                      'shared_plan_steps': len(shared), 'changed_plan_choices': len(changed),
                      'first_changed_plan_step': changed[0] if changed else None,
                      'first_target_difference': first_difference(*rows, 'ego_target_speed_mps', 1e-6),
                      'first_proposal_difference': first_difference(*rows, 'model_proposal_speed_mps', 1e-6)})
    by_key = {(x['controller'], x['method']): x for x in cases}
    effects = []
    for controller in ['p_hold', 'pi_hold']:
        response = by_key[controller, 'response']; unconditioned = by_key[controller, 'response_unconditioned']
        effects.append({'controller': controller, 'unconditioned_minus_conditional_both_goal_s':
                        {run: unconditioned['metrics']['both_goals_time_s'][run]-response['metrics']['both_goals_time_s'][run] for run in ['first', 'repeat']}})
    result = {'status': 'passed', 'runs': [a['run_id'] for a in audits],
              'audit_sha256': [sha(args.first_audit), sha(args.repeat_audit)],
              'same_frozen_source_and_config': True, 'episodes': cases, 'conditioning_effects': effects,
              'comparison_script_sha256': sha(Path(__file__))}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'repeat_comparison.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', 'utf-8')
    print(json.dumps({'status': result['status'], 'cases': len(cases), 'effects': effects,
                      'maximum_goal_time_variation_s': max(abs(x['metrics']['both_goals_time_s']['difference']) for x in cases)}))


if __name__ == '__main__':
    main()
