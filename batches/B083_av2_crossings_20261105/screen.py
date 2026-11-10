"""Screen observed AV2 crossing paths and extract synchronized approach states."""

import argparse
from collections import Counter
from hashlib import sha256
import io
import json
import math
from pathlib import Path

import numpy as np
import pyarrow
from pyarrow.parquet import read_table
import shapely
from shapely.geometry import LineString, Point, Polygon

from acquire import BATCH, read_json, write_json

ACTORS = {'pedestrian', 'cyclist'}
COLUMNS = ('track_id', 'object_type', 'object_category', 'timestep', 'position_x',
           'position_y', 'heading', 'velocity_x', 'velocity_y', 'city', 'scenario_id')


def cross(a, b):
    return a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]


def tracks_from(table):
    tracks = {}
    for track_id, group in table.groupby('track_id', sort=False):
        kind = group['object_type'].iloc[0]
        if kind not in ACTORS | {'vehicle'}:
            continue
        data = group.sort_values('timestep').set_index('timestep')
        values = data[['position_x', 'position_y', 'velocity_x', 'velocity_y', 'heading']]
        if values.index.is_unique:
            tracks[track_id] = (kind, int(group['object_category'].iloc[0]),
                                values.reindex(range(110)).to_numpy())
    return tracks


def path_intersections(ego, other):
    start = ego[:-1, None, :2]
    a = np.diff(ego[:, :2], axis=0)[:, None, :]
    b = np.diff(other[:, :2], axis=0)[None, :, :]
    delta = other[None, :-1, :2] - start
    denominator = cross(a, b)
    valid = np.isfinite(denominator) & (np.abs(denominator) > 1e-6)
    u = np.divide(cross(delta, b), denominator, where=valid,
                  out=np.full(denominator.shape, np.nan))
    v = np.divide(cross(delta, a), denominator, where=valid,
                  out=np.full(denominator.shape, np.nan))
    for i, j in zip(*np.where((0 <= u) & (u < 1) & (0 <= v) & (v < 1))):
        yield i + u[i, j], j + v[i, j], start[i, 0] + u[i, j] * a[i, 0]


def xy(points):
    return np.array([(p['x'], p['y']) for p in points])


def map_geometry(archive, point, direction, right):
    location = Point(point)
    section = LineString([point - 12 * right, point + 12 * right])
    lanes = []
    for lane in archive['lane_segments'].values():
        if lane['lane_type'] != 'VEHICLE':
            continue
        center = xy(lane['centerline'])
        left, edge = xy(lane['left_lane_boundary']), xy(lane['right_lane_boundary'])
        if len(center) < 2 or min(len(left), len(edge)) < 2:
            continue
        polygon = Polygon(np.concatenate((left, edge[::-1])))
        if not polygon.is_valid or polygon.distance(location) > 0.4:
            continue
        offsets = np.diff(center, axis=0)
        index = np.argmin(np.linalg.norm((center[1:] + center[:-1]) * .5 - point, axis=1))
        segment = offsets[index]
        if np.linalg.norm(segment) <= 0.01 or (segment @ direction) / np.linalg.norm(segment) < 0.75:
            continue
        width = polygon.intersection(section).length
        if 2.0 <= width <= 6.0:
            lanes.append((LineString(center).distance(location), lane, width))
    if lanes:
        offset, lane, width = min(lanes, key=lambda value: value[0])
        lane_record = {'id': lane['id'], 'width_at_conflict_m': round(width, 3),
                       'center_offset_m': round(offset, 3), 'in_intersection': lane['is_intersection']}
    else:
        lane_record = None
    crossings = []
    for crossing in archive['pedestrian_crossings'].values():
        polygon = Polygon(np.concatenate((xy(crossing['edge1']), xy(crossing['edge2'])[::-1])))
        if polygon.is_valid:
            crossings.append((polygon.distance(location), crossing['id']))
    marked = min(crossings, default=None)
    return {'lane': lane_record, 'nearest_crosswalk_id': marked[1] if marked else None,
            'nearest_crosswalk_distance_m': round(marked[0], 3) if marked else None}


