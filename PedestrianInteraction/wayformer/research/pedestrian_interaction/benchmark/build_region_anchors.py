"""Release contextual event labels for every existing emitted source anchor."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import traceback
import numpy as np
from calibrate_event_features import digest, save
from motion_events import match_queries
from reference_events import event_labels_for_anchors

KINDS = ('crosswalk_entry', 'road_area_entry', 'ego_route_corridor_entry', 'geometric_conflict_candidate')
FIELDS = ('crosswalk_signed_distance_m', 'road_area_signed_distance_m', 'recorded_ego_route_clearance_m', 'instantaneous_ego_clearance_m')
WORKER = {}


def complete_geometry_context(times, values_known, anchors, horizons, history_s, guard_s, tolerance_us):
    times = np.asarray(times, dtype=np.int64);known = np.asarray(values_known, dtype=bool)
    if known.shape != (len(times),) or np.any(np.diff(times) <= 0):raise ValueError('Invalid geometry coverage timeline')
    result = np.zeros((len(anchors), len(horizons)), dtype=bool)
    if not len(times):return result
    start, start_valid = match_queries(times, anchors - round(history_s * 1e6), tolerance_us)
    missing = np.r_[0, np.cumsum(~known)]
    for j, horizon in enumerate(horizons):
        end, end_valid = match_queries(times, anchors + round((horizon + guard_s) * 1e6), tolerance_us)
        result[:, j] = start_valid & end_valid & (end >= start) & ((missing[end + 1] - missing[start]) == 0)
    return result


def region_binary_labels(anchors, coverage, horizons, events, uncertain):
    result = np.full((len(anchors), 2, len(horizons), len(KINDS)), -1, dtype=np.int8)
    supported = [e for e in events if e['quality_stratum'] == 'multi_frame_supported']
    limited = [e for e in events if e['quality_stratum'] != 'multi_frame_supported']
    for scope, positive, unknown in [(0, events, uncertain), (1, supported, uncertain + limited)]:
        for h, horizon in enumerate(horizons):
            for k, kind in enumerate(KINDS):
                values = event_labels_for_anchors(anchors, horizon, kind, positive, unknown, coverage[:, h, k], allowed_kinds=KINDS)
                values[~coverage[:, h, k]] = -1;result[:, scope, h, k] = values
    return result


def initialize(protocol, output):WORKER.update(protocol=protocol, output=Path(output))


def anchor_clip(entry):
    try:return anchor_clip_impl(entry)
    except Exception:return dict(clip=entry['clip'], status='FAILED', error=traceback.format_exc())


def anchor_clip_impl(entry):
    parent, geometry = entry['anchors'], entry['geometry'];protocol = WORKER['protocol']
    if digest(Path(parent['sidecar_path'])) != parent['sidecar_sha256']:raise ValueError('Motion anchor sidecar changed')
    if digest(Path(geometry['context_path'])) != geometry['context_sha256']:raise ValueError('Geometry context changed')
    with np.load(parent['sidecar_path'], allow_pickle=False) as z:
        ids, times = z['track_id'], z['timestamp_us'];trajectory = z['trajectory_eligible'];event_coverage = z['event_context_coverage']
        natural = z['natural_receipt_rows'];receipt_hash = str(z['receipt_sha256'])
    if receipt_hash != parent['receipt_sha256']:raise ValueError('Anchor receipt binding changed')
    with np.load(geometry['context_path'], allow_pickle=False) as z:
        context_ids, context_times = z['track_id'], z['timestamp_us']
        known = np.column_stack([np.isfinite(z[key]) for key in FIELDS])
    n = len(ids);horizons = protocol['observation']['event_query_horizons_s'];tolerance = round(protocol['observation']['time_tolerance_s'] * 1e6)
    coverage = np.zeros((n, len(horizons), len(KINDS)), dtype=bool);labels = np.full((n, 2, len(horizons), len(KINDS)), -1, dtype=np.int8)
    starts = np.r_[0, np.flatnonzero(context_ids[1:] != context_ids[:-1]) + 1] if len(context_ids) else np.empty(0, dtype=np.int64)
    spans = {int(context_ids[a]): (a, b) for a, b in zip(starts, np.r_[starts[1:], len(context_ids)])}
    rows_by_track, events, uncertain = defaultdict(list), defaultdict(list), defaultdict(list)
    for i, tid in enumerate(ids):rows_by_track[int(tid)].append(i)
    for e in entry['events']:events[e['track_id']].append(e)
    for e in entry['uncertain']:uncertain[e['track_id']].append(e)
    for tid, indexes in rows_by_track.items():
        first, last = spans[tid];rows = np.asarray(indexes, dtype=np.int64);anchors = times[rows]
        at, valid = match_queries(context_times[first:last], anchors, tolerance)
        if not valid.all() or not np.array_equal(context_times[first:last][at], anchors):raise ValueError('Anchor absent from source geometry')
        for k in range(len(KINDS)):
            coverage[rows, :, k] = complete_geometry_context(context_times[first:last], known[first:last, k], anchors, horizons,
                protocol['observation']['history_s'], protocol['observation']['event_confirmation_context_s'], tolerance) & event_coverage[rows]
        labels[rows] = region_binary_labels(anchors, coverage[rows], horizons, events[tid], uncertain[tid])
    path = WORKER['output'] / 'sidecars' / (entry['clip'].replace('/', '__') + '.npz')
    np.savez_compressed(path, track_id=ids, timestamp_us=times, region_context_coverage=coverage, region_event_labels=labels,
        natural_receipt_rows=natural, receipt_sha256=np.asarray(receipt_hash), parent_anchor_sha256=np.asarray(parent['sidecar_sha256']),
        geometry_context_sha256=np.asarray(geometry['context_sha256']), region_event_types=np.asarray(KINDS))
    counts = Counter(emitted_anchors=n, natural_inputs=len(natural), supported_events=len(entry['events']), unresolved_events=len(entry['uncertain']))
    for h, horizon in enumerate(horizons):
        for k, kind in enumerate(KINDS):
            counts[f'context/{horizon:g}s/{kind}'] = int(coverage[:, h, k].sum())
            for scope, word in enumerate(['all_automatic', 'multi_frame_supported']):
                values = labels[:, scope, h, k]
                for code, meaning in [(1, 'positive'), (0, 'negative'), (-1, 'unknown')]:counts[f'{word}/{horizon:g}s/{kind}/{meaning}'] = int((values == code).sum())
    associations = []
    for event in entry['events']:
        indexes = np.asarray(rows_by_track.get(event['track_id'], []), dtype=np.int64)
        ordered = indexes[np.argsort(times[indexes])];kind = KINDS.index(event['event_type'])
        for lead in protocol['fixed_lead_anchors']['lead_s']:
            association = dict(event_id=event['event_id'], clip=entry['clip'], track_id=event['track_id'], event_type=event['event_type'],
                source_role=entry['role'], quality_stratum=event['quality_stratum'], requested_lead_s=lead)
            wanted = event['event_time_us'] - round(lead * 1e6)
            if len(ordered):at, valid = match_queries(times[ordered], np.asarray([wanted]), tolerance)
            else:valid = [False]
            if not valid[0]:association['status'] = 'MISSING_EMITTED_ANCHOR';counts['event_anchor_missing'] += 1
            else:
                i = int(ordered[at[0]])
                association.update(status='MATCHED', receipt_row=i, anchor_timestamp_us=int(times[i]), anchor_match_error_us=int(times[i] - wanted),
                    sample_path=f"raw/{entry['clip']}/{int(times[i])}_{event['track_id']}.npz",
                    actual_lead_lower_s=(event['event_time_lower_us'] - times[i]) / 1e6,
                    actual_lead_upper_s=(event['event_time_upper_us'] - times[i]) / 1e6,
                    event_inside_query=[bool(times[i] < event['event_time_lower_us'] and event['event_time_upper_us'] <= times[i] + round(h * 1e6)) for h in horizons],
                    trajectory_eligible=trajectory[i].tolist(), event_context_coverage=coverage[i, :, kind].tolist())
                counts['event_anchor_matched'] += 1
            associations.append(association)
    return dict(clip=entry['clip'], status='COMPLETE', role=entry['role'], source_group=entry['source_group'],
                counts=dict(counts), sidecar_path=str(path), sidecar_sha256=digest(path),
                parent_anchor_path=parent['sidecar_path'], parent_anchor_sha256=parent['sidecar_sha256'],
                geometry_context_path=geometry['context_path'], geometry_context_sha256=geometry['context_sha256'], associations=associations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['geometry', 'anchors', 'protocol', 'output']:parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4);args = parser.parse_args();started = time.time()
    geometry_summary, anchor_summary, protocol = (json.loads(p.read_text()) for p in [args.geometry / 'summary.json', args.anchors / 'summary.json', args.protocol])
    if any(s['status'] != 'COMPLETE' or not s['accounting_matches'] for s in (geometry_summary, anchor_summary)):
        raise ValueError('Complete source geometry and anchors required')
    if geometry_summary['source_scope'] != 'all' or protocol['status'] != 'FROZEN_FOR_BENCHMARK':raise ValueError('Full-source frozen protocol required')
    geometry = {};events, uncertain = defaultdict(list), defaultdict(list)
    for line in (args.geometry / 'clips.jsonl').open():
        row = json.loads(line)
        if row['status'] == 'COMPLETE':geometry[row['clip']] = row
    for name, target in [('events.jsonl', events), ('uncertain.jsonl', uncertain)]:
        for line in (args.geometry / name).open():
            event = json.loads(line);target[event['clip']].append(event)
    entries = []
    for line in (args.anchors / 'clips.jsonl').open():
        row = json.loads(line)
        if row['status'] != 'COMPLETE':continue
        g = geometry[row['clip']]
        if row['role'] != g['role'] or row['source_group'] != g['source_group']:raise ValueError('Source role differs between geometry and anchors')
        entries.append(dict(clip=row['clip'], role=row['role'], source_group=row['source_group'], anchors=row, geometry=g,
                            events=events[row['clip']], uncertain=uncertain[row['clip']]))
    if len(entries) != geometry_summary['statuses']['COMPLETE']:raise ValueError('Context and anchor clips differ')
    args.output.mkdir(parents=True, exist_ok=False);(args.output / 'sidecars').mkdir()
    save(args.output / 'protocol.json', dict(behavior_protocol=protocol, protocol_sha256=digest(args.protocol), region_types=KINDS,
         geometry_summary_sha256=digest(args.geometry / 'summary.json'), anchor_summary_sha256=digest(args.anchors / 'summary.json')))
    counts = Counter();statuses = Counter();roles = defaultdict(Counter)
    with (args.output / 'clips.jsonl').open('x') as log, (args.output / 'event_anchors.jsonl').open('x') as associations, ProcessPoolExecutor(
        max_workers=args.workers, initializer=initialize, initargs=(protocol, str(args.output))) as pool:
        for n, row in enumerate(pool.map(anchor_clip, entries, chunksize=1), 1):
            statuses[row['status']] += 1;counts.update(row.get('counts', {}))
            if row['status'] == 'COMPLETE':
                roles[row['role']].update(row['counts'])
                for association in row['associations']:associations.write(json.dumps(association, allow_nan=False) + '\n')
            log.write(json.dumps({k: v for k, v in row.items() if k != 'associations'}, allow_nan=False) + '\n')
            if n % 50 == 0 or n == len(entries):
                log.flush();associations.flush();save(args.output / 'status.json', dict(status='RUNNING', completed_clips=n, expected_clips=len(entries),
                    counts=dict(counts), statuses=dict(statuses), elapsed_s=time.time() - started, training_enabled=False, physical_gpus=[]))
    expected = anchor_summary['counts']['emitted_anchors'];complete = not statuses['FAILED'] and counts['emitted_anchors'] == expected and statuses['COMPLETE'] == len(entries)
    result = dict(status='COMPLETE' if complete else 'FAILED', source_scope='all', statuses=dict(statuses), counts=dict(counts),
                  source_roles={k: dict(v) for k, v in roles.items()}, expected_anchors=expected, accounting_matches=counts['emitted_anchors'] == expected,
                  elapsed_s=time.time() - started)
    save(args.output / 'summary.json', result);save(args.output / 'status.json', result)
    if not complete:raise RuntimeError('Region anchor labeling incomplete')
    print(json.dumps(result))


if __name__ == '__main__':main()
