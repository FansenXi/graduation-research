"""Compare offline action-value ranking with observed B038 and B056 branches."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import sys

import numpy as np

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
B038 = ROOT / 'batches/B038_action_value_20261101'
B056 = ROOT / 'batches/B056_n08_crossing_probe_20261103'
B059 = ROOT / 'batches/B059_n08_learned_response_20261103'
sys.path.insert(0, str(ROOT/'src'))
sys.path.insert(0, str(B059))
from fit import extract as audited_merge_histories
from trajectory_game.scenario import clearance_m


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def merge_dataset(p):
    history_config = load(B059/'configs/fit.json')
    groups, speeds, _, audit_hash = audited_merge_histories(history_config)
    values_path = B038/'results/action24_value_v1/action_values.json'
    values = load(values_path)
    assert values['audit_sha256'] == audit_hash and values['status'] == 'passed'
    result = {}
    for item in values['groups']:
        key = f"{item['variant']}|{item['NPC_style']}"
        h = groups[key]['action_hold']['history']
        ego_s, ego_v, npc_s, npc_l, npc_v, npc_vl = h[-1]
        previous_gap = h[0,2]-h[0,0]
        state = [(npc_s-ego_s)/10., -ego_s/10., npc_l/3.5, ego_v/6., npc_v/3., npc_vl/3.,
                 ((npc_s-ego_s)-previous_gap)/3.]
        cases = {}
        for case in item['cases']:
            action = case['method']
            evidence = groups[key][action]
            assert evidence['episode_id'] == case['episode_id'] and evidence['status'] == case['status']
            goal = case['both_goals_time_s']
            cut = int(item['variant'].removeprefix('approach'))
            safe = case['completed'] and not case['collision'] and case['minimum_clearance_m'] >= p['hard_minimum_clearance_m']
            assert not safe or goal is not None
            cases[action] = {
                'episode_id': case['episode_id'], 'safe': safe, 'status': case['status'],
                'min_clearance_m': case['minimum_clearance_m'],
                'joint_time_after_decision_s': None if goal is None else goal-cut,
                'pre_risk_acceleration_rms_mps2': case['pre_risk_ego_acceleration_RMS_mps2'],
                'steps_sha256': evidence['steps_sha256'],
            }
        result[key] = {'holdout': item['variant'], 'state': state, 'cases': cases}
    return result, list(speeds), {'action_values_sha256': digest(values_path), 'audit_sha256': audit_hash,
                                  'history_extractor_sha256': digest(B059/'fit.py')}


def crossing_dataset(p, backend='point'):
    audit_name = 'physical_intervention_v1' if backend == 'carla' else 'point_intervention_v3'
    source = B056/'results'/f'{audit_name}.json'
    evidence = load(source)
    protocol = load(B056/'batch.json')
    assert evidence['status'] == 'passed' and evidence['backend'] == backend
    base_path = ROOT/protocol['source_config']
    assert digest(base_path) == evidence['base_config_sha256']
    base = load(base_path)
    conflict = base['scene']['public_geometry']['conflict_s_m']
    cases = {row['name']: row for row in evidence['cases']}
    run_parent = B056/'records/raw' if backend == 'carla' else B056/'runs'
    raw = run_parent/evidence['run_id']
    groups = {}
    actions = list(protocol['speed_mps'])
    dt = p['physics_dt_s']
    delay = p['sources']['crossing']['observation_delay_frames']
    for seed, branch in protocol['intervention_frames_by_seed'].items():
        for policy in protocol['pedestrian_policies']:
            group = {'holdout': seed, 'state': None, 'cases': {}}
            for action in actions:
                case = f'{policy}_{action}_s{seed}'
                episode_dir = raw/case/case
                path = episode_dir/'steps.jsonl'
                assert digest(path) == cases[case]['steps_sha256']
                with path.open(encoding='utf-8') as stream:
                    rows = [json.loads(line) for line in stream]
                assert len(rows) == cases[case]['frames']
                assert rows[branch]['world_frame']['frame'] == branch
                ago = branch-delay
                previous = ago-round(1./dt)
                assert previous >= 0 and ago <= branch
                now = rows[branch]['world_frame']['actors']['ego']
                seen = rows[ago]['world_frame']['actors']
                seen_previous = rows[previous]['world_frame']['actors']
                own_s = now['position_sl_m'][0]
                npc_s, npc_l = seen['ped_01']['position_sl_m']
                npc_vs, npc_vl = seen['ped_01']['velocity_sl_m']
                history_gap_now = npc_s-seen['ego']['position_sl_m'][0]
                history_gap_previous = seen_previous['ped_01']['position_sl_m'][0]-seen_previous['ego']['position_sl_m'][0]
                state = [(npc_s-own_s)/10., (conflict-own_s)/10., npc_l/3.5,
                         now['velocity_sl_m'][0]/6., npc_vs/3., npc_vl/3.,
                         (history_gap_now-history_gap_previous)/3.]
                if group['state'] is None:
                    group['state'] = state
                assert group['state'] == state
                summary = load(episode_dir/'episode_summary.json')
                assert summary['task_outcome'] == cases[case]['task_outcome'] and not summary['fault']
                goals = {actor: next((g['frame'] for g in data['goal_events'] if g['kind']=='final'), None)
                         for actor, data in summary['participants'].items()}
                complete = summary['task_outcome'] == 'complete' and all(frame is not None for frame in goals.values())
                observed = [row['world_frame'] for row in rows[branch:]]
                first_risk = next((row['frame'] for row in observed if row['contact_events']), len(rows))
                minimum = min(clearance_m(row['actors']['ego']['box_vertices_sl_m'],
                                          row['actors']['ped_01']['box_vertices_sl_m']) for row in observed)
                last = min(goals['ego'] if goals['ego'] is not None else len(rows)-1, first_risk-1)
                ego_speed = [row['world_frame']['actors']['ego']['velocity_sl_m'][0] for row in rows[branch:last+1]]
                assert len(ego_speed) >= 2
                acceleration = float(np.sqrt(np.mean((np.diff(ego_speed)/dt)**2)))
                group['cases'][action] = {
                    'episode_id': case, 'safe': complete and first_risk == len(rows) and minimum >= p['hard_minimum_clearance_m'],
                    'status': summary['task_outcome'], 'min_clearance_m': minimum,
                    'joint_time_after_decision_s': (max(goals.values())-branch)*dt if complete else None,
                    'pre_risk_acceleration_rms_mps2': acceleration, 'steps_sha256': cases[case]['steps_sha256'],
                    'decision_frame': branch, 'latest_other_observed_frame': ago,
                }
            groups[f'{seed}|{policy}'] = group
    return groups, actions, {f'{backend}_audit_sha256': digest(source), 'base_config_sha256': digest(base_path)}


def target(case, weights, p):
    if not case['safe']:
        return None
    return (weights['time']*case['joint_time_after_decision_s']/p['time_scale_s']
            +weights['acceleration_rms']*case['pre_risk_acceleration_rms_mps2']/p['acceleration_rms_scale_mps2'])


def action_design(state, action, actions):
    indicator = np.asarray([int(name == action) for name in actions], dtype=float)
    return np.concatenate((state, indicator, np.outer(indicator, state[:2]).ravel()))


def fit(x, y, penalty):
    assert len(y) > 0
    x, y = np.asarray(x), np.asarray(y)
    mean, label_mean = x.mean(axis=0), y.mean()
    centered = x-mean
    w = np.linalg.solve(centered.T@centered+penalty*np.eye(x.shape[1]), centered.T@(y-label_mean))
    return mean, label_mean, w


def forecast(x, model):
    mean, label_mean, w = model
    return float(label_mean+(x-mean)@w)


def training_scores(train, test_state, actions, weights, p):
    penalty = p['ridge_penalty']
    risk_x, risk_y, value_x, value_y = [], [], [], []
    per_action = defaultdict(list)
    for group in train:
        for action, case in group['cases'].items():
            x = action_design(group['state'], action, actions)
            cost = target(case, weights, p)
            risk_x.append(x)
            risk_y.append(float(cost is None))
            per_action[action].append(cost)
            if cost is not None:
                value_x.append(x)
                value_y.append(cost)
    risk_model = fit(risk_x, risk_y, penalty)
    value_model = fit(value_x, value_y, penalty)
    lookup, learned = {}, {}
    for action in actions:
        known = per_action[action]
        safe = [cost for cost in known if cost is not None]
        x = action_design(test_state, action, actions)
        lookup[action] = {'failure_score': 1-len(safe)/len(known), 'cost': float(np.mean(safe)) if safe else None}
        learned[action] = {'failure_score': min(1., max(0., forecast(x, risk_model))),
                           'cost': forecast(x, value_model) if safe else None}
    return {'action_lookup': lookup, 'learned_action_value': learned}


def admitted(value, threshold):
    return value['cost'] is not None and value['failure_score'] <= threshold


def order(scores, threshold):
    eligible = {action for action, value in scores.items() if admitted(value, threshold)}
    def key(action):
        value = scores[action]
        cost = value['cost'] if value['cost'] is not None else math.inf
        return (0, cost) if action in eligible else (1, value['failure_score'], cost)
    return sorted(scores, key=key), bool(eligible)


def evaluate(groups, actions, family, p):
    slices = sorted({group['holdout'] for group in groups.values()})
    threshold = p['maximum_predicted_failure_score']
    experiments = {}
    for objective, weights in p['objectives'].items():
        results, splits = [], []
        for slice_key in slices:
            train = [k for k,g in groups.items() if g['holdout'] != slice_key]
            test = [k for k,g in groups.items() if g['holdout'] == slice_key]
            assert train and test and set(train).isdisjoint(test)
            splits.append({'held_out': slice_key, 'train_groups': train, 'test_groups': test})
            for key in test:
                group = groups[key]
                scores = training_scores([groups[name] for name in train], group['state'], actions, weights, p)
                actual = {action: target(case, weights, p) for action, case in group['cases'].items()}
                eligible = [action for action, cost in actual.items() if cost is not None]
                assert eligible
                true_rank = sorted(eligible, key=actual.get)
                fixed = p['sources'][family]['fixed_action']
                ordered = {'fixed_continue': ([fixed]+[a for a in actions if a != fixed], True)}
                ordered.update({method: order(values, threshold) for method, values in scores.items()})
                methods = {}
                for method,(ranking, had_eligible) in ordered.items():
                    selected = ranking[0]
                    selected_cost = actual[selected]
                    admissible = None if method not in scores else [
                        action for action, value in scores[method].items() if admitted(value, threshold)]
                    methods[method] = {'predicted_ranking': ranking, 'selected': selected,
                                       'predicted_admissible_actions': admissible,
                                       'selected_actual_safe': selected_cost is not None,
                                       'selected_actual_cost': selected_cost,
                                       'predicted_safety_fallback': not had_eligible,
                                       'regret_when_safe': None if selected_cost is None else selected_cost-actual[true_rank[0]],
                                       'predicted_scores': scores.get(method)}
                results.append({'group': key, 'actual_safe_ranking': true_rank, 'actual_cost_by_action': actual,
                                'actual_best': true_rank[0], 'methods': methods})
        summaries = {}
        for name in methods:
            observed = [row['methods'][name] for row in results]
            safe_regrets = [row['regret_when_safe'] for row in observed if row['selected_actual_safe']]
            false_accept = false_reject = None
            if name != 'fixed_continue':
                false_accept = sum(len(set(row['methods'][name]['predicted_admissible_actions'])-set(row['actual_safe_ranking'])) for row in results)
                false_reject = sum(len(set(row['actual_safe_ranking'])-set(row['methods'][name]['predicted_admissible_actions'])) for row in results)
            summaries[name] = {
                'selection_counts': dict(Counter(row['selected'] for row in observed)),
                'exact_best_matches': sum(row['methods'][name]['selected'] == row['actual_best'] for row in results),
                'actual_unsafe_selections': len(observed)-len(safe_regrets),
                'mean_regret_on_safe_selections': float(np.mean(safe_regrets)) if safe_regrets else None,
                'predicted_safety_fallbacks': sum(row['predicted_safety_fallback'] for row in observed),
                'actual_unsafe_actions_admitted': false_accept,
                'actual_safe_actions_rejected': false_reject,
            }
        experiments[objective] = {'folds': splits, 'held_out_groups': len(results),
                                  'actual_best_counts': dict(Counter(r['actual_best'] for r in results)),
                                  'metrics': summaries, 'groups': results}
    return experiments


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--crossing-carla', action='store_true')
    args = parser.parse_args()
    config = BATCH/'configs/decision.json'
    p = load(config)
    result = {'status': 'passed', 'mode': 'offline_diagnostic', 'configuration_sha256': digest(config), 'families': {}}
    families = ('crossing',) if args.crossing_carla else ('merge', 'crossing')
    for family in families:
        if family == 'merge':
            groups, actions, receipts = merge_dataset(p)
        else:
            backend = 'carla' if args.crossing_carla else 'point'
            groups, actions, receipts = crossing_dataset(p, backend)
        results = evaluate(groups, actions, family, p)
        result['families'][family] = {'groups': groups, 'actions': actions, 'source': receipts,
                                     'group_count': len(groups), 'episode_count': sum(len(g['cases']) for g in groups.values()),
                                     'objectives': results}
    text = json.dumps(result, indent=2)+'\n'
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding='utf-8')
    else:
        print(text, end='')


if __name__ == '__main__':
    main()
