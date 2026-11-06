"""Audit all anchor identities, source roles and event associations before scoring."""
import argparse
import hashlib
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import sys
import time
import traceback
import numpy as np
from calibrate_event_features import digest, save

WORKER = {}


def duplicate_observation_groups(track_ids, times_us, clip_codes):
    ids, times, clips = (np.asarray(v) for v in (track_ids, times_us, clip_codes))
    if ids.ndim != 1 or not (ids.shape == times.shape == clips.shape):raise ValueError('Unaligned observation keys')
    if not len(ids):return []
    order = np.lexsort((clips, times, ids));keys = np.column_stack([ids[order], times[order]])
    starts = np.r_[0, np.flatnonzero(np.any(keys[1:] != keys[:-1], axis=1)) + 1]
    groups = []
    for first, last in zip(starts, np.r_[starts[1:], len(order)]):
        if last - first < 2:continue
        selected = order[first:last]
        if len(np.unique(clips[selected])) != len(selected):raise ValueError('Duplicate clip/track/time within one clip')
        groups.append(selected)
    return groups


def shared_sensor_frames(times_us, clip_codes):
    pairs = np.unique(np.column_stack([times_us, clip_codes]), axis=0)
    if not len(pairs):return []
    starts = np.r_[0, np.flatnonzero(np.diff(pairs[:, 0])) + 1]
    return [(int(pairs[first, 0]), pairs[first:last, 1].astype(np.int64))
            for first, last in zip(starts, np.r_[starts[1:], len(pairs)]) if last - first > 1]


def audit_group(entry):
    vehicle, shards = entry
    try:
        ids, times, codes, offsets, sensor_times, sensor_codes = [], [], [], [], [], []
        total = natural = 0;role_counts = defaultdict(Counter)
        for code, shard in enumerate(shards):
            if digest(Path(shard['receipt_path'])) != shard['receipt_sha256']:raise ValueError('Source receipt changed')
            receipt = json.loads(Path(shard['receipt_path']).read_text())
            source = WORKER['upstream'].build_clip_paths_from_entry(Path(receipt['input']), Path('/unused_source_isolation'))
            raw_sync = source.sync_path.read_bytes()
            if hashlib.sha256(raw_sync).hexdigest() != receipt['input_hashes']['sync']:raise ValueError('Source sensor timeline changed')
            sync = json.loads(raw_sync)
            stamps = np.unique(np.asarray([int(frame['LIDAR_TOP']['timestamp']) * 1000 for segment in sync for frame in segment], dtype=np.int64))
            sensor_times.append(stamps);sensor_codes.append(np.full(len(stamps), code, dtype=np.int32))
            if digest(Path(shard['sidecar_path'])) != shard['sidecar_sha256']:raise ValueError('Anchor sidecar changed')
            with np.load(shard['sidecar_path'], allow_pickle=False) as z:
                tid, timestamp = z['track_id'], z['timestamp_us']
                if len(z['natural_receipt_rows']) != shard['samples']:raise ValueError('Natural input count differs')
                if z['natural_npz_sha256'].shape != (shard['samples'], 32):raise ValueError('Source checksum count differs')
            ids.append(tid);times.append(timestamp);codes.append(np.full(len(tid), code, dtype=np.int32))
            offsets.append(total);total += len(tid);natural += shard['samples']
            role_counts[shard['role']].update(clips=1, emitted_anchors=len(tid), natural_inputs=shard['samples'])
            role_counts[shard['role']]['sensor_frame_clip_instances'] += len(stamps)
        ids = np.concatenate(ids);times = np.concatenate(times);codes = np.concatenate(codes)
        duplicates = duplicate_observation_groups(ids, times, codes)
        sensor_time = np.concatenate(sensor_times);sensor_code = np.concatenate(sensor_codes)
        shared_frames = shared_sensor_frames(sensor_time, sensor_code)
        output = WORKER['output'] / 'duplicates' / (vehicle + '.jsonl')
        cross_role = cross_date = cross_role_frames = cross_date_frames = 0;role_extra = Counter()
        with output.open('x') as out:
            for selected in duplicates:
                rows = [{'clip': shards[int(codes[i])]['clip'], 'source_group': shards[int(codes[i])]['source_group'],
                         'role': shards[int(codes[i])]['role'], 'receipt_row': int(i - offsets[int(codes[i])])} for i in selected]
                cross_role += len({row['role'] for row in rows}) > 1
                cross_date += len({row['source_group'] for row in rows}) > 1
                for role, number in Counter(row['role'] for row in rows).items():role_extra[role] += number - 1
                out.write(json.dumps({'key_type': 'tracked_observation', 'vehicle': vehicle, 'track_id': int(ids[selected[0]]),
                    'timestamp_us': int(times[selected[0]]), 'observations': rows}) + '\n')
            for timestamp, frame_clips in shared_frames:
                rows = [{key: shards[int(code)][key] for key in ('clip', 'source_group', 'role')} for code in frame_clips]
                cross_role_frames += len({r['role'] for r in rows}) > 1
                cross_date_frames += len({r['source_group'] for r in rows}) > 1
                out.write(json.dumps({'key_type': 'sensor_frame', 'vehicle': vehicle, 'timestamp_us': timestamp,
                                     'observations': rows}) + '\n')
        extra = sum(len(indexes) - 1 for indexes in duplicates)
        for role, count in role_counts.items():count['unique_source_observation_keys'] = count['emitted_anchors'] - role_extra[role]
        return {'vehicle': vehicle, 'status': 'COMPLETE', 'clips': len(shards),
                'emitted_anchors': total, 'natural_inputs': natural, 'unique_source_observation_keys': total - extra,
                'cross_clip_duplicate_key_groups': len(duplicates), 'cross_clip_extra_observations': extra,
                'cross_role_duplicate_key_groups': cross_role, 'cross_date_duplicate_key_groups': cross_date,
                'sensor_frame_clip_instances': len(sensor_time), 'unique_sensor_frame_keys': len(np.unique(sensor_time)),
                'cross_clip_shared_frame_groups': len(shared_frames), 'cross_role_shared_frame_groups': cross_role_frames,
                'cross_date_shared_frame_groups': cross_date_frames,
                'role_counts': {k: dict(v) for k, v in role_counts.items()},
                'duplicate_ledger': str(output), 'duplicate_ledger_sha256': digest(output)}
    except Exception:return {'vehicle': vehicle, 'status': 'FAILED', 'error': traceback.format_exc()}


