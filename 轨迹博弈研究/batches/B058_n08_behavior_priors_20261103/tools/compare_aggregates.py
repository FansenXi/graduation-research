"""Evaluate anonymous B040/B041 tables on the frozen development split."""
import argparse
import csv
import hashlib
import json
from pathlib import Path

import numpy as np

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
B040 = ROOT / 'batches' / 'B040_real_pedestrian_features_20261102'
B041 = ROOT / 'batches' / 'B041_feature_calibrated_npc_20261102'
AGGREGATE = B041 / 'results/source_aggregate_v3/aggregate_features.json'
SPLIT = B041 / 'results/prior_fit_v2/evaluation.json'
EVENTS = B040 / 'results/features_v1/event_quantiles.csv'
PHYSICAL = B041 / 'results/physical_features_v2/physical_features.json'
KINDS = ('pedestrian', 'bicycle', 'motorcycle')
SUPPORT = 20
ALPHA_PER_TURN = .02


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def provenance(path):
    content = path.read_bytes()
    return {'path': path.relative_to(ROOT).as_posix(), 'bytes': len(content),
            'sha256': hashlib.sha256(content).hexdigest()}


def normalize(counts):
    return counts / counts.sum(axis=-1, keepdims=True)


def evaluate_speed(fit, dev, centers, alpha):
    shape = dev.shape
    total = dev.sum()
    support = np.zeros(shape[:2], dtype=int)
    unconditional = fit.sum(axis=(0, 1))
    rows = fit.sum(axis=1)
    by_speed = np.empty(shape)
    conditional = np.empty(shape)
    for v, a in np.ndindex(shape[:2]):
        p = rows[v] if rows[v].sum() >= SUPPORT else unconditional
        by_speed[v, a] = normalize(p + alpha)
        count = fit[v, a]
        if count.sum() >= SUPPORT:
            conditional[v, a] = normalize(count + alpha)
            support[v, a] = 2
        else:
            conditional[v, a] = by_speed[v, a]
            support[v, a] = 1 if rows[v].sum() >= SUPPORT else 0

    def measures(top_bin, probabilities=None):
        chosen = np.broadcast_to(top_bin, shape[:2])
        correct = np.take_along_axis(dev, chosen[..., None], axis=2).sum()
        error = np.abs(centers[chosen][..., None] - centers)
        return {'top_bin_accuracy': float(correct / total),
                'bin_center_mae_mps': float((dev * error).sum() / total),
                'nll': float(-(dev * np.log(probabilities)).sum() / total) if probabilities is not None else None}

    pooled = normalize(unconditional + alpha)
    counts_by_context = dev.sum(axis=2)
    metrics = {
        'persistence_no_fitted_prior': measures(np.arange(shape[0])[:, None]),
        'class_marginal': measures(np.argmax(pooled), pooled),
        'speed_conditional': measures(np.argmax(by_speed, axis=2), by_speed),
        'speed_age_conditional': measures(np.argmax(conditional, axis=2), conditional),
    }
    supported = {name: int(counts_by_context[support == i].sum())
                 for i, name in enumerate(('global', 'speed', 'speed_age'))}
    return metrics, supported


def direction_and_wait(table, config):
    speed = table.sum(axis=3)
    edges = np.asarray(config['speed_edges_mps'])
    move = edges[:-1] >= .5
    low = edges[:-1] < .2
    turn_edges = np.asarray(config['turn_edges_deg'])
    turn = table[move, :, :, :][:, :, move, :].sum(axis=(0, 1, 2))
    sharp = (turn_edges[:-1] >= 45) | (turn_edges[1:] <= -45)
    near_zero = (turn_edges[:-1] >= -5) & (turn_edges[1:] <= 5)
    starts = speed[low].sum(axis=(0, 1))
    next_speed = speed.sum(axis=(0, 1))
    moving_speed = next_speed * move
    cumulative = np.cumsum(moving_speed)
    quantiles = {
        f'q{int(q*100)}': edges[i:i+2].tolist()
        for q in (.1, .5, .9)
        for i in [int(np.searchsorted(cumulative, q*cumulative[-1], side='left'))]
    }
    ages = config['age_edges_s']
    wait = []
    for i in range(len(ages)-1):
        row = speed[low, i, :].sum(axis=0)
        n = int(row.sum())
        wait.append({
            'low_age_bin_s': [ages[i], ages[i+1]], 'transitions': n,
            'remain_below_0p2': float(row[low].sum()/n) if n else None,
            'reach_at_least_0p5': float(row[move].sum()/n) if n else None,
        })
    return {
        'moving_turn_transitions': int(turn.sum()),
        'direction_unknown_transitions': int(table.sum()-turn.sum()),
        'moving_turn_within_5_deg': float(turn[near_zero].sum()/turn.sum()),
        'moving_turn_at_least_45_deg': float(turn[sharp].sum()/turn.sum()),
        'moving_turn_bin_counts': turn.tolist(),
        'next_speed_low_fraction': float(next_speed[low].sum()/next_speed.sum()),
        'moving_next_speed_quantile_bins_mps': quantiles,
        'low_to_moving_transition_fraction': float(starts[move].sum()/starts.sum()),
        'low_speed_age_transitions': wait,
    }


