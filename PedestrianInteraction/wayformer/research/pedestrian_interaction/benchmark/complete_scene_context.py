"""Release full-source geometry, reusing byte-verified calibration context."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import sys
import time
import traceback
import numpy as np
import audit_scene_geometry as geometry
from calibrate_event_features import digest, save
from event_features import source_role
from region_support import region_event_support

WORKER = {}


def check_reuse_configuration(config, parent):
    ignored = {'version', 'status', 'source_scope', 'quality_policy', 'selection_evidence'}
    keys = set(parent) - ignored
    if any(config.get(key) != parent[key] for key in keys):raise ValueError('Calibration geometry semantics changed')
    if config['status'] != 'FROZEN_FOR_BENCHMARK' or config['source_scope'] != 'all':
        raise ValueError('Frozen full-source geometry configuration required')


def initialize(config, recipe, sources, generator_tools, quality_tools, output, reuse, quality_policy):
    geometry.initialize(config, recipe, sources, generator_tools, quality_tools, output)
    WORKER.update(config=config, reuse=reuse, quality_policy=quality_policy)


def complete_clip(entry):
    try:
        if entry['status'] != 'MATCHED':return dict(clip=entry['clip'], status='NOT_OPENED_generation_failure')
        if entry['role'] == 'calibration':
            row = dict(WORKER['reuse'][entry['clip']])
            if row['status'] != 'COMPLETE' or row['cache_sha256'] != entry['cache_sha256'] or row['source_hashes'] != entry['source_hashes']:
                raise ValueError('Reused calibration context source binding differs')
            if digest(Path(row['context_path'])) != row['context_sha256']:raise ValueError('Reused calibration context bytes changed')
            row['context_origin'] = 'byte_verified_calibration_parent'
        else:
            row = geometry.geometry_clip_impl(entry);row['context_origin'] = 'new_source_computation'
            if row['status'] != 'COMPLETE':raise ValueError('Source geometry computation failed')
        row.update(role=entry['role'], source_group=entry['group'])
        events = row.get('events', []);updated = []
        if events:
            with np.load(row['context_path'], allow_pickle=False) as z:context = {k: z[k] for k in z.files}
            for original in events:
                event = dict(original, source_candidate_id=original['event_id'], source_role=entry['role'], source_group=entry['group'],
                             geometry_config_version=WORKER['config']['version'])
                identity = [entry['clip'], event['track_id'], event['region_family'], event['event_time_lower_us'],
                            event['event_time_upper_us'], WORKER['config']['version']]
                event['event_id'] = hashlib.sha256(json.dumps(identity).encode()).hexdigest()[:24]
                event.update(region_event_support(context, event, WORKER['quality_policy']))
                descriptor = dict(context_path=row['context_path'], context_sha256=row['context_sha256'],
                    map_sha256=row['source_hashes']['map'], sync_sha256=row['source_hashes']['sync'],
                    family=event['region_family'], target_radius_m=event['target_radius_m'],
                    clearance_margin_m=event['clearance_margin_m'], ego_length_m=WORKER['config']['ego_length_m'],
                    ego_width_m=WORKER['config']['ego_width_m'])
                event.update(rule_version=WORKER['config']['version'], canonical_policy_version='one_observed_region_transition_v1',
                    member_candidate_occurrence_ids=[original['event_id']], region_type=event['region_family'],
                    coordinate_frame='source_RTK_world', region_geometry_descriptor=descriptor,
                    region_geometry_sha256=hashlib.sha256(json.dumps(descriptor, sort_keys=True).encode()).hexdigest(),
                    route_or_map_version=dict(map_sha256=descriptor['map_sha256'], sync_sha256=descriptor['sync_sha256']),
                    entry_lower_us=event['event_time_lower_us'], entry_upper_us=event['event_time_upper_us'],
                    geometry_quality=event['quality_stratum'],
                    related_agent_ids=['pedestrian:' + str(event['track_id'])] + (['recorded_ego'] if event['region_family'].startswith('ego_') else []))
                updated.append(event)
        row['events'] = updated;return row
    except Exception:return dict(clip=entry['clip'], status='FAILED', error=traceback.format_exc())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['profile-index', 'quality-index', 'reservation', 'source-policy', 'source-manifest', 'config', 'quality-recipe',
                 'source-config', 'generator-tools', 'quality-tools', 'calibration', 'region-quality-policy', 'output']:
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args();started = time.time()
    config, recipe, reservation, policy, source_config, region_policy = (json.loads(p.read_text()) for p in
        [args.config, args.quality_recipe, args.reservation, args.source_policy, args.source_config, args.region_quality_policy])
    parent_summary = json.loads((args.calibration / 'summary.json').read_text())
    parent_protocol = json.loads((args.calibration / 'protocol.json').read_text())
    if parent_summary['status'] != 'COMPLETE' or parent_summary['held_out_caches_opened']:raise ValueError('Complete calibration context required')
    check_reuse_configuration(config, parent_protocol['config'])
    for key, path in [('profile_index_sha256', args.profile_index), ('quality_index_sha256', args.quality_index), ('policy_sha256', args.source_policy)]:
        if reservation[key] != digest(path):raise ValueError('Frozen source reservation changed')
    if (source_config['od_frame'] != config['source_box_frame'] or source_config['dt'] != config['dt_s'] or
            source_config['time_tolerance_s'] != config['time_tolerance_s']):raise ValueError('Source coordinates or time convention changed')
    if digest(args.source_manifest) != parent_protocol['source_manifest_sha256']:raise ValueError('Source manifest changed')
    reuse = {}
    for line in (args.calibration / 'clips.jsonl').open():
        row = json.loads(line)
        if row['status'] == 'COMPLETE':reuse[row['clip']] = dict(row, events=[])
    for line in (args.calibration / 'region_candidates.jsonl').open():
        event = json.loads(line);reuse[event['clip']]['events'].append(event)
    if len(reuse) != parent_summary['statuses']['COMPLETE']:raise ValueError('Calibration reuse index incomplete')
    quality = {}
    for line in args.quality_index.open():
        row = json.loads(line)
        if row['status'] == 'MATCHED':quality[row['clip']] = {k: row[k] for k in ('group', 'split')}
    entries = []
    for line in args.profile_index.open():
        row = json.loads(line);entry = {k: row[k] for k in ('clip', 'status', 'counts', 'cache_path', 'cache_sha256', 'receipt_sha256') if k in row}
        if row['status'] == 'MATCHED':
            q = quality[row['clip']];role = source_role(q['group'], q['split'], policy)
            if role != reservation['groups'][q['group']]['role']:raise ValueError('Source role changed')
            entry.update(role=role, group=q['group'], source_hashes={k: row['source_hashes'][k] for k in ('map', 'sync', 'labels')})
        else:entry['role'] = 'generation_failure'
        entries.append(entry)
    sys.path.insert(0, str(args.generator_tools));import desay_wayformer_json_generator as upstream
    sources = {'/'.join(upstream.extract_clip_parts(Path(line.strip()))): line.strip() for line in args.source_manifest.read_text().splitlines()
               if line.strip() and not line.lstrip().startswith('#')}
    args.output.mkdir(parents=True, exist_ok=False);(args.output / 'context').mkdir()
    import shapely
    save(args.output / 'protocol.json', dict(config=config, region_quality_policy=region_policy,
        config_sha256=digest(args.config), region_quality_policy_sha256=digest(args.region_quality_policy),
        source_config=source_config, source_scope='all', shapely_version=shapely.__version__,
        calibration_summary_sha256=digest(args.calibration / 'summary.json'),
        calibration_clip_index_sha256=digest(args.calibration / 'clips.jsonl'),
        calibration_candidates_sha256=digest(args.calibration / 'region_candidates.jsonl'),
        reservation_sha256=digest(args.reservation), profile_index_sha256=digest(args.profile_index)))
    counts = Counter();statuses = Counter();role_counts = defaultdict(Counter);event_counts = Counter();origins = Counter()
    quality_counts = Counter();event_ids = set()
    with (args.output / 'clips.jsonl').open('x') as log, (args.output / 'events.jsonl').open('x') as positive, (args.output / 'uncertain.jsonl').open('x') as unknown, ProcessPoolExecutor(
        max_workers=config['workers'], initializer=initialize, initargs=(config, recipe, sources, str(args.generator_tools), str(args.quality_tools), str(args.output), reuse, region_policy)) as pool:
        for n, row in enumerate(pool.map(complete_clip, entries, chunksize=1), 1):
            statuses[row['status']] += 1;counts.update(row.get('counts', {}))
            if row['status'] == 'COMPLETE':
                role_counts[row['role']].update(row['counts']);origins[row['context_origin']] += 1
                for event in row['events']:
                    if event['event_id'] in event_ids:raise ValueError('Duplicate region event identity')
                    event_ids.add(event['event_id']);event_counts[row['role'] + '/' + event['region_family'] + '/' + event['reference_status']] += 1
                    quality_counts[row['role'] + '/' + event['region_family'] + '/' + event['reference_status'] + '/' + event['quality_stratum']] += 1
                    (positive if event['reference_status'] == 'RULE_SUPPORTED' else unknown).write(json.dumps(event, allow_nan=False) + '\n')
            log.write(json.dumps({k: v for k, v in row.items() if k != 'events'}, allow_nan=False) + '\n')
            if n % 25 == 0 or n == len(entries):
                log.flush();positive.flush();unknown.flush()
                save(args.output / 'status.json', dict(status='RUNNING', completed_clips=n, snapshot_entries=len(entries), statuses=dict(statuses),
                    counts=dict(counts), context_origins=dict(origins), elapsed_s=time.time() - started, training_enabled=False, physical_gpus=[]))
    expected = sum(e.get('counts', {}).get('target_observations', 0) for e in entries if e['status'] == 'MATCHED')
    complete = statuses['COMPLETE'] == sum(e['status'] == 'MATCHED' for e in entries) and not statuses['FAILED'] and counts['observations'] == expected
    result = dict(status='COMPLETE' if complete else 'FAILED', source_scope='all', counts=dict(counts), statuses=dict(statuses),
                  source_roles={k: dict(v) for k, v in role_counts.items()}, context_origins=dict(origins), event_counts=dict(event_counts),
                  quality_counts=dict(quality_counts), expected_observations=expected, accounting_matches=counts['observations'] == expected,
                  unique_region_events=len(event_ids), elapsed_s=time.time() - started)
    save(args.output / 'summary.json', result);save(args.output / 'status.json', result)
    if not complete:raise RuntimeError('Full-source geometry release failed')
    print(json.dumps(result))


if __name__ == '__main__':main()