def approach(ego, npc, t_ego, t_npc, point, protocol):
    dt = protocol['dt_s']
    ego_index, npc_index = int(t_ego), int(t_npc)
    lower, upper = protocol['ego_speed_mps']
    first = min(t_ego, t_npc)
    start = max(5, math.ceil(first - protocol['lead_max_s'] / dt))
    end = math.floor(first - protocol['lead_min_s'] / dt)
    candidates = []
    for k in range(start, end + 1):
        ego_history = ego[k-5:ego_index+2]
        npc_history = npc[k-5:npc_index+2]
        if not np.isfinite(ego_history[:, :4]).all() or not np.isfinite(npc_history[:, :4]).all():
            continue
        forward = point - ego[k, :2]
        distance = np.linalg.norm(forward)
        if distance < protocol['min_ego_distance_m']:
            continue
        forward /= distance
        right = np.array((forward[1], -forward[0]))
        axes = np.column_stack((forward, right))
        speed, lateral = ego[k, 2:4] @ axes
        ego_error = np.max(np.abs((ego[k:ego_index+1, :2] - point) @ right))
        if not lower <= speed <= upper or abs(lateral) > 0.4 * speed or ego_error > protocol['max_ego_lateral_error_m']:
            continue
        npc_pos = (npc[k, :2] - point) @ axes
        npc_vel = npc[k, 2:4] @ axes
        npc_distance = np.linalg.norm(npc_pos)
        if npc_distance < 0.6 or abs(npc_pos[1]) > protocol['max_initial_npc_offset_m']:
            continue
        crossing_angle = math.degrees(math.atan2(abs(npc_pos[1]), abs(npc_pos[0])))
        if crossing_angle < protocol['min_crossing_angle_deg']:
            continue
        npc_direction = -npc_pos / npc_distance
        npc_error = np.max(np.abs(cross((npc[k:npc_index+1, :2] - point) @ axes, npc_direction)))
        if npc_error > protocol['max_npc_lateral_error_m']:
            continue
        moving = np.linalg.norm(npc_vel) >= protocol['min_crossing_lateral_speed_mps']
        projected = npc_vel @ npc_direction
        if moving and (projected < 0.7 * np.linalg.norm(npc_vel) or abs(npc_vel[1]) < 0.15):
            continue
        positive = (npc[k:npc_index+2, 2:4] @ axes) @ npc_direction
        positive = positive[positive >= protocol['min_crossing_lateral_speed_mps']]
        if not len(positive):
            continue
        typical_speed = float(np.median(positive))
        ego_eta = distance / speed
        npc_eta = npc_distance / (projected if moving else typical_speed)
        arrival_gap = npc_eta - ego_eta
        if abs(arrival_gap) > protocol['cv_arrival_gap_max_s']:
            continue
        stop = max(ego_index, npc_index) + 11
        observed_close = np.linalg.norm(ego[k:stop, :2] - npc[k:stop, :2], axis=1)
        finite_close = observed_close[np.isfinite(observed_close)]
        candidates.append((abs(arrival_gap), k, {
            'source_frame': k, 'lead_to_first_observed_pass_s': round((first-k)*dt, 4),
            'ego_position_sl_m': [-round(distance, 4), 0.0],
            'ego_velocity_sl_mps': [round(speed, 4), round(lateral, 4)],
            'npc_position_sl_m': npc_pos.round(4).tolist(), 'npc_velocity_sl_mps': npc_vel.round(4).tolist(),
            'npc_motion_heading_rad': round(math.atan2(npc_direction[1], npc_direction[0]), 5),
            'npc_typical_motion_speed_mps': round(typical_speed, 4), 'crossing_angle_deg': round(crossing_angle, 2),
            'estimated_npc_minus_ego_s': round(arrival_gap, 4),
            'npc_eta_basis': 'current_approach_speed' if moving else 'observed_speed_after_start',
            'ego_path_deviation_m': round(ego_error, 4), 'npc_path_deviation_m': round(npc_error, 4),
            'observed_min_center_distance_m': round(float(finite_close.min()), 4),
            'observed_ego_speed_change_to_pass_mps': round(float(ego[ego_index, 2:4] @ forward - speed), 4),
        }, forward, right))
    if candidates:
        return min(candidates, key=lambda c: c[:2])[2:]
    return None


