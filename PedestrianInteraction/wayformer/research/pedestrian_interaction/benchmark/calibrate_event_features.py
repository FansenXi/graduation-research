"""Calibrate event-feature distributions over every nonreserved source cache."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import datetime
import hashlib
import json
from pathlib import Path
import sys
import time
import traceback
import numpy as np

from event_features import metric_edges, source_role, summarize_values, track_features

WORKER = {}


def digest(path):
    hasher = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            hasher.update(block)
    return hasher.hexdigest()


def save(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + '.partial')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=serializable) + '\n')
    temporary.replace(path)


def serializable(value):
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.generic):
        return value.item()
    raise TypeError(type(value).__name__)


def initialize(config, recipe, quality_tools):
    sys.path.insert(0, quality_tools)
    from build_quality_manifests import state_flags
    WORKER.update(config=config, recipe=recipe, state_flags=state_flags)


def process_clip(entry):
    try:
        return process_clip_impl(entry)
    except Exception:
        return {'clip': entry['clip'], 'status': 'FAILED', 'error': traceback.format_exc()}


def process_clip_impl(entry):
    if entry['source_role'] != 'calibration' or entry['status'] != 'MATCHED':
        return {'clip': entry['clip'], 'status': 'NOT_OPENED_' + entry['source_role'],
                'group': entry['group'], 'source_role': entry['source_role'],
                'snapshot_status': entry['status'], 'metadata_emitted': entry.get('counts', {}).get('emitted_anchors', 0)}
    cache = Path(entry['cache_path'])
    if digest(cache) != entry['cache_sha256']:
        raise ValueError('Cache hash differs: ' + str(cache))
    with np.load(cache, allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
        if str(z['receipt_sha256']) != entry['receipt_sha256']:
            raise ValueError('Cache receipt identity differs')
    if state.shape != (len(times), 9) or len(ids) != len(times):
        raise ValueError('Unexpected cached state schema')
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.array([], dtype=int)
    if len(np.unique(ids[starts])) != len(starts):
        raise ValueError('A track occurs in multiple cache blocks')
    metrics, joints, counts = defaultdict(list), defaultdict(list), Counter()
    joint_schema = {}
    for first, last in zip(starts, np.r_[starts[1:], len(ids)]):
        t, s = times[first:last], state[first:last]
        points, edges = WORKER['state_flags'](t, s, WORKER['recipe'])
        features, pairs, row_counts = track_features(t, s, points, edges, WORKER['config'])
        counts.update(row_counts)
        for name, values in features.items():
            metrics[name].append(values)
        for name, (x, y, xbin, ybin) in pairs.items():
            joints[name].append((x, y))
            joint_schema[name] = [xbin, ybin]
    expected = entry['counts'].get('emitted_anchors', 0)
    if counts['emitted'] != expected:
        raise ValueError('Emitted-anchor accounting differs')
    summaries = {name: summarize_values(np.concatenate(parts), metric_edges(name, WORKER['config']))
                 for name, parts in metrics.items()}
    joint_histograms = {}
    for name, parts in joints.items():
        xb, yb = joint_schema[name]
        x = np.concatenate([p[0] for p in parts])
        y = np.concatenate([p[1] for p in parts])
        hist = np.histogram2d(x, y, bins=[WORKER['config']['histogram_edges'][xb],
                                         WORKER['config']['histogram_edges'][yb]])[0].astype(np.int64)
        joint_histograms[name] = {'count': len(x), 'histogram': hist,
                                  'out_of_range': int(len(x) - hist.sum()), 'axes': [xb, yb]}
    return {'clip': entry['clip'], 'group': entry['group'], 'source_role': entry['source_role'],
            'status': 'COMPLETE', 'counts': dict(counts), 'metrics': summaries,
            'joints': joint_histograms, 'cache_sha256': entry['cache_sha256']}


def merge_metrics(destination, incoming):
    for name, value in incoming.items():
        if name not in destination:
            destination[name] = {k: v.copy() if isinstance(v, np.ndarray) else v for k, v in value.items()}
            continue
        target = destination[name]
        for key in ('count', 'sum', 'squared_sum', 'underflow', 'overflow', 'out_of_range'):
            if key in value:
                target[key] += value[key]
        target['histogram'] += value['histogram']
        if 'minimum' in value and value['minimum'] is not None:
            target['minimum'] = value['minimum'] if target['minimum'] is None else min(target['minimum'], value['minimum'])
            target['maximum'] = value['maximum'] if target['maximum'] is None else max(target['maximum'], value['maximum'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('profile-index', 'quality-index', 'config', 'quality-recipe', 'split-policy', 'reservation', 'quality-tools', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    config, recipe = json.loads(args.config.read_text()), json.loads(args.quality_recipe.read_text())
    policy, reservation = json.loads(args.split_policy.read_text()), json.loads(args.reservation.read_text())
    if reservation['policy_sha256'] != digest(args.split_policy):
        raise ValueError('Reservation policy differs from pre-registered policy')
    if reservation['profile_index_sha256'] != digest(args.profile_index) or reservation['quality_index_sha256'] != digest(args.quality_index):
        raise ValueError('Reservation belongs to another frozen snapshot')
    roles = reservation['groups']
    quality = {}
    with args.quality_index.open() as stream:
        for line in stream:
            row = json.loads(line)
            if row['status'] == 'MATCHED':
                quality[row['clip']] = {'group': row['group'], 'split': row['split']}
    entries = []
    with args.profile_index.open() as stream:
        for line in stream:
            raw = json.loads(line)
            row = {k: raw[k] for k in ('clip', 'status', 'counts', 'cache_path', 'cache_sha256', 'receipt_sha256') if k in raw}
            if row['status'] == 'MATCHED':
                q = quality[row['clip']]
                role = source_role(q['group'], q['split'], policy)
                if role != roles[q['group']]['role']:
                    raise ValueError('Group role differs from reservation')
                row.update(group=q['group'], source_role=role)
            else:
                row.update(group='', source_role='generation_failure')
            entries.append(row)
    protocol = {'started_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'config': config,
                'quality_recipe': recipe, 'source_policy': policy, 'reservation_sha256': digest(args.reservation),
                'profile_index_sha256': digest(args.profile_index), 'quality_index_sha256': digest(args.quality_index),
                'scope': 'All frozen profile entries accounted; only nonreserved original-training caches opened'}
    save(args.output / 'protocol.json', protocol)
    started = time.time()
    statuses, counts, all_metrics, all_joints = Counter(), Counter(), {}, {}
    by_group = {}
    def status(completed, state):
        save(args.output / 'status.json', {'status': state, 'completed_clips': completed,
             'snapshot_entries': len(entries), 'statuses': dict(statuses), 'counts': dict(counts),
             'elapsed_s': time.time() - started, 'training_enabled': False, 'physical_gpus': []})
    status(0, 'RUNNING')
    with (args.output / 'clips.jsonl').open('x') as log, ProcessPoolExecutor(
            max_workers=config['workers'], initializer=initialize,
            initargs=(config, recipe, str(args.quality_tools))) as pool:
        for i, row in enumerate(pool.map(process_clip, entries, chunksize=1), 1):
            statuses[row['status']] += 1
            if row['status'] == 'COMPLETE':
                counts.update(row['counts'])
                merge_metrics(all_metrics, row['metrics'])
                merge_metrics(all_joints, row['joints'])
                group = by_group.setdefault(row['group'], {'counts': Counter(), 'metrics': {}, 'joints': {}})
                group['counts'].update(row['counts'])
                merge_metrics(group['metrics'], row['metrics'])
                merge_metrics(group['joints'], row['joints'])
            log.write(json.dumps({k: v for k, v in row.items() if k not in ('metrics', 'joints')}) + '\n')
            log.flush()
            if i % 25 == 0 or i == len(entries):
                status(i, 'RUNNING')
    expected = sum(e.get('counts', {}).get('emitted_anchors', 0) for e in entries
                   if e['source_role'] == 'calibration' and e['status'] == 'MATCHED')
    accounting = counts['emitted'] == expected and sum(statuses.values()) == len(entries)
    summary = {'status': 'COMPLETE' if accounting and not statuses['FAILED'] else 'FAILED',
               'snapshot_entries': len(entries), 'statuses': dict(statuses), 'counts': dict(counts),
               'expected_calibration_emitted': expected, 'accounting_matches': accounting,
               'metrics': all_metrics, 'joints': all_joints, 'elapsed_s': time.time() - started,
               'held_out_caches_opened': 0, 'training_enabled': False}
    save(args.output / 'summary.json', summary)
    save(args.output / 'source_groups.json', by_group)
    status(len(entries), summary['status'])
    if summary['status'] != 'COMPLETE':
        raise RuntimeError('Full calibration failed; inspect clip failures and accounting')
    print(json.dumps({'status': summary['status'], 'emitted': counts['emitted'], 'elapsed_s': summary['elapsed_s']}))


if __name__ == '__main__':
    main()
