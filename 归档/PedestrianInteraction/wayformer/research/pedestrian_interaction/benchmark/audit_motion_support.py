"""Measure every calibration candidate's continuity and raw annotation attributes."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import datetime
import hashlib
import json
from pathlib import Path
import time
import traceback
import numpy as np
from calibrate_event_features import digest, save
from motion_support import event_support, candidate_occurrence_key

WORKER = {}


def initialize(config, attributes):
    WORKER.update(config=config, attributes=attributes)


def process_clip(entry):
    try:
        return process_clip_impl(entry)
    except Exception:
        return {'clip': entry[0], 'status': 'FAILED', 'error': traceback.format_exc()}


def process_clip_impl(entry):
    clip, events = entry
    path = Path(events[0]['cache_path'])
    if digest(path) != events[0]['cache_sha256']:
        raise ValueError('Candidate cache changed')
    with np.load(path, allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
    att = WORKER['attributes'][clip]
    if digest(Path(att['attributes_path'])) != att['attributes_sha256']:
        raise ValueError('Attribute sidecar changed')
    with np.load(att['attributes_path'], allow_pickle=False) as z:
        if not np.array_equal(ids, z['track_id']) or not np.array_equal(times, z['timestamp_us']):
            raise ValueError('Attributes and positions are not aligned')
        attributes, columns = z['attributes'], list(z['columns'])
    firsts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1]
    spans = {int(ids[a]): (a, b) for a, b in zip(firsts, np.r_[firsts[1:], len(ids)])}
    measured = []
    for event in events:
        first, last = spans[event['track_id']]
        t, s, a = times[first:last], state[first:last], attributes[first:last]
        support = event_support(t, s, event, WORKER['config'])
        local = np.abs(t - event['event_time_us']) <= round(WORKER['config']['flank_duration_s'] * 1e6)
        raw_codes = {str(name): dict(Counter(str(int(v)) for v in a[local, i]))
                     for i, name in enumerate(columns[:4])}
        clocks = a[local, columns.index('bbox_timestamp_offset_s')]
        known = clocks[np.isfinite(clocks)]
        observed = {'raw_visibility_codes': raw_codes, 'observations': int(local.sum()),
                    'bbox_clock_known': len(known),
                    'bbox_clock_min_s': float(known.min()) if len(known) else None,
                    'bbox_clock_max_s': float(known.max()) if len(known) else None}
        flags = []
        sides = ['future'] if event['event_type'] == 'start' else ['past'] if event['event_type'] == 'stop' else ['past', 'future']
        for side in sides:
            segment = support[side]
            if segment['status'] != 'MEASURED' or not segment['covers_requested_flank'] or not segment['continuous_source']:
                flags.append(side + '_incomplete_or_discontinuous_flank')
                continue
            if segment['largest_step_fraction'] >= WORKER['config']['diagnostic_largest_step_fraction']:
                flags.append(side + '_half_path_in_one_step')
            if (segment['endpoint_speed_mps'] >= WORKER['config']['diagnostic_moving_speed_mps'] and
                    segment['adjacent_median_speed_mps'] < WORKER['config']['diagnostic_low_step_speed_mps']):
                flags.append(side + '_endpoint_moving_but_typical_step_low')
            if (segment['endpoint_speed_mps'] >= WORKER['config']['diagnostic_moving_speed_mps'] and
                    segment['robust_speed_mps'] < WORKER['config']['diagnostic_moving_speed_mps']):
                flags.append(side + '_endpoint_robust_speed_disagree')
        occurrence = hashlib.sha256(json.dumps(candidate_occurrence_key(event)).encode()).hexdigest()[:24]
        measured.append({**event, 'candidate_occurrence_id': occurrence, 'motion_support': support, 'annotation_attributes': observed,
                         'support_diagnostic_flags': flags})
    return {'clip': clip, 'status': 'COMPLETE', 'events': measured}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('candidates', 'attributes', 'config', 'output'):
        parser.add_argument('--' + arg, type=Path, required=True)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    for path in (args.candidates, args.attributes):
        summary = json.loads((path / 'summary.json').read_text())
        if summary['status'] != 'COMPLETE' or not summary['accounting_matches'] or summary['held_out_caches_opened']:
            raise ValueError('Complete calibration-only source required')
    candidate_summary = json.loads((args.candidates / 'summary.json').read_text())
    unique = {}
    for filename in ('events.jsonl', 'review_queue.jsonl'):
        for line in (args.candidates / filename).open():
            event = json.loads(line)
            if event['source_role'] != 'calibration':
                raise ValueError('Held-out source in calibration candidates')
            key = candidate_occurrence_key(event)
            if key in unique and unique[key] != event:
                raise ValueError('Conflicting duplicate candidate identity')
            unique[key] = event
    expected = candidate_summary['event_records'] + candidate_summary['counts']['unresolved_candidates']
    if len(unique) != expected:
        raise ValueError('Candidate ledger accounting differs')
    event_time_groups = Counter(event['event_id'] for event in unique.values())
    identity_audit = {'candidate_occurrences': len(unique), 'event_time_groups': len(event_time_groups),
                      'groups_with_multiple_candidates': sum(v > 1 for v in event_time_groups.values()),
                      'additional_occurrences_at_shared_time': len(unique) - len(event_time_groups),
                      'unit': 'Coarse candidate occurrences; same-time groups retained for later canonicalization'}
    groups = defaultdict(list)
    for event in unique.values():groups[event['clip']].append(event)
    attributes = {}
    for line in (args.attributes / 'clips.jsonl').open():
        row = json.loads(line)
        if row['status'] == 'COMPLETE' and row['clip'] in groups:
            attributes[row['clip']] = {k: row[k] for k in ('attributes_path', 'attributes_sha256')}
    if set(groups) != set(attributes):raise ValueError('Missing attribute sidecar')
    args.output.mkdir(parents=True, exist_ok=False)
    save(args.output / 'protocol.json', {'config': config,
         'candidate_summary_sha256': digest(args.candidates / 'summary.json'),
         'attribute_summary_sha256': digest(args.attributes / 'summary.json'),
         'events_sha256': digest(args.candidates / 'events.jsonl'),
         'review_sha256': digest(args.candidates / 'review_queue.jsonl'),
         'identity_audit': identity_audit,
         'rules': 'Diagnostic values and flags only; original labels and statuses preserved',
         'started_at': datetime.datetime.now(datetime.timezone.utc).isoformat()})
    started = time.time();counts, statuses = Counter(), Counter();distributions = defaultdict(list)
    def status(n, state):
        save(args.output / 'status.json', {'status': state, 'completed_clips': n, 'candidate_clips': len(groups),
             'counts': dict(counts), 'statuses': dict(statuses), 'elapsed_s': time.time() - started,
             'training_enabled': False, 'physical_gpus': []})
    status(0, 'RUNNING')
    with (args.output / 'events.jsonl').open('x') as out, (args.output / 'clips.jsonl').open('x') as log, \
            ProcessPoolExecutor(max_workers=config['workers'], initializer=initialize, initargs=(config, attributes)) as pool:
        for n, row in enumerate(pool.map(process_clip, sorted(groups.items()), chunksize=1), 1):
            statuses[row['status']] += 1
            for event in row.get('events', []):
                counts['candidates'] += 1
                tag = event['reference_status'] + '/' + event['event_type']
                counts[tag] += 1
                for flag in event['support_diagnostic_flags']:counts[tag + '/' + flag] += 1
                if event['support_diagnostic_flags']:counts[tag + '/any_diagnostic_flag'] += 1
                for side in ('past', 'future'):
                    segment = event['motion_support'][side]
                    if segment['status'] != 'MEASURED':continue
                    for metric in ('endpoint_speed_mps', 'robust_speed_mps', 'adjacent_median_speed_mps', 'largest_step_fraction', 'progress_fraction_ge_0p5_mps'):
                        if metric in segment:distributions[tag + '/' + side + '/' + metric].append(segment[metric])
                out.write(json.dumps(event, ensure_ascii=False, allow_nan=False) + '\n')
            log.write(json.dumps({k: v for k, v in row.items() if k != 'events'}) + '\n')
            if n % 25 == 0 or n == len(groups):
                out.flush();log.flush();status(n, 'RUNNING')
    complete = not statuses['FAILED'] and counts['candidates'] == expected and sum(statuses.values()) == len(groups)
    quantiles = {k: {'n': len(v), 'p0_p10_p25_p50_p75_p90_p100': np.quantile(v, [0, .1, .25, .5, .75, .9, 1]).tolist()}
                 for k, v in distributions.items()}
    save(args.output / 'summary.json', {'status': 'COMPLETE' if complete else 'FAILED', 'counts': dict(counts),
         'statuses': dict(statuses), 'expected_candidates': expected, 'accounting_matches': counts['candidates'] == expected,
         'identity_audit': identity_audit,
         'quantiles': quantiles, 'held_out_caches_opened': 0, 'elapsed_s': time.time() - started})
    status(len(groups), 'COMPLETE' if complete else 'FAILED')
    if not complete:raise RuntimeError('Full candidate support audit failed')
    print(json.dumps({'status': 'COMPLETE', 'candidates': counts['candidates']}))


if __name__ == '__main__':
    main()
