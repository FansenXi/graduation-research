"""Render hash-selected region entries with maps, ego footprints and signed distances."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import numpy as np
from shapely.geometry import Polygon, box
from shapely.ops import unary_union
from calibrate_event_features import digest, save


def footprint(xy, yaw, length, width):
    corners = np.array([[-length, -width], [length, -width], [length, width], [-length, width]]) / 2.
    c, s = np.cos(yaw), np.sin(yaw)
    return Polygon(corners @ np.array([[c, s], [-s, c]]) + xy)


def draw(event, metadata, axes, config):
    if digest(Path(metadata['context_path'])) != metadata['context_sha256']:raise ValueError('Review context changed')
    with np.load(metadata['context_path'], allow_pickle=False) as z:
        selected = z['track_id'] == event['track_id']
        times, xy = z['timestamp_us'][selected], z['world_xy'][selected]
        bad = z['point_flags'][selected] != 0
        family = event['region_family']
        region = z['crosswalk_signed_distance_m'][selected] if family == 'crosswalk' else z['road_area_signed_distance_m'][selected] if family == 'road_area' else config['default_clearance_margin_m'] - z['recorded_ego_route_clearance_m'][selected] if family == 'ego_route_corridor' else config['default_clearance_margin_m'] - z['instantaneous_ego_clearance_m'][selected]
        sweep = config['default_clearance_margin_m'] - z['recorded_ego_route_clearance_m'][selected]
        instant = config['default_clearance_margin_m'] - z['instantaneous_ego_clearance_m'][selected]
        ego_t, ego_xy, ego_yaw = z['ego_timestamp_us'], z['ego_xy'], z['ego_yaw_rad']
    at = int(np.argmin(np.abs(times - event['event_time_us'])));origin = xy[at].copy()
    keep = np.abs(times - event['event_time_us']) <= 3000000
    t, points, source_bad = times[keep], xy[keep] - origin, bad[keep]
    seconds = (t - event['event_time_us']) / 1e6
    a, b = axes
    ego_xy = ego_xy - origin
    lower, upper = np.nanmin(points, axis=0) - 5., np.nanmax(points, axis=0) + 5.
    viewport = box(lower[0], lower[1], upper[0], upper[1])
    radius = event['target_radius_m']
    if radius is not None and len(ego_xy):
        unique = np.unique(np.column_stack([ego_xy, ego_yaw]), axis=0)
        polygons = [footprint(row[:2], row[2], config['ego_length_m'], config['ego_width_m']).buffer(radius + config['default_clearance_margin_m'], resolution=4) for row in unique]
        region_union = unary_union(polygons).intersection(viewport)
        polygons = list(region_union.geoms) if region_union.geom_type in ('MultiPolygon', 'GeometryCollection') else [region_union]
        for polygon in polygons:
            if polygon.is_empty or polygon.geom_type != 'Polygon':continue
            for ring in [polygon.exterior, *polygon.interiors]:
                vertices = np.asarray(ring.coords);a.plot(vertices[:, 0], vertices[:, 1], color='#a0a0a0', lw=.6)
    broken_ego = ego_xy.copy()
    if len(ego_t):broken_ego[np.r_[False, np.diff(ego_t) > round(config['max_source_gap_s'] * 1e6)]] = np.nan
    a.plot(broken_ego[:, 0], broken_ego[:, 1], color='#b0b0b0', lw=.8)
    for polygon in metadata['regions']:
        vertices = np.asarray(polygon['vertices']) - origin
        vertices = np.vstack([vertices, vertices[0]])
        a.plot(vertices[:, 0], vertices[:, 1], color='#4a80ad', lw=.8, ls='--')
    broken = points.copy();broken[np.r_[False, np.diff(t) > round(config['max_source_gap_s'] * 1e6)]] = np.nan
    a.plot(broken[:, 0], broken[:, 1], color='#777777', lw=.8)
    a.scatter(points[:, 0], points[:, 1], c=seconds, cmap='viridis', s=12)
    a.scatter([0.], [0.], marker='*', color='#b2182b', s=65)
    if source_bad.any():a.scatter(points[source_bad, 0], points[source_bad, 1], marker='x', color='#b2182b')
    if len(ego_t):
        current = int(np.argmin(np.abs(ego_t - event['event_time_us'])))
        poly = footprint(ego_xy[current], ego_yaw[current], config['ego_length_m'], config['ego_width_m'])
        vertices = np.asarray(poly.exterior.coords);a.plot(vertices[:, 0], vertices[:, 1], color='#d78329', lw=1.4)
    a.set(xlim=(lower[0], upper[0]), ylim=(lower[1], upper[1]), xlabel='Relative world x (m)', ylabel='Relative world y (m)')
    a.set_aspect('equal', adjustable='box');a.set_title(family + ' | ' + event['event_id'][:8], fontsize=8)
    breaks = np.r_[False, np.diff(t) > round(config['max_source_gap_s'] * 1e6)]
    visible = region[keep].copy();visible[breaks] = np.nan
    b.plot(seconds, visible, '.-', ms=2, lw=.9, color='#2166ac', label='Region signed distance')
    if family.startswith('ego_'):
        other = instant if family == 'ego_route_corridor' else sweep
        visible_other = other[keep].copy();visible_other[breaks] = np.nan
        b.plot(seconds, visible_other, '--', color='#d78329', lw=.8, label='Same-time' if family == 'ego_route_corridor' else 'Recorded sweep')
    band = event['boundary_band_m'];b.axhspan(-band, band, color='#dddddd', alpha=.6);b.axhline(0, color='#666666', lw=.6)
    b.axvspan((event['event_time_lower_us'] - event['event_time_us']) / 1e6,
              (event['event_time_upper_us'] - event['event_time_us']) / 1e6, color='#aaaaaa', alpha=.3)
    b.axvline(0, color='#b2182b', lw=.9)
    b.set(xlabel='Time from reference (s)', ylabel='Signed distance (m)')
    b.set_title(event['reference_status'] + ' | ' + event['clip'] + ' #' + str(event['track_id']), fontsize=7)
    b.legend(fontsize=6)
    for axis in axes:axis.grid(alpha=.15)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--calibration', type=Path, required=True);parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args();summary = json.loads((args.calibration / 'summary.json').read_text())
    if summary['status'] != 'COMPLETE' or summary['held_out_caches_opened']:raise ValueError('Complete calibration-only geometry required')
    config = json.loads((args.calibration / 'protocol.json').read_text())['config']
    candidates = [json.loads(line) for line in (args.calibration / 'region_candidates.jsonl').open()]
    selected = []
    for family in ['crosswalk', 'road_area', 'ego_route_corridor', 'ego_proximity']:
        for status, limit in [('RULE_SUPPORTED', 8), ('UNRESOLVED', 2)]:
            rows = [e for e in candidates if e['region_family'] == family and e['reference_status'] == status]
            rows.sort(key=lambda e: hashlib.sha256(('region_review_v1:' + e['event_id']).encode()).hexdigest())
            selected.extend(dict(e, selection_kind='hash_' + status, inspection_status='PENDING') for e in rows[:limit])
    clips = {e['clip'] for e in selected};metadata = {}
    for line in (args.calibration / 'clips.jsonl').open():
        row = json.loads(line)
        if row['clip'] in clips:metadata[row['clip']] = row
    args.output.mkdir(parents=True, exist_ok=False);(args.output / 'cases').mkdir()
    import matplotlib;matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    plt.rcParams.update({'font.size': 7, 'axes.spines.top': False, 'axes.spines.right': False})
    for event in selected:
        fig, axes = plt.subplots(1, 2, figsize=(10, 3.5), constrained_layout=True)
        draw(event, metadata[event['clip']], axes, config)
        name = 'cases/' + event['event_id'] + '.png';fig.savefig(args.output / name, dpi=140);plt.close(fig)
        event['image'] = name
    for start in range(0, len(selected), 4):
        subset = selected[start:start + 4];fig, axes = plt.subplots(4, 2, figsize=(11, 11), constrained_layout=True)
        for i in range(4):
            if i < len(subset):draw(subset[i], metadata[subset[i]['clip']], axes[i], config)
            else:
                for axis in axes[i]:axis.set_visible(False)
        name = f'contact_sheet_{start // 4:03d}.png';fig.savefig(args.output / name, dpi=140);plt.close(fig)
        for event in subset:event['contact_sheet'] = name
    save(args.output / 'selection.json', {'status': 'RENDERED_PENDING_INSPECTION', 'seed': 'region_review_v1',
         'calibration_summary_sha256': digest(args.calibration / 'summary.json'),
         'candidate_ledger_sha256': digest(args.calibration / 'region_candidates.jsonl'),
         'population': dict(Counter(e['region_family'] + '/' + e['reference_status'] for e in candidates)),
         'selection': '8 hash-selected supported and 2 unresolved per available region family; report strata separately',
         'selected': selected})
    print(json.dumps({'status': 'RENDERED_PENDING_INSPECTION', 'cases': len(selected)}))


if __name__ == '__main__':main()
