"""World-frame regions and recorded ego footprint clearances."""
import numpy as np
from shapely.geometry import Polygon
from shapely.validation import explain_validity


def target_local_to_world(local_xy, origin_xy, world_heading_rad):
    """Invert the generator's target-heading-to-positive-Y reference frame."""
    angle = world_heading_rad - np.pi / 2.
    c, s = np.cos(angle), np.sin(angle)
    rotation = np.array([[c, -s], [s, c]])
    return np.asarray(local_xy) @ rotation.T + np.asarray(origin_xy)


def source_target_headings(frames, labels, target_times_us, target_ids, target_xy, numeric_epsilon):
    """Rebuild every cached target heading and verify the same world XY chain."""
    by_time = {}
    for row, time in enumerate(target_times_us):
        if int(time) % 1000:raise ValueError('Expected source millisecond timestamps')
        by_time.setdefault(int(time) // 1000, []).append(row)
    heading = np.full(len(target_ids), np.nan);matched = np.zeros(len(target_ids), dtype=bool)
    for frame in frames:
        stamp = int(frame['LIDAR_TOP']['timestamp'])
        rows = np.asarray(by_time.get(stamp, []), dtype=np.int64)
        if not len(rows):continue
        raw = labels[str(stamp)];lookup = {int(tid): i for i, tid in enumerate(raw['tracking_id'])}
        indexes = np.asarray([lookup[int(target_ids[r])] for r in rows], dtype=np.int64)
        boxes = np.asarray(raw.get('adj_bboxes') or raw['bboxes'], dtype=float)[indexes]
        pose = np.asarray(frame['RTK']['transform_matrix'], dtype=float)
        xy = boxes[:, :3] @ pose[:2, :3].T + pose[:2, 3]
        if not np.allclose(xy, target_xy[rows], atol=numeric_epsilon, rtol=0., equal_nan=True):
            raise ValueError('Source world XY differs from original target cache')
        direction = np.column_stack([np.cos(boxes[:, 6]), np.sin(boxes[:, 6]), np.zeros(len(boxes))]) @ pose[:3, :3].T
        heading[rows] = np.arctan2(direction[:, 1], direction[:, 0]);matched[rows] = True
    if not matched.all():raise ValueError('A cached target heading has no source observation')
    return heading


def polygon_from_element(element, numeric_epsilon=1e-8):
    try:
        raw = np.asarray(element['xyz'], dtype=float)
        if raw.ndim != 2 or raw.shape[0] not in (2, 3):
            return None, 'invalid_coordinate_layout'
        xy = raw.T[:, :2]
        if not np.isfinite(xy).all():return None, 'nonfinite_coordinates'
        if len(xy):xy = xy[np.r_[True, np.linalg.norm(np.diff(xy, axis=0), axis=1) > numeric_epsilon]]
        if len(xy) > 1 and np.linalg.norm(xy[-1] - xy[0]) <= numeric_epsilon:xy = xy[:-1]
        if len(xy) < 3:return None, 'fewer_than_three_vertices'
        polygon = Polygon(xy)
        if not polygon.is_valid:return None, 'invalid_polygon:' + explain_validity(polygon)
        if polygon.area <= numeric_epsilon:return None, 'zero_area'
        return {'vertices': xy, 'area_m2': float(polygon.area)}, None
    except (KeyError, TypeError, ValueError):
        return None, 'unreadable_coordinates'


def polygon_signed_distance(points, vertices, chunk_size=512):
    """Positive inside, negative outside; zero lies on the polygon boundary."""
    points, vertices = np.asarray(points, float), np.asarray(vertices, float)
    if points.ndim != 2 or points.shape[1] != 2 or len(vertices) < 3:
        raise ValueError('Expected XY points and polygon vertices')
    start, end = vertices, np.roll(vertices, -1, axis=0)
    edge = end - start
    norm2 = np.sum(edge * edge, axis=1)
    if np.any(norm2 <= 0):raise ValueError('Polygon has duplicate consecutive vertices')
    result = np.full(len(points), np.nan)
    for first in range(0, len(points), chunk_size):
        last = min(first + chunk_size, len(points));p = points[first:last]
        delta = p[:, None] - start[None]
        fraction = np.clip(np.sum(delta * edge[None], axis=2) / norm2[None], 0., 1.)
        distance = np.sqrt(np.square(delta - fraction[:, :, None] * edge[None]).sum(axis=2).min(axis=1))
        # Horizontal edges never cross the half-open ray; avoid zero division.
        dy = edge[:, 1]
        safe_dy = np.where(dy == 0., 1., dy)
        x_intersection = start[None, :, 0] + ((p[:, None, 1] - start[None, :, 1]) * edge[None, :, 0] / safe_dy[None])
        crosses = ((start[None, :, 1] > p[:, None, 1]) != (end[None, :, 1] > p[:, None, 1])) & (p[:, None, 0] < x_intersection)
        inside = crosses.sum(axis=1) % 2 == 1
        result[first:last] = np.where(inside, distance, -distance)
        result[first:last][~np.isfinite(p).all(axis=1)] = np.nan
    return result


def rectangle_signed_distance(local_xy, length_m, width_m):
    """Positive outside the oriented rectangle, negative inside."""
    q = np.abs(local_xy) - np.array([length_m / 2., width_m / 2.])
    return np.linalg.norm(np.maximum(q, 0.), axis=-1) + np.minimum(np.max(q, axis=-1), 0.)


def paired_ego_clearance(points, ego_xy, ego_yaw, target_radius, length_m, width_m):
    delta = np.asarray(points) - np.asarray(ego_xy)
    c, s = np.cos(ego_yaw), np.sin(ego_yaw)
    local = np.stack([delta[:, 0] * c + delta[:, 1] * s, -delta[:, 0] * s + delta[:, 1] * c], axis=-1)
    return rectangle_signed_distance(local, length_m, width_m) - np.asarray(target_radius)


def swept_ego_clearance(points, ego_xy, ego_yaw, target_radius, length_m, width_m, chunk_size=256):
    """Minimum clearance to the union of recorded per-frame ego footprints."""
    points, ego_xy = np.asarray(points), np.asarray(ego_xy)
    radius = np.broadcast_to(target_radius, (len(points),))
    result = np.full(len(points), np.nan);closest = np.full(len(points), -1, dtype=np.int64)
    if not len(ego_xy):return result, closest
    c, s = np.cos(ego_yaw), np.sin(ego_yaw)
    for first in range(0, len(points), chunk_size):
        last = min(first + chunk_size, len(points))
        delta = points[first:last, None] - ego_xy[None]
        local = np.stack([delta[:, :, 0] * c[None] + delta[:, :, 1] * s[None],
                          -delta[:, :, 0] * s[None] + delta[:, :, 1] * c[None]], axis=-1)
        distance = rectangle_signed_distance(local, length_m, width_m)
        valid = np.isfinite(distance).all(axis=1) & np.isfinite(radius[first:last])
        at = np.argmin(np.nan_to_num(distance, nan=np.inf), axis=1)
        rows = np.arange(last - first)
        result[first:last] = np.where(valid, distance[rows, at] - radius[first:last], np.nan)
        closest[first:last] = np.where(valid, at, -1)
    return result, closest
