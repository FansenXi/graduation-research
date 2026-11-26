"""Pure IDM/MOBIL calculations for the shared two-car merge scene."""

from dataclasses import dataclass
import math

__all__ = ['MergeBody', 'IDMParameters', 'idm_acceleration', 'assess_merge',
           'speed_reference_step', 'merge_lateral_reference', 'observed_merge_bodies']


@dataclass(frozen=True)
class MergeBody:
    role: str
    s_m: float
    lateral_m: float
    speed_mps: float
    half_length_m: float
    half_width_m: float

    def __post_init__(self):
        values = (self.s_m, self.lateral_m, self.speed_mps, self.half_length_m, self.half_width_m)
        if not self.role or not all(math.isfinite(v) for v in values):
            raise ValueError('merge body requires a named finite state')
        if self.speed_mps < 0 or min(self.half_length_m, self.half_width_m) <= 0:
            raise ValueError('merge body requires forward speed and positive extents')


@dataclass(frozen=True)
class IDMParameters:
    desired_speed_mps: float = 3.
    acceleration_mps2: float = 1.5
    comfortable_braking_mps2: float = 2.
    minimum_gap_m: float = 1.
    time_headway_s: float = 1.
    speed_exponent: float = 4.

    def __post_init__(self):
        if any(type(v) not in (int, float) or not math.isfinite(v) or v <= 0 for v in vars(self).values()):
            raise ValueError('IDM parameters must be positive and finite')


def idm_acceleration(speed_mps, parameters, gap_m=None, leader_speed_mps=None):
    p = parameters
    braking = 0.
    if gap_m is not None:
        if gap_m <= 0:
            return -1e6
        closing = speed_mps-leader_speed_mps
        desired_gap = p.minimum_gap_m+max(0., speed_mps*p.time_headway_s +
                                        speed_mps*closing/(2.*math.sqrt(p.acceleration_mps2*p.comfortable_braking_mps2)))
        braking = (desired_gap/gap_m)**2
    value = p.acceleration_mps2*(1.-(speed_mps/p.desired_speed_mps)**p.speed_exponent-braking)
    return max(-1e6, value)


def _leader(own, neighbors, lane, width, virtual_stop=None):
    candidates = [{'role': other.role, 'gap_m': other.s_m-own.s_m-own.half_length_m-other.half_length_m,
                   'speed_mps': other.speed_mps}
                  for other in neighbors if abs(other.lateral_m-lane) <= width*.5 and other.s_m > own.s_m]
    if virtual_stop is not None:
        candidates.append({'role': 'route_stop', 'gap_m': virtual_stop-own.s_m-own.half_length_m, 'speed_mps': 0.})
    return min(candidates, key=lambda x: (x['gap_m'], x['role']), default=None)


def _following(own, front, parameters):
    if front is None:
        return idm_acceleration(own.speed_mps, parameters)
    return idm_acceleration(own.speed_mps, parameters, front['gap_m'], front['speed_mps'])


def assess_merge(own, neighbors, geometry, policy):
    parameters = IDMParameters(**policy['idm'])
    assumed = IDMParameters(**policy['assumed_follower_idm'])
    target, width = geometry.target_lane_l_m, geometry.lane_width_m
    current_front = _leader(own, neighbors, geometry.source_lane_l_m, width, policy['virtual_stop_s_m'])
    target_front = _leader(own, neighbors, target, width)
    old_a = _following(own, current_front, parameters)
    new_a = _following(own, target_front, parameters)
    behind = [x for x in neighbors if abs(x.lateral_m-target) <= width*.5 and x.s_m <= own.s_m]
    follower = min(behind, key=lambda x: (-x.s_m, x.role), default=None)
    before = after = 0.
    follower_gap = None
    if follower is not None:
        old_front = _leader(follower, [x for x in neighbors if x.role != follower.role], target, width)
        before = _following(follower, old_front, assumed)
        follower_gap = own.s_m-follower.s_m-own.half_length_m-follower.half_length_m
        after = idm_acceleration(follower.speed_mps, assumed, follower_gap, own.speed_mps)
    positive_gaps = (target_front is None or target_front['gap_m'] > 0) and (follower_gap is None or follower_gap > 0)
    safe = positive_gaps and new_a >= -policy['safe_braking_mps2'] and after > -policy['safe_braking_mps2']
    incentive = new_a-old_a+policy['politeness']*(after-before)
    return {'safe': safe, 'incentive_satisfied': incentive > policy['lane_change_threshold_mps2'],
            'incentive_mps2': incentive, 'self_current_acceleration_mps2': old_a,
            'self_target_acceleration_mps2': new_a, 'target_follower_before_acceleration_mps2': before,
            'target_follower_after_acceleration_mps2': after, 'target_follower_gap_m': follower_gap,
            'current_leader': current_front, 'target_leader': target_front,
            'target_follower_role': None if follower is None else follower.role}


def speed_reference_step(measured_speed_mps, desired_acceleration_mps2, dt_s, maximum_speed_mps,
                         maximum_braking_mps2, braking_preview_s, previous_mps):
    before = min(maximum_speed_mps, measured_speed_mps) if previous_mps is None else previous_mps
    acceleration = max(-maximum_braking_mps2, desired_acceleration_mps2)
    if acceleration < 0:
        value = max(0., min(before, measured_speed_mps+acceleration*braking_preview_s))
    else:
        value = min(maximum_speed_mps, max(before, measured_speed_mps)+acceleration*dt_s)
    return value


def merge_lateral_reference(s_m, start_s_m, initial_l_m, target_l_m, length_m):
    fraction = max(0., min(1., (s_m-start_s_m)/length_m))
    delta = target_l_m-initial_l_m
    lateral = initial_l_m+delta*fraction*fraction*(3.-2.*fraction)
    heading = math.atan(6.*delta*fraction*(1.-fraction)/length_m)
    return lateral, heading


def _body(actor):
    longitudinal, lateral = zip(*actor.box_vertices_sl_m)
    s_min, s_max = min(longitudinal), max(longitudinal)
    l_min, l_max = min(lateral), max(lateral)
    return MergeBody(actor.actor_id, (s_min+s_max)*.5, (l_min+l_max)*.5, max(0., actor.velocity_sl_m[0]),
                     (s_max-s_min)*.5, (l_max-l_min)*.5)


def observed_merge_bodies(feedback, observation, required_neighbor_id, max_age_frames, frame):
    own = _body(feedback.own_state)
    if (observation is None or observation.actor_id != feedback.actor_id
            or not observation.observed_frame <= observation.available_frame <= frame
            or frame-observation.observed_frame > max_age_frames):
        return own, None
    neighbors = tuple(_body(other) for other in observation.observed_actors
                      if other.valid and other.actor_id == required_neighbor_id)
    return own, neighbors or None
