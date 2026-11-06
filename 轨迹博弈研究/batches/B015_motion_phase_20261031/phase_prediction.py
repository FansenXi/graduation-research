"""Retain joint response triggers while propagating stable measured velocities."""
from dataclasses import replace
import itertools
import math

import joint_prediction as base
from joint_prediction import Actor, Scene, Settings, ROLES
from motion_phase import PhaseDecision, PhaseSettings, canonical


def risks(actors):
    return {'_'.join(pair): base.pair_risk(actors[pair[0]], actors[pair[1]]) for pair in itertools.combinations(ROLES, 2)}


def predict(scene, targets, mode, settings=Settings(), phase=None, phase_settings=PhaseSettings()):
    if mode in ['cv', 'independent', 'joint']:
        return base.predict(scene, targets, mode, settings)
    if mode not in ['goal_cv', 'phase_joint'] or not isinstance(scene, Scene) or not isinstance(settings, Settings):
        raise ValueError('Invalid phase forecast request')
    if not isinstance(targets, tuple) or len(targets) != settings.horizon_steps or any(not base.finite(v) or not 0 <= v <= settings.maximum_speed_mps for v in targets):
        raise ValueError('Valid candidate speed sequence required')
    if not isinstance(phase_settings, PhaseSettings):
        raise ValueError('Typed phase settings required')
    if mode == 'phase_joint' and (not isinstance(phase, PhaseDecision) or phase.actors != canonical(scene.actors)):
        raise ValueError('Phase decision must match the current actor observations')
    initial = {a.role: a for a in scene.actors}
    if mode == 'goal_cv':
        actors = dict(initial)
        trajectory = []
        for i, target in enumerate(targets):
            ego = actors['ego']
            speed = base.approach(max(0., ego.v_s_mps), target, settings)
            crosser = actors['crosser']
            if crosser.lateral_m <= scene.cross_goal_lateral_m:
                crossing_speed = base.approach(max(0., -crosser.v_lateral_mps), 0., settings)
                following_cross = replace(crosser, s_m=crosser.s_m + initial['crosser'].v_s_mps * settings.dt_s,
                                           lateral_m=crosser.lateral_m - crossing_speed * settings.dt_s,
                                           v_lateral_mps=-crossing_speed)
            else:
                following_cross = base.cv(initial['crosser'], (i + 1) * settings.dt_s)
            actors = {'ego': replace(ego, s_m=ego.s_m + speed * settings.dt_s, v_s_mps=speed, v_lateral_mps=0.),
                      'merger': base.cv(initial['merger'], (i + 1) * settings.dt_s), 'crosser': following_cross}
            trajectory.append({'time_s': (i + 1) * settings.dt_s, 'actors': tuple(actors[r] for r in ROLES), 'pair_risks': risks(actors)})
        return [{'weight': 1., 'gap_hypotheses_s': (None, None), 'trajectory': trajectory}]
    results = []
    hypotheses = list(itertools.product(settings.gap_margins_s, repeat=2))
    stable = {r: phase.phase(r).label == 'stable_motion' for r in ['merger', 'crosser']}
    for car_margin, cross_margin in hypotheses:
        actors = dict(initial)
        trajectory = []
        triggers = []
        car_committed = abs(actors['merger'].lateral_m) < 3.1 or abs(actors['merger'].v_lateral_mps) > .2
        cross_committed = actors['crosser'].lateral_m < 3.8 or actors['crosser'].v_lateral_mps < -.2
        for i, target in enumerate(targets):
            current = actors
            ego = current['ego']
            speed = base.approach(max(0., ego.v_s_mps), target, settings)
            following = {'ego': replace(ego, s_m=ego.s_m + speed * settings.dt_s, v_s_mps=speed, v_lateral_mps=0.)}
            car_target, car_vy, car_committed = base.merger_command(scene, current, current['crosser'], car_margin, car_committed, settings)
            cross_target, cross_committed = base.crossing_command(scene, current, current['merger'], cross_margin, cross_committed, settings)
            car, cross = current['merger'], current['crosser']
            car_reason = 'response_phase'
            if stable['merger']:
                nominal = max(0., initial['merger'].v_s_mps)
                if car_target < nominal - phase_settings.response_braking_margin_mps:
                    car_reason = 'response_following'
                else:
                    car_target, car_vy = nominal, initial['merger'].v_lateral_mps
                    car_reason = 'observed_motion'
            car_speed = base.approach(max(0., car.v_s_mps), car_target, settings)
            car_y = min(0., car.lateral_m + car_vy * settings.dt_s)
            following['merger'] = replace(car, s_m=car.s_m + car_speed * settings.dt_s,
                                           lateral_m=car_y, v_s_mps=car_speed,
                                           v_lateral_mps=(car_y - car.lateral_m) / settings.dt_s)
            cross_reason = 'response_phase'
            if stable['crosser']:
                desired = settings.pedestrian_speed_prior_mps if cross.kind == 'pedestrian' else settings.bicycle_speed_prior_mps
                if cross.lateral_m <= scene.cross_goal_lateral_m:
                    cross_reason = 'response_goal'
                elif cross_target >= phase_settings.hurry_prior_multiplier * desired:
                    cross_reason = 'response_hurry'
                else:
                    cross_target = max(0., -initial['crosser'].v_lateral_mps)
                    cross_reason = 'observed_motion'
            cross_speed = base.approach(max(0., -cross.v_lateral_mps), cross_target, settings)
            following['crosser'] = replace(cross, lateral_m=cross.lateral_m - cross_speed * settings.dt_s,
                                            v_s_mps=0., v_lateral_mps=-cross_speed)
            actors = following
            trajectory.append({'time_s': (i + 1) * settings.dt_s, 'actors': tuple(actors[r] for r in ROLES), 'pair_risks': risks(actors)})
            triggers.append({'merger': car_reason, 'crosser': cross_reason})
        results.append({'weight': 1. / len(hypotheses), 'gap_hypotheses_s': (car_margin, cross_margin), 'trajectory': trajectory,
                        'motion_triggers': triggers})
    return results


