"""Train grouped action-conditioned residual forecasts from archived B038 runs."""
import argparse
from collections import defaultdict
import hashlib
from itertools import combinations
import json
from pathlib import Path

import numpy as np

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
SOURCE = ROOT / 'batches/B038_action_value_20261101'


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def hash_file(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_rows(path, expected):
    assert hash_file(path) == expected, path
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def handoff_history(plan, rows, p):
    """Bind the public history to samples that existed at the handoff frame."""
    history = plan['planner_metadata']['public_response_history']
    samples = {r['frame']: r['public_response_sample'] for r in rows if r['public_response_sample']}
    frames = history['sample_frames']
    assert len(frames) == p['history_samples'] and len(set(frames)) == len(frames)
    assert frames == sorted(frames) and frames[-1] == plan['frame']
    assert np.isclose(history['sample_times_s'][-1] - history['sample_times_s'][0], 1.)
    expected = []
    conflict = history['conflict_s_m']
    for frame, time_s in zip(frames, history['sample_times_s']):
        sample = samples[frame]
        assert sample['frame'] <= plan['frame'] and sample['time_s'] == time_s
        expected.extend((sample['ego_s']-conflict, sample['ego_v_s'], sample['other_s']-conflict,
                         sample['other_y'], sample['other_v_s'], sample['other_v_y']))
    values = history['values'][3:]
    assert len(values) == len(expected)
    assert np.max(np.abs(np.asarray(values)-expected)) <= p['history_numeric_tolerance']
    return tuple(frames), np.asarray(values).reshape(-1, 6)


def valid_before_risk(row, threshold):
    return (not row['missing_actor_roles'] and not any(row['collisions'].values())
            and row['footprint_intersection_area_m2'] is not None
            and row['footprint_intersection_area_m2'] <= threshold)


def extract(p):
    run_id = p['source_run']
    audit_path = SOURCE / 'results/action24_audit_v1/independent_game_audit.json'
    audit = load(audit_path)
    assert audit['status'] == 'passed' and audit['run_id'] == run_id
    protocol = load(SOURCE / 'configs/action24.json')
    action_speeds = protocol['planning']['action_target_speeds_mps']
    assert len(action_speeds) == len(set(action_speeds.values())) == 4
    base = SOURCE / 'records/raw' / run_id
    max_frame = round(max(p['horizons_s'])/p['time_step_s'])
    frame_offsets = list(range(p['label_sampling_frames'], max_frame+1, p['label_sampling_frames']))
    assert frame_offsets[-1] == max_frame
    groups = defaultdict(dict)
    for entry in audit['episodes']:
        case = entry['episode_id']
        step = entry['handoff']['step']
        run = base / case
        plans = read_rows(run/'plans.jsonl', entry['plans_sha256'])
        rows = read_rows(run/'steps.jsonl', entry['steps_sha256'])
        plan = next(row for row in plans if row['step'] == step)
        assert plan['frame'] == rows[step]['frame'] == entry['handoff']['frame']
        assert np.isclose(rows[step]['time_s'], step*p['time_step_s'])
        method = entry['method']
        assert plan['selected'] == f'{method}_intervention'
        assert rows[step]['ego_target_speed_mps'] == action_speeds[method]
        frames, history = handoff_history(plan, rows[:step+1], p)
        positions = []
        risk_end = next((row['step'] for row in rows[step:]
                         if not valid_before_risk(row, p['footprint_overlap_threshold_m2'])), len(rows))
        origin = history[-1, [2, 3]]
        for offset in frame_offsets:
            index = step+offset
            assert index < risk_end, (case, index, risk_end)
            sample = rows[index]['public_response_sample']
            assert rows[index]['step'] == index and sample['frame'] == plan['frame']+offset
            positions.append((sample['other_s']-plan['scene']['conflict_s_m']-origin[0],
                              sample['other_y']-origin[1]))
        group = f"{entry['initial_variant']}|{entry['npc_style']}"
        assert method not in groups[group]
        groups[group][method] = {'episode_id': case, 'frames': frames, 'history': history,
                                 'steps_sha256': entry['steps_sha256'], 'plans_sha256': entry['plans_sha256'],
                                 'status': entry['status'], 'observed_displacements': np.asarray(positions),
                                 'pre_risk_available_s': (risk_end-step-1)*p['time_step_s']}
    assert len(groups) == 6
    for items in groups.values():
        assert items.keys() == action_speeds.keys()
        reference = items['action_hold']
        for item in items.values():
            assert tuple(f-item['frames'][-1] for f in item['frames']) == tuple(
                f-reference['frames'][-1] for f in reference['frames'])
            np.testing.assert_array_equal(item['history'], reference['history'])
    return dict(sorted(groups.items())), action_speeds, np.asarray(frame_offsets)*p['time_step_s'], hash_file(audit_path)


def folds(groups, mode):
    keys = list(groups)
    grouped = defaultdict(list)
    for key in keys:
        approach, style = key.split('|')
        holdout = {'leave_group_out': key, 'leave_approach_out': approach, 'leave_style_out': style}[mode]
        grouped[holdout].append(key)
    for name, test in grouped.items():
        yield name, [key for key in keys if key not in test], test


def cv_rollout(history, times):
    return times[:, None]*history[-1, [4, 5]]


def fit_fold(groups, train, test, actions, times, p):
    """Use training-fold centering and match predictor families on every candidate."""
    assert set(train).isdisjoint(test) and set(train+test) == set(groups)
    action_vectors = {action: vec for action, vec in zip(actions, np.eye(len(actions)))}
    scale = np.asarray(p['history_channel_scale'])

    def design(keys, conditioned):
        x, constant_velocity = [], []
        for key in keys:
            for action in actions:
                case = groups[key][action]
                cv = cv_rollout(case['history'], times)
                features = (case['history']/scale).reshape(-1)
                if conditioned:
                    features = np.concatenate((features, action_vectors[action]))
                x.append(features)
                constant_velocity.append(cv)
        return np.asarray(x), np.asarray(constant_velocity)

    predictions = {}
    hashes = {}
    train_targets = np.asarray([groups[key][action]['observed_displacements']
                                for key in train for action in actions])
    for method in ('learned_history', 'learned_history_action'):
        conditioned = method == 'learned_history_action'
        train_x, train_cv = design(train, conditioned)
        train_y = train_targets-train_cv
        test_x, cv = design(test, conditioned)
        means = train_x.mean(axis=0)
        target_mean = train_y.mean(axis=0)
        centered = train_x-means
        gram = centered.T @ centered + p['ridge_penalty']*np.eye(centered.shape[1])
        weights = np.linalg.solve(gram, centered.T @ (train_y-target_mean).reshape(len(train_x), -1))
        residual = (test_x-means) @ weights
        predictions[method] = cv+target_mean+residual.reshape(cv.shape)
        hashes[method] = hashlib.sha256(np.concatenate((means, target_mean.ravel(), weights.ravel()))
                                        .astype('<f8').tobytes()).hexdigest()
    predictions['constant_velocity'] = cv
    for i in range(0, len(test)*len(actions), len(actions)):
        for method in ('constant_velocity', 'learned_history'):
            assert np.array_equal(predictions[method][i:i+len(actions)],
                                  np.repeat(predictions[method][i:i+1], len(actions), axis=0))
    return predictions, hashes


def errors(prediction, target, times, p):
    distance = np.linalg.norm(prediction-target, axis=-1)
    output = {}
    for horizon in p['horizons_s']:
        last = np.flatnonzero(np.isclose(times, horizon)).item()
        output[str(horizon)] = {'ade_m': float(np.mean(distance[:last+1])), 'fde_m': float(distance[last]),
                                'predicted_endpoint_sl_m': prediction[last].tolist(),
                                'actual_endpoint_sl_m': target[last].tolist()}
    return output


def evaluate(groups, action_speeds, times, p, mode):
    actions = list(action_speeds)
    split_rows, rows, pair_rows = [], [], []
    for fold, train, test in folds(groups, mode):
        predictions, hashes = fit_fold(groups, train, test, actions, times, p)
        split_rows.append({'fold': fold, 'train_groups': train, 'test_groups': test,
                           'train_episodes': len(train)*len(actions), 'test_episodes': len(test)*len(actions),
                           'fitted_parameters_sha256': hashes})
        for group_index, key in enumerate(test):
            data = groups[key]
            for method, pred in predictions.items():
                by_action = dict(zip(actions, pred[group_index*len(actions):(group_index+1)*len(actions)]))
                for action in actions:
                    rows.append({'fold': fold, 'group': key, 'action': action, 'method': method,
                                 'errors': errors(by_action[action], data[action]['observed_displacements'], times, p)})
                for a, b in combinations(actions, 2):
                    actual_delta = data[b]['observed_displacements']-data[a]['observed_displacements']
                    predicted_delta = by_action[b]-by_action[a]
                    pair_rows.append({'fold': fold, 'group': key, 'actions': [a, b], 'method': method,
                                      'errors': errors(predicted_delta, actual_delta, times, p)})
    summaries = {}
    for method in predictions:
        primary = [r for r in rows if r['method'] == method]
        pairwise = [r for r in pair_rows if r['method'] == method]
        assert len(primary) == 24 and len(pairwise) == 36
        metrics = {}
        for horizon in map(str, p['horizons_s']):
            single = [r['errors'][horizon] for r in primary]
            delta = [r['errors'][horizon] for r in pairwise]
            material = [r for r in delta if np.linalg.norm(r['actual_endpoint_sl_m']) > p['material_pair_delta_m']]
            wrong = sum(np.dot(r['predicted_endpoint_sl_m'], r['actual_endpoint_sl_m']) < 0 for r in material)
            metrics[horizon] = {
                'trajectory_ade_m': float(np.mean([r['ade_m'] for r in single])),
                'trajectory_fde_m': float(np.mean([r['fde_m'] for r in single])),
                'action_delta_ade_m': float(np.mean([r['ade_m'] for r in delta])),
                'action_delta_fde_m': float(np.mean([r['fde_m'] for r in delta])),
                'material_action_pairs': len(material),
                'material_pairs_predicted_under_threshold': int(sum(np.linalg.norm(r['predicted_endpoint_sl_m']) <= p['material_pair_delta_m'] for r in material)),
                'material_pairs_opposite_half_plane': int(wrong),
            }
        summaries[method] = metrics
    return {'folds': split_rows, 'metrics': summaries, 'episode_errors': rows, 'pair_errors': pair_rows}


def check_held_out_label_independence(groups, actions, times, p):
    _, train, test = next(folds(groups, 'leave_approach_out'))
    expected, expected_hashes = fit_fold(groups, train, test, actions, times, p)
    perturbed = dict(groups)
    for key in test:
        perturbed[key] = {action: dict(case, observed_displacements=case['observed_displacements']+100)
                          for action, case in groups[key].items()}
    actual, actual_hashes = fit_fold(perturbed, train, test, actions, times, p)
    assert actual_hashes == expected_hashes
    assert all(np.array_equal(actual[method], expected[method]) for method in actual)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    config = BATCH / 'configs/fit.json'
    p = load(config)
    groups, speeds, times, audit_hash = extract(p)
    check_held_out_label_independence(groups, list(speeds), times, p)
    evaluated = {mode: evaluate(groups, speeds, times, p, mode) for mode in p['splits']}
    result = {'status': 'passed', 'source_run': p['source_run'], 'source_audit_sha256': audit_hash,
              'config_sha256': hash_file(config), 'numpy_version': np.__version__,
              'coverage': {'groups': len(groups), 'episodes': sum(map(len, groups.values())),
                           'distinct_pairs': sum(len(list(combinations(v, 2))) for v in groups.values()),
                           'label_steps_per_episode': len(times), 'horizons_s': p['horizons_s'],
                           'minimum_pre_risk_available_s': min(c['pre_risk_available_s'] for v in groups.values() for c in v.values())},
              'held_out_labels_perturbation_unchanged': True,
              'source_episodes': {key: {action: {field: case[field] for field in ('episode_id', 'frames', 'steps_sha256', 'plans_sha256', 'status', 'pre_risk_available_s')}
                                        for action, case in items.items()} for key, items in groups.items()},
              'candidate_target_speeds_mps': speeds, 'evaluation': evaluated}
    output = json.dumps(result, indent=2)+'\n'
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(output, encoding='utf-8')
    else:
        print(output, end='')


if __name__ == '__main__':
    main()
