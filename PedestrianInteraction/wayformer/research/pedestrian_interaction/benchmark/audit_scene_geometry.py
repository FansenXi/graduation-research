"""Full source-bound geometry inventory and region-entry calibration."""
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
from calibrate_event_features import digest, save
from event_features import source_role
from motion_events import match_queries
from region_events import region_transition_candidates
from scene_geometry import polygon_from_element, polygon_signed_distance, paired_ego_clearance, swept_ego_clearance, source_target_headings

WORKER = {}


def initialize(config, recipe, source_by_clip, generator_tools, quality_tools, output):
    sys.path.insert(0, generator_tools);sys.path.insert(0, quality_tools)
    import desay_wayformer_json_generator as upstream
    from build_quality_manifests import state_flags
    WORKER.update(config=config, recipe=recipe, sources=source_by_clip, upstream=upstream,
                  state_flags=state_flags, output=Path(output))


def variants(config, family):
    base = (config['default_boundary_band_m'], config['default_state_duration_s'], config['default_clearance_margin_m'])
    values = {base}
    values.update((b, base[1], base[2]) for b in config['candidate_boundary_bands_m'])
    values.update((base[0], d, base[2]) for d in config['candidate_state_durations_s'])
    if family in ('ego_route_corridor', 'ego_proximity'):
        values.update((base[0], base[1], q) for q in config['candidate_clearance_margins_m'])
    return sorted(values)


def measure_histogram(values, edges):
    values = np.asarray(values);finite = values[np.isfinite(values)]
    return {'known': len(finite), 'unknown': int((~np.isfinite(values)).sum()),
            'below_range': int((finite < edges[0]).sum()), 'above_range': int((finite > edges[-1]).sum()),
            'histogram': np.histogram(finite, edges)[0].tolist()}


def geometry_clip(entry):
    try:return geometry_clip_impl(entry)
    except Exception:return {'clip': entry['clip'], 'status': 'FAILED', 'error': traceback.format_exc()}