def screen_scene(track_bytes, archive, protocol):
    table = read_table(io.BytesIO(track_bytes), columns=list(COLUMNS)).to_pandas()
    scenario_id, city = table[['scenario_id', 'city']].iloc[0]
    tracks = tracks_from(table)
    result = []
    types = Counter(kind for kind, _, _ in tracks.values())
    vehicles = [(track_id, category, data) for track_id, (kind, category, data) in tracks.items()
                if kind == 'vehicle']
    counts = Counter()
    for track_id, (kind, category, npc) in tracks.items():
        if kind not in ACTORS:
            continue
        options = []
        for ego_id, ego_category, ego in vehicles:
            separation = np.linalg.norm(ego[:, :2] - npc[:, :2], axis=1)
            if not np.any(separation < 20.0):
                continue
            counts[f'{kind}_nearby_pairs'] += 1
            for t_ego, t_npc, point in path_intersections(ego, npc):
                counts[f'{kind}_path_intersections'] += 1
                gap = (t_npc - t_ego) * protocol['dt_s']
                if abs(gap) > protocol['observed_pet_max_s']:
                    continue
                counts[f'{kind}_time_qualified_intersections'] += 1
                match = approach(ego, npc, t_ego, t_npc, point, protocol)
                if match is None:
                    continue
                state, direction, right = match
                options.append(dict(state, scenario_id=scenario_id, city=city, npc_track_id=track_id,
                                    npc_type=kind, npc_track_category=category, ego_track_id=ego_id,
                                    ego_track_category=ego_category, conflict_xy_m=point.round(4).tolist(),
                                    ego_crossing_frame=round(t_ego, 4), npc_crossing_frame=round(t_npc, 4),
                                    observed_npc_minus_ego_s=round(gap, 4),
                                    map=map_geometry(archive, point, direction, right)))
        if options:
            result.append(min(options, key=lambda case: (case['ego_track_id'] != 'AV',
                              abs(case['estimated_npc_minus_ego_s']))))
    return city, result, types, counts


def checked_read(cache, record):
    data = (cache / record['relative_path']).read_bytes()
    if len(data) != record['bytes'] or sha256(data).hexdigest() != record['sha256']:
        raise ValueError(f"Cached source differs from manifest: {record['relative_path']}")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol', type=Path, default=BATCH / 'configs/protocol.json')
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    protocol, manifest = read_json(args.protocol), read_json(args.manifest)
    protocol_hash = sha256(args.protocol.read_bytes()).hexdigest()
    if (args.out.exists() or manifest['errors'] or manifest['protocol_sha256'] != protocol_hash
            or manifest['sample_count'] != len(manifest['scenarios'])):
        parser.error('Require a complete matching acquisition and a new result path')
    cities, types, screening, candidates = Counter(), Counter(), Counter(), []
    for item in manifest['scenarios']:
        files = item['files']
        city, cases, counts, stages = screen_scene(checked_read(args.cache, files['tracks']),
                                                  json.loads(checked_read(args.cache, files['map'])), protocol)
        cities[city] += 1
        types.update(counts)
        screening.update(stages)
        candidates.extend(cases)
    write_json(args.out, {'source_scenarios': sum(cities.values()), 'source_city_counts': cities,
                          'source_track_counts': types, 'screening_counts': screening,
                          'candidate_counts': Counter(c['npc_type'] for c in candidates),
                          'protocol_sha256': protocol_hash,
                          'manifest_sha256': sha256(args.manifest.read_bytes()).hexdigest(),
                          'dependencies': {'numpy': np.__version__, 'pyarrow': pyarrow.__version__,
                                           'shapely': shapely.__version__}, 'candidates': candidates})
    print(f'{len(candidates)} candidates from {sum(cities.values())} scenarios')


if __name__ == '__main__':
    main()
