"""Compose synthetic crossing actors on AV2-sourced roadway approaches."""

import argparse
from copy import deepcopy
from hashlib import sha256
import io
import json
from math import pi
from pathlib import Path
import sys

import numpy as np
from pyarrow.parquet import read_table
from shapely.geometry import LineString

from audit import compare_pair

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
PROTOCOL = json.loads((BATCH / 'configs/protocol.json').read_bytes())
SOURCE = ROOT / 'batches' / PROTOCOL['source_batch']
sys.path.insert(0, str(SOURCE))

from acquire import read_json, write_json
from prepare_cases import run_pair, steps
from screen import checked_read, map_geometry, xy

ROAD_PARAMETERS = ('start_distance_m','ego_speed_mps','nominal_braking_mps2','stopping_reserve_m',
                   'carla_lane_width_m','carla_lane_width_tolerance_m')


def center_line(crossing):
    left, right = (xy(crossing[key]) for key in ('edge1', 'edge2'))
    if min(len(left), len(right)) < 2:
        return None
    if np.linalg.norm(left[0] - right[-1]) < np.linalg.norm(left[0] - right[0]):
        right = right[::-1]
    return LineString([(left[0]+right[0])*.5, (left[-1]+right[-1])*.5])


def find_roads(cache, manifest, p):
    low_d, high_d = p['start_distance_m']
    low_v, high_v = p['ego_speed_mps']
    candidates = []
    for record in manifest['scenarios']:
        tracks = checked_read(cache, record['files']['tracks'])
        tab = read_table(io.BytesIO(tracks), columns=['track_id','timestep','position_x','position_y',
                         'velocity_x','velocity_y','city'], filters=[('track_id','=', 'AV')]).to_pandas()
        tab = tab.sort_values('timestep')
        if len(tab) < 2 or not np.array_equal(np.diff(tab['timestep']), np.ones(len(tab)-1)):
            continue
        archive = json.loads(checked_read(cache, record['files']['map']))
        xy_track = tab[['position_x','position_y']].to_numpy()
        velocity = tab[['velocity_x','velocity_y']].to_numpy()
        trajectory = LineString(xy_track)
        for crosswalk in archive['pedestrian_crossings'].values():
            line = center_line(crosswalk)
            if line is None:
                continue
            intersection = trajectory.intersection(line)
            if intersection.geom_type != 'Point' or intersection.is_empty:
                continue
            point = np.array(intersection.coords[0])
            passed = int(np.argmin(np.linalg.norm(xy_track-point, axis=1)))
            side = np.diff(np.asarray(line.coords), axis=0)[0]
            side /= np.linalg.norm(side)
            for i in range(5, passed-7):
                vector = point - xy_track[i]
                distance = np.linalg.norm(vector)
                if not low_d <= distance <= high_d:
                    continue
                direction = vector/distance
                if abs(direction @ side) > 0.35:
                    continue
                right = np.array([direction[1], -direction[0]])
                speed = velocity[i] @ direction
                lateral = velocity[i] @ right
                if not low_v <= speed <= high_v or abs(lateral) > 0.5:
                    continue
                error = np.max(np.abs((xy_track[i:passed+1]-point) @ right))
                reserve = distance-speed**2/(2*p['nominal_braking_mps2'])
                if error > 0.5 or reserve < p['stopping_reserve_m']:
                    continue
                road = map_geometry(archive, point, direction, right)['lane']
                if road is None or abs(road['width_at_conflict_m']-p['carla_lane_width_m']) > p['carla_lane_width_tolerance_m']:
                    continue
                candidates.append({'scenario_id': record['scenario_id'], 'city': tab['city'].iloc[0],
                    'track_id': 'AV', 'source_frame': int(tab['timestep'].iloc[i]),
                    'crosswalk_id': crosswalk['id'], 'conflict_xy_m': point.round(4).tolist(),
                    'distance_m': round(float(distance),4), 'speed_mps': round(float(speed),4),
                    'stopping_reserve_m': round(float(reserve),4),
                    'source_lane_width_m': road['width_at_conflict_m'], 'source_lane_id': road['id'],
                    'source_crossing_axis_angle_deg': round(float(np.degrees(np.arccos(abs(direction @ side)))),2),
                    'lateral_speed_removed_mps': round(float(lateral),4)})
    return candidates