def geometry_clip_impl(entry):
    config = WORKER['config']
    allowed_roles = ('calibration', 'development', 'reserved_test') if config.get('source_scope') == 'all' else ('calibration',)
    if entry['role'] not in allowed_roles or entry['status'] != 'MATCHED':
        return {'clip': entry['clip'], 'status': 'NOT_OPENED_' + entry['role']}
    path = Path(entry['cache_path'])
    if digest(path) != entry['cache_sha256']:raise ValueError('Original target cache changed')
    with np.load(path, allow_pickle=False) as z:
        ids, times, state = z['track_id'], z['timestamp_us'], z['state']
        if str(z['receipt_sha256']) != entry['receipt_sha256']:raise ValueError('Cache receipt mismatch')
    paths = WORKER['upstream'].build_clip_paths_from_entry(Path(WORKER['sources'][entry['clip']]), Path('/unused_scene_audit'))
    sources = {}
    for name, path in [('map', paths.map_path), ('sync', paths.sync_path)] + ([('labels', paths.labels_path)] if len(times) else []):
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry['source_hashes'][name]:raise ValueError('Source changed: ' + name)
        sources[name] = json.loads(raw)
    frames = [frame for segment in sources['sync'] for frame in segment]
    ego_times = np.asarray([int(f['LIDAR_TOP']['timestamp']) * 1000 for f in frames], dtype=np.int64)
    poses = np.asarray([f['RTK']['transform_matrix'] for f in frames], dtype=float).reshape(-1, 4, 4)
    if len(ego_times) and np.any(np.diff(ego_times) <= 0):raise ValueError('Non-increasing source ego timeline')
    ego_xy = poses[:, :2, 3]
    ego_yaw = np.arctan2(poses[:, 1, 0], poses[:, 0, 0])
    finite_pose = np.isfinite(poses).all(axis=(1, 2))
    if not finite_pose.all():raise ValueError('Nonfinite source RTK poses')
    yaw = source_target_headings(frames, sources.get('labels', {}), times, ids, state[:, :2], config['numeric_epsilon'])
    annotation = sources['map'].get('annotation', {})
    elements = annotation.get('traffic_elements', [])
    raw_classes = Counter(str(e.get('class') or e.get('label') or '').lower() for e in elements)
    line_classes = Counter(str(e.get('class') or e.get('label') or '').lower() for e in annotation.get('lines', []))
    regions, invalid, polygon_metadata = defaultdict(list), Counter(), []
    for i, element in enumerate(elements):
        kind = str(element.get('class') or element.get('label') or '').lower()
        family = 'crosswalk' if kind == 'crosswalk' else 'road_area' if kind in config['drivable_polygon_classes'] else None
        if family is None:continue
        polygon, error = polygon_from_element(element, config['numeric_epsilon'])
        if error:invalid[family + '/' + error] += 1;continue
        region_id = str(element.get('global_id', element.get('id', i)))
        regions[family].append(polygon['vertices'])
        polygon_metadata.append({'family': family, 'source_id': region_id,
                                 'area_m2': polygon['area_m2'], 'vertices': polygon['vertices'].tolist()})
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.empty(0, dtype=np.int64)
    radius = np.full(len(times), np.nan);point_flags = np.zeros(len(times), dtype=np.uint16);edge_flags = np.zeros_like(point_flags)
    for first, last in zip(starts, np.r_[starts[1:], len(ids)]):
        t, s = times[first:last], state[first:last]
        points, edges = WORKER['state_flags'](t, s, WORKER['recipe'])
        point_flags[first:last], edge_flags[first:last] = points, edges
        valid_size = (points == 0) & np.isfinite(s[:, 4:6]).all(axis=1) & (s[:, 4:6] > 0).all(axis=1)
        if valid_size.any():radius[first:last] = float(np.median(np.linalg.norm(s[valid_size, 4:6], axis=1) / 2.))
    measured = {}
    for family in ('crosswalk', 'road_area'):
        values = np.full(len(times), np.nan)
        for polygon in regions[family]:
            distance = polygon_signed_distance(state[:, :2], polygon, config['point_chunk_size'])
            values = np.fmax(values, distance)
        measured[family] = values
    route, closest = swept_ego_clearance(state[:, :2], ego_xy, ego_yaw, radius,
                                        config['ego_length_m'], config['ego_width_m'], config['point_chunk_size'])
    instant = np.full(len(times), np.nan);match_error = np.full(len(times), np.iinfo(np.int64).max, dtype=np.int64)
    if len(ego_times) and len(times):
        at, valid = match_queries(ego_times, times, round(config['time_tolerance_s'] * 1e6))
        match_error = ego_times[at] - times
        instant[valid] = paired_ego_clearance(state[valid, :2], ego_xy[at[valid]], ego_yaw[at[valid]], radius[valid],
                                             config['ego_length_m'], config['ego_width_m'])
    closest_time = np.full(len(times), -1, dtype=np.int64)
    have_closest = closest >= 0
    if have_closest.any():closest_time[have_closest] = ego_times[closest[have_closest]]
    measured.update(ego_route_clearance=route, ego_instant_clearance=instant)
    counts = Counter(observations=len(times), emitted=int((state[:, -1] > 0).sum()), source_frames=len(frames),
                     quality_eligible_observations=int((point_flags == 0).sum()),
                     target_headings_known=int(np.isfinite(yaw).sum()), target_radius_known=int(np.isfinite(radius).sum()),
                     target_ego_time_matched=int((np.abs(match_error) <= round(config['time_tolerance_s'] * 1e6)).sum()),
                     raw_label_files_opened=int(bool(len(times))), crosswalk_polygons=len(regions['crosswalk']),
                     road_area_polygons=len(regions['road_area']), clips_with_crosswalk=int(bool(regions['crosswalk'])),
                     clips_with_road_area=int(bool(regions['road_area'])),
                     ego_time_gaps=int((np.diff(ego_times) > round(config['max_source_gap_s'] * 1e6)).sum()))
    if counts['emitted'] != entry.get('counts', {}).get('emitted_anchors', 0):raise ValueError('Emitted anchor count changed')
    baseline, sensitivity = [], Counter()
    event_kinds = {'crosswalk': 'crosswalk_entry', 'road_area': 'road_area_entry',
                   'ego_route_corridor': 'ego_route_corridor_entry', 'ego_proximity': 'geometric_conflict_candidate'}
    default = (config['default_boundary_band_m'], config['default_state_duration_s'], config['default_clearance_margin_m'])
    for first, last in zip(starts, np.r_[starts[1:], len(ids)]):
        t = times[first:last];bad, edges = point_flags[first:last] != 0, edge_flags[first:last] != 0
        for family in event_kinds:
            for band, duration, margin in variants(config, family):
                source = measured['crosswalk' if family == 'crosswalk' else 'road_area'] if family in ('crosswalk', 'road_area') else margin - measured['ego_route_clearance' if family == 'ego_route_corridor' else 'ego_instant_clearance']
                values = source[first:last]
                if not np.isfinite(values).any():continue
                rule = {'boundary_band_m': band, 'minimum_state_support_s': duration, 'dt_s': config['dt_s'],
                        'time_tolerance_s': config['time_tolerance_s'], 'max_source_gap_s': config['max_source_gap_s'],
                        'maximum_transition_interval_s': config['maximum_transition_interval_s']}
                candidates, summary = region_transition_candidates(t, values, bad, edges, rule)
                tag = f'{family}/band={band:g}/duration={duration:g}/margin={margin:g}'
                sensitivity[tag + '/RULE_SUPPORTED'] += summary.get('RULE_SUPPORTED', 0)
                sensitivity[tag + '/UNRESOLVED'] += summary.get('UNRESOLVED', 0)
                if (band, duration, margin) == default:
                    for event in candidates:
                        event.update(clip=entry['clip'], track_id=int(ids[first]), source_group=entry['group'], source_role=entry['role'],
                                     event_type=event_kinds[family], region_family=family,
                                     region_id=entry['clip'] + ':' + family, geometry_config_version=config['version'],
                                     clearance_margin_m=margin if family.startswith('ego_') else None,
                                     target_radius_m=float(radius[first]) if np.isfinite(radius[first]) else None)
                        identity=[entry['clip'],int(ids[first]),family,event['event_time_lower_us'],event['event_time_upper_us'],config['version']]
                        event['event_id']=hashlib.sha256(json.dumps(identity).encode()).hexdigest()[:24]
                        baseline.append(event)
    good = point_flags == 0
    histograms = {name: measure_histogram(values[good], config['signed_distance_edges_m'] if name in ('crosswalk', 'road_area') else config['clearance_edges_m'])
                  for name, values in measured.items()}
    output = WORKER['output'] / 'context' / (entry['clip'].replace('/', '__') + '.npz')
    np.savez_compressed(output, track_id=ids, timestamp_us=times, world_xy=state[:, :2], target_world_yaw_rad=yaw,
                        target_radius_m=radius, point_flags=point_flags, edge_flags=edge_flags,
                        crosswalk_signed_distance_m=measured['crosswalk'], road_area_signed_distance_m=measured['road_area'],
                        recorded_ego_route_clearance_m=route, instantaneous_ego_clearance_m=instant,
                        closest_route_timestamp_us=closest_time, ego_match_error_us=match_error,
                        ego_timestamp_us=ego_times, ego_xy=ego_xy, ego_yaw_rad=ego_yaw,
                        cache_sha256=np.asarray(entry['cache_sha256']),
                        map_sha256=np.asarray(entry['source_hashes']['map']), sync_sha256=np.asarray(entry['source_hashes']['sync']))
    return {'clip': entry['clip'], 'status': 'COMPLETE', 'counts': dict(counts), 'raw_element_classes': dict(raw_classes),
            'raw_line_classes': dict(line_classes), 'invalid_polygons': dict(invalid), 'regions': polygon_metadata,
            'histograms': histograms, 'sensitivity': dict(sensitivity), 'events': baseline,
            'context_path': str(output), 'context_sha256': digest(output), 'cache_sha256': entry['cache_sha256'],
            'map_path': str(paths.map_path), 'sync_path': str(paths.sync_path), 'source_hashes': entry['source_hashes']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('profile-index', 'quality-index', 'reservation', 'source-policy', 'source-manifest', 'config', 'quality-recipe',
                 'source-config', 'generator-tools', 'quality-tools', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    config, recipe, reservation, policy, source_config = (json.loads(p.read_text()) for p in
        (args.config, args.quality_recipe, args.reservation, args.source_policy, args.source_config))
    if (config['status'] != 'CALIBRATION_ONLY' or source_config['od_frame'] != config['source_box_frame'] or
            source_config['dt'] != config['dt_s'] or source_config['time_tolerance_s'] != config['time_tolerance_s']):
        raise ValueError('Expected the calibrated source ego-frame convention')
    for key,path in [('profile_index_sha256',args.profile_index),('quality_index_sha256',args.quality_index),('policy_sha256',args.source_policy)]:
        if reservation[key] != digest(path):raise ValueError('Source reservation changed')
    sys.path.insert(0, str(args.generator_tools));import desay_wayformer_json_generator as upstream
    sources = {'/'.join(upstream.extract_clip_parts(Path(line.strip()))):line.strip() for line in args.source_manifest.read_text().splitlines()
               if line.strip() and not line.lstrip().startswith('#')}
    quality = {}
    for line in args.quality_index.open():
        row=json.loads(line)
        if row['status']=='MATCHED':quality[row['clip']]={k:row[k] for k in ('group','split')}
    entries=[]
    for line in args.profile_index.open():
        row=json.loads(line);entry={k:row[k] for k in ('clip','status','counts','cache_path','cache_sha256','receipt_sha256') if k in row}
        if row['status']=='MATCHED':
            q=quality[row['clip']];role=source_role(q['group'],q['split'],policy)
            if role!=reservation['groups'][q['group']]['role']:raise ValueError('Source role changed')
            entry.update(role=role,group=q['group'],source_hashes={k:row['source_hashes'][k] for k in ('map','sync','labels')})
        else:entry['role']='generation_failure'
        entries.append(entry)
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'context').mkdir()
    import shapely
    save(args.output/'protocol.json',{'config':config,'quality_recipe':recipe,'source_config':source_config,
         'source_manifest_sha256':digest(args.source_manifest),'reservation_sha256':digest(args.reservation),
         'profile_index_sha256':digest(args.profile_index),'shapely_version':shapely.__version__,
         'scope':'All calibration source clips, including empty target caches; other source roles unopened',
         'started_at':datetime.datetime.now(datetime.timezone.utc).isoformat()})
    started=time.time();counts,statuses,classes,lines,invalid,sensitivity=Counter(),Counter(),Counter(),Counter(),Counter(),Counter();hist={};event_counts=Counter()
    def status(n,state):
        save(args.output/'status.json',{'status':state,'completed_clips':n,'snapshot_entries':len(entries),'counts':dict(counts),
             'statuses':dict(statuses),'elapsed_s':time.time()-started,'training_enabled':False,'physical_gpus':[]})
    status(0,'RUNNING')
    with (args.output/'clips.jsonl').open('x') as log,(args.output/'region_candidates.jsonl').open('x') as events,ProcessPoolExecutor(
            max_workers=config['workers'],initializer=initialize,initargs=(config,recipe,sources,str(args.generator_tools),str(args.quality_tools),str(args.output))) as pool:
        for n,row in enumerate(pool.map(geometry_clip,entries,chunksize=1),1):
            statuses[row['status']]+=1;counts.update(row.get('counts',{}))
            if row['status']=='COMPLETE':
                classes.update(row['raw_element_classes']);lines.update(row['raw_line_classes']);invalid.update(row['invalid_polygons']);sensitivity.update(row['sensitivity'])
                for name,value in row['histograms'].items():
                    if name not in hist:hist[name]={'known':0,'unknown':0,'below_range':0,'above_range':0,'histogram':np.zeros(len(value['histogram']),dtype=np.int64)}
                    for key in ('known','unknown','below_range','above_range'):hist[name][key]+=value[key]
                    hist[name]['histogram']+=value['histogram']
                for event in row['events']:
                    events.write(json.dumps(event,allow_nan=False)+'\n');event_counts[event['region_family']+'/'+event['reference_status']]+=1
            log.write(json.dumps({k:v for k,v in row.items() if k!='events'},allow_nan=False)+'\n')
            if n%25==0 or n==len(entries):log.flush();events.flush();status(n,'RUNNING')
    expected=sum(e.get('counts',{}).get('target_observations',0) for e in entries if e['role']=='calibration')
    complete=not statuses['FAILED'] and counts['observations']==expected and statuses['COMPLETE']==sum(e['role']=='calibration' for e in entries)
    save(args.output/'summary.json',{'status':'COMPLETE' if complete else 'FAILED','counts':dict(counts),'statuses':dict(statuses),
         'raw_element_classes':dict(classes),'raw_line_classes':dict(lines),'invalid_polygons':dict(invalid),'histograms':hist,
         'sensitivity':dict(sensitivity),'default_region_candidates':dict(event_counts),'expected_observations':expected,
         'accounting_matches':counts['observations']==expected,'held_out_caches_opened':0,'elapsed_s':time.time()-started})
    status(len(entries),'COMPLETE' if complete else 'FAILED')
    if not complete:raise RuntimeError('Full geometry calibration failed')
    print(json.dumps({'status':'COMPLETE','observations':counts['observations'],'events':dict(event_counts)}))


if __name__=='__main__':main()
