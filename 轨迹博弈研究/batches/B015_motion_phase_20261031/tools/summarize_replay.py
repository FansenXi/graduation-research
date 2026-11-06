"""Summarize matched horizon errors and observed motion phases from replay CSV."""
from pathlib import Path
import collections
import csv
import hashlib
import json
import statistics

BATCH = Path(__file__).resolve().parents[1]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    folder = BATCH / 'results/replay_v1'
    path, csv_path = folder / 'motion_phase_replay.json', folder / 'sample_errors.csv'
    result = json.loads(path.read_text('utf-8'))
    assert result['checks']['status'] == 'passed' and sha(csv_path) == result['sample_errors_sha256']
    with csv_path.open(encoding='utf-8') as stream:
        rows = list(csv.DictReader(stream))
    assert len(rows) == result['checks']['matched_anchors'] * 6 * 5 * 2
    metrics = ['mean_position_error_m', 'expected_distance_m', 'minimum_hypothesis_error_m', 'moving_brier']
    views = {}
    for name, keys in [('overall', ['partition', 'condition', 'role', 'mode']),
                       ('observed_phase', ['partition', 'condition', 'role', 'observed_phase', 'mode']),
                       ('future_phase', ['partition', 'condition', 'role', 'phase', 'mode']),
                       ('episode', ['partition', 'episode_id', 'role', 'mode'])]:
        groups = collections.defaultdict(list)
        for row in rows:
            if float(row['horizon_s']) == 6.:
                groups[tuple(row[k] for k in keys)].append(row)
        views[name] = [dict(zip(keys, key)) | {'samples': len(values),
            **{m: statistics.mean(float(r[m]) for r in values) for m in metrics},
            'moving_false_positives': sum(float(r['moving_label']) == 0 and float(r['moving_probability']) > .5 for r in values),
            'moving_false_negatives': sum(float(r['moving_label']) == 1 and float(r['moving_probability']) <= .5 for r in values)}
            for key, values in sorted(groups.items())]
    summary = {'checks': {'status': 'passed', 'sample_rows': len(rows),
                          'original_baseline_rows_reproduced': result['checks']['reference_baseline_sample_rows_reproduced']},
               'horizon_s': 6., 'metric_definition': 'Euclidean error of the weighted mean position at the horizon, then averaged over matched anchors.',
               'cases': result['cases'], 'views': views,
               'replay_result_sha256': sha(path), 'sample_errors_sha256': sha(csv_path),
               'analysis_script_sha256': sha(Path(__file__))}
    (folder / 'replay_summary.json').write_text(json.dumps(summary, indent=2) + '\n', 'utf-8')
    print(json.dumps(summary['checks']))


if __name__ == '__main__':
    main()
