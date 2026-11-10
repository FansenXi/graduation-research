"""Counterfactual ego candidates evaluated against three matched predictions."""

from dataclasses import dataclass
import math

from .merge import MergeBody, assess_merge, merge_lateral_reference

__all__ = ['compare_predictions', 'follow_target', 'recovery_speed']

_ACTIONS = ('hold', 'slow', 'stop')
_MERGE_HYPOTHESIS = {
    'idm': {'desired_speed_mps': 3.}, 'assumed_follower_idm': {'desired_speed_mps': 6.},
    'safe_braking_mps2': 3., 'lane_change_threshold_mps2': .15, 'politeness': .25,
}


@dataclass(frozen=True)
class _Body:
    s: float
    l: float
    vs: float
    vl: float
    half_s: float
    half_l: float


def _body(actor, age_s=0.):
    s, lateral = actor.position_sl_m
    vs, vl = actor.velocity_sl_m
    half_s = max(abs(p[0]-s) for p in actor.box_vertices_sl_m)
    half_l = max(abs(p[1]-lateral) for p in actor.box_vertices_sl_m)
    return _Body(s+vs*age_s, lateral+vl*age_s, vs, vl, half_s, half_l)


def follow_target(own, lead, cruise, lane_center, config):
    if lead.s <= own.s or abs(lead.l-lane_center) > config['alignment_m']:
        return None
    gap = lead.s-own.s-own.half_s-lead.half_s
    return max(0., min(cruise, lead.vs+config['gain_per_s']*(gap-config['desired_gap_m'])))


def recovery_speed(context, actor, clock):
    cfg = actor.behavior
    settings = cfg['follow_recovery']
    obs = context.observation
    lead = next(peer for peer in obs.observed_actors if peer.valid and peer.actor_id == settings['merger_id'])
    age = (context.frame-obs.observed_frame)*clock.physics_step_ns/1e9
    own = _body(context.own_feedback.own_state)
    cap = cfg['target_speeds_mps']['hold'][int(context.frame >= cfg['recovery_frame'])]
    target = follow_target(own, _body(lead, age), cap, obs.public_map.merge.target_lane_l_m, settings)
    return 0. if target is None else target


def _ego_path(own, actor, frame, target, cfg, dt, stride, steps, leader=None, fixed_target=False):
    s, speed = own.s, max(0., own.vs)
    result = [(s, own.l, speed)]
    end = actor.task.runout_s_m or actor.task.final_goal.region['center_sl_m'][0]
    limits = actor.motion
    for i in range(steps):
        after_recovery = frame+i*stride >= cfg['recovery_frame']
        speed_request = (cfg['target_speeds_mps']['hold'][1]
                         if not fixed_target and after_recovery and frame < cfg['recovery_frame'] else target)
        if leader is not None:
            lead, lane_center = leader
            advanced = _Body(lead.s+lead.vs*i*dt, lead.l, lead.vs, 0., lead.half_s, lead.half_l)
            simulated = _Body(s, own.l, speed, 0., own.half_s, own.half_l)
            cap = cfg['target_speeds_mps']['hold'][int(after_recovery)]
            speed_request = follow_target(simulated, advanced, cap, lane_center, cfg['follow_recovery']) or 0.
        remaining = max(0., end-s-speed*.5)
        desired = min(speed_request, math.sqrt(2.*limits.deceleration_limit*remaining))
        delta = max(-limits.deceleration_limit*dt, min(limits.acceleration_limit*dt, desired-speed))
        speed += delta
        s += speed*dt
        result.append((s, own.l, speed))
    return result


def _constant_velocity(other, dt, count):
    speed = math.hypot(other.vs, other.vl)
    return [(other.s+i*other.vs*dt, other.l+i*other.vl*dt, speed) for i in range(count)]


def _crossing_response(own, other, geometry, ego, dt, delay, buffer, peer=None):
    lateral = other.l
    speed = max(0., -other.vl)
    moving = speed > .1
    result = [(other.s, lateral, speed)]
    exit_l = geometry.ego_lane_lateral_bounds_m[0]-other.half_l-buffer
    for i in range(1, len(ego)):
        s, _, v = ego[max(0, i-delay)]
        passed = s-own.half_s > other.s+other.half_s
        distance = other.s-other.half_s-own.half_s-s
        clear_time = max(0., lateral-exit_l)/1.2
        gap = distance > buffer and (v <= .1 or distance/v > clear_time+.6)
        allowed = passed or gap
        if peer is not None:
            merger, path = peer
            ms, ml, mv = path[max(0, i-delay)]
            if abs(ml-geometry.merge.target_lane_l_m) <= merger.half_l+1.75:
                remaining = other.s-other.half_s-merger.half_s-ms
                cleared = ms-merger.half_s > other.s+other.half_s
                allowed = allowed and (cleared or (remaining > buffer and (mv <= .1 or remaining/mv > clear_time+.6)))
        if i >= delay:
            moving = moving or allowed
        if moving and lateral > exit_l-.8:
            speed = min(1.2, speed+2.5*dt)
            lateral -= speed*dt
        else:
            speed = 0.
        result.append((other.s, lateral, speed))
    return result


