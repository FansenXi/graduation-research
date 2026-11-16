"""Disconnected CPU-only recovery arbitration prototype; never use on a vehicle."""
from copy import deepcopy
from fractions import Fraction
import math

from check_protocol import validate_guard_v2
from recovery_geometry import conservative_own_bounds, validate_own_motion


def _finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _box(value):
    return (isinstance(value, (list, tuple)) and len(value) == 4
            and all(_finite(x) for x in value) and value[0] < value[1] and value[2] < value[3])


def _valid_longitudinal(control):
    return (isinstance(control, dict) and all(_finite(control.get(k)) for k in ('throttle', 'brake', 'steer'))
            and 0 <= control['throttle'] <= 1 and 0 <= control['brake'] <= 1 and -1 <= control['steer'] <= 1)


def _control_state(control):
    return (isinstance(control, dict) and all(type(control.get(k)) is bool for k in ('hand_brake', 'reverse', 'manual_gear_shift'))
            and type(control.get('gear')) is int)


def _verify_readback(frame, actor_id, native, previous, actual):
    if not _control_state(native) or not isinstance(previous, dict) or not isinstance(actual, dict):
        return False
    prior = previous.get('control_values')
    if (not _valid_longitudinal(prior) or not _valid_longitudinal(actual)
            or not _control_state(prior) or not _control_state(actual)):
        return False
    command_id = previous.get('command_id')
    if (frame < 1 or not isinstance(actor_id, str) or not actor_id
            or previous.get('actor_id') != actor_id or actual.get('actor_id') != actor_id
            or actual.get('command_id_origin') not in ('adapter_pending_attribution', 'backend_independent_id')
            or not isinstance(command_id, str) or not command_id or actual.get('command_id') != command_id
            or previous.get('control_type') != 'vehicle'
            or type(previous.get('issued_frame')) is not int or previous['issued_frame'] != frame-1
            or type(previous.get('apply_frame')) is not int or previous['apply_frame'] != frame
            or type(previous.get('valid_through_frame')) is not int or previous['valid_through_frame'] != frame
            or type(actual.get('frame')) is not int or actual['frame'] != frame
            or type(actual.get('applied_frame')) is not int or actual['applied_frame'] != frame):
        return False
    if any(abs(prior[key]-actual[key]) > 1e-5 for key in ('throttle', 'brake', 'steer')):
        return False
    if any(not (native[key] == prior[key] == actual[key]) for key in ('hand_brake', 'reverse', 'manual_gear_shift')):
        return False
    if native['reverse'] or native['hand_brake']:
        return False
    if native['manual_gear_shift']:
        return native['gear'] > 0 and native['gear'] == prior['gear'] == actual['gear']
    return native['gear'] >= 0 and prior['gear'] >= 0 and actual['gear'] > 0


def _swept_intersection(box, velocity, p, w, corridor, start, end, tolerance):
    """Intersect closed affine intervals using exact rational arithmetic."""
    if not all(_finite(x) for x in (*box, *velocity, p, w, *corridor, tolerance)):
        return None
    s0, s1, l0, l1 = map(Fraction, box)
    vs, vl = map(Fraction, velocity)
    cs0, cs1, cl0, cl1 = map(Fraction, corridor)
    p, w, tolerance = Fraction(p), Fraction(w), Fraction(tolerance)
    start, end = Fraction(start), Fraction(end)
    inequalities = ((-(vs+w), s1+p-cs0+tolerance), (vs-w, cs1-s0+p+tolerance),
                    (-(vl+w), l1+p-cl0+tolerance), (vl-w, cl1-l0+p+tolerance))
    for a, b in inequalities:
        if a == 0:
            if b < 0:
                return False
            continue
        bound = b/a
        if a > 0:
            end = min(end, bound)
        else:
            start = max(start, bound)
        if start > end:
            return False
    return True


