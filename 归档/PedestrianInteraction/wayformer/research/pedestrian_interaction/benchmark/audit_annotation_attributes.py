"""Join raw annotation provenance fields to every calibration target observation."""
import argparse
from collections import Counter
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

WORKER = {}
FIELDS = ['occluded', 'merged_occluded', 'R8_occluded', 'R5_occluded']
COLUMNS = FIELDS + ['num_lidar_pts', 'bbox_timestamp_offset_s', 'bbox_timestamp_raw', 'valid', 'adjustment_xy_norm_m']


def value_at(frame, name, index, count, missing):
    values = frame.get(name)
    if not isinstance(values, list) or len(values) != count:
        return missing
    value = values[index]
    return float(value) if isinstance(value, (int, float, bool)) and np.isfinite(value) else missing


def clock_offset_s(raw_clock, source_timestamp_us, divisor):
    scale = divisor / 1e6
    if scale != int(scale):
        raise ValueError('Clock unit must support integer conversion from microseconds')
    return (int(raw_clock) - int(source_timestamp_us) * int(scale)) / divisor


def initialize(config, source_by_clip, generator_tools, output):
    sys.path.insert(0, generator_tools)
    import desay_wayformer_json_generator as upstream
    WORKER.update(config=config, sources=source_by_clip, upstream=upstream, output=Path(output))


def audit_clip(entry):
    try:
        return audit_clip_impl(entry)
    except Exception:
        return {'clip': entry['clip'], 'status': 'FAILED', 'error': traceback.format_exc()}


