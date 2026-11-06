"""Create reproducible trajectory review panels from a complete candidate ledger."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import numpy as np
from calibrate_event_features import digest, save


def rank(event, seed):
    return hashlib.sha256((seed + ':' + event['event_id']).encode()).hexdigest()


def select_cases(events, reviews, config):
    selected, used = [], set()
    for kind in config['event_types']:
        supported = [e for e in events if e['event_type'] == kind]
        groups = [('hash_selected', supported, config['hash_cases_per_class']),
                  ('flagged', [e for e in supported if e['review_flags']], config['flagged_cases_per_class']),
                  ('unresolved', [e for e in reviews if e['event_type'] == kind and e['reference_status'] == 'UNRESOLVED'], config['unresolved_cases_per_class'])]
        for selection_kind, population, limit in groups:
            if limit <= 0:
                continue
            n = 0
            for event in sorted(population, key=lambda e: rank(e, config['seed'])):
                if event['event_id'] in used:
                    continue
                selected.append(dict(event, selection_kind=selection_kind, inspection_status='PENDING'))
                used.add(event['event_id']);n += 1
                if n >= limit:
                    break
    return selected


def case_arrays(event, context_s):
    path = Path(event['cache_path'])
    if digest(path) != event['cache_sha256']:
        raise ValueError('Review cache differs from candidate source')
    with np.load(path, allow_pickle=False) as z:
        selected = z['track_id'] == event['track_id']
        t, s = z['timestamp_us'][selected], z['state'][selected]
    if not len(t):
        raise ValueError('Candidate target absent from cache')
    lower = min(event['event_time_us'] - round(context_s * 1e6), event['event_time_lower_us'] - 500000)
    upper = max(event['event_time_us'] + round(context_s * 1e6), event['event_time_upper_us'] + 500000)
    selected = (t >= lower) & (t <= upper)
    t, xy = t[selected], s[selected, :2]
    center = xy[np.argmin(np.abs(t - event['event_time_us']))]
    return t, xy - center, center


def draw(event, axes, config):
    t, xy, center = case_arrays(event, config['context_s'])
    seconds = (t - event['event_time_us']) / 1e6
    broken = xy.copy()
    breaks = np.r_[False, np.diff(t) > round(config['max_source_gap_s'] * 1e6)]
    broken[breaks] = np.nan
    a, b = axes
    a.plot(broken[:, 0], broken[:, 1], color='#808080', lw=.8, zorder=1)
    a.scatter(xy[:, 0], xy[:, 1], c=seconds, cmap='viridis', s=10, zorder=2)
    a.scatter([0], [0], marker='*', s=75, c='#b2182b', zorder=3)
    a.scatter([xy[0, 0]], [xy[0, 1]], marker='o', s=28, facecolor='none', edgecolor='#333333')
    a.scatter([xy[-1, 0]], [xy[-1, 1]], marker='^', s=28, facecolor='none', edgecolor='#333333')
    a.set_aspect('equal', adjustable='datalim')
    a.set(xlabel='Relative world x (m)', ylabel='Relative world y (m)')
    for i, color, label in [(0, '#2166ac', 'x'), (1, '#d95f02', 'y')]:
        b.plot(seconds, xy[:, i], '.-', color=color, ms=2.5, lw=.8, label=label)
    if 'velocity' in event:
        support = (t >= event['fit_window_lower_us']) & (t <= event['fit_window_upper_us'])
        x = np.maximum(seconds, 0.) if event['event_type'] == 'start' else np.minimum(seconds, 0.)
        fitted = np.asarray(event['center']) - center + x[:, None] * np.asarray(event['velocity'])
        for i, color in [(0, '#2166ac'), (1, '#d95f02')]:
            b.plot(seconds[support], fitted[support, i], '--', color=color, lw=1.5)
    b.axvspan((event['event_time_lower_us'] - event['event_time_us']) / 1e6,
             (event['event_time_upper_us'] - event['event_time_us']) / 1e6, color='#bdbdbd', alpha=.3)
    b.axvline(0, color='#b2182b', lw=1)
    b.set(xlabel='Time from reference (s)', ylabel='Displacement (m)')
    b.legend(fontsize=6, loc='best')
    for axis in axes:
        axis.grid(alpha=.15)
    a.set_title(event['event_type'] + ' | ' + event['event_id'][:8] + ' | ' + event['selection_kind'], fontsize=8)
    b.set_title(event['clip'] + ' #' + str(event['track_id']), fontsize=7)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidates', type=Path, required=True)
    parser.add_argument('--policy', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    summary = json.loads((args.candidates / 'summary.json').read_text())
    if summary['status'] != 'COMPLETE' or summary['held_out_caches_opened'] != 0:
        raise ValueError('A complete calibration-only candidate run is required')
    config = json.loads(args.policy.read_text())
    events = [json.loads(line) for line in (args.candidates / 'events.jsonl').open()]
    reviews = [json.loads(line) for line in (args.candidates / 'review_queue.jsonl').open()]
    if len(events) != summary['event_records'] or any(e['source_role'] != 'calibration' for e in events + reviews):
        raise ValueError('Wrong candidate count or source role')
    selected = select_cases(events, reviews, config)
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / 'cases').mkdir()
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    plt.rcParams.update({'font.size': 8, 'axes.spines.top': False, 'axes.spines.right': False})
    for event in selected:
        fig, axes = plt.subplots(1, 2, figsize=(9, 3.5), constrained_layout=True)
        draw(event, axes, config)
        fig.savefig(args.output / 'cases' / (event['event_id'] + '.png'), dpi=150)
        plt.close(fig)
        event['image'] = 'cases/' + event['event_id'] + '.png'
    per_page = config['cases_per_sheet']
    for first in range(0, len(selected), per_page):
        subset = selected[first:first + per_page]
        fig, axes = plt.subplots(per_page, 2, figsize=(11, per_page * 2.8), constrained_layout=True)
        for i in range(per_page):
            if i < len(subset):
                draw(subset[i], axes[i], config)
            else:
                for a in axes[i]:a.axis('off')
        name = f'contact_sheet_{first // per_page:03d}.png'
        fig.savefig(args.output / name, dpi=150)
        plt.close(fig)
        for event in subset:event['contact_sheet'] = name
    save(args.output / 'selection.json', {'policy': config,
         'candidate_summary_sha256': digest(args.candidates / 'summary.json'),
         'candidate_ledger_sha256': digest(args.candidates / 'events.jsonl'),
         'review_ledger_sha256': digest(args.candidates / 'review_queue.jsonl'),
         'population_counts': summary['events'], 'selected': selected,
         'selection_counts': dict(Counter(e['selection_kind'] for e in selected)),
         'purpose': 'Trajectory geometry and boundary review; no body-cue extraction',
         'inspection_status': 'PENDING'})
    print(json.dumps({'status': 'COMPLETE', 'selected': len(selected)}))


if __name__ == '__main__':
    main()
