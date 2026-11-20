"""Select causal priors on validation groups, then evaluate frozen development test."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import signal
import time
import numpy as np
import torch
from learning import create, predict_rollout, state_digest
from evaluation import intervention_effects
from motion_prior import cv_forecast, transform
from projection_base import project

METRICS = ['ADE6_m', 'FDE0_2_m', 'FDE1_m', 'FDE3_m', 'FDE6_m']


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, value):
    assert not path.exists(), str(path)
    path.write_text(json.dumps(value, indent=2, allow_nan=False)+'\n', encoding='utf8')


def grouped_metrics(prediction, target, indices, arrays, episodes):
    error = np.linalg.norm(np.asarray(prediction, dtype=np.float64)-target, axis=2)
    by_cluster = {}
    for eid in np.unique(arrays['episode'][indices]):
        subset = error[arrays['episode'][indices] == eid]
        values = [float(subset.mean()), *[float(subset[:, k].mean()) for k in [0, 4, 14, 29]]]
        key = (episodes[int(eid)]['family'], episodes[int(eid)]['motion_signature'])
        by_cluster.setdefault(key, []).append(values)
    values = np.asarray([np.mean(v, axis=0) for v in by_cluster.values()])
    return {'windows': len(indices), 'episodes': len(np.unique(arrays['episode'][indices])), 'trace_clusters': len(by_cluster),
            **dict(zip(METRICS, map(float, values.mean(axis=0))))}


def score(prediction, target, indices, arrays, manifest):
    episodes = {x['episode_index']: x for x in manifest['episodes']}
    result = {'by_family': {}, 'by_phase': {}}
    families = np.argmax(arrays['history'][indices, :3], axis=1)
    for code, name in enumerate(['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']):
        mask = families == code
        result['by_family'][name] = grouped_metrics(prediction[mask], target[mask], indices[mask], arrays, episodes)
    for code, name in enumerate(manifest['phase_names']):
        mask = arrays['phase'][indices] == code
        result['by_phase'][name] = grouped_metrics(prediction[mask], target[mask], indices[mask], arrays, episodes) if mask.any() else {'windows': 0}
    result['family_trace_macro'] = {k: float(np.mean([x[k] for x in result['by_family'].values()])) for k in METRICS}
    return result


def main():
    parser = argparse.ArgumentParser()
    for name in ['config', 'dataset', 'manifest', 'pairs', 'models', 'reference', 'projected-reference', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); cfg = read(args.config); began = time.monotonic()
    assert os.environ.get('CUDA_VISIBLE_DEVICES') == '' and torch.cuda.device_count() == 0
    torch.set_num_threads(cfg['CPU_threads'])
    def deadline(_signum, _frame):
        raise TimeoutError('Registered CPU budget exceeded')
    signal.signal(signal.SIGALRM, deadline); signal.alarm(cfg['maximum_wall_s'])
    assert sha(args.dataset) == cfg['dataset_sha256']
    manifest, pairs = read(args.manifest), read(args.pairs)
    with np.load(args.dataset, allow_pickle=False) as archive:
        arrays = {key: archive[key] for key in archive.files}
    ids = [np.flatnonzero(arrays['split'] == code) for code in range(3)]
    assert [len(x) for x in ids] == cfg['split_counts']
    groups = manifest['split_policy_groups']
    assert not set(groups['train']) & (set(groups['validation']) | set(groups['test']))
    assert not set(groups['validation']) & set(groups['test'])
    validation, test = ids[1:]; episodes = {x['episode_index']: x for x in manifest['episodes']}
    validation_history = arrays['history'][validation]; validation_family = np.argmax(validation_history[:, :3], axis=1)
    models, receipts, selection, validation_grid, prefix_checks = {}, {}, {}, {}, 0
    validation_predictions = {'validation_indices': validation}
    for mode, expected in cfg['checkpoints'].items():
        path = args.models/(mode+'.pt'); assert sha(path) == expected
        payload = torch.load(path, map_location='cpu', weights_only=True)
        assert payload['dataset_sha256'] == cfg['dataset_sha256']
        model = create(payload['config']); model.load_state_dict(payload['model']); model.eval()
        models[mode] = (model, payload)
        receipts[mode] = {'checkpoint_sha256': expected, 'parameter_sha256': state_digest(model)}
        raw = predict_rollout(model, validation_history, arrays['ego_future'][validation], mode == 'conditional', payload['mean'].numpy(), payload['scale'].numpy(), payload['config']['target_scale_m'])
        baseline = project(validation_history, raw, cfg['projection'])
        validation_predictions[mode] = raw
        variants = [('baseline', 0., baseline)]
        for method in cfg['methods']:
            for tau in cfg['tau_grid_s']:
                variants.append((method, tau, transform(validation_history, baseline, method, tau, cfg['projection'])))
                for code in range(3):
                    i = int(np.flatnonzero(validation_family == code)[0])
                    for length in [1, 5, 15, 29]:
                        changed = baseline[i:i+1].copy(); changed[:, length:] += 11.
                        checked = transform(validation_history[i:i+1], changed, method, tau, cfg['projection'])
                        assert np.array_equal(checked[:, :length], variants[-1][2][i:i+1, :length])
                        prefix_checks += 1
        selection[mode], validation_grid[mode] = {}, {}
        for code, family in enumerate(cfg['families']):
            mask = validation_family == code; rows = []
            for order, (method, tau, prediction) in enumerate(variants):
                metrics = grouped_metrics(prediction[mask], arrays['other_future'][validation[mask]], validation[mask], arrays, episodes)
                rows.append({'method': method, 'tau_s': tau, 'order': order, 'metrics': metrics,
                             'short_score_m': (metrics['FDE0_2_m']+metrics['FDE1_m'])*.5})
            baseline_ade = rows[0]['metrics']['ADE6_m']
            for row in rows:
                row['eligible'] = row['metrics']['ADE6_m'] <= cfg['selection']['maximum_ADE6_ratio']*baseline_ade+1e-9
            selection[mode][family] = {}
            for method in cfg['methods']:
                eligible = [x for x in rows if x['eligible'] and x['method'] in ['baseline', method]]
                selected = min(eligible, key=lambda x: (x['short_score_m'], x['metrics']['ADE6_m'], x['order']))
                selection[mode][family][method] = selected
            validation_grid[mode][family] = rows
    np.savez_compressed(args.out/'validation_predictions.npz', **validation_predictions)
    selection_record = {'status': 'frozen_before_test_evaluation', 'selected_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        'selection': selection, 'validation_grid': validation_grid, 'validation_windows': len(validation),
                        'test_labels_used_for_selection': 0, 'models': receipts, 'prefix_causality_checks': prefix_checks,
                        'protocol_sha256': sha(args.config), 'analysis_source_sha256': sha(Path(__file__)),
                        'validation_predictions_sha256': sha(args.out/'validation_predictions.npz')}
    write(args.out/'selection.json', selection_record)
    selection_sha = sha(args.out/'selection.json')
    test_started_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with np.load(args.reference, allow_pickle=False) as archive:
        reference = {key: archive[key] for key in archive.files}
    with np.load(args.projected_reference, allow_pickle=False) as archive:
        projected_reference = {key: archive[key] for key in archive.files}
    assert np.array_equal(test, reference['test_indices']) and np.array_equal(test, projected_reference['test_indices'])
    target = arrays['other_future'][test]; assert np.array_equal(target, reference['target'])
    history, future = arrays['history'][test], arrays['ego_future'][test]
    family_codes = np.argmax(history[:, :3], axis=1)
    predictions = {'cv': cv_forecast(history)}; baseline_checks = {}
    assert np.max(np.abs(predictions['cv']-reference['cv'])) < 1e-5
    for mode, (model, payload) in models.items():
        assert receipts[mode]['parameter_sha256'] == state_digest(model)
        raw = predict_rollout(model, history, future, mode == 'conditional', payload['mean'].numpy(), payload['scale'].numpy(), payload['config']['target_scale_m'])
        maximum_raw = float(np.max(np.abs(raw-reference[mode]))); assert maximum_raw < 1e-5
        baseline = project(history, raw, cfg['projection'])
        maximum_projected = float(np.max(np.abs(baseline-projected_reference[mode]))); assert maximum_projected < 1e-5
        baseline_checks[mode] = {'maximum_original_raw_point_difference_m': maximum_raw, 'maximum_original_projected_point_difference_m': maximum_projected}
        predictions[mode+'_raw'], predictions[mode] = raw, baseline
        for method in cfg['methods']:
            transformed = np.empty_like(baseline)
            for code, family in enumerate(cfg['families']):
                mask = family_codes == code; selected = selection[mode][family][method]
                transformed[mask] = transform(history[mask], baseline[mask], selected['method'], selected['tau_s'], cfg['projection'])
            predictions[mode+'_'+method] = transformed
        assert sha(args.models/(mode+'.pt')) == cfg['checkpoints'][mode] and receipts[mode]['parameter_sha256'] == state_digest(model)
    metrics = {name: score(value, target, test, arrays, manifest) for name, value in predictions.items()}
    effects = intervention_effects(predictions, target, test, pairs)
    np.savez_compressed(args.out/'test_predictions.npz', test_indices=test, target=target, **predictions)
    result = {'status': 'passed', 'scope': 'existing_development_test_after_validation_only_prior_selection',
              'selection_sha256': selection_sha, 'test_windows': len(test), 'test_episodes': len(np.unique(arrays['episode'][test])),
              'test_evaluation_started_at': test_started_at,
              'metrics': metrics, 'intervention_effects': effects, 'baseline_reconstruction': baseline_checks,
              'prefix_causality_checks': prefix_checks, 'models': receipts, 'dataset_sha256': sha(args.dataset),
              'protocol_sha256': sha(args.config), 'test_predictions_sha256': sha(args.out/'test_predictions.npz'),
              'elapsed_s': time.monotonic()-began, 'CPU_only': True, 'torch': str(torch.__version__), 'CPU_threads': torch.get_num_threads()}
    write(args.out/'evaluation.json', result)
    write(args.out/'summary.json', {'status': 'passed', 'selection_sha256': selection_sha,
                                   'family_trace_macro': {name: m['family_trace_macro'] for name, m in metrics.items()},
                                   'prefix_causality_checks': prefix_checks, 'elapsed_s': result['elapsed_s']})
    signal.alarm(0)
    print(json.dumps(read(args.out/'summary.json')))


if __name__ == '__main__':
    main()
