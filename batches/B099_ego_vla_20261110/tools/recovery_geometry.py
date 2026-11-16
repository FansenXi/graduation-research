"""Synthetic self-geometry validation; release evidence must be checked separately."""
import hashlib
import itertools
import json
import math


def _finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _vector(value, length):
    return isinstance(value, (tuple, list)) and len(value) == length and all(_finite(x) for x in value)


def _sha(value):
    return isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value)


def _canonical_hash(value, excluded):
    data = {k: v for k, v in value.items() if k not in excluded}
    encoded = json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def geometry_hash(geometry):
    return _canonical_hash(geometry, ('geometry_sha256', 'validation_evidence_sha256'))


def _rigid(matrix):
    if not _vector(matrix, 16):
        return False
    if any(abs(matrix[12+i] - value) > 1e-6 for i, value in enumerate((0., 0., 0., 1.))):
        return False
    r = [[matrix[4*i+j] for j in range(3)] for i in range(3)]
    det = (r[0][0]*(r[1][1]*r[2][2]-r[1][2]*r[2][1])
           - r[0][1]*(r[1][0]*r[2][2]-r[1][2]*r[2][0])
           + r[0][2]*(r[1][0]*r[2][1]-r[1][1]*r[2][0]))
    return (abs(det-1.) <= 1e-6 and all(abs(sum(r[i][k]*r[j][k] for k in range(3)) - float(i == j)) <= 1e-6
                                      for i in range(3) for j in range(3)))


def _transform(matrix, point):
    return tuple(sum(matrix[4*i+j]*point[j] for j in range(3)) + matrix[4*i+3] for i in range(3))