def score(scene, forecasts, settings):
    costs = []
    for branch in forecasts:
        collision = clearance = waiting = comfort = 0.
        previous = scene.actor('ego').v_s_mps
        for row in branch['trajectory']:
            ego = row['actors'][0]
            for risk in row['pair_risks'].values():
                collision += float(risk['intersection_area_m2'] > 0) * settings.dt_s
                clearance += math.exp(-risk['clearance_m']) * settings.dt_s
            waiting += float(ego.speed_mps < .2 and ego.s_m < scene.ego_goal_s_m) * settings.dt_s
            comfort += ((ego.v_s_mps - previous) / settings.dt_s) ** 2 * settings.dt_s
            previous = ego.v_s_mps
        last = {a.role: a for a in branch['trajectory'][-1]['actors']}
        ego_gain = max(0., min(scene.ego_goal_s_m, last['ego'].s_m) - min(scene.ego_goal_s_m, scene.actor('ego').s_m))
        car_gain = max(0., min(scene.merger_goal_s_m, last['merger'].s_m) - min(scene.merger_goal_s_m, scene.actor('merger').s_m))
        cross_gain = max(0., max(scene.cross_goal_lateral_m, scene.actor('crosser').lateral_m) - max(scene.cross_goal_lateral_m, last['crosser'].lateral_m))
        value = settings.collision_weight * collision + settings.clearance_weight * clearance - settings.ego_progress_weight * ego_gain - settings.peer_progress_weight * (car_gain + cross_gain) + settings.comfort_weight * comfort + settings.waiting_weight * waiting
        costs.append({'weight': branch['weight'], 'cost': value, 'collision_duration_sum_s': collision,
                      'ego_progress_m': ego_gain, 'peer_progress_m': car_gain + cross_gain})
    expected = sum(v['weight'] * v['cost'] for v in costs)
    worst = max(v['cost'] for v in costs)
    return {'cost': expected + settings.tail_risk_weight * worst, 'expected_cost': expected,
            'worst_hypothesis_cost': worst, 'hypothesis_costs': costs, 'forecasts': forecasts}


def evaluate(scene, targets, mode, settings=Settings(), phase=None, phase_settings=PhaseSettings()):
    return {'mode': mode, **score(scene, predict(scene, targets, mode, settings, phase, phase_settings), settings)}


def choose(scene, candidates, mode, settings=Settings(), phase=None, phase_settings=PhaseSettings()):
    if not isinstance(candidates, dict) or not candidates or any(not isinstance(name, str) or not name for name in candidates):
        raise ValueError('Named shared candidates required')
    options = [{'candidate': name, **evaluate(scene, targets, mode, settings, phase, phase_settings)} for name, targets in candidates.items()]
    return min(options, key=lambda v: v['cost']), options
