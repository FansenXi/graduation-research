"""Compare aligned prior runs with the common controls and held-out real statistics."""
from bisect import bisect_right
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
import sys

import numpy as np

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
ALIGNED = BATCH.parent/'B051_n07_causal_prior_20261103'
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.observation import fit_position_speed_mps


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def bin_index(value, edges):
    return max(0, min(len(edges)-2, bisect_right(edges, value)-1))


def realized_speed_statistics(trace, row, source):
    """Evaluate completed causal windows before the pedestrian goal or timeout."""
    goal_events = row['goal_events']['ped_01']
    end = next((item['frame'] for item in goal_events if item['kind'] == 'final'), row['frames']-1)
    positions = {}
    fit_scored = 0
    multiple_bins = 0
    max_span = 0.
    with trace.open(encoding='utf-8') as stream:
        for line in stream:
            row_data = json.loads(line)
            record = row_data['world_frame']
            frame = record['frame']
            if frame > end:
                break
            if frame % 2 == 0:
                positions[frame] = record['actors']['ped_01']['position_sl_m']
            evidence = row_data['decisions'].get('ped_01', {}).get('policy_evidence', {})
            targets = evidence.get('candidate_fit_speed_mps')
            if targets:
                fit_scored += 1
                multiple_bins += int(len(set(evidence['candidate_speed_bins'].values())) > 1)
                max_span = max(max_span, max(targets.values())-min(targets.values()))
    fits = [fit_position_speed_mps({i: positions[i] for i in range(end_frame-20, end_frame+1, 2)},
                                  end_frame, 50_000_000)
            for end_frame in range(20, end+1, 10)]
    table, speeds, ages = source
    previous = None
    age = 0.
    supported = []
    for now, following in zip(fits, fits[1:]):
        low = now < .2
        age = age+.5 if previous == low else .5
        previous = low
        counts = table[bin_index(now, speeds), bin_index(age, ages)]
        if counts.sum() >= 20:
            probability = (counts+.02)/(counts.sum()+len(counts)*.02)
            supported.append(-math.log(float(probability[bin_index(following, speeds)])))
    return {'transitions': max(0, len(fits)-1), 'supported_transitions': len(supported),
            'negative_log_probability_sum': sum(supported), 'prior_fit_scored_decisions': fit_scored,
            'prior_fit_decisions_with_distinct_bins': multiple_bins, 'max_fitted_candidate_span_mps': max_span}


def main():
    stats_file = ROOT/read(BATCH/'configs/models.json')['empirical']['project_source']
    stats = read(stats_file)
    source = (np.asarray(stats['joint_histograms']['development/pedestrian']).sum(axis=-1),
              stats['config']['speed_edges_mps'], stats['config']['age_edges_s'])
    cases = []
    for phase in ('primary', 'holdout'):
        old = read(BATCH/'results'/f'{phase}_audit.json')[phase]['cases']
        aligned = read(ALIGNED/'results'/f'{phase}_audit.json')[phase]['cases']
        replacements = {item['name']: item for item in aligned}
        if replacements.keys() != {item['name'] for item in old if item['policy'] in ('empirical', 'neural')}:
            raise ValueError(f'{phase}: aligned prior matrix differs from the reference cases')
        for item in old:
            if item['name'] in replacements:
                selected, batch, run = replacements[item['name']], ALIGNED, f'n07_{phase}_fit_v1'
            else:
                selected, batch, run = item, BATCH, f'n07_{phase}_v1'
            name = selected['name']
            trace = batch/'records/raw'/run/'core'/name/name/'steps.jsonl'
            cases.append(dict(selected, suite=phase, batch=batch.name, run=run,
                              realized_speed=realized_speed_statistics(trace, selected, source)))
    grouped = defaultdict(list)
    for row in cases:
        grouped[row['policy']].append(row)
    methods = {}
    for kind, rows in grouped.items():
        observed = sum(r['realized_speed']['transitions'] for r in rows)
        supported = sum(r['realized_speed']['supported_transitions'] for r in rows)
        methods[kind] = {
            'outcomes': dict(Counter(r['outcome'] for r in rows)),
            'min_clearance_m': min(r['min_clearance_m'] for r in rows),
            'prior_nonzero_decisions': sum(r['prior_nonzero_decisions'] for r in rows),
            'prior_changes_local_argmin': sum(r['prior_changes_local_argmin'] for r in rows),
            'prior_fit_scored_decisions': sum(r['realized_speed']['prior_fit_scored_decisions'] for r in rows),
            'prior_fit_decisions_with_distinct_bins': sum(r['realized_speed']['prior_fit_decisions_with_distinct_bins'] for r in rows),
            'max_fitted_candidate_span_mps': max(r['realized_speed']['max_fitted_candidate_span_mps'] for r in rows),
            'source_development_supported_transitions': supported,
            'source_development_total_transitions': observed,
            'source_development_speed_nll': (sum(r['realized_speed']['negative_log_probability_sum'] for r in rows)
                                             /supported if supported else None),
        }
    result = {'status': 'passed', 'cases': cases, 'methods': methods,
              'scope': 'same scene, hold/yield and a held-out speed pulse; descriptive development-set motion score'}
    (BATCH/'results/final_comparison.json').write_text(json.dumps(result, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(methods))


if __name__ == '__main__':
    main()