def conservative_own_bounds(own, geometry, road):
    """Return the union of reported and reconstructed bounds, or raise ValueError.

    Hash consistency and numerical checks do not constitute independent evidence
    verification; this function is for the batch's disconnected CPU prototype.
    """
    try:
        if not all(isinstance(x, dict) for x in (own, geometry, road)):
            raise ValueError('missing self geometry inputs')
        actor = own['actor_id']
        if (not isinstance(actor, str) or not actor or geometry['actor_id'] != actor
                or not isinstance(geometry['geometry_id'], str) or not geometry['geometry_id']):
            raise ValueError('self geometry identity mismatch')
        sources = {'onboard_estimate': (('vehicle_specification',), ('public_navigation',)),
                   'simulator_own_diagnostic': (('vehicle_specification', 'simulator_own_geometry_diagnostic'),
                                                ('public_navigation', 'simulator_geometry_diagnostic'))}
        if (own['source'] not in sources or geometry['source'] not in sources[own['source']][0]
                or road['source'] not in sources[own['source']][1]):
            raise ValueError('self geometry source mismatch')
        if (not _sha(geometry['geometry_sha256']) or not _sha(geometry['validation_evidence_sha256'])
                or geometry['geometry_sha256'] != geometry_hash(geometry)):
            raise ValueError('self geometry hash mismatch')
        if (road['frame_id'] != 'road_s_l_right_v1' or not _vector(road['origin_world_xy_m'], 2)
                or not _finite(road['axis_yaw_world_rad']) or not _sha(road['reference_sha256'])
                or not _sha(road['evidence_sha256'])
                or road['reference_sha256'] != _canonical_hash(road, ('reference_sha256', 'evidence_sha256'))
                or own['road_frame_sha256'] != road['reference_sha256']):
            raise ValueError('road reference mismatch')
        for value in (road['origin_error_bound_m'], road['axis_yaw_error_bound_rad'],
                      own['position_error_bound_m'], own['orientation_error_bound_rad'], geometry['geometry_error_bound_m']):
            if not _finite(value) or value < 0:
                raise ValueError('self geometry uncertainty unknown')
        pose, local = own['world_from_body_4x4'], geometry['body_from_box_4x4']
        extents, reported = geometry['half_extents_xyz_m'], own['bounds_sl_m']
        if (not _rigid(pose) or not _rigid(local) or not _vector(extents, 3) or any(x <= 0 for x in extents)
                or not _vector(reported, 4) or not reported[0] < reported[1] or not reported[2] < reported[3]
                or not _vector(own['position_sl_m'], 2) or not _finite(own['heading_rad'])
                or math.hypot(pose[0], pose[4]) < 1e-9):
            raise ValueError('self geometry invalid')
        axis = road['axis_yaw_world_rad']
        c, s = math.cos(axis), math.sin(axis)
        origin = road['origin_world_xy_m']
        dx, dy = pose[3]-origin[0], pose[7]-origin[1]
        position = (dx*c+dy*s, -dx*s+dy*c)
        heading = (math.atan2(pose[4], pose[0])-axis+math.pi) % (2*math.pi)-math.pi
        angle_error = (own['heading_rad']-heading+math.pi) % (2*math.pi)-math.pi
        if math.dist(position, own['position_sl_m']) > 1e-4 or abs(angle_error) > 1e-6:
            raise ValueError('self pose and road coordinates disagree')
        corners = [_transform(local, tuple(sign[i]*extents[i] for i in range(3)))
                   for sign in itertools.product((-1., 1.), repeat=3)]
        radius = max(math.hypot(*point) for point in corners)
        world = [_transform(pose, point) for point in corners]
        projected = [((p[0]-origin[0])*c+(p[1]-origin[1])*s,
                      -(p[0]-origin[0])*s+(p[1]-origin[1])*c) for p in world]
        margin = (own['position_error_bound_m'] + geometry['geometry_error_bound_m']
                  + 2*radius*math.sin(min(own['orientation_error_bound_rad']+road['axis_yaw_error_bound_rad'], math.pi)/2))
        envelope = (min(p[0] for p in projected)-margin, max(p[0] for p in projected)+margin,
                    min(p[1] for p in projected)-margin, max(p[1] for p in projected)+margin)
        if (not all(_finite(x) for x in envelope) or reported[0] > envelope[0]+1e-4 or reported[1] < envelope[1]-1e-4
                or reported[2] > envelope[2]+1e-4 or reported[3] < envelope[3]-1e-4):
            raise ValueError('reported bounds do not contain the self envelope')
        return (min(reported[0], envelope[0]), max(reported[1], envelope[1]),
                min(reported[2], envelope[2]), max(reported[3], envelope[3]))
    except (KeyError, TypeError, OverflowError, ZeroDivisionError) as exc:
        raise ValueError('self geometry inputs invalid') from exc


def validate_own_motion(own, road):
    """Check three-dimensional speed and its fixed-road horizontal projection."""
    try:
        velocity, planar, pose = own['velocity_world_xyz_mps'], own['velocity_sl_mps'], own['world_from_body_4x4']
        if (not _vector(velocity, 3) or not _vector(planar, 2) or not _rigid(pose)
                or not _finite(road['axis_yaw_world_rad'])):
            raise ValueError('self motion incomplete')
        for key in ('speed_mps', 'speed_error_bound_mps', 'velocity_error_bound_mps', 'orientation_error_bound_rad'):
            if not _finite(own[key]) or own[key] < 0:
                raise ValueError('self motion error bound unknown')
        c, s = math.cos(road['axis_yaw_world_rad']), math.sin(road['axis_yaw_world_rad'])
        expected = (velocity[0]*c+velocity[1]*s, -velocity[0]*s+velocity[1]*c)
        forward = (pose[0], pose[4], pose[8])
        projection = abs(sum(v*f for v, f in zip(velocity, forward)))
        allowed = (own['speed_error_bound_mps'] + own['velocity_error_bound_mps']
                   + 2*math.hypot(*velocity)*math.sin(min(own['orientation_error_bound_rad'], math.pi)/2) + 1e-4)
        if (not all(_finite(x) for x in (*expected, projection, allowed))
                or math.dist(expected, planar) > 1e-4 or abs(own['speed_mps']-projection) > allowed):
            raise ValueError('self speed or road velocity inconsistent')
    except (KeyError, TypeError, OverflowError) as exc:
        raise ValueError('self motion inputs invalid') from exc
