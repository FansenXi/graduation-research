"""Mine complete motion-event candidates from immutable track caches."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import datetime
import json
from pathlib import Path
import sys
import time
import traceback
import numpy as np
from calibrate_event_features import digest, save
from event_features import source_role
from motion_events import event_id, extract_motion_events

WORKER = {}


def initialize(config, recipe, quality_tools):
    sys.path.insert(0, quality_tools)
    from build_quality_manifests import state_flags
    WORKER.update(config=config, recipe=recipe, state_flags=state_flags)


def mine_clip(entry):
    try:
        return mine_clip_impl(entry)
    except Exception:
        return {'clip': entry['clip'], 'status': 'FAILED', 'error': traceback.format_exc()}


def mine_clip_impl(entry):
    if entry['role'] not in WORKER['config']['roles'] or entry['status'] != 'MATCHED':
        return {'clip': entry['clip'], 'role': entry['role'], 'status': 'NOT_OPENED_' + entry['role']}
    path = Path(entry['cache_path'])
    if digest(path) != entry['cache_sha256']:
        raise ValueError('Source cache changed')
    with np.load(path, allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
        if str(z['receipt_sha256']) != entry['receipt_sha256']:
            raise ValueError('Wrong receipt identity')
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.empty(0, int)
    if len(np.unique(ids[starts])) != len(starts):
        raise ValueError('Noncontiguous track blocks')
    counts, events, unresolved = Counter(), [], []
    for first, last in zip(starts, np.r_[starts[1:], len(ids)]):
        t, s = times[first:last], state[first:last]
        points, edges = WORKER['state_flags'](t, s, WORKER['recipe'])
        rejected = []
        found, measured = extract_motion_events(t, s, points, edges, WORKER['config'], rejected)
        counts.update(measured)
        counts['clip_track_pairs'] += 1
        for event in found + rejected:
            event.update(clip=entry['clip'], track_id=int(ids[first]), source_group=entry['group'],
                         source_role=entry['role'], event_id=event_id(entry['clip'], int(ids[first]), event, WORKER['config']),
                         cache_path=entry['cache_path'], cache_sha256=entry['cache_sha256'],
                         receipt_sha256=entry['receipt_sha256'])
            (events if event['reference_status'] == 'RULE_SUPPORTED' else unresolved).append(event)
    expected = entry.get('counts', {}).get('emitted_anchors', 0)
    if counts['emitted'] != expected:
        raise ValueError('Emitted-anchor accounting differs')
    return {'clip': entry['clip'], 'group': entry['group'], 'role': entry['role'],
            'status': 'COMPLETE', 'counts': dict(counts), 'events': events, 'unresolved': unresolved}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('profile-index', 'quality-index', 'reservation', 'split-policy', 'rules', 'quality-recipe', 'quality-tools', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--scope', choices=['calibration', 'all'], required=True)
    args = parser.parse_args()
    config, recipe = json.loads(args.rules.read_text()), json.loads(args.quality_recipe.read_text())
    if args.scope == 'all' and config['status'] != 'FROZEN_FOR_BENCHMARK':
        raise ValueError('All-source mining requires frozen event rules')
    config['roles'] = ['calibration'] if args.scope == 'calibration' else ['calibration', 'development', 'reserved_test']
    reservation, policy = json.loads(args.reservation.read_text()), json.loads(args.split_policy.read_text())
    for name, path in [('policy_sha256', args.split_policy), ('profile_index_sha256', args.profile_index), ('quality_index_sha256', args.quality_index)]:
        if reservation[name] != digest(path):
            raise ValueError('Reservation binding changed: ' + name)
    quality = {}
    for line in args.quality_index.open():
        row = json.loads(line)
        if row['status'] == 'MATCHED':
            quality[row['clip']] = {'group': row['group'], 'split': row['split']}
    entries = []
    for line in args.profile_index.open():
        raw = json.loads(line)
        row = {key: raw[key] for key in ('clip', 'status', 'counts', 'cache_path', 'cache_sha256', 'receipt_sha256') if key in raw}
        if row['status'] == 'MATCHED':
            q = quality[row['clip']]
            role = source_role(q['group'], q['split'], policy)
            if role != reservation['groups'][q['group']]['role']:
                raise ValueError('Source role changed')
            row.update(group=q['group'], role=role)
        else:
            row.update(group='', role='generation_failure')
        entries.append(row)
    args.output.mkdir(parents=True, exist_ok=False)
    save(args.output / 'protocol.json', {'config': config, 'source_scope': args.scope,
         'rule_sha256': digest(args.rules), 'reservation_sha256': digest(args.reservation),
         'quality_recipe': recipe, 'profile_index_sha256': digest(args.profile_index),
         'quality_index_sha256': digest(args.quality_index),
         'started_at': datetime.datetime.now(datetime.timezone.utc).isoformat()})
    started = time.time()
    counts, statuses, by_role, event_counts = Counter(), Counter(), {}, Counter()
    review_counts = Counter()
    def status(completed, value):
        save(args.output / 'status.json', {'status': value, 'completed_clips': completed,
             'snapshot_entries': len(entries), 'statuses': dict(statuses), 'counts': dict(counts),
             'events': dict(event_counts), 'elapsed_s': time.time() - started,
             'training_enabled': False, 'physical_gpus': []})
    status(0, 'RUNNING')
    with (args.output / 'clips.jsonl').open('x') as log, (args.output / 'events.jsonl').open('x') as out, \
            (args.output / 'review_queue.jsonl').open('x') as review, ProcessPoolExecutor(
                max_workers=config['workers'], initializer=initialize,
                initargs=(config, recipe, str(args.quality_tools))) as pool:
        for i, row in enumerate(pool.map(mine_clip, entries, chunksize=1), 1):
            statuses[row['status']] += 1
            if row['status'] == 'COMPLETE':
                counts.update(row['counts'])
                group = by_role.setdefault(row['role'], Counter())
                group.update(row['counts'])
                for event in row['events']:
                    out.write(json.dumps(event, ensure_ascii=False) + '\n')
                    event_counts[event['event_type']] += 1
                    if event['review_flags']:
                        review.write(json.dumps(event, ensure_ascii=False) + '\n')
                        review_counts.update(event['review_flags'])
                for event in row['unresolved']:
                    review.write(json.dumps(event, ensure_ascii=False) + '\n')
                    review_counts.update(event['review_flags'])
            log.write(json.dumps({k: v for k, v in row.items() if k not in ('events', 'unresolved')}, ensure_ascii=False) + '\n')
            if i % 25 == 0 or i == len(entries):
                log.flush();out.flush();review.flush();status(i, 'RUNNING')
    expected = sum(e.get('counts', {}).get('emitted_anchors', 0) for e in entries if e['role'] in config['roles'])
    complete = counts['emitted'] == expected and not statuses['FAILED'] and sum(statuses.values()) == len(entries)
    summary = {'status': 'COMPLETE' if complete else 'FAILED', 'snapshot_entries': len(entries),
               'statuses': dict(statuses), 'counts': dict(counts), 'events': dict(event_counts),
               'source_roles': {k: dict(v) for k, v in by_role.items()}, 'review_flags': dict(review_counts),
               'expected_emitted': expected, 'accounting_matches': counts['emitted'] == expected,
               'event_records': int(sum(event_counts.values())), 'evidence_level': 'E0',
               'held_out_caches_opened': 0 if args.scope == 'calibration' else None,
               'elapsed_s': time.time() - started, 'training_enabled': False}
    save(args.output / 'summary.json', summary)
    status(len(entries), summary['status'])
    if not complete:
        raise RuntimeError('Full event mining failed; inspect accounting and clip errors')
    print(json.dumps({'status': 'COMPLETE', 'events': dict(event_counts), 'elapsed_s': summary['elapsed_s']}))


if __name__ == '__main__':
    main()
