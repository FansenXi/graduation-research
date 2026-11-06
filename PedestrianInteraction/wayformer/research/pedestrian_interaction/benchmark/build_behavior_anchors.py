"""Create complete per-anchor behavior sidecars and source-isolated input manifests."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import datetime
import gzip
import json
from pathlib import Path
import sys
import time
import traceback
import numpy as np
from calibrate_event_features import digest, save
from event_features import source_role
from motion_events import match_queries
from reference_events import KINDS, event_labels_for_anchors

WORKER = {}


def track_binary_labels(anchors, event_coverage, horizons, events, uncertain):
    labels = np.full((len(anchors), 2, len(horizons), len(KINDS)), -1, dtype=np.int8)
    clean = [e for e in events if e['quality_stratum'] == 'multi_frame_supported']
    limited = [dict(e, uncertain_event_types=[e['event_type']]) for e in events if e['quality_stratum'] != 'multi_frame_supported']
    for scope, positive, unknown in [(0, events, uncertain), (1, clean, uncertain + limited)]:
        for h_index, horizon in enumerate(horizons):
            for k_index, kind in enumerate(KINDS):
                result = event_labels_for_anchors(anchors, horizon, kind, positive, unknown, event_coverage[:, h_index])
                result[~event_coverage[:, h_index]] = -1
                labels[:, scope, h_index, k_index] = result
    return labels


def initialize(protocol, source_config, recipe, quality_tools, output):
    sys.path.insert(0, quality_tools)
    from build_quality_manifests import state_flags, window_flags, REASONS
    WORKER.update(protocol=protocol, config=source_config, recipe=recipe, output=Path(output),
                  state_flags=state_flags, window_flags=window_flags, reasons=REASONS)


def anchor_clip(entry):
    try:
        return anchor_clip_impl(entry)
    except Exception:
        return {'clip': entry['clip'], 'status': 'FAILED', 'error': traceback.format_exc()}


def anchor_clip_impl(entry):
    if entry['status'] != 'MATCHED':
        return {'clip': entry['clip'], 'status': 'NOT_OPENED_generation_failure'}
    for key, hash_key in [('receipt_path', 'receipt_sha256'), ('cache_path', 'cache_sha256'), ('sidecar_path', 'sidecar_sha256')]:
        if digest(Path(entry[key])) != entry[hash_key]:raise ValueError('Changed source: ' + key)
    receipt = json.loads(Path(entry['receipt_path']).read_text())
    with np.load(entry['cache_path'], allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
        if str(z['receipt_sha256']) != entry['receipt_sha256']:raise ValueError('Cache receipt mismatch')
    with np.load(entry['sidecar_path'], allow_pickle=False) as z:
        quality = {k: z[k] for k in z.files}
    if str(quality['receipt_sha256']) != entry['receipt_sha256']:raise ValueError('Quality receipt mismatch')
    samples = receipt['samples'];count = len(samples)
    if count != entry.get('counts', {}).get('emitted_anchors', 0) or count != receipt['written']:
        raise ValueError('Receipt sample accounting differs')
    horizons = WORKER['protocol']['observation']['trajectory_horizons_s']
    guard = WORKER['protocol']['observation']['event_confirmation_context_s']
    trajectory = np.zeros((count, len(horizons)), dtype=bool)
    event_coverage = np.zeros_like(trajectory)
    binary = np.full((count, 2, len(horizons), len(KINDS)), -1, dtype=np.int8)
    track_ids = np.asarray([r['track_id'] for r in samples], dtype=np.int64)
    anchors = np.asarray([r['timestamp_us'] for r in samples], dtype=np.int64)
    order = np.lexsort((anchors, track_ids))
    if count > 1 and np.any((track_ids[order][1:] == track_ids[order][:-1]) & (anchors[order][1:] == anchors[order][:-1])):
        raise ValueError('Duplicate clip/track/time in receipt')
    paths = [r['path'] for r in samples]
    if len(set(paths)) != count or any(not p.startswith('raw/' + entry['clip'] + '/') or '..' in Path(p).parts for p in paths):
        raise ValueError('Duplicate or misassigned source input paths')
    excluded = sum(WORKER['reasons'][r] for r in WORKER['recipe']['exclude_reasons'])
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.empty(0, dtype=int)
    spans = {int(ids[a]): (a, b) for a, b in zip(starts, np.r_[starts[1:], len(ids)])}
    grouped, by_event, by_unknown = defaultdict(list), defaultdict(list), defaultdict(list)
    for index, tid in enumerate(track_ids):grouped[int(tid)].append(index)
    for event in entry['events']:by_event[event['track_id']].append(event)
    for event in entry['uncertain']:by_unknown[event['track_id']].append(event)
    query_horizons = sorted(set(horizons + [h + guard for h in horizons]))
    if max(query_horizons) > WORKER['config']['future_steps'] * WORKER['config']['dt']:
        raise ValueError('Reference confirmation exceeds generated future capacity')
    for tid, indexes in grouped.items():
        first, last = spans[tid];t, s = times[first:last], state[first:last]
        rows = np.asarray(indexes, dtype=np.int64);stamp = anchors[rows]
        at = np.searchsorted(t, stamp)
        if np.any(at >= len(t)) or not np.array_equal(t[at], stamp) or not np.all(s[at, -1] > 0):
            raise ValueError('Receipt anchors absent from emitted source observations')
        points, edges = WORKER['state_flags'](t, s, WORKER['recipe'])
        measured = WORKER['window_flags'](t, points, edges, stamp, WORKER['config'], query_horizons)
        if not np.array_equal(measured['history_valid'], [samples[i]['history_valid'] for i in indexes]):
            raise ValueError('History masks changed')
        if not np.array_equal(measured['future_valid'], [samples[i]['future_valid'] for i in indexes]):
            raise ValueError('Future masks changed')
        for j, h in enumerate(horizons):
            covered = measured['full_history'] & (measured['future_prefix'] >= round(h / WORKER['config']['dt']))
            if not np.array_equal(covered, quality[f'eval_{h:g}s_coverage'][rows]):
                raise ValueError('Existing trajectory coverage differs')
            if not np.array_equal(measured['flags'][h], quality[f'eval_{h:g}s_reason'][rows]):
                raise ValueError('Existing trajectory quality differs')
            trajectory[rows, j] = covered & ((measured['flags'][h] & excluded) == 0)
            extended = h + guard
            event_coverage[rows, j] = (measured['full_history'] &
                (measured['future_prefix'] >= round(extended / WORKER['config']['dt'])) &
                ((measured['flags'][extended] & excluded) == 0))
        binary[rows] = track_binary_labels(stamp, event_coverage[rows], horizons, by_event[tid], by_unknown[tid])
    natural = np.flatnonzero(trajectory[:, 0])
    tag = entry['clip'].replace('/', '__')
    sidecar = WORKER['output'] / 'sidecars' / (tag + '.npz')
    checksum_bytes = b''.join(bytes.fromhex(samples[i]['sha256']) for i in natural)
    if len(checksum_bytes) != 32 * len(natural):raise ValueError('Invalid source NPZ checksum encoding')
    checksums = np.frombuffer(checksum_bytes, dtype=np.uint8).reshape(-1, 32)
    np.savez_compressed(sidecar, track_id=track_ids, timestamp_us=anchors, trajectory_eligible=trajectory,
                        event_context_coverage=event_coverage, event_labels=binary, natural_receipt_rows=natural,
                        natural_npz_sha256=checksums,
                        receipt_sha256=np.asarray(entry['receipt_sha256']),
                        event_label_axes=np.asarray(['anchor', 'quality_scope', 'horizon', 'event_type']))
    shard = WORKER['output'] / 'shards' / (tag + '.natural.txt.gz')
    with gzip.open(shard, 'wt') as out:
        for i in natural:
            path = samples[i]['path']
            if not path.startswith('raw/') or '..' in Path(path).parts:raise ValueError('Unsafe input path')
            out.write(path + '\n')
    counts = Counter(emitted_anchors=count, natural_input_paths=len(natural), canonical_events=len(entry['events']))
    for h_index, h in enumerate(horizons):
        counts[f'trajectory_{h:g}s'] = int(trajectory[:, h_index].sum())
        counts[f'event_context_{h:g}s'] = int(event_coverage[:, h_index].sum())
        for scope, name in enumerate(['all_automatic', 'multi_frame_supported']):
            for k_index, kind in enumerate(KINDS):
                y = binary[:, scope, h_index, k_index]
                for code, word in [(1, 'positive'), (0, 'negative'), (-1, 'unknown')]:
                    counts[f'{name}/{h:g}s/{kind}/{word}'] = int((y == code).sum())
    associations = []
    tolerance = round(WORKER['protocol']['observation']['time_tolerance_s'] * 1e6)
    for event in entry['events']:
        rows = np.asarray(grouped.get(event['track_id'], []), dtype=np.int64)
        ordered = rows[np.argsort(anchors[rows])]
        for lead in WORKER['protocol']['fixed_lead_anchors']['lead_s']:
            wanted = event['event_time_us'] - round(lead * 1e6)
            association = {'event_id': event['event_id'], 'clip': entry['clip'], 'track_id': event['track_id'],
                'event_type': event['event_type'], 'source_role': entry['role'], 'quality_stratum': event['quality_stratum'],
                'requested_lead_s': lead}
            if len(ordered):
                match, valid = match_queries(anchors[ordered], np.asarray([wanted], dtype=np.int64), tolerance)
            else:valid = [False]
            if not valid[0]:
                association['status'] = 'MISSING_EMITTED_ANCHOR';counts['event_anchor_missing'] += 1
            else:
                i = int(ordered[match[0]])
                inside = [bool(anchors[i] < event['event_time_lower_us'] and
                           event['event_time_upper_us'] <= anchors[i] + round(h * 1e6)) for h in horizons]
                association.update(status='MATCHED', receipt_row=i, sample_path=samples[i]['path'],
                    anchor_timestamp_us=int(anchors[i]), anchor_match_error_us=int(anchors[i] - wanted),
                    actual_lead_lower_s=(event['event_time_lower_us'] - anchors[i]) / 1e6,
                    actual_lead_upper_s=(event['event_time_upper_us'] - anchors[i]) / 1e6,
                    event_inside_query=inside, trajectory_eligible=trajectory[i].tolist(),
                    event_context_coverage=event_coverage[i].tolist())
                counts['event_anchor_matched'] += 1
                for h_index, h in enumerate(horizons):
                    counts[f'event_macro_{h:g}s_associations'] += int(trajectory[i, h_index] and inside[h_index])
            associations.append(association)
    return {'clip': entry['clip'], 'role': entry['role'], 'source_group': entry['group'], 'status': 'COMPLETE',
            'counts': dict(counts), 'sidecar_path': str(sidecar), 'sidecar_sha256': digest(sidecar),
            'natural_shard': str(shard), 'receipt_path': entry['receipt_path'], 'receipt_sha256': entry['receipt_sha256'],
            'associations': associations}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('profile-index', 'quality-index', 'reservation', 'source-policy', 'references', 'protocol',
                 'source-config', 'quality-recipe', 'quality-tools', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    protocol, reservation, policy, source_config, recipe = (json.loads(p.read_text()) for p in
        (args.protocol, args.reservation, args.source_policy, args.source_config, args.quality_recipe))
    source_summary = json.loads((args.references / 'summary.json').read_text())
    if protocol['status'] != 'FROZEN_FOR_BENCHMARK' or source_summary['status'] != 'COMPLETE' or source_summary['source_scope'] != 'all':
        raise ValueError('Frozen protocol and complete all-source references required')
    for key, path in [('profile_index_sha256', args.profile_index), ('quality_index_sha256', args.quality_index), ('policy_sha256', args.source_policy)]:
        if reservation[key] != digest(path):raise ValueError('Source reservation changed')
    quality, events, uncertain = {}, defaultdict(list), defaultdict(list)
    for line in args.quality_index.open():
        row = json.loads(line)
        if row['status'] == 'MATCHED':quality[row['clip']] = {k: row[k] for k in ('group', 'split', 'sidecar_path', 'sidecar_sha256')}
    for name, target in [('events.jsonl', events), ('uncertain.jsonl', uncertain)]:
        for line in (args.references / name).open():
            row = json.loads(line);target[row['clip']].append(row)
    entries = []
    for line in args.profile_index.open():
        row = json.loads(line)
        entry = {k: row[k] for k in ('clip', 'status', 'counts', 'receipt_path', 'receipt_sha256', 'cache_path', 'cache_sha256') if k in row}
        if row['status'] == 'MATCHED':
            q = quality[row['clip']];role = source_role(q['group'], q['split'], policy)
            if role != reservation['groups'][q['group']]['role']:raise ValueError('Source role changed')
            entry.update(group=q['group'], role=role, sidecar_path=q['sidecar_path'], sidecar_sha256=q['sidecar_sha256'],
                         events=events[row['clip']], uncertain=uncertain[row['clip']])
        entries.append(entry)
    args.output.mkdir(parents=True, exist_ok=False)
    for name in ('sidecars', 'shards'): (args.output / name).mkdir()
    save(args.output / 'protocol.json', {'behavior_protocol': protocol, 'behavior_protocol_sha256': digest(args.protocol),
         'reference_summary_sha256': digest(args.references / 'summary.json'),
         'reference_events_sha256': digest(args.references / 'events.jsonl'),
         'reference_uncertain_sha256': digest(args.references / 'uncertain.jsonl'),
         'reservation_sha256': digest(args.reservation), 'source_config': source_config, 'quality_recipe': recipe,
         'label_axes': {'quality_scope': ['all_automatic', 'multi_frame_supported'], 'horizon_s': protocol['observation']['trajectory_horizons_s'], 'event_type': list(KINDS)},
         'started_at': datetime.datetime.now(datetime.timezone.utc).isoformat()})
    started = time.time();counts, statuses, roles = Counter(), Counter(), defaultdict(Counter);manifest_records = []
    def status(n, state):
        save(args.output / 'status.json', {'status': state, 'completed_clips': n, 'snapshot_entries': len(entries),
             'emitted_anchors': counts['emitted_anchors'], 'natural_input_paths': counts['natural_input_paths'],
             'statuses': dict(statuses), 'elapsed_s': time.time() - started, 'training_enabled': False, 'physical_gpus': []})
    status(0, 'RUNNING')
    with (args.output / 'clips.jsonl').open('x') as log, (args.output / 'event_anchors.jsonl').open('x') as associations, \
            ProcessPoolExecutor(max_workers=args.workers, initializer=initialize,
                initargs=(protocol, source_config, recipe, str(args.quality_tools), str(args.output))) as pool:
        for n, row in enumerate(pool.map(anchor_clip, entries, chunksize=1), 1):
            statuses[row['status']] += 1
            if row['status'] == 'COMPLETE':
                counts.update(row['counts']);roles[row['role']].update(row['counts'])
                for association in row['associations']:associations.write(json.dumps(association) + '\n')
                manifest_records.append({k: row[k] for k in ('clip', 'role', 'source_group', 'sidecar_path', 'sidecar_sha256', 'natural_shard', 'receipt_path', 'receipt_sha256')})
                manifest_records[-1]['samples'] = row['counts']['natural_input_paths']
            log.write(json.dumps({k: v for k, v in row.items() if k != 'associations'}) + '\n')
            if n % 25 == 0 or n == len(entries):log.flush();associations.flush();status(n, 'RUNNING')
    expected = sum(e.get('counts', {}).get('emitted_anchors', 0) for e in entries if e['status'] == 'MATCHED')
    complete = not statuses['FAILED'] and counts['emitted_anchors'] == expected and len(entries) == sum(statuses.values())
    manifests = {}
    if complete:
        for role in ('calibration', 'development', 'reserved_test'):
            path = args.output / ('natural_' + role + '.txt');number = 0
            with path.open('w') as out:
                for entry in manifest_records:
                    if entry['role'] != role:continue
                    entry['role_manifest_offset'] = number
                    with gzip.open(entry['natural_shard'], 'rt') as shard:
                        for line in shard:out.write(line);number += 1
            if number != roles[role]['natural_input_paths']:raise ValueError('Manifest accounting differs')
            manifests[role] = {'path': str(path), 'samples': number, 'sha256': digest(path), 'released': True}
    save(args.output / 'manifest_shards.json', {'status': 'COMPLETE' if complete else 'FAILED', 'shards': manifest_records})
    final = {'status': 'COMPLETE' if complete else 'FAILED', 'counts': dict(counts), 'statuses': dict(statuses),
             'source_roles': {k: dict(v) for k, v in roles.items()}, 'expected_emitted_anchors': expected,
             'accounting_matches': counts['emitted_anchors'] == expected, 'manifests': manifests,
             'reference_origin': 'observed_position_rule', 'evidence_level': 'E0', 'elapsed_s': time.time() - started}
    save(args.output / 'summary.json', final);status(len(entries), final['status'])
    if not complete:raise RuntimeError('Full anchor generation failed')
    print(json.dumps({'status': 'COMPLETE', 'emitted_anchors': counts['emitted_anchors'], 'manifests': manifests}))


if __name__ == '__main__':
    main()
