"""State-only MOBIL lane choice with independent IDM following after commitment."""
from dataclasses import asdict, dataclass
import math
from .idm import IDMParameters, SpeedReference, acceleration


@dataclass(frozen=True)
class Vehicle:
    role: str
    s_m: float
    lateral_m: float
    speed_mps: float
    half_length_m: float
    half_width_m: float

    def __post_init__(self):
        if not self.role or any(not math.isfinite(v) for k, v in vars(self).items() if k != 'role'):
            raise ValueError('Named finite public vehicle state required')
        if self.speed_mps < 0 or min(self.half_length_m, self.half_width_m) <= 0:
            raise ValueError('Forward speed and positive physical extents required')


def leader(own, neighbors, lane_y, lane_width, virtual_stop=None):
    candidates = []
    for other in neighbors:
        if abs(other.lateral_m-lane_y) <= lane_width*.5 and other.s_m > own.s_m:
            candidates.append({'role': other.role, 'gap_m': other.s_m-own.s_m-own.half_length_m-other.half_length_m,
                               'speed_mps': other.speed_mps})
    if virtual_stop is not None:
        candidates.append({'role': 'route_stop', 'gap_m': virtual_stop-own.s_m-own.half_length_m, 'speed_mps': 0.})
    return min(candidates, key=lambda x: x['gap_m']) if candidates else None


def following(own, front, parameters):
    return acceleration(own.speed_mps, parameters, None if front is None else front['gap_m'], None if front is None else front['speed_mps'])


def assess(own, neighbors, config):
    if not isinstance(own, Vehicle) or any(not isinstance(v, Vehicle) for v in neighbors):
        raise ValueError('Public vehicle observations required')
    if len({own.role, *(x.role for x in neighbors)}) != len(neighbors)+1:
        raise ValueError('Unique vehicle roles required')
    p = IDMParameters(**config['idm']); follower_p = IDMParameters(**config['assumed_follower_idm'])
    target = config['target_lateral_m']; width = config['lane_width_m']; original_lane = target-width
    current_front = leader(own, neighbors, original_lane, width, config['virtual_stop_s_m'])
    target_front = leader(own, neighbors, target, width)
    old_a = following(own, current_front, p); new_a = following(own, target_front, p)
    behind = [x for x in neighbors if abs(x.lateral_m-target) <= width*.5 and x.s_m <= own.s_m]
    follower = max(behind, key=lambda x: x.s_m) if behind else None
    before = after = 0.; follower_gap = None
    if follower is not None:
        old_front = leader(follower, [x for x in neighbors if x.role != follower.role], target, width)
        before = following(follower, old_front, follower_p)
        follower_gap = own.s_m-follower.s_m-own.half_length_m-follower.half_length_m
        after = acceleration(follower.speed_mps, follower_p, follower_gap, own.speed_mps)
    positive_gaps = (target_front is None or target_front['gap_m'] > 0) and (follower_gap is None or follower_gap > 0)
    safe = positive_gaps and new_a >= -config['safe_braking_mps2'] and after > -config['safe_braking_mps2']
    incentive = new_a-old_a+config['politeness']*(after-before)
    return {'safe': safe, 'incentive_satisfied': incentive > config['lane_change_threshold_mps2'],
            'incentive_mps2': incentive, 'self_current_acceleration_mps2': old_a,
            'self_target_acceleration_mps2': new_a, 'target_follower_before_acceleration_mps2': before,
            'target_follower_after_acceleration_mps2': after, 'target_follower_gap_m': follower_gap,
            'current_leader': current_front, 'target_leader': target_front,
            'target_follower_role': None if follower is None else follower.role}


class MOBILPolicy:
    def __init__(self, config, dt_s=.05):
        positive = ['safe_braking_mps2', 'lane_change_threshold_mps2', 'lane_width_m', 'merge_duration_s', 'reference_maximum_braking_mps2', 'reference_braking_preview_s']
        if not all(math.isfinite(config[k]) and config[k] > 0 for k in positive) or not 0 <= config['politeness'] <= 1:
            raise ValueError('Finite positive MOBIL limits and bounded politeness required')
        if not all(math.isfinite(config[k]) for k in ['target_lateral_m', 'virtual_stop_s_m', 'goal_s_m', 'decision_start_s']) or dt_s <= 0 or not math.isfinite(dt_s):
            raise ValueError('Finite geometry, readiness and positive time step required')
        self.config = config; self.dt_s = dt_s; self.idm = IDMParameters(**config['idm'])
        IDMParameters(**config['assumed_follower_idm'])
        self.reference = SpeedReference(self.idm.desired_speed_mps, config['reference_maximum_braking_mps2'], config['reference_braking_preview_s'])
        self.commit_time_s = None; self.initial_y = None; self.last_time_s = None

    def decide(self, time_s, own, neighbors):
        if not math.isfinite(time_s) or (self.last_time_s is not None and abs(time_s-self.last_time_s-self.dt_s) > 1e-6):
            raise ValueError('Consecutive measured physical times required')
        self.last_time_s = time_s; cfg = self.config; assessment = assess(own, neighbors, cfg)
        if self.commit_time_s is None and time_s >= cfg['decision_start_s'] and assessment['safe'] and assessment['incentive_satisfied']:
            self.commit_time_s = time_s; self.initial_y = own.lateral_m
        if self.commit_time_s is None:
            front = assessment['current_leader']; lateral = cfg['target_lateral_m']-cfg['lane_width_m']; mode = 'approach_or_wait'
        else:
            front = assessment['target_leader']; fraction = max(0., min(1., (time_s-self.commit_time_s)/cfg['merge_duration_s']))
            smooth = fraction*fraction*(3.-2.*fraction); lateral = self.initial_y+(cfg['target_lateral_m']-self.initial_y)*smooth
            mode = 'finished' if own.s_m >= cfg['goal_s_m'] and abs(own.lateral_m-cfg['target_lateral_m']) < .5 else 'merge_or_follow'
        desired_a = following(own, front, self.idm); speed, reference = self.reference.advance(own.speed_mps, desired_a, self.dt_s)
        return {'mode': mode, 'target_speed_mps': speed, 'target_lateral_m': lateral, 'committed': self.commit_time_s is not None,
                'commit_time_s': self.commit_time_s, 'assessment': assessment, 'speed_reference': reference,
                'observation': {'time_s': time_s, 'own': asdict(own), 'neighbors': [asdict(x) for x in neighbors]}}