def _clearance(frame, obs, cfg):
    if not isinstance(obs, dict):
        return False, 'observation_missing'
    observed, available = obs.get('observed_frame'), obs.get('available_frame')
    if type(observed) is not int or type(available) is not int or not 0 <= observed <= available <= frame:
        return False, 'observation_time_invalid'
    if frame - observed > cfg['max_observation_age_frames']:
        return False, 'observation_stale'
    if obs.get('coverage_complete') is not True or obs.get('objects_complete') is not True:
        return False, 'coverage_unknown'
    if obs.get('yielding_status') != cfg['required_yielding_status']:
        return False, 'yielding_or_unknown'
    own, objects = obs.get('own'), obs.get('objects')
    if (not isinstance(own, dict) or type(own.get('frame')) is not int or own['frame'] != frame
            or type(own.get('available_frame')) is not int or own['available_frame'] != frame or not isinstance(objects, list)):
        return False, 'geometry_invalid'
    try:
        ego = conservative_own_bounds(own, obs.get('vehicle_geometry'), obs.get('road_frame'))
        validate_own_motion(own, obs.get('road_frame'))
    except (ValueError, OverflowError):
        return False, 'geometry_invalid'
    corridor = (ego[0], ego[1]+cfg['corridor_forward_m'],
                ego[2]-cfg['corridor_lateral_margin_m'], ego[3]+cfg['corridor_lateral_margin_m'])
    age = (frame-observed)*Fraction(str(cfg['physics_step_s']))
    end = age+Fraction(str(cfg['prediction_horizon_s']))
    if not all(_finite(x) for x in corridor):
        return False, 'geometry_invalid'
    ids = []
    for item in objects:
        if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not item['id']:
            return False, 'object_invalid'
        velocity, p = item.get('velocity'), item.get('position_error_bound_m')
        w, horizon = item.get('velocity_error_bound_mps'), item.get('motion_bound_horizon_s')
        if (item.get('valid') is not True or not _box(item.get('box')) or not isinstance(velocity, (list, tuple))
                or len(velocity) != 2 or not all(_finite(x) for x in velocity)
                or not _finite(p) or p < 0 or not _finite(w) or w < 0
                or not _finite(horizon) or Fraction(str(horizon)) < end):
            return False, 'object_invalid'
        ids.append(item['id'])
        occupied = _swept_intersection(item['box'], velocity, p, w, corridor, age, end, cfg['intersection_tolerance_m'])
        if occupied is None:
            return False, 'sweep_unknown'
        if occupied:
            return False, 'occupied_or_predicted'
    if len(ids) != len(set(ids)):
        return False, 'object_invalid'
    if 'expected_ids' in obs:
        expected = obs['expected_ids']
        if not isinstance(expected, list) or not all(isinstance(x, str) for x in expected) or set(ids) != set(expected):
            return False, 'objects_missing'
    return True, 'clear'


class Guard:
    def __init__(self, mode, config, decision_origin=0, decision_period=5):
        if (mode not in ('G', 'O') or type(decision_origin) is not int or type(decision_period) is not int
                or decision_period < 1 or validate_guard_v2(config)):
            raise ValueError('invalid mode, decision clock, or v2 guard configuration')
        self.mode, self.cfg = mode, dict(config)
        self.origin, self.period = decision_origin, decision_period
        self.last_frame = None
        self.active = False
        self.stall_count = self.clear_count = self.takeover_count = 0

    def _reset(self):
        self.active = False
        self.stall_count = self.clear_count = self.takeover_count = 0

    def update(self, frame, proposal_mps, speed_mps, observation, native_control, pi_control, task_active,
               previous_command, control_readback):
        if type(frame) is not int or frame < 0 or (self.last_frame is not None and frame <= self.last_frame):
            raise ValueError('frames must increase strictly')
        if not _valid_longitudinal(native_control):
            raise ValueError('valid original control is required')
        gap = self.last_frame is not None and frame != self.last_frame+1
        if gap:
            self._reset()
        self.last_frame = frame
        control = deepcopy(native_control)
        result = lambda reason: {'frame': frame, 'active': self.active, 'reason': reason,
                                 'stall_count': self.stall_count, 'clear_count': self.clear_count,
                                 'takeover_count': self.takeover_count, 'control': control}
        if task_active is not True:
            self._reset()
            return result('task_inactive')
        if native_control['throttle'] > 0 and native_control['brake'] > 0:
            self._reset()
            return result('native_longitudinal_conflict')
        if not _finite(proposal_mps) or proposal_mps < 0 or not _finite(speed_mps) or speed_mps < 0:
            self._reset()
            return result('model_or_speed_invalid')
        if not _valid_longitudinal(pi_control) or (pi_control['throttle'] > 0 and pi_control['brake'] > 0):
            self._reset()
            return result('pi_control_invalid')
        is_clear, reason = _clearance(frame, observation, self.cfg)
        if not is_clear or speed_mps > self.cfg['overspeed_mps']:
            self._reset()
            return result(reason if not is_clear else 'overspeed')
        if abs(speed_mps-observation['own']['speed_mps']) > 1e-9:
            self._reset()
            return result('speed_input_mismatch')
        if not _verify_readback(frame, observation['own']['actor_id'], native_control, previous_command, control_readback):
            self._reset()
            return result('control_readback_unknown')
        self.clear_count += 1
        if self.active:
            self.takeover_count = self.takeover_count+1 if proposal_mps >= self.cfg['native_takeover_mps'] else 0
            if self.takeover_count >= self.cfg['native_takeover_samples']:
                self._reset()
                return result('native_takeover')
        else:
            low = proposal_mps < self.cfg['proposal_stall_below_mps'] and speed_mps < self.cfg['speed_stall_below_mps']
            self.stall_count = self.stall_count+1 if low else 0
            if (frame >= self.origin and (frame-self.origin) % self.period == 0
                    and self.stall_count >= self.cfg['stall_samples'] and self.clear_count >= self.cfg['clear_samples']):
                self.active = True
        if self.active:
            control['brake'] = max(native_control['brake'], pi_control['brake']) if self.mode == 'G' else pi_control['brake']
            control['throttle'] = 0.0 if control['brake'] > 0 else pi_control['throttle']
            return result('active')
        return result('frame_gap' if gap else 'warming')
