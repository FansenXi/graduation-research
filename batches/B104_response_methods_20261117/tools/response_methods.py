"""Synthetic CPU comparison of matched pedestrian response distributions.

This module deliberately accepts only synthetic snapshots.  It does not connect
to a perception system, a simulator, an actual controller, or learned weights.
Coordinates are road-relative metres; all branches share one time grid.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from collections.abc import Mapping


@dataclass(frozen=True)
class Box:
    s: float
    l: float
    half_s: float
    half_l: float


@dataclass(frozen=True)
class Pedestrian:
    actor_id: str
    box: Box
    vs: float
    vl: float


@dataclass(frozen=True)
class Snapshot:
    episode_id: str
    observation_id: str
    capture_frame: int
    available_frame: int
    estimate_frame: int
    decision_frame: int
    source: str
    coverage: str
    target_status: str
    pedestrians: tuple[Pedestrian, ...]
    ego_speed_mps: float
    ego_actor_id: str
    ego_box: Box
    coordinates: str = 'road_s_l_right_v1'


@dataclass(frozen=True)
class Candidate:
    candidate_id: str
    episode_id: str
    actor_id: str
    decision_frame: int
    stride_frames: int
    boxes: tuple[Box, ...]
    upstream_feasible: bool


@dataclass(frozen=True)
class Track:
    actor_id: str
    episode_id: str
    decision_frame: int
    stride_frames: int
    boxes: tuple[Box, ...]
    start_status: str = 'unknown'
    start_frame: int | None = None


@dataclass(frozen=True)
class Branch:
    probability: float
    episode_id: str
    decision_frame: int
    stride_frames: int
    tracks: tuple[Track, ...]


@dataclass(frozen=True)
class Config:
    physics_step_s: float = .05
    stride_frames: int = 5
    max_age_frames: int = 2
    clearance_m: float = .5
    risk_limit: float = .05
    progress_scale_m: float = 10.
    jerk_scale_mps3: float = 5.
    progress_weight: float = 1.
    wait_weight: float = .2
    jerk_weight: float = .05
    walking_speed_mps: float = 1.2
    waiting_speed_threshold_mps: float = .05
    crossing_direction: int = -1
    response_delay_steps: int = 1
    hazard_bias: float = -2.5
    hazard_distance_weight: float = .12
    hazard_speed_weight: float = .25


def _number(x):
    if not isinstance(x, (int, float)) or isinstance(x, bool):
        return False
    try:
        return math.isfinite(x)
    except (OverflowError, TypeError):
        return False


def _box_ok(box):
    return (isinstance(box, Box) and all(_number(x) for x in (box.s, box.l, box.half_s, box.half_l))
            and box.half_s > 0 and box.half_l > 0)


def _config_ok(c):
    if not isinstance(c, Config):
        return False
    positive = (c.physics_step_s, c.progress_scale_m, c.jerk_scale_mps3, c.walking_speed_mps)
    nonnegative = (c.clearance_m, c.progress_weight, c.wait_weight, c.jerk_weight, c.waiting_speed_threshold_mps,
                   c.hazard_distance_weight, c.hazard_speed_weight)
    return (all(_number(x) and x > 0 for x in positive)
            and all(_number(x) and x >= 0 for x in nonnegative)
            and _number(c.risk_limit) and 0 <= c.risk_limit <= 1
            and _number(c.hazard_bias)
            and type(c.stride_frames) is int and c.stride_frames > 0
            and type(c.max_age_frames) is int and c.max_age_frames >= 0
            and type(c.response_delay_steps) is int and c.response_delay_steps >= 1
            and type(c.crossing_direction) is int and c.crossing_direction in (-1, 1))


def _input_error(snapshot, candidates, reference_id, config):
    if not _config_ok(config):
        return 'invalid_config'
    if not isinstance(snapshot, Snapshot) or snapshot.source != 'synthetic_cpu':
        return 'synthetic_input_required'
    if (not isinstance(snapshot.episode_id, str) or not snapshot.episode_id
            or not isinstance(snapshot.observation_id, str) or not snapshot.observation_id
            or not isinstance(snapshot.ego_actor_id, str) or not snapshot.ego_actor_id
            or not _box_ok(snapshot.ego_box) or snapshot.coordinates != 'road_s_l_right_v1'
            or not all(type(x) is int for x in (snapshot.capture_frame, snapshot.available_frame,
                                                 snapshot.estimate_frame, snapshot.decision_frame))
            or not 0 <= snapshot.capture_frame <= snapshot.available_frame <= snapshot.decision_frame
            or snapshot.estimate_frame != snapshot.decision_frame):
        return 'invalid_observation_timing_or_identity'
    if snapshot.decision_frame - snapshot.capture_frame > config.max_age_frames:
        return 'stale_observation'
    if snapshot.coverage != 'complete':
        return 'coverage_not_complete'
    if not isinstance(snapshot.pedestrians, tuple):
        return 'invalid_pedestrians'
    if snapshot.target_status == 'lost':
        return 'target_lost'
    if (snapshot.target_status not in ('tracked', 'clear')
            or (snapshot.target_status == 'clear' and snapshot.pedestrians)
            or (snapshot.target_status == 'tracked' and not snapshot.pedestrians)):
        return 'target_status_inconsistent'
    if len(snapshot.pedestrians) > 1:
        return 'multiple_pedestrians_not_supported'
    if (not _number(snapshot.ego_speed_mps) or snapshot.ego_speed_mps < 0
            or any(not isinstance(p, Pedestrian) or not isinstance(p.actor_id, str) or not p.actor_id
                   or p.actor_id == snapshot.ego_actor_id
                   or not _box_ok(p.box) or not _number(p.vs) or not _number(p.vl)
                   for p in snapshot.pedestrians)):
        return 'invalid_estimate'
    if any(math.hypot(p.vs, p.vl) > .1 for p in snapshot.pedestrians):
        return 'response_rule_requires_waiting_pedestrian'
    if not isinstance(candidates, tuple) or not candidates or len(candidates) > 100:
        return 'invalid_candidates'
    if any(not isinstance(c, Candidate) or not isinstance(c.candidate_id, str) or not c.candidate_id
           or c.episode_id != snapshot.episode_id or c.actor_id != snapshot.ego_actor_id
           or type(c.decision_frame) is not int or c.decision_frame != snapshot.decision_frame
           or type(c.stride_frames) is not int or c.stride_frames != config.stride_frames
           or type(c.upstream_feasible) is not bool or not isinstance(c.boxes, tuple)
           or not 2 <= len(c.boxes) <= 201 or not all(_box_ok(b) for b in c.boxes) for c in candidates):
        return 'invalid_candidates'
    ids = [c.candidate_id for c in candidates]
    if (len(set(ids)) != len(ids) or reference_id not in ids
            or any(len(c.boxes) != len(candidates[0].boxes) or c.boxes[0] != snapshot.ego_box
                   for c in candidates)):
        return 'candidate_grid_or_reference_mismatch'
    return None


def _interpolate(a, b, t):
    return Box(*(x + t * (y - x) for x, y in zip(
        (a.s, a.l, a.half_s, a.half_l), (b.s, b.l, b.half_s, b.half_l))))


def _clearance(a, b):
    return math.hypot(max(0., abs(a.s - b.s) - a.half_s - b.half_s),
                      max(0., abs(a.l - b.l) - a.half_l - b.half_l))


def continuous_clearance(a0, a1, b0, b1):
    """Minimum Euclidean clearance of linearly interpolated AABBs on [0, 1]."""
    if not all(_box_ok(x) for x in (a0, a1, b0, b1)):
        raise ValueError('invalid box')
    # Each signed separating gap is affine. Between its zero crossings the
    # active longitudinal and lateral gaps are affine, so their squared norm
    # has at most one interior minimum.
    points = {0., 1.}
    for axis, half in (('s', 'half_s'), ('l', 'half_l')):
        d0 = getattr(a0, axis) - getattr(b0, axis)
        d1 = getattr(a1, axis) - getattr(b1, axis)
        h0 = getattr(a0, half) + getattr(b0, half)
        h1 = getattr(a1, half) + getattr(b1, half)
        for sign in (-1., 1.):
            v0, v1 = sign * d0 - h0, sign * d1 - h1
            if v1 != v0:
                root = -v0 / (v1 - v0)
                if 0. < root < 1.:
                    points.add(root)
    boundaries = sorted(points)
    trials = set(boundaries)
    for lo, hi in zip(boundaries, boundaries[1:]):
        mid = (lo + hi) / 2.
        trials.add(mid)
        terms = []
        for axis, half in (('s', 'half_s'), ('l', 'half_l')):
            d0 = getattr(a0, axis) - getattr(b0, axis)
            dd = (getattr(a1, axis) - getattr(b1, axis)) - d0
            h0 = getattr(a0, half) + getattr(b0, half)
            dh = (getattr(a1, half) + getattr(b1, half)) - h0
            delta = d0 + mid * dd
            extent = h0 + mid * dh
            if abs(delta) > extent:
                sign = 1. if delta > 0 else -1.
                terms.append((sign * d0 - h0, sign * dd - dh))
            else:
                terms.append((0., 0.))
        denominator = sum(slope * slope for _, slope in terms)
        if denominator:
            optimum = -sum(intercept * slope for intercept, slope in terms) / denominator
            trials.add(max(lo, min(hi, optimum)))
    minimum = min(_clearance(_interpolate(a0, a1, t), _interpolate(b0, b1, t)) for t in trials)
    if not math.isfinite(minimum):
        raise ValueError('nonfinite clearance')
    return minimum


def assess_distribution(candidate, branches, actor_initial_boxes, clearance_m):
    """Validate a joint distribution and accumulate probability of any breach."""
    if (not isinstance(candidate, Candidate) or not isinstance(candidate.episode_id, str) or not candidate.episode_id
            or not isinstance(candidate.actor_id, str) or not candidate.actor_id
            or type(candidate.decision_frame) is not int or candidate.decision_frame < 0
            or type(candidate.stride_frames) is not int or candidate.stride_frames <= 0
            or not isinstance(candidate.boxes, tuple)
            or len(candidate.boxes) < 2 or not all(_box_ok(b) for b in candidate.boxes)
            or not isinstance(branches, tuple) or not branches
            or not isinstance(actor_initial_boxes, Mapping)
            or any(not isinstance(i, str) or not i or not _box_ok(b) for i, b in actor_initial_boxes.items())
            or not _number(clearance_m) or clearance_m < 0):
        raise ValueError('invalid risk input')
    probabilities = []
    evidence = []
    for branch in branches:
        if (not isinstance(branch, Branch) or not _number(branch.probability)
                or branch.probability < 0 or branch.probability > 1
                or branch.episode_id != candidate.episode_id
                or type(branch.decision_frame) is not int or branch.decision_frame != candidate.decision_frame
                or type(branch.stride_frames) is not int or branch.stride_frames != candidate.stride_frames
                or not isinstance(branch.tracks, tuple)):
            raise ValueError('invalid prediction branch')
        ids = [t.actor_id for t in branch.tracks if isinstance(t, Track)]
        if (len(ids) != len(branch.tracks) or any(not isinstance(i, str) or not i for i in ids)
                or len(ids) != len(set(ids))
                or set(ids) != set(actor_initial_boxes)):
            raise ValueError('missing or duplicate predicted actor')
        distances = []
        for track in branch.tracks:
            if (track.episode_id != candidate.episode_id
                    or type(track.decision_frame) is not int or track.decision_frame != candidate.decision_frame
                    or type(track.stride_frames) is not int or track.stride_frames != candidate.stride_frames
                    or not isinstance(track.boxes, tuple) or len(track.boxes) != len(candidate.boxes)
                    or not all(_box_ok(b) for b in track.boxes)
                    or track.boxes[0] != actor_initial_boxes[track.actor_id]
                    or track.start_status not in ('unknown', 'no_start', 'start')
                    or (track.start_status != 'start' and track.start_frame is not None)
                    or (track.start_status == 'start' and
                        (type(track.start_frame) is not int
                         or not candidate.decision_frame <= track.start_frame
                         <= candidate.decision_frame + candidate.stride_frames * (len(candidate.boxes) - 1)
                         or (track.start_frame - candidate.decision_frame) % candidate.stride_frames != 0))):
                raise ValueError('prediction time grid mismatch')
            distances.extend(continuous_clearance(a0, a1, b0, b1)
                             for a0, a1, b0, b1 in zip(candidate.boxes, candidate.boxes[1:],
                                                        track.boxes, track.boxes[1:]))
        minimum = min(distances) if distances else None
        # Conservatively include roundoff around the clearance boundary.
        unsafe = minimum is not None and minimum <= clearance_m + 1e-9
        evidence.append({'probability': branch.probability, 'minimum_clearance_m': minimum,
                         'unsafe': unsafe})
        probabilities.append(branch.probability)
    if not math.isclose(math.fsum(probabilities), 1., rel_tol=0., abs_tol=1e-9):
        raise ValueError('prediction probabilities do not sum to one')
    return {'risk': math.fsum(x['probability'] for x in evidence if x['unsafe']), 'branches': evidence}


def _cv(snapshot, count, dt, stride_frames):
    tracks = tuple(Track(p.actor_id, snapshot.episode_id, snapshot.decision_frame, stride_frames,
                         tuple(Box(p.box.s + i * dt * p.vs, p.box.l + i * dt * p.vl,
                                               p.box.half_s, p.box.half_l) for i in range(count)))
                   for p in snapshot.pedestrians)
    return (Branch(1., snapshot.episode_id, snapshot.decision_frame, stride_frames, tracks),)


def _response(snapshot, candidate, config):
    if not snapshot.pedestrians:
        return (Branch(1., snapshot.episode_id, snapshot.decision_frame, config.stride_frames, ()),)
    p = snapshot.pedestrians[0]
    dt = config.physics_step_s * config.stride_frames
    count = len(candidate.boxes)
    remaining = 1.
    branches = []
    for start in range(1, count):
        if start < config.response_delay_steps:
            logit = config.hazard_bias
        else:
            observed = start - config.response_delay_steps
            ego = candidate.boxes[observed]
            speed = (snapshot.ego_speed_mps if observed == 0 else
                     max(0., (ego.s - candidate.boxes[observed - 1].s) / dt))
            gap = p.box.s + observed * dt * p.vs - ego.s - p.box.half_s - ego.half_s
            logit = (config.hazard_bias + config.hazard_distance_weight * gap
                     - config.hazard_speed_weight * speed)
        logit = max(-30., min(30., logit))
        hazard = max(.01, min(.95, 1. / (1. + math.exp(-logit))))
        probability = remaining * hazard
        remaining *= 1. - hazard
        path = tuple(Box(p.box.s + i * dt * p.vs, p.box.l + i * dt * p.vl
                         + config.crossing_direction * config.walking_speed_mps
                         * dt * max(0, i - start), p.box.half_s, p.box.half_l)
                     for i in range(count))
        track = Track(p.actor_id, snapshot.episode_id, snapshot.decision_frame, config.stride_frames, path,
                      'start', snapshot.decision_frame + start * config.stride_frames)
        branches.append(Branch(probability, snapshot.episode_id, snapshot.decision_frame, config.stride_frames, (track,)))
    wait_path = _cv(snapshot, count, dt, config.stride_frames)[0].tracks[0].boxes
    wait_track = Track(p.actor_id, snapshot.episode_id, snapshot.decision_frame, config.stride_frames,
                       wait_path, 'no_start', None)
    branches.append(Branch(remaining, snapshot.episode_id, snapshot.decision_frame, config.stride_frames,
                           (wait_track,)))
    return tuple(branches)


def _cost(candidate, branches, config):
    dt = config.physics_step_s * config.stride_frames
    intervals = len(candidate.boxes) - 1
    progress = max(0., 1. - (candidate.boxes[-1].s - candidate.boxes[0].s) / config.progress_scale_m)
    wait = 0.
    for branch in branches:
        for track in branch.tracks:
            speeds = (math.hypot(b.s - a.s, b.l - a.l) / dt
                      for a, b in zip(track.boxes, track.boxes[1:]))
            stationary = sum(speed <= config.waiting_speed_threshold_mps
                             or math.isclose(speed, config.waiting_speed_threshold_mps,
                                             rel_tol=1e-9, abs_tol=1e-9) for speed in speeds)
            wait += branch.probability * stationary / intervals
    s = [box.s for box in candidate.boxes]
    jerks = [abs((s[i + 3] - 3 * s[i + 2] + 3 * s[i + 1] - s[i]) / dt ** 3)
             for i in range(max(0, len(s) - 3))]
    jerk = sum(jerks) / len(jerks) / config.jerk_scale_mps3 if jerks else 0.
    components = {'progress': config.progress_weight * progress, 'wait': config.wait_weight * wait,
                  'jerk': config.jerk_weight * jerk}
    return components, sum(components.values())


def compare(snapshot, candidates, reference_id, config):
    """Compare matched candidates; return a stop request when inputs are unusable."""
    error = _input_error(snapshot, candidates, reference_id, config)
    if error:
        return {'status': 'unavailable', 'reason': error, 'fallback': 'request_stop_preserve_native_brake'}
    try:
        dt = config.physics_step_s * config.stride_frames
        reference = next(c for c in candidates if c.candidate_id == reference_id)
        shared = _response(snapshot, reference, config)
        cv = _cv(snapshot, len(reference.boxes), dt, config.stride_frames)
        actor_initial_boxes = {p.actor_id: p.box for p in snapshot.pedestrians}
        forecasts = {'rule_cv': {c.candidate_id: cv for c in candidates},
                     'shared_response': {c.candidate_id: shared for c in candidates},
                     'candidate_response': {c.candidate_id: _response(snapshot, c, config) for c in candidates}}
        methods = {}
        for name, by_candidate in forecasts.items():
            rows = {}
            for candidate in candidates:
                branches = by_candidate[candidate.candidate_id]
                assessment = assess_distribution(candidate, branches, actor_initial_boxes, config.clearance_m)
                costs, total = _cost(candidate, branches, config)
                if not math.isfinite(total) or not all(math.isfinite(x) for x in costs.values()):
                    raise ValueError('nonfinite cost')
                rows[candidate.candidate_id] = {'upstream_feasible': candidate.upstream_feasible,
                    'risk': assessment['risk'], 'branch_risks': assessment['branches'],
                    'prediction': branches, 'costs': costs, 'total_cost': total,
                    'feasible': candidate.upstream_feasible and assessment['risk'] <= config.risk_limit}
            feasible = [c for c in candidates if rows[c.candidate_id]['feasible']]
            ranked = sorted(feasible, key=lambda c: (rows[c.candidate_id]['total_cost'], c.candidate_id))
            methods[name] = {'selected': ranked[0].candidate_id if ranked else None,
                             'ranked': [c.candidate_id for c in ranked],
                             'fallback': None if ranked else 'request_stop_preserve_native_brake',
                             'candidates': rows}
    except (ValueError, OverflowError, ZeroDivisionError):
        return {'status': 'unavailable', 'reason': 'invalid_prediction_or_numeric_result',
                'fallback': 'request_stop_preserve_native_brake'}
    return {'status': 'synthetic_only', 'observation_id': snapshot.observation_id,
            'decision_frame': snapshot.decision_frame, 'reference_id': reference_id, 'methods': methods}


def arbitrate_brake(native, auxiliary, *, feedback_verified=False):
    """Synthetic per-frame brake priority; this function sends no commands."""
    def valid(control):
        return (isinstance(control, Mapping) and all(k in control and _number(control[k])
                    for k in ('throttle', 'brake', 'steer'))
                and 0 <= control['throttle'] <= 1 and 0 <= control['brake'] <= 1
                and -1 <= control['steer'] <= 1)
    if not valid(native):
        raise ValueError('invalid native control')
    if not valid(auxiliary):
        return {'control': dict(native), 'reason': 'auxiliary_invalid_native_unchanged'}
    mode_keys = ('reverse', 'hand_brake', 'manual_gear_shift', 'gear')
    if (feedback_verified is not True or any(k not in native for k in mode_keys)
            or any(type(native[k]) is not bool for k in mode_keys[:3]) or type(native['gear']) is not int
            or native['reverse'] or native['hand_brake'] or native['gear'] < 0
            or (native['manual_gear_shift'] and native['gear'] <= 0)):
        return {'control': dict(native), 'reason': 'mode_or_feedback_unverified'}
    if native['throttle'] > 0 and native['brake'] > 0:
        return {'control': dict(native), 'reason': 'native_longitudinal_conflict'}
    result = dict(native)
    result['brake'] = max(native['brake'], auxiliary['brake'])
    result['throttle'] = 0. if result['brake'] > 0 else auxiliary['throttle']
    # Preserve the original native steer, gear and all other fields.
    return {'control': result, 'reason': 'brake_priority'}