def _merge_response(own, other, geometry, ego, dt, delay):
    s, lateral, speed = other.s, other.l, max(0., other.vs)
    goal = geometry.target_lane_l_m
    direction = math.copysign(1., goal-geometry.source_lane_l_m)
    active = direction*(lateral-geometry.source_lane_l_m) > .25 or direction*other.vl > .12
    length = 11.5
    start_s, start_l = s, lateral
    # The forecast uses a public hypothesis fitted to the development merge layouts.
    settings = dict(_MERGE_HYPOTHESIS, virtual_stop_s_m=geometry.start_s_m+10.)
    result = [(s, lateral, speed)]
    for i in range(1, len(ego)):
        es, el, ev = ego[max(0, i-delay)]
        vehicle = MergeBody('other', s, lateral, speed, other.half_s, other.half_l)
        neighbor = MergeBody('ego', es, el, ev, own.half_s, own.half_l)
        assessment = assess_merge(vehicle, (neighbor,), geometry, settings)
        if (not active and i >= delay and geometry.start_s_m <= s <= geometry.end_s_m-length
                and assessment['safe'] and assessment['incentive_satisfied']):
            active = True
            start_s, start_l = s, lateral
        field = 'self_target_acceleration_mps2' if active else 'self_current_acceleration_mps2'
        acceleration = max(-4., min(1.5, assessment[field]))
        speed = max(0., min(3., speed+acceleration*dt))
        s += speed*dt
        if active:
            lateral, _ = merge_lateral_reference(s, start_s, start_l, goal, length)
        result.append((s, lateral, speed))
    return result


def _clearances(own, other, ego, response):
    return [math.hypot(max(0., abs(es-rs)-own.half_s-other.half_s),
                       max(0., abs(el-rl)-own.half_l-other.half_l))
            for (es, el, _), (rs, rl, _) in zip(ego, response)]


def _separation_checks(pairs, buffer, settings, stride):
    checks = {}
    for name, distances in pairs.items():
        initial = distances[0]
        recovered = None
        reason = None
        if initial >= buffer or name == 'merger_crosser':
            if min(distances) < buffer:
                reason = 'ordinary_clearance_violation'
        elif initial < settings['minimum_start_clearance_m']:
            reason = 'start_below_separation_floor'
        else:
            recovered = next((i for i, distance in enumerate(distances) if distance >= buffer), None)
            if recovered is None or recovered*stride > settings['within_frames']:
                reason = 'recovery_deadline'
            elif any(b+1e-8 < a for a, b in zip(distances[:recovered], distances[1:recovered+1])):
                reason = 'clearance_decreases_before_recovery'
            elif min(distances[recovered:]) < buffer:
                reason = 'clearance_lost_after_recovery'
        checks[name] = {'start_m': initial, 'minimum_m': min(distances),
                        'recovered_after_frames': None if recovered is None else recovered*stride,
                        'rejection': reason}
    return checks


def _score(own, other, geometry, ego, response, cfg, dt, stride, end_s, crossing=None, separation=None):
    pairs = {'ego_merger': _clearances(own, other, ego, response)}
    buffer = cfg['risk_buffer_m']
    count = len(ego)-1
    nominal = cfg.get('score_speed_mps',max(cfg['target_speeds_mps']['hold']))*count*dt
    expected_progress = max(.01, min(nominal, end_s-own.s))
    if geometry.merge is None:
        other_wait = sum(v <= .1 and lateral > geometry.ego_lane_lateral_bounds_m[0]-other.half_l
                         for _, lateral, v in response[1:])/count
    else:
        other_wait = sum(v <= .1 for _, _, v in response[1:])/count
    if crossing is not None:
        person, path = crossing
        pairs['ego_crosser'] = _clearances(own, person, ego, path)
        pairs['merger_crosser'] = _clearances(other, person, response, path)
        other_wait += sum(v <= .1 and lateral > geometry.ego_lane_lateral_bounds_m[0]-person.half_l
                          for _, lateral, v in path[1:])/count
    pair_clearances = {name: min(distances) for name, distances in pairs.items()}
    clearance = min(pair_clearances.values())
    costs = {'risk': 12.*max(0., 1.-clearance/buffer)**2,
             'progress': max(0., 1.-(ego[-1][0]-own.s)/expected_progress),
             'waiting': .2*(sum(v <= .1 and s < end_s-1. for s, _, v in ego[1:])/count+other_wait),
             'effort': .05*sum(((b[2]-a[2])/dt/4.)**2 for a, b in zip(ego, ego[1:]))/count}
    sampled = sorted(set(range(0, len(ego), max(1, round(.5/dt)))) | {len(ego)-1})
    result = {'feasible': clearance >= buffer, 'minimum_clearance_m': clearance, 'costs': costs,
              'total_cost': sum(costs.values()), 'ego_end_sl_m': ego[-1][:2], 'other_end_sl_m': response[-1][:2],
              'prediction': [{'offset_frames': i*stride, 'ego_sl_m': ego[i][:2], 'other_sl_m': response[i][:2]}
                             for i in sampled]}
    if cfg.get('follow_recovery') is not None:
        result['pair_clearances_m'] = pair_clearances
        if crossing is not None:
            for sample, index in zip(result['prediction'], sampled):
                sample['crosser_sl_m'] = crossing[1][index][:2]
    if separation is not None:
        checks = _separation_checks(pairs, buffer, separation, stride)
        result['separation_checks'] = checks
        result['feasible'] = all(check['rejection'] is None for check in checks.values())
    return result