def event_quantiles():
    fields = {'past/robust_speed_mps', 'future/robust_speed_mps'}
    with EVENTS.open(encoding='utf-8-sig', newline='') as stream:
        return [{'event': r['kind'], 'metric': r['metric'], 'n': int(r['n']),
                 'q10': float(r['q10']), 'q50': float(r['q50']), 'q90': float(r['q90'])}
                for r in csv.DictReader(stream)
                if r['stratum'] == 'multi_frame_supported' and r['metric'] in fields]


def crossing_fixture(fit, centers, edges):
    """Compute crossing occupancy with the same selected PROCEED action."""
    measured_speed = 2.5
    enter_distance, exit_distance = 1.5, 3.5
    state_bin = int(np.searchsorted(edges, measured_speed, side='right') - 1)
    moving = (centers >= .5) & (centers <= 3.5)
    counts = fit[state_bin].sum(axis=(0, 2))[moving]
    speeds = centers[moving]
    probabilities = normalize(counts)

    def intersects(speed, car_window):
        entry, exit_ = enter_distance / speed, exit_distance / speed
        return min(exit_, car_window[1]) > max(entry, car_window[0])

    cases = {}
    for name, car in [('early', (.45, .65)), ('late', (1.45, 1.65))]:
        baseline = float(intersects(measured_speed, car))
        predicted = sum(float(p) for speed, p in zip(speeds, probabilities) if intersects(speed, car))
        cases[name] = {'car_conflict_occupancy_s': car, 'persistence_overlap': baseline,
                       'conditional_speed_overlap_probability': predicted}
    assert cases['early']['conditional_speed_overlap_probability'] < cases['early']['persistence_overlap']
    assert cases['late']['conditional_speed_overlap_probability'] > cases['late']['persistence_overlap']
    return {
        'scope': 'synthetic constant-speed interval overlap, not CARLA collision probability',
        'chosen_action': 'PROCEED', 'measured_bicycle_speed_mps': measured_speed,
        'distance_to_entry_m': enter_distance, 'distance_to_exit_m': exit_distance,
        'bike_speed_bin_centers_mps': speeds.tolist(), 'fit_counts': counts.tolist(),
        'masked_conditional_speed_probabilities': probabilities.tolist(),
        'cases': cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    data, split, physical = map(load, (AGGREGATE, SPLIT, PHYSICAL))
    assert data['source_states_exported'] is False and split['source_states_exported'] is False
    groups = split['source_group_split']
    assert groups['overlap'] == 0 and groups['fit'] + groups['development'] == data['scope_groups']
    cfg = data['config']
    assert cfg['fit_velocity_window_s'] == 1 and cfg['transition_interval_s'] == .5
    edges = np.asarray(cfg['speed_edges_mps'])
    centers = (edges[:-1]+edges[1:])*.5
    result = {'status': 'passed',
              'source_files': [provenance(p) for p in (AGGREGATE, SPLIT, EVENTS, PHYSICAL)],
              'source_group_split': groups, 'source_clips': data['scope_clips'],
              'config': cfg, 'support_threshold': SUPPORT, 'alpha_per_turn_bin': ALPHA_PER_TURN,
              'event_quantiles': event_quantiles(), 'classes': {}}
    for kind in KINDS:
        fit, dev = (np.asarray(data['joint_histograms'][f'{role}/{kind}'], dtype=np.int64)
                    for role in ('fit', 'development'))
        for role, table in (('fit', fit), ('development', dev)):
            assert table.shape == tuple(data['hist_shape']) and (table >= 0).all()
            assert table.sum() == data['counts'][f'transitions/{role}/{kind}']
        metrics, support = evaluate_speed(fit.sum(axis=3), dev.sum(axis=3), centers,
                                          ALPHA_PER_TURN * fit.shape[-1])
        result['classes'][kind] = {
            'fit_transitions': int(fit.sum()), 'development_transitions': int(dev.sum()),
            'fit_active_tracks': data['counts'][f'active_tracks/fit/{kind}'],
            'development_active_tracks': data['counts'][f'active_tracks/development/{kind}'],
            'speed_metrics': metrics, 'development_support_by_backoff': support,
            'fit_direction_and_wait': direction_and_wait(fit, cfg),
            'development_direction_and_wait': direction_and_wait(dev, cfg),
        }
        if kind == 'bicycle':
            result['synthetic_crossing_occupancy'] = crossing_fixture(fit, centers, edges)
    result['historical_physical_diagnostics'] = physical['metrics']
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps({kind: data['speed_metrics'] for kind, data in result['classes'].items()},
                     ensure_ascii=False))


if __name__ == '__main__':
    main()