def initialize(output, generator_tools):
    sys.path.insert(0, generator_tools)
    import desay_wayformer_json_generator as upstream
    WORKER.update(output=Path(output), upstream=upstream)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('anchors', 'references', 'reservation', 'input-release', 'generator-tools', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    save(args.output / 'status.json', {'status': 'PREFLIGHT', 'phase': 'source binding and manifest/event association audit',
                                     'training_enabled': False, 'physical_gpus': []})
    anchors, references, reservation, release = (json.loads(p.read_text()) for p in
        (args.anchors / 'summary.json', args.references / 'summary.json', args.reservation, args.input_release))
    if any(d['status'] != 'COMPLETE' or not d['accounting_matches'] for d in (anchors, references)):
        raise ValueError('Complete source anchors and references required')
    registry_path = args.anchors / 'manifest_shards.json'
    if str(registry_path) != release['registry_path'] or digest(registry_path) != release['registry_sha256']:
        raise ValueError('Frozen prediction input registry differs')
    registry = json.loads(registry_path.read_text());groups = defaultdict(list);clip_roles = {};present_groups = set()
    for shard in registry['shards']:
        group = '/'.join(shard['clip'].split('/')[:2])
        if group != shard['source_group'] or shard['role'] != reservation['groups'][group]['role']:
            raise ValueError('Clip changed source role')
        if shard['clip'] in clip_roles:raise ValueError('Repeated source clip in registry')
        clip_roles[shard['clip']] = shard['role'];groups[shard['clip'].split('/')[0]].append(shard);present_groups.add(group)
    if present_groups != set(reservation['groups']):raise ValueError('Source group coverage changed')
    manifest_counts = Counter()
    for role, item in anchors['manifests'].items():
        if not item['released'] or digest(Path(item['path'])) != item['sha256']:raise ValueError('Natural manifest changed')
        count = 0
        with Path(item['path']).open() as stream:
            for line in stream:
                clip = '/'.join(line.strip().split('/')[1:4])
                if clip_roles.get(clip) != role:raise ValueError('Natural input crosses source roles')
                count += 1
        if count != item['samples']:raise ValueError('Natural manifest count differs')
        manifest_counts[role] = count
    events = {};members = set();event_counts = Counter()
    for line in (args.references / 'events.jsonl').open():
        event = json.loads(line);group = '/'.join(event['clip'].split('/')[:2])
        if event['source_group'] != group or event['source_role'] != reservation['groups'][group]['role']:
            raise ValueError('Canonical event crosses source roles')
        if event['event_id'] in events:raise ValueError('Repeated canonical event identity')
        if not event['event_time_lower_us'] <= event['event_time_us'] <= event['event_time_upper_us']:
            raise ValueError('Reference time lies outside its interval')
        for member in event['member_candidate_occurrence_ids']:
            if member in members:raise ValueError('Coarse candidate belongs to multiple event units')
            members.add(member)
        events[event['event_id']] = {key: event[key] for key in ('clip', 'track_id', 'source_role')}
        event_counts[event['source_role']] += 1
    if len(events) != references['counts']['canonical_events']:raise ValueError('Wrong canonical event count')
    seen, associations = set(), Counter()
    for line in (args.anchors / 'event_anchors.jsonl').open():
        row = json.loads(line);event = events[row['event_id']]
        if any(row[key] != event[key] for key in ('clip', 'track_id', 'source_role')):raise ValueError('Event anchor crosses identity or role')
        key = (row['event_id'], row['requested_lead_s'])
        if key in seen:raise ValueError('Repeated fixed-lead event association')
        seen.add(key);associations[row['status']] += 1
        if row['status'] == 'MATCHED':
            path = Path(row['sample_path'])
            stamp, tid = (int(v) for v in path.stem.rsplit('_', 1))
            if '/'.join(path.parts[1:4]) != row['clip'] or stamp != row['anchor_timestamp_us'] or tid != row['track_id']:
                raise ValueError('Matched event path has another source target')
    expected_associations = len(events) * len(json.loads((args.anchors / 'protocol.json').read_text())['behavior_protocol']['fixed_lead_anchors']['lead_s'])
    if len(seen) != expected_associations:raise ValueError('Fixed-lead association coverage differs')
    (args.output / 'duplicates').mkdir()
    save(args.output / 'protocol.json', {'anchor_summary_sha256': digest(args.anchors / 'summary.json'),
         'registry_sha256': digest(registry_path), 'reference_summary_sha256': digest(args.references / 'summary.json'),
         'reservation_sha256': digest(args.reservation), 'input_release_sha256': digest(args.input_release),
         'observation_key': 'vehicle + tracking_id + integer timestamp_us; dates retained to detect cross-date/role overlap',
         'sensor_frame_key': 'vehicle + complete original sync timestamp_us, independent of target tracking IDs',
         'duplicate_unit': 'Repeated source observation key across distinct clips; physical identity interpretation retained for review'})
    started = time.time();counts, statuses, roles = Counter(), Counter(), defaultdict(Counter)
    def status(n, state):
        save(args.output / 'status.json', {'status': state, 'completed_vehicles': n, 'vehicles': len(groups), 'source_groups': len(present_groups),
             'counts': dict(counts), 'statuses': dict(statuses), 'elapsed_s': time.time() - started,
             'training_enabled': False, 'physical_gpus': []})
    status(0, 'RUNNING')
    with (args.output / 'vehicles.jsonl').open('x') as log, ProcessPoolExecutor(max_workers=args.workers,
            initializer=initialize, initargs=(str(args.output), str(args.generator_tools))) as pool:
        for n, row in enumerate(pool.map(audit_group, sorted(groups.items()), chunksize=1), 1):
            statuses[row['status']] += 1
            if row['status'] == 'COMPLETE':
                measured = {key: row[key] for key in ['clips', 'emitted_anchors', 'natural_inputs',
                    'unique_source_observation_keys', 'cross_clip_duplicate_key_groups', 'cross_clip_extra_observations',
                    'cross_role_duplicate_key_groups', 'cross_date_duplicate_key_groups', 'sensor_frame_clip_instances',
                    'unique_sensor_frame_keys', 'cross_clip_shared_frame_groups', 'cross_role_shared_frame_groups', 'cross_date_shared_frame_groups']}
                counts.update(measured)
                for role, values in row['role_counts'].items():roles[role].update(values)
            log.write(json.dumps(row) + '\n');log.flush();status(n, 'RUNNING')
    accounting = counts['emitted_anchors'] == anchors['expected_emitted_anchors'] and counts['natural_inputs'] == anchors['counts']['natural_input_paths']
    complete = accounting and not statuses['FAILED'] and len(groups) == statuses['COMPLETE']
    save(args.output / 'summary.json', {'status': 'COMPLETE' if complete else 'FAILED', 'counts': dict(counts),
         'statuses': dict(statuses), 'source_roles': {k: dict(v) for k, v in roles.items()},
         'natural_manifests': dict(manifest_counts), 'canonical_events_by_role': dict(event_counts),
         'canonical_events': len(events), 'unique_positive_candidate_members': len(members),
         'fixed_lead_associations': dict(associations), 'source_role_crossings': counts['cross_role_shared_frame_groups'],
         'isolation_passed': counts['cross_role_shared_frame_groups'] == 0 and counts['cross_role_duplicate_key_groups'] == 0,
         'source_groups': len(present_groups), 'vehicles': len(groups),
         'accounting_matches': accounting, 'pretraining_overlap': 'Not established; downstream source-role audit only',
         'elapsed_s': time.time() - started})
    status(len(groups), 'COMPLETE' if complete else 'FAILED')
    if not complete:raise RuntimeError('Full source isolation audit failed')
    print(json.dumps({'status': 'COMPLETE', 'anchors': counts['emitted_anchors'],
                      'cross_clip_duplicate_keys': counts['cross_clip_duplicate_key_groups']}))


if __name__ == '__main__':main()
