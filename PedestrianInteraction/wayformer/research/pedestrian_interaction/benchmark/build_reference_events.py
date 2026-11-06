"""Build canonical references and uncertain intervals from complete motion candidates."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import datetime
import json
from pathlib import Path
import time
import traceback
import numpy as np
from calibrate_event_features import digest, save
from motion_support import event_support, candidate_occurrence_key
from reference_events import canonicalize_supported, occurrence_id

WORKER = {}


def initialize(policy, rules, support_config):
    WORKER.update(policy=policy, rules=rules, support_config=support_config)


def reference_clip(entry):
    try:
        return reference_clip_impl(entry)
    except Exception:
        return {'clip': entry[0], 'status': 'FAILED', 'error': traceback.format_exc()}


def reference_clip_impl(entry):
    clip, candidates = entry
    path = Path(candidates[0]['cache_path'])
    if digest(path) != candidates[0]['cache_sha256']:
        raise ValueError('Candidate cache changed')
    with np.load(path, allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1]
    spans = {int(ids[a]): (a, b) for a, b in zip(starts, np.r_[starts[1:], len(ids)])}
    supported, unknown = [], []
    counts = Counter()
    by_kind = defaultdict(list)
    for event in candidates:
        first, last = spans[event['track_id']]
        augmented = dict(event, candidate_occurrence_id=occurrence_id(event),
                         motion_support=event_support(times[first:last], state[first:last], event, WORKER['support_config']))
        counts['candidate_occurrences'] += 1
        counts[event['reference_status'] + '/' + event['event_type']] += 1
        if event['reference_status'] == 'RULE_SUPPORTED':
            supported.append(augmented)
            by_kind[(event['track_id'], event['event_type'])].append(event)
        else:
            unknown.append(augmented)
    canonical = canonicalize_supported(supported, WORKER['policy'], WORKER['rules'])
    for rows in by_kind.values():
        rows.sort(key=lambda e: (e['event_time_us'], e['coarse_first_us']))
        for a, b in zip(rows, rows[1:]):
            delta = (b['event_time_us'] - a['event_time_us']) / 1e6
            for threshold in (0., .1, .3, .5, 1., 1.5, 2.):
                counts[a['event_type'] + '/adjacent_reference_times_le_' + str(threshold)] += delta <= threshold
    for event in canonical:
        counts['canonical_events'] += 1
        counts['canonical/' + event['event_type']] += 1
        counts['stratum/' + event['quality_stratum'] + '/' + event['event_type']] += 1
        counts['merged_extra_candidates'] += event['member_count'] - 1
        if event['member_count'] > 1:counts['multi_member_event_units'] += 1
    if sum(e['member_count'] for e in canonical) != len(supported):
        raise ValueError('Canonical member accounting differs')
    if len({e['event_id'] for e in canonical}) != len(canonical):
        raise ValueError('Canonical event identity collision')
    return {'clip': clip, 'role': candidates[0]['source_role'], 'status': 'COMPLETE',
            'counts': dict(counts), 'events': canonical, 'uncertain': unknown}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('candidates', 'policy', 'motion-rules', 'support-config', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--scope', choices=['calibration', 'all'], required=True)
    args = parser.parse_args()
    policy, rules, support = (json.loads(p.read_text()) for p in (args.policy, args.motion_rules, args.support_config))
    summary = json.loads((args.candidates / 'summary.json').read_text())
    if summary['status'] != 'COMPLETE' or not summary['accounting_matches']:
        raise ValueError('Complete candidate extraction required')
    if args.scope == 'calibration' and summary['held_out_caches_opened']:
        raise ValueError('Calibration references contain held-out data')
    if args.scope == 'all' and (policy['status'] != 'FROZEN_FOR_BENCHMARK' or rules['status'] != 'FROZEN_FOR_BENCHMARK'):
        raise ValueError('All-source references require frozen rules and canonicalization')
    unique = {}
    for name in ('events.jsonl', 'review_queue.jsonl'):
        for line in (args.candidates / name).open():
            event = json.loads(line)
            if args.scope == 'calibration' and event['source_role'] != 'calibration':
                raise ValueError('Held-out source in calibration ledger')
            key = candidate_occurrence_key(event)
            if key in unique and unique[key] != event:
                raise ValueError('Conflicting occurrence identity')
            unique[key] = event
    expected = summary['event_records'] + summary['counts']['unresolved_candidates']
    if len(unique) != expected:raise ValueError('Wrong source occurrence count')
    groups = defaultdict(list)
    for event in unique.values():groups[event['clip']].append(event)
    args.output.mkdir(parents=True, exist_ok=False)
    save(args.output / 'protocol.json', {'policy': policy, 'motion_rules': rules, 'support_config': support,
         'source_scope': args.scope, 'candidate_summary_sha256': digest(args.candidates / 'summary.json'),
         'candidate_events_sha256': digest(args.candidates / 'events.jsonl'),
         'candidate_review_sha256': digest(args.candidates / 'review_queue.jsonl'),
         'policy_sha256': digest(args.policy), 'motion_rules_sha256': digest(args.motion_rules),
         'support_config_sha256': digest(args.support_config),
         'started_at': datetime.datetime.now(datetime.timezone.utc).isoformat()})
    started = time.time();counts, statuses, roles, opened = Counter(), Counter(), defaultdict(Counter), Counter()
    def status(n, state):
        save(args.output / 'status.json', {'status': state, 'completed_candidate_clips': n, 'candidate_clips': len(groups),
             'counts': dict(counts), 'statuses': dict(statuses), 'elapsed_s': time.time() - started,
             'training_enabled': False, 'physical_gpus': []})
    status(0, 'RUNNING')
    with (args.output / 'events.jsonl').open('x') as events, (args.output / 'uncertain.jsonl').open('x') as uncertain, \
            (args.output / 'clips.jsonl').open('x') as log, ProcessPoolExecutor(max_workers=policy['workers'],
                initializer=initialize, initargs=(policy, rules, support)) as pool:
        for n, row in enumerate(pool.map(reference_clip, sorted(groups.items()), chunksize=1), 1):
            statuses[row['status']] += 1
            counts.update(row.get('counts', {}))
            if row['status'] == 'COMPLETE':
                roles[row['role']].update(row['counts']);opened[row['role']] += 1
                for event in row['events']:events.write(json.dumps(event, allow_nan=False) + '\n')
                for event in row['uncertain']:uncertain.write(json.dumps(event, allow_nan=False) + '\n')
            log.write(json.dumps({k: v for k, v in row.items() if k not in ('events', 'uncertain')}) + '\n')
            if n % 25 == 0 or n == len(groups):
                log.flush();events.flush();uncertain.flush();status(n, 'RUNNING')
    complete = not statuses['FAILED'] and counts['candidate_occurrences'] == expected
    final = {'status': 'COMPLETE' if complete else 'FAILED', 'counts': dict(counts), 'statuses': dict(statuses),
             'source_scope': args.scope, 'source_roles': {k: dict(v) for k, v in roles.items()},
             'opened_candidate_caches_by_role': dict(opened),
             'held_out_caches_opened': opened['reserved_test'] + opened['development'],
             'candidate_source_snapshot_entries': summary['snapshot_entries'],
             'candidate_source_emitted_anchors': summary['expected_emitted'],
             'expected_candidate_occurrences': expected, 'accounting_matches': counts['candidate_occurrences'] == expected,
             'reference_origin': 'observed_position_rule', 'evidence_level': 'E0', 'elapsed_s': time.time() - started}
    save(args.output / 'summary.json', final);status(len(groups), final['status'])
    if not complete:raise RuntimeError('Reference construction failed')
    print(json.dumps({'status': 'COMPLETE', 'canonical_events': counts['canonical_events']}))


if __name__ == '__main__':
    main()
