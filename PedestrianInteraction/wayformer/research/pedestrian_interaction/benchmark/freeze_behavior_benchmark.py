"""Audit complete motion/context labels and publish a source-bound benchmark release."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save


def component_path(root, item):
    return root / 'code/peanut' / item['peanut_relative'] if 'peanut_relative' in item else root / item['project_relative']


def validate_anchor_arrays(motion, region):
    for key in ('track_id', 'timestamp_us', 'natural_receipt_rows'):
        if not np.array_equal(motion[key], region[key]):raise ValueError('Motion/context anchor identity differs: ' + key)
    n = len(motion['track_id'])
    if motion['event_labels'].shape != (n, 2, 3, 4) or region['region_event_labels'].shape != (n, 2, 3, 4):
        raise ValueError('Unexpected motion/context label axes')
    if motion['trajectory_eligible'].shape != (n, 3) or region['region_context_coverage'].shape != (n, 3, 4):
        raise ValueError('Unexpected coverage axes')
    for labels, coverage in [(motion['event_labels'], motion['event_context_coverage'][:, :, None]),
                              (region['region_event_labels'], region['region_context_coverage'])]:
        if not np.isin(labels, [-1, 0, 1]).all():raise ValueError('Non-binary reference label')
        if np.any((labels != -1) & ~coverage[:, None]):raise ValueError('Reference label lacks complete context')
    return dict(emitted_anchors=n, natural_inputs=len(motion['natural_receipt_rows']))


def audit_shard(entry):
    motion, region, geometry = entry['motion'], entry['region'], entry['geometry']
    for row, path, checksum in [(motion, 'sidecar_path', 'sidecar_sha256'), (region, 'sidecar_path', 'sidecar_sha256'),
                                (geometry, 'context_path', 'context_sha256')]:
        if digest(Path(row[path])) != row[checksum]:raise ValueError('Released sidecar bytes changed: ' + row[path])
    if region['parent_anchor_sha256'] != motion['sidecar_sha256'] or region['geometry_context_sha256'] != geometry['context_sha256']:
        raise ValueError('Region label lineage differs')
    with np.load(motion['sidecar_path'], allow_pickle=False) as z:ma = {k: z[k] for k in z.files}
    with np.load(region['sidecar_path'], allow_pickle=False) as z:ra = {k: z[k] for k in z.files}
    counts = validate_anchor_arrays(ma, ra)
    if str(ra['receipt_sha256']) != motion['receipt_sha256'] or str(ra['parent_anchor_sha256']) != motion['sidecar_sha256']:
        raise ValueError('Embedded sidecar source binding differs')
    for category, association in entry['associations']:
        if association['status'] != 'MATCHED':continue
        row = association['receipt_row']
        if (not 0 <= row < len(ma['track_id']) or ma['track_id'][row] != association['track_id'] or
                ma['timestamp_us'][row] != association['anchor_timestamp_us']):raise ValueError('Fixed-lead anchor does not match its actual source sidecar row')
        if not np.array_equal(ma['trajectory_eligible'][row], association['trajectory_eligible']):raise ValueError('Fixed-lead trajectory eligibility differs')
        if category == 'motion':coverage = ma['event_context_coverage'][row]
        else:
            kind = list(ra['region_event_types']).index(association['event_type'])
            coverage = ra['region_context_coverage'][row, :, kind]
        if not np.array_equal(coverage, association['event_context_coverage']):raise ValueError('Fixed-lead contextual eligibility differs')
        counts['matched_associations_verified'] = counts.get('matched_associations_verified', 0) + 1
    result = dict(clip=entry['clip'], role=entry['role'], source_group=entry['source_group'], counts=counts,
        motion_sidecar_path=motion['sidecar_path'], motion_sidecar_sha256=motion['sidecar_sha256'],
        region_sidecar_path=region['sidecar_path'], region_sidecar_sha256=region['sidecar_sha256'],
        geometry_context_path=geometry['context_path'], geometry_context_sha256=geometry['context_sha256'],
        receipt_path=motion['receipt_path'], receipt_sha256=motion['receipt_sha256'],
        natural_manifest_offset=motion['role_manifest_offset'])
    return result


def read_complete_clips(path):
    result = {}
    for line in path.open():
        row = json.loads(line)
        if row['status'] != 'COMPLETE':continue
        if row['clip'] in result:raise ValueError('Duplicate released source clip')
        result[row['clip']] = row
    return result


def validate_event(event, clip_roles, required):
    if any(key not in event for key in required):raise ValueError('Event schema incomplete')
    if (event['source_role'], event['source_group']) != clip_roles[event['clip']]:raise ValueError('Event crosses source role')
    if not event['event_time_lower_us'] <= event['event_time_us'] <= event['event_time_upper_us']:raise ValueError('Invalid observed event interval')
    if event['evidence_level'] != 'E0':raise ValueError('Automatic event evidence was promoted')
    if event['quality_stratum'] not in ('multi_frame_supported', 'limited_support'):raise ValueError('Unknown event quality stratum')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['project-root', 'protocol', 'anchors', 'motion-references', 'geometry', 'regions', 'isolation', 'prediction-audit', 'output']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4);args = parser.parse_args();started = time.time()
    summaries = {name: json.loads((getattr(args, name) / 'summary.json').read_text())
                 for name in ['anchors', 'motion_references', 'geometry', 'regions', 'isolation', 'prediction_audit']}
    if any(s['status'] != 'COMPLETE' for s in summaries.values()):raise ValueError('Unfinished benchmark parent')
    if not summaries['isolation']['isolation_passed'] or not summaries['prediction_audit']['weights_unchanged']:
        raise ValueError('Source isolation or frozen weight audit failed')
    protocol = json.loads(args.protocol.read_text())
    if protocol['status'] != 'FROZEN_FOR_BENCHMARK' or 'scene_geometry' not in protocol['components']:raise ValueError('Frozen full behavior protocol required')
    root = args.project_root;components = {}
    for name, item in protocol['components'].items():
        path = component_path(root, item)
        if digest(path) != item['sha256']:raise ValueError('Frozen benchmark component changed: ' + name)
        components[name] = dict(path=str(path), sha256=item['sha256'])
    schema = json.loads(Path(components['schema']['path']).read_text())
    region_protocol = json.loads((args.regions / 'protocol.json').read_text())
    geometry_protocol = json.loads((args.geometry / 'protocol.json').read_text())
    if region_protocol['protocol_sha256'] != digest(args.protocol) or geometry_protocol['config_sha256'] != components['scene_geometry']['sha256']:
        raise ValueError('Environment label protocol lineage differs')
    if region_protocol['anchor_summary_sha256'] != digest(args.anchors / 'summary.json') or region_protocol['geometry_summary_sha256'] != digest(args.geometry / 'summary.json'):
        raise ValueError('Environment label parent lineage differs')
    anchors = json.loads((args.anchors / 'manifest_shards.json').read_text())
    if anchors['status'] != 'COMPLETE':raise ValueError('Anchor shard registry unfinished')
    geometry = read_complete_clips(args.geometry / 'clips.jsonl');regions = read_complete_clips(args.regions / 'clips.jsonl')
    by_clip = {s['clip']: s for s in anchors['shards']}
    if len(by_clip) != len(anchors['shards']) or set(by_clip) != set(geometry) or set(by_clip) != set(regions):
        raise ValueError('Motion/geometry/region source coverage differs')
    associations_by_clip = defaultdict(list)
    for category, folder in [('motion', args.anchors), ('environment', args.regions)]:
        for line in (folder / 'event_anchors.jsonl').open():
            association = json.loads(line);associations_by_clip[association['clip']].append((category, association))
    entries = [];clip_roles = {}
    for clip, motion in by_clip.items():
        g, region = geometry[clip], regions[clip]
        role, group = motion['role'], motion['source_group'];clip_roles[clip] = (role, group)
        if any((r['role'], r['source_group']) != (role, group) for r in (g, region)):raise ValueError('Source role differs between sidecars')
        entries.append(dict(clip=clip, role=role, source_group=group, motion=motion, geometry=g, region=region, associations=associations_by_clip[clip]))
    args.output.mkdir(parents=True, exist_ok=False);counts = Counter();role_counts = {};shards = []
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for n, record in enumerate(pool.map(audit_shard, entries, chunksize=4), 1):
            shards.append(record);counts.update(record['counts']);role_counts.setdefault(record['role'], Counter()).update(record['counts'])
            if n % 100 == 0 or n == len(entries):save(args.output / 'status.json', dict(status='RUNNING', phase='all_source_sidecar_audit',
                completed_clips=n, expected_clips=len(entries), counts=dict(counts), elapsed_s=time.time() - started, training_enabled=False, physical_gpus=[]))
    if counts['emitted_anchors'] != summaries['anchors']['counts']['emitted_anchors'] or counts['natural_inputs'] != summaries['anchors']['counts']['natural_input_paths']:
        raise ValueError('Released anchor totals differ')
    save(args.output / 'source_shards_v1.json', dict(status='FROZEN', shards=shards))
    event_roles = {};event_counts = Counter();unknown_counts = Counter();files = {}
    for category, folder in [('motion', args.motion_references), ('environment', args.geometry)]:
        for name in ['events', 'uncertain']:
            source = folder / (name + '.jsonl');destination = args.output / (category + '_' + name + '_v1.jsonl')
            with source.open() as inp, destination.open('x') as out:
                for line in inp:
                    event = json.loads(line)
                    if name == 'events':
                        required = schema['event_required'] + (schema['environment_required'] if category == 'environment' else [])
                        validate_event(event, clip_roles, required)
                        if event['event_id'] in event_roles:raise ValueError('Duplicate released event ID')
                        event_roles[event['event_id']] = event;event_counts[event['source_role'] + '/' + event['event_type'] + '/' + event['quality_stratum']] += 1
                    else:
                        event.setdefault('candidate_occurrence_id', event['event_id'])
                        event.setdefault('uncertain_event_types', [event['event_type']])
                        if any(key not in event for key in schema['uncertain_required']):raise ValueError('Uncertain candidate schema incomplete')
                        if (event['source_role'], event['source_group']) != clip_roles[event['clip']]:raise ValueError('Unknown candidate crosses source role')
                        unknown_counts[event['source_role'] + '/' + event['event_type']] += 1
                    out.write(json.dumps(event, allow_nan=False) + '\n')
            files[category + '_' + name] = dict(path=str(destination), sha256=digest(destination))
    associations = Counter();unique = set();lead_values = protocol['fixed_lead_anchors']['lead_s']
    with (args.output / 'event_anchor_associations_v1.jsonl').open('x') as out:
        for folder in [args.anchors, args.regions]:
            for line in (folder / 'event_anchors.jsonl').open():
                a = json.loads(line);e = event_roles[a['event_id']];key = (a['event_id'], a['requested_lead_s'])
                if key in unique or a['requested_lead_s'] not in lead_values:raise ValueError('Duplicate or unexpected event lead association')
                unique.add(key)
                if any(a[k] != e[k] for k in ['clip', 'track_id', 'event_type', 'source_role', 'quality_stratum']):raise ValueError('Event lead association source differs')
                if a['status'] == 'MATCHED':
                    # Restore exact receipt identity without recomputing the trajectory inputs.
                    row = a['receipt_row'];parent = by_clip[a['clip']]
                    if not 0 <= row < regions[a['clip']]['counts']['emitted_anchors']:raise ValueError('Event receipt row out of range')
                    if not -5000 <= a['anchor_match_error_us'] <= 5000:raise ValueError('Event anchor time matching failed')
                    if a['anchor_timestamp_us'] - (e['event_time_us'] - round(a['requested_lead_s'] * 1e6)) != a['anchor_match_error_us']:
                        raise ValueError('Fixed-lead requested time differs')
                    if abs(a['actual_lead_lower_s'] - (e['event_time_lower_us'] - a['anchor_timestamp_us']) / 1e6) > 1e-9 or abs(a['actual_lead_upper_s'] - (e['event_time_upper_us'] - a['anchor_timestamp_us']) / 1e6) > 1e-9:
                        raise ValueError('Fixed-lead interval differs')
                    a['eligibility_by_horizon'] = [dict(horizon_s=h, trajectory=bool(t), event_context=bool(c), event_inside_query=bool(i))
                        for h, t, c, i in zip(protocol['observation']['trajectory_horizons_s'], a['trajectory_eligible'], a['event_context_coverage'], a['event_inside_query'])]
                elif a['status'] != 'MISSING_EMITTED_ANCHOR':raise ValueError('Unknown lead association status')
                associations[a['source_role'] + '/' + a['status']] += 1;out.write(json.dumps(a, allow_nan=False) + '\n')
    if len(unique) != len(event_roles) * len(lead_values):raise ValueError('Incomplete fixed-lead association coverage')
    files['event_anchor_associations'] = dict(path=str(args.output / 'event_anchor_associations_v1.jsonl'), sha256=digest(args.output / 'event_anchor_associations_v1.jsonl'))
    files['source_shards'] = dict(path=str(args.output / 'source_shards_v1.json'), sha256=digest(args.output / 'source_shards_v1.json'))
    parent_evidence = {name: dict(path=str(getattr(args, name) / 'summary.json'), sha256=digest(getattr(args, name) / 'summary.json')) for name in summaries}
    manifest = dict(status='FROZEN_FOR_BENCHMARK', version='pedestrian_behavior_benchmark_v1_20261030',
        protocol=dict(path=str(args.protocol), sha256=digest(args.protocol), version=protocol['version']), components=components,
        counts=dict(counts), source_clips=len(entries), source_roles={k: dict(v) for k, v in role_counts.items()},
        natural_manifests=summaries['anchors']['manifests'], event_counts=dict(event_counts), uncertain_counts=dict(unknown_counts),
        fixed_lead_associations=dict(associations), files=files, parent_evidence=parent_evidence,
        pretraining_overlap=summaries['isolation']['pretraining_overlap'],
        source_isolation=dict(cross_role_duplicate_observation_keys=0, cross_role_shared_sensor_frames=0,
                              within_role_duplicates='Preserved with complete source audit ledgers; compare observation-key reweighting in P09'),
        layout=dict(motion_labels='Parent motion sidecar event_labels [anchor,quality_scope,horizon,event_type]',
                    region_labels='Region sidecar region_event_labels [anchor,quality_scope,horizon,event_type]',
                    source_id='clip + track_id + timestamp_us; receipt_row joins source paths; natural_receipt_rows joins natural manifest offsets',
                    evidence_grade='E0 observed-position automatic geometry'),
        optimizer_steps=0, training_enabled=False, body_branch_enabled=False, elapsed_s=time.time() - started)
    save(args.output / 'manifest_v1.json', manifest)
    audit = dict(status='COMPLETE', passed=True, complete_source_sidecars=len(shards), **dict(counts),
        canonical_motion_events=summaries['isolation']['canonical_events'], environment_events=sum(v for k, v in event_counts.items() if k.split('/')[1] not in ['start', 'stop', 'turn', 'reverse']),
        total_events=len(event_roles), fixed_lead_associations=len(unique), cross_role_observation_overlap=0, cross_role_sensor_frame_overlap=0,
        label_axes_and_coverage_verified=True, all_sidecar_bytes_verified=True, event_and_context_schema_verified=True,
        manifest_sha256=digest(args.output / 'manifest_v1.json'), elapsed_s=time.time() - started)
    save(args.output / 'split_audit_v1.json', audit);save(args.output / 'summary.json', audit);save(args.output / 'status.json', audit);print(json.dumps(audit))


if __name__ == '__main__':main()