def make_case(kind, road, protocol):
    base = ROOT / 'batches/B073_crossing_variation_20261104/configs'
    template = base / f'scenes/{kind}.json'
    cfg = read_json(template)
    scene = cfg['scene']
    scene['map'].update(read_json(base/'protocol.json')['map'])
    s = protocol['conflict_s_m']
    scene['public_geometry']['conflict_s_m'] = s
    scene['warmup_frames'] = 0
    scene['timeout_frames'] = 460
    scene['tail_frames'] = 20
    ego, npc = scene['actors']
    speed = road['speed_mps']
    ego['initial_state'].update(position_sl_m=[s-road['distance_m'],0.],velocity_sl_m=[speed,0.])
    ego['motion'].update(desired_speed_mps=speed,max_speed_mps=max(speed,4.5))
    ego['executor']['maximum_target_mps'] = max(speed,6.0)
    ego['task'].update(completion_rule='past_goal_line',runout_s_m=43.)
    ego['task']['final_goal']['region']['center_sl_m'] = [s+8.,0.]
    offset = protocol[kind]['offset_m']
    npc['initial_state'].update(position_sl_m=[s,offset],velocity_sl_m=[0.,0.],body_heading_rad=-pi/2)
    npc['task']['final_goal']['region']['center_sl_m'][0] = s
    for temporary in npc['task'].get('temporary_goals',[]):
        temporary['region']['center_sl_m'] = [s,offset]
    cruise = protocol[kind]['speed_mps']
    npc['motion']['desired_speed_mps'] = cruise
    npc['motion'].pop('walker_acceleration_gain',None)
    npc['behavior'].update(decision_start_frame=0,candidate_speeds_mps=[cruise])
    cfg['resources'] = {'backend':'point'}
    cfg['source_manifest'] = {'batch':BATCH.name,'road_source':road,'inserted_actor':kind,
                             'template_sha256':sha256(template.read_bytes()).hexdigest(),
                             'simulation_crossing_is_perpendicular':True}
    window = round(protocol['probe_window_s']/(cfg['clock']['physics_step_ns']/1e9))
    seed = int(sha256((road['scenario_id']+kind).encode()).hexdigest()[:7],16)
    arms = {}
    for arm,target in [('hold',speed),('slow',0.),('creep',protocol['slow_speed_mps'])]:
        config = deepcopy(cfg)
        config['scene']['actors'][0]['ego_segments'] = [
            {'from_frame':0,'until_frame':window,'target_speed_mps':target},
            {'from_frame':window,'until_frame':480,'target_speed_mps':speed}]
        config['episodes'] = [{'episode_id':f'{kind}_{arm}','seed':seed}]
        arms[arm] = config
    return {'case_id':kind,'source_lane_width_m':road['source_lane_width_m'],'arms':arms}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache',type=Path,required=True)
    parser.add_argument('--run-dir',type=Path,required=True)
    parser.add_argument('--roads',type=Path,required=True)
    parser.add_argument('--point-out',type=Path,required=True)
    parser.add_argument('--case-out',type=Path,required=True)
    args = parser.parse_args()
    if any(path.exists() for path in (args.run_dir,args.point_out,args.case_out)):
        parser.error('Use new paths for a run')
    manifest_path = SOURCE / PROTOCOL['source_manifest']
    manifest = read_json(manifest_path)
    fingerprint = {'manifest_sha256':sha256(manifest_path.read_bytes()).hexdigest(),
                   'road_parameters':{key:PROTOCOL[key] for key in ROAD_PARAMETERS}}
    if args.roads.exists():
        cached = read_json(args.roads)
        if any(cached.get(key) != value for key,value in fingerprint.items()):
            parser.error('Cached road approaches differ from current source or screening settings')
        roads = cached['roads']
    else:
        roads = find_roads(args.cache,manifest,PROTOCOL)
        write_json(args.roads,{'source_scenarios':manifest['sample_count'],'roads':roads,
                               **fingerprint,
                               'unique_scenarios':len({r['scenario_id'] for r in roads})})
    if len({road['scenario_id'] for road in roads}) < 2:
        raise ValueError('Need two independent source scenes')
    cases, evidence, used = [], [], set()
    args.run_dir.mkdir(parents=True)
    for kind in ('pedestrian','bicycle'):
        preferred = PROTOCOL[kind]['preferred_ego_speed_mps']
        weight = PROTOCOL[kind]['distance_rank_weight']
        ordered = sorted(roads,key=lambda r:(abs(r['speed_mps']-preferred) + weight*abs(r['distance_m']-14.),
                                            abs(r['distance_m']-14.),r['scenario_id'],r['source_frame']))
        road = next(r for r in ordered if r['scenario_id'] not in used)
        used.add(road['scenario_id'])
        case = make_case(kind,road,PROTOCOL)
        point = run_pair(case['arms'],args.run_dir)
        traces = {name:steps(args.run_dir/ep/ep/'steps.jsonl') for name,cfg in case['arms'].items()
                  for ep in [cfg['episodes'][0]['episode_id']]}
        audit = {name:compare_pair(traces['hold'],traces[name],case['arms'][name],PROTOCOL['min_response_m'])
                 for name in ('slow','creep')}
        evidence.append(dict(point,case_id=kind,source=road,audit=audit))
        cases.append(case)
    write_json(args.case_out,{'cases':cases})
    write_json(args.point_out,{'cases':evidence,'episodes':sum(len(case['arms']) for case in cases)})


if __name__ == '__main__':
    main()