def compare_predictions(context, actor_spec, clock):
    cfg = actor_spec.behavior
    obs = context.observation
    valid = [actor for actor in obs.observed_actors if actor.valid]
    own = _body(context.own_feedback.own_state)
    age = (context.frame-obs.observed_frame)*clock.physics_step_ns/1e9
    settings = cfg.get('follow_recovery')
    crosser = None
    if settings is None:
        if len(valid) != 1:
            raise ValueError('predictive ego requires one observed opponent')
        other = _body(valid[0], age)
    else:
        bodies = {actor.actor_id: _body(actor, age) for actor in valid}
        other = bodies[settings['merger_id']]
        crosser = bodies.get(settings['crosser_id'])
    geometry = obs.public_map
    stride = cfg['prediction_stride_frames']
    dt = clock.physics_step_ns*stride/1e9
    steps = cfg['horizon_frames']//stride
    phase = int(context.frame >= cfg['recovery_frame'])
    end = actor_spec.task.runout_s_m or actor_spec.task.final_goal.region['center_sl_m'][0]
    paths = {name: _ego_path(own, actor_spec, context.frame, cfg['target_speeds_mps'][name][phase], cfg, dt, stride, steps)
             for name in _ACTIONS}
    if 'recover_speed_mps' in cfg:
        paths['recover'] = _ego_path(own, actor_spec, context.frame, cfg['recover_speed_mps'],
                                     cfg, dt, stride, steps, fixed_target=True)
    if settings is not None and settings['enabled']:
        lane_center = geometry.merge.target_lane_l_m
        cap = cfg['target_speeds_mps']['hold'][phase]
        if follow_target(own, other, cap, lane_center, settings) is not None:
            paths['follow'] = _ego_path(own, actor_spec, context.frame, cap, cfg, dt, stride, steps, (other, lane_center))
    separation = cfg.get('close_separation')
    if (separation is not None and context.frame >= separation['start_frame']
            and math.hypot(own.vs, own.vl) <= separation['speed_mps']):
        point = (own.s, own.l, own.vs)
        if any(_clearances(own, peer, [point], [(peer.s, peer.l, peer.vs)])[0] < cfg['risk_buffer_m']
               for peer in (other, crosser) if peer is not None):
            paths['separate'] = _ego_path(own, actor_spec, context.frame, separation['speed_mps'], cfg,
                                          dt, stride, steps, fixed_target=True)
    if geometry.merge is None:
        responses = {k: _crossing_response(own, other, geometry, path, dt, math.ceil(5/stride), cfg['risk_buffer_m'])
                     for k, path in paths.items()}
    else:
        responses = {k: _merge_response(own, other, geometry.merge, path, dt, math.ceil(4/stride))
                     for k, path in paths.items()}
    cv = _constant_velocity(other, dt, steps+1)
    matched = {'cv': dict.fromkeys(paths, cv), 'open_loop': dict.fromkeys(paths, responses['hold']),
               'conditioned': responses}
    crossing = {}
    if crosser is not None:
        crossing = {name: _crossing_response(own, crosser, geometry, path, dt, math.ceil(5/stride), cfg['risk_buffer_m'],
                                             (other, responses[name])) for name, path in paths.items()}
        crossing = {'cv': dict.fromkeys(paths, _constant_velocity(crosser, dt, steps+1)),
                    'open_loop': dict.fromkeys(paths, crossing['hold']), 'conditioned': crossing}
    comparisons = {}
    for method, forecast in matched.items():
        candidates = {k: _score(own, other, geometry, path, forecast[k], cfg, dt, stride, end,
                                (crosser, crossing[method][k]) if crossing else None,
                                separation if k == 'separate' else None) for k, path in paths.items()}
        ranked = sorted(candidates, key=lambda k: (not candidates[k]['feasible'], candidates[k]['total_cost']))
        feasible = candidates[ranked[0]]['feasible']
        comparisons[method] = {'selected_action': ranked[0] if feasible else 'stop', 'ranked_actions': ranked,
                               'fallback': None if feasible else 'no_feasible_candidate', 'candidates': candidates}
    return comparisons