def audit_clip_impl(entry):
    if entry['role'] != 'calibration' or entry['status'] != 'MATCHED':
        return {'clip': entry['clip'], 'status': 'NOT_OPENED_' + entry['role']}
    if not entry.get('counts', {}).get('target_observations', 0):
        return {'clip': entry['clip'], 'status': 'COMPLETE_EMPTY', 'counts': {}}
    cache = Path(entry['cache_path'])
    if digest(cache) != entry['cache_sha256']:
        raise ValueError('Original state cache changed')
    with np.load(cache, allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
        if str(z['receipt_sha256']) != entry['receipt_sha256']:
            raise ValueError('Wrong cache receipt')
    paths = WORKER['upstream'].build_clip_paths_from_entry(Path(WORKER['sources'][entry['clip']]), Path('/unused_attribute_audit'))
    raw = paths.labels_path.read_bytes()
    import hashlib
    if hashlib.sha256(raw).hexdigest() != entry['label_sha256']:
        raise ValueError('Original label file changed')
    labels = json.loads(raw)
    attributes = np.full((len(times), len(COLUMNS)), np.nan)
    raw_clocks = np.full(len(times), -1, dtype=np.int64)
    attributes[:, :5], attributes[:, 7] = -1, -1
    by_time = {}
    for i, (stamp, tid) in enumerate(zip(times, ids)):
        if stamp % 1000:
            raise ValueError('Cache timestamps are not integer source milliseconds')
        by_time.setdefault(int(stamp // 1000), []).append((i, int(tid)))
    matched = 0
    for stamp_ms, wanted in by_time.items():
        frame = labels.get(str(stamp_ms))
        if frame is None:
            raise ValueError('Cached source frame absent')
        track_ids = frame['tracking_id']
        positions = {int(tid): i for i, tid in enumerate(track_ids)}
        for row, tid in wanted:
            if tid not in positions:
                raise ValueError('Cached target absent from original frame')
            i = positions[tid]
            for column, field in enumerate(FIELDS):
                attributes[row, column] = value_at(frame, field, i, len(track_ids), -1)
            attributes[row, 4] = value_at(frame, 'num_lidar_pts', i, len(track_ids), -1)
            clock = value_at(frame, 'bbox_timestamp', i, len(track_ids), np.nan)
            if np.isfinite(clock) and clock > 0:
                attributes[row, 6] = clock
                raw_clocks[row] = int(frame['bbox_timestamp'][i])
                attributes[row, 5] = clock_offset_s(raw_clocks[row], times[row], WORKER['config']['bbox_timestamp_divisor'])
            attributes[row, 7] = value_at(frame, 'valid', i, len(track_ids), -1)
            if len(frame.get('adj_bboxes', [])) == len(track_ids) and len(frame.get('bboxes', [])) == len(track_ids):
                attributes[row, 8] = float(np.linalg.norm(np.asarray(frame['adj_bboxes'][i][:2]) - np.asarray(frame['bboxes'][i][:2])))
            matched += 1
    if matched != len(times):
        raise ValueError('Attribute accounting differs from source cache')
    counts = Counter(observations=len(times), emitted=int((state[:, -1] > 0).sum()))
    codes = {}
    for column, field in enumerate(FIELDS):
        codes[field] = dict(Counter(str(int(v)) for v in attributes[:, column]))
    counts['lidar_point_count_positive'] = int((attributes[:, 4] > 0).sum())
    counts['lidar_point_count_zero'] = int((attributes[:, 4] == 0).sum())
    counts['lidar_point_count_negative_or_missing'] = int((attributes[:, 4] < 0).sum())
    age = attributes[:, 5]
    known_age = np.isfinite(age)
    age_hist = np.histogram(age[known_age], WORKER['config']['timestamp_offset_edges_s'])[0]
    counts['bbox_clock_known'] = int(known_age.sum())
    counts['bbox_clock_offset_underflow'] = int((age[known_age] < WORKER['config']['timestamp_offset_edges_s'][0]).sum())
    counts['bbox_clock_offset_overflow'] = int((age[known_age] > WORKER['config']['timestamp_offset_edges_s'][-1]).sum())
    counts['bbox_clock_positive_gt_tolerance'] = int((known_age & (age > WORKER['config']['timestamp_tolerance_s'])).sum())
    counts['bbox_clock_negative_beyond_tolerance'] = int((known_age & (age < -WORKER['config']['timestamp_tolerance_s'])).sum())
    adjacent = (ids[1:] == ids[:-1]) & (np.diff(times) <= round(WORKER['config']['max_source_gap_s'] * 1e6))
    later = np.flatnonzero(adjacent) + 1
    speeds = np.linalg.norm(state[later, :2] - state[later - 1, :2], axis=1) / ((times[later] - times[later - 1]) / 1e6)
    raw_code = attributes[:, 0]
    mapped = np.where(raw_code == 0, 0, np.where(raw_code == 1, 1, np.where(raw_code < 0, 2, 3)))
    pair = mapped[later - 1] * 4 + mapped[later]
    joint = np.histogram2d(pair, speeds, bins=[np.arange(17) - .5, WORKER['config']['step_speed_edges_mps']])[0].astype(np.int64)
    counts['adjacent_pairs'] = len(later)
    output = WORKER['output'] / 'attributes' / (entry['clip'].replace('/', '__') + '.npz')
    np.savez_compressed(output, track_id=ids, timestamp_us=times, attributes=attributes,
                        bbox_timestamp_raw_integer=raw_clocks,
                        columns=np.asarray(COLUMNS), original_cache_sha256=np.asarray(entry['cache_sha256']),
                        source_label_sha256=np.asarray(entry['label_sha256']))
    return {'clip': entry['clip'], 'status': 'COMPLETE', 'counts': dict(counts), 'raw_codes': codes,
            'timestamp_offset_histogram': age_hist.tolist(), 'occlusion_pair_step_speed_histogram': joint.tolist(),
            'attributes_path': str(output), 'attributes_sha256': digest(output),
            'source_label_path': str(paths.labels_path), 'source_label_sha256': entry['label_sha256'],
            'cache_sha256': entry['cache_sha256']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('profile-index', 'quality-index', 'reservation', 'split-policy', 'source-manifest', 'generator-tools', 'config', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    config, policy, reservation = json.loads(args.config.read_text()), json.loads(args.split_policy.read_text()), json.loads(args.reservation.read_text())
    for key, path in [('profile_index_sha256', args.profile_index), ('quality_index_sha256', args.quality_index), ('policy_sha256', args.split_policy)]:
        if reservation[key] != digest(path):raise ValueError('Reservation binding differs')
    sys.path.insert(0, str(args.generator_tools))
    import desay_wayformer_json_generator as upstream
    sources = {'/'.join(upstream.extract_clip_parts(Path(line.strip()))): line.strip()
               for line in args.source_manifest.read_text().splitlines() if line.strip() and not line.lstrip().startswith('#')}
    quality = {}
    for line in args.quality_index.open():
        row = json.loads(line)
        if row['status'] == 'MATCHED':quality[row['clip']] = {'group': row['group'], 'split': row['split']}
    entries = []
    for line in args.profile_index.open():
        row = json.loads(line)
        entry = {k: row[k] for k in ('clip', 'status', 'counts', 'cache_path', 'cache_sha256', 'receipt_sha256') if k in row}
        if row['status'] == 'MATCHED':
            q = quality[row['clip']];role = source_role(q['group'], q['split'], policy)
            if role != reservation['groups'][q['group']]['role']:raise ValueError('Wrong source role')
            entry.update(role=role, label_sha256=row['source_hashes']['labels'])
        else:entry['role'] = 'generation_failure'
        entries.append(entry)
    args.output.mkdir(parents=True, exist_ok=False);(args.output / 'attributes').mkdir()
    save(args.output / 'protocol.json', {'config': config, 'attribute_columns': COLUMNS,
         'raw_flag_semantics': 'Preserved raw codes; producer semantics not established by consumer repositories',
         'bbox_clock_interpretation': 'Nanosecond conversion assumption; original raw values retained',
         'source_manifest_sha256': digest(args.source_manifest), 'reservation_sha256': digest(args.reservation),
         'profile_index_sha256': digest(args.profile_index), 'started_at': datetime.datetime.now(datetime.timezone.utc).isoformat()})
    started = time.time();statuses, counts = Counter(), Counter()
    codes = {name: Counter() for name in FIELDS}
    age = np.zeros(len(config['timestamp_offset_edges_s']) - 1, dtype=np.int64)
    joint = np.zeros((16, len(config['step_speed_edges_mps']) - 1), dtype=np.int64)
    def status(i, state):
        save(args.output / 'status.json', {'status': state, 'completed_clips': i, 'snapshot_entries': len(entries),
             'statuses': dict(statuses), 'counts': dict(counts), 'elapsed_s': time.time() - started, 'training_enabled': False})
    status(0, 'RUNNING')
    with (args.output / 'clips.jsonl').open('x') as log, ProcessPoolExecutor(max_workers=config['workers'],
            initializer=initialize, initargs=(config, sources, str(args.generator_tools), str(args.output))) as pool:
        for i, row in enumerate(pool.map(audit_clip, entries, chunksize=1), 1):
            statuses[row['status']] += 1;counts.update(row.get('counts', {}))
            if row['status'] == 'COMPLETE':
                for name in FIELDS:codes[name].update(row['raw_codes'][name])
                age += row['timestamp_offset_histogram'];joint += row['occlusion_pair_step_speed_histogram']
            log.write(json.dumps(row) + '\n');log.flush()
            if i % 25 == 0 or i == len(entries):status(i, 'RUNNING')
    expected = sum(e.get('counts', {}).get('target_observations', 0) for e in entries if e['role'] == 'calibration')
    complete = counts['observations'] == expected and not statuses['FAILED']
    save(args.output / 'summary.json', {'status': 'COMPLETE' if complete else 'FAILED', 'statuses': dict(statuses),
         'counts': dict(counts), 'raw_codes': {k: dict(v) for k, v in codes.items()},
         'timestamp_offset_histogram': age.tolist(), 'occlusion_pair_step_speed_histogram': joint.tolist(),
         'expected_observations': expected, 'accounting_matches': counts['observations'] == expected,
         'held_out_caches_opened': 0, 'elapsed_s': time.time() - started})
    status(len(entries), 'COMPLETE' if complete else 'FAILED')
    if not complete:raise RuntimeError('Raw annotation attribute audit failed')
    print(json.dumps({'status': 'COMPLETE', 'observations': counts['observations']}))


if __name__ == '__main__':
    main()
