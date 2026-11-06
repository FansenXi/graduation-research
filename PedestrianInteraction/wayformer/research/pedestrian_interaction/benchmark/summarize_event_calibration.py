"""Produce checked numerical tables and an exportable calibration figure."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np


def summarize(summary, config, candidates):
    speed_edges = np.asarray(config['histogram_edges']['speed_mps'])
    angle_edges = np.asarray(config['histogram_edges']['angle_deg'])
    result = {'speed_angle_slices': [], 'transition_windows': []}
    for lag in config['lags_s']:
        tag = format(lag, 'g') + 's'
        joint = summary['joints']['direction_by_min_speed_' + tag]
        hist = np.asarray(joint['histogram'], dtype=np.int64)
        low = candidates['low_motion_speed_upper_mps']
        high = candidates['moving_speed_lower_mps']
        for lower, upper in [(0., low), (low, high), (high, speed_edges[-1])]:
            rows = (speed_edges[:-1] >= lower) & (speed_edges[:-1] < upper)
            counts = hist[rows].sum(axis=0)
            total = int(counts.sum())
            row = {'lag_s': lag, 'min_speed_lower_mps': lower, 'min_speed_upper_mps': upper,
                   'count': total, 'angle_histogram': counts.tolist()}
            for threshold in candidates['report_angle_tail_thresholds_deg']:
                count = int(counts[angle_edges[:-1] >= threshold].sum())
                row['angle_ge_' + str(threshold)] = count
                row['angle_ge_' + str(threshold) + '_fraction'] = count / total if total else None
            result['speed_angle_slices'].append(row)
        transition = summary['joints']['speed_transition_' + tag]
        hist = np.asarray(transition['histogram'], dtype=np.int64)
        low_bins = speed_edges[:-1] < low
        high_bins = speed_edges[:-1] >= high
        result['transition_windows'].append({'lag_s': lag, 'paired_windows': transition['count'],
            'low_to_high_windows': int(hist[np.ix_(low_bins, high_bins)].sum()),
            'high_to_low_windows': int(hist[np.ix_(high_bins, low_bins)].sum())})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--summary', type=Path, required=True)
    parser.add_argument('--protocol', type=Path, required=True)
    parser.add_argument('--thresholds', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    summary = json.loads(args.summary.read_text())
    config = json.loads(args.protocol.read_text())['config']
    candidates = json.loads(args.thresholds.read_text())
    if summary['status'] != 'COMPLETE' or not summary['accounting_matches'] or summary['held_out_caches_opened']:
        raise ValueError('A complete held-out-safe calibration is required')
    tables = summarize(summary, config, candidates)
    tables['summary_sha256'] = hashlib.sha256(args.summary.read_bytes()).hexdigest()
    tables['protocol_sha256'] = hashlib.sha256(args.protocol.read_bytes()).hexdigest()
    tables['thresholds_sha256'] = hashlib.sha256(args.thresholds.read_bytes()).hexdigest()
    (args.output / 'plot_data.json').write_text(json.dumps(tables, indent=2) + '\n')
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    plt.rcParams.update({'font.size': 11, 'axes.spines.top': False, 'axes.spines.right': False})
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.5), constrained_layout=True)
    metric = summary['metrics']['past_speed_1s']
    edges = np.asarray(config['histogram_edges']['speed_mps'])
    density = np.asarray(metric['histogram']) / metric['count'] / np.diff(edges)
    axes[0].stairs(density, edges, color='#2166ac', linewidth=2)
    low = candidates['low_motion_speed_upper_mps']
    high = candidates['moving_speed_lower_mps']
    axes[0].axvspan(low, high, color='#ededed')
    for cutoff in (low, high):
        axes[0].axvline(cutoff, color='#555555', linestyle='--', linewidth=1)
    axes[0].set(xlim=(0, 3), xlabel='Position-derived speed (m/s)', ylabel='Density per m/s',
                title=f'Past 1 s speed: N={metric["count"]:,}')
    angle_edges = np.asarray(config['histogram_edges']['angle_deg'])
    for lower, label, color in [(0., f'Min speed <{low:g} m/s', '#b35806'), (high, f'Min speed >={high:g} m/s', '#2166ac')]:
        row = next(r for r in tables['speed_angle_slices'] if r['lag_s'] == 1 and r['min_speed_lower_mps'] == lower)
        hist = np.asarray(row['angle_histogram'])
        tail = np.cumsum(hist[::-1])[::-1] / row['count']
        axes[1].plot(angle_edges[:-1], tail, marker='o', markersize=3, color=color,
                     label=label + f' (N={row["count"]:,})')
    axes[1].axvline(candidates['turn_angle_lower_deg'], color='#555555', linestyle='--', linewidth=1)
    axes[1].set(yscale='log', xlim=(0, 180), ylim=(1e-4, 1.05),
                xlabel='Direction-change threshold (degrees)', ylabel='Fraction at or above threshold',
                title='Past/future 1 s direction change')
    axes[1].legend(fontsize=9, loc='lower left')
    axes[1].grid(axis='y', alpha=.2)
    fig.savefig(args.output / 'event_calibration.png', dpi=180)
    fig.savefig(args.output / 'event_calibration.pdf')
    plt.close(fig)
    print(json.dumps({'status': 'COMPLETE', 'output': str(args.output)}))


if __name__ == '__main__':
    main()
