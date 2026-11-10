"""Recompute validation choices, all development predictions and grouped metrics locally."""
import argparse
from collections import defaultdict
import datetime
import hashlib
import json
from pathlib import Path
import statistics
import sys
import numpy as np

BATCH = Path(__file__).resolve().parents[1]
NAMES = ['ADE6_m', 'FDE0_2_m', 'FDE1_m', 'FDE3_m', 'FDE6_m']


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(path):
    with np.load(path, allow_pickle=False) as file:
        return {k: file[k] for k in file.files}


def near(a, b):
    if isinstance(b, dict):
        assert set(a) == set(b)
        for k in b: near(a[k], b[k])
    elif isinstance(b, list):
        assert len(a) == len(b)
        for x, y in zip(a, b): near(x, y)
    elif isinstance(b, (float, int)) and not isinstance(b, bool):
        assert abs(a-b) < 1e-6, (a, b)
    else:
        assert a == b, (a, b)


def metrics(prediction, target, ids, data, episodes):
    error = np.sqrt(np.sum((prediction.astype(np.float64)-target)**2, axis=2))
    ep = data['episode'][ids]; clusters = defaultdict(list)
    for identifier in sorted(set(ep.tolist())):
        e = error[ep == identifier]
        values = dict(zip(NAMES, [float(e.mean()), *[float(e[:, k].mean()) for k in [0, 4, 14, 29]]]))
        item = episodes[identifier]; clusters[item['family'], item['motion_signature']].append(values)
    result = {k: statistics.mean(statistics.mean(x[k] for x in group) for group in clusters.values()) for k in NAMES}
    return {'windows': len(ids), 'episodes': len(set(ep.tolist())), 'trace_clusters': len(clusters), **result}


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); run = args.run.resolve()
    manifest = read(BATCH/'records/receipts'/run.name/'raw_manifest.json')
    for item in manifest:
        path = run/item['path']; assert path.resolve().is_relative_to(run)
        assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256']
    assert read(run/'status.json')['stage'] == 'passed'
    frozen = read(run/'source_sha256.json')
    for name, digest in frozen.items(): assert sha(run/'source'/name) == digest
    for name, proof in read(BATCH/'records/copied_sources.json').items(): assert frozen[name] == proof['sha256']
    cfg = read(run/'config.json'); p = cfg['baseline_protocol']; selection = read(run/'selection.json'); result = read(run/'evaluation.json')
    assert cfg['CPU_only'] and result['CPU_only'] and result['CPU_threads'] == 4 and result['elapsed_s'] <= p['maximum_wall_s']
    execution = read(run/'execution.json'); assert execution['returncode'] == 0 and 'CUDA_VISIBLE_DEVICES=' in execution['command']
    assert result['selection_sha256'] == sha(run/'selection.json') and result['protocol_sha256'] == sha(run/'source/configs/cpu_v1.json')
    assert datetime.datetime.fromisoformat(selection['selected_at']) <= datetime.datetime.fromisoformat(result['test_evaluation_started_at'])
    assert selection['test_labels_used_for_selection'] == 0 and selection['prefix_causality_checks'] == 192
    for name, digest in read(run/'input_sha256.json').items(): assert sha(run/name) == digest
    assert sha(run/'data/data.npz') == p['dataset_sha256']
    for mode, expected in p['checkpoints'].items(): assert sha(run/'models'/(mode+'.pt')) == expected
    data = load(run/'data/data.npz'); metadata = read(run/'data/dataset_manifest.json')
    episodes = {x['episode_index']: x for x in metadata['episodes']}
    validation, test = [np.flatnonzero(data['split'] == code) for code in [1, 2]]
    assert [len(np.flatnonzero(data['split'] == c)) for c in range(3)] == [1776, 581, 536]
    val = load(run/'validation_predictions.npz'); out = load(run/'test_predictions.npz')
    assert sha(run/'validation_predictions.npz') == selection['validation_predictions_sha256']
    assert sha(run/'test_predictions.npz') == result['test_predictions_sha256']
    assert np.array_equal(val['validation_indices'], validation) and np.array_equal(out['test_indices'], test)
    assert np.array_equal(out['target'], data['other_future'][test]) and len(np.unique(data['episode'][test])) == 27
    sys.path.insert(0, str(run/'source'))
    from projection_base import project
    from motion_prior import transform, cv_forecast
    checked_val = 0
    references, projected_ref = load(run/'references/test_predictions.npz'), load(run/'references/projected_predictions.npz')
    assert np.max(np.abs(out['cv']-cv_forecast(data['history'][test]))) < 1e-5
    assert np.max(np.abs(out['cv']-references['cv'])) < 1e-5
    for mode in p['checkpoints']:
        baseline = project(data['history'][validation], val[mode], p['projection'])
        for code, family in enumerate(p['families']):
            mask = np.argmax(data['history'][validation, :3], axis=1) == code
            rows = selection['validation_grid'][mode][family]
            for row in rows:
                predicted = transform(data['history'][validation[mask]], baseline[mask], row['method'], row['tau_s'], p['projection'])
                actual = metrics(predicted, data['other_future'][validation[mask]], validation[mask], data, episodes)
                near(row['metrics'], actual); checked_val += 1
            for method in p['methods']:
                eligible = [x for x in rows if x['metrics']['ADE6_m'] <= 1.05*rows[0]['metrics']['ADE6_m']+1e-9 and x['method'] in ['baseline', method]]
                best = min(eligible, key=lambda x: (x['short_score_m'], x['metrics']['ADE6_m'], x['order']))
                near(selection['selection'][mode][family][method], best)
        assert np.max(np.abs(out[mode+'_raw']-references[mode])) < 1e-5
        assert np.max(np.abs(out[mode]-projected_ref[mode])) < 1e-5
        assert np.max(np.abs(out[mode]-project(data['history'][test], out[mode+'_raw'], p['projection']))) < 1e-5
        for method in p['methods']:
            for code, family in enumerate(p['families']):
                mask = np.argmax(data['history'][test, :3], axis=1) == code
                chosen = selection['selection'][mode][family][method]
                actual = transform(data['history'][test[mask]], out[mode][mask], chosen['method'], chosen['tau_s'], p['projection'])
                assert np.max(np.abs(actual-out[mode+'_'+method][mask])) < 1e-5
    for method, prediction in out.items():
        if method in ['target', 'test_indices']: continue
        actual = {'by_family': {}, 'by_phase': {}}
        for code, family in enumerate(p['families']):
            mask = np.argmax(data['history'][test, :3], axis=1) == code
            actual['by_family'][family] = metrics(prediction[mask], out['target'][mask], test[mask], data, episodes)
        for code, phase in enumerate(metadata['phase_names']):
            mask = data['phase'][test] == code
            actual['by_phase'][phase] = metrics(prediction[mask], out['target'][mask], test[mask], data, episodes) if mask.any() else {'windows': 0}
        actual['family_trace_macro'] = {k: statistics.mean(x[k] for x in actual['by_family'].values()) for k in NAMES}
        near(result['metrics'][method], actual)
    pairs = read(run/'data/intervention_pairs.json')['pairs']; locate = {int(v): i for i, v in enumerate(test)}; effects = 0
    for pair, reported in zip(pairs, result['intervention_effects']):
        a, b = [locate[i] for i in pair['dataset_anchor_indices']]
        axis = 0 if pair['family'] == 'vehicle_merge' else 1; sign = 1. if axis == 0 else -1.
        for method in result['metrics']:
            change = out[method][b]-out[method][a]; target_change = out['target'][b]-out['target'][a]
            for k, row in zip([4, 14, 29], reported['methods'][method]['horizons']):
                near(row['actual_progress_effect_m'], sign*float(target_change[k, axis]))
                near(row['predicted_progress_effect_m'], sign*float(change[k, axis])); effects += 1
            if method.startswith('unconditioned') or method == 'cv': assert np.max(np.abs(change)) <= 1e-5
    assert len(pairs) == len(result['intervention_effects']) == 3
    proof = {'status': 'passed', 'run_id': run.name, 'scope': 'whole_CPU_run_validation_selection_and_development_replay',
             'raw_files': len(manifest), 'source_files': len(frozen), 'validation_grid_rows': checked_val,
             'test_windows': len(test), 'test_episodes': 27, 'test_methods': len(result['metrics']),
             'frozen_raw_and_projected_reference_points_compared': len(test)*30*4,
             'selected_prior_trajectory_points_recomputed': len(test)*30*4,
             'CV_trajectory_points_recomputed': len(test)*30,
             'trajectory_points_with_recomputed_grouped_errors': len(test)*30*len(result['metrics']),
             'intervention_horizon_effects_checked': effects, 'prefix_checks_recorded': 192,
             'selection_sha256': sha(run/'selection.json'), 'evaluation_sha256': sha(run/'evaluation.json'),
             'analysis_source_sha256': sha(Path(__file__)), 'local_numpy': np.__version__}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'motion_prior_audit.json').write_text(json.dumps(proof, indent=2)+'\n', encoding='utf8')
    print(json.dumps(proof))


if __name__ == '__main__':
    main()
