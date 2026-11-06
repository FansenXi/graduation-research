"""Use the shared forecast in the existing one-car, one-pedestrian simulator."""
from collections import Counter
from dataclasses import replace

import numpy as np

from interaction_mechanism import (ACTIONS, PedestrianResponseSet, ego_step, evaluate_plans,
                                   generate_ego_plans, pack_parameters, pedestrian_step)
from pedestrian_forecast import DT, METHODS, STEP_US, ForecastUnavailable, ObservationKey, planar_observation, predict
from run_interaction_probe import free_times, rollout_metrics, scenario_grid, snapshot_at


def choose_action(snapshot, plans, observation, forecast, config, parameters, fallback, unavailable=None):
    """Keep feasibility and fallback in the planner. Each plan sees the same forecast."""
    if forecast is None:
        return fallback, unavailable or "missing_forecast", []
    try:
        if (observation.key.timestamp_us != round(snapshot.time_s * 1e6)
                or not np.allclose(observation.frame.origin_xy_m, snapshot.pedestrian[:2], atol=1e-8, rtol=0.)):
            raise ForecastUnavailable("observation_snapshot_mismatch")
        paths = forecast.scene_paths(observation, plans.states.shape[1] - 1)
    except ForecastUnavailable as error:
        return fallback, str(error), []
    responses = PedestrianResponseSet(snapshot.time_s, np.broadcast_to(paths, (len(ACTIONS), *paths.shape)),
                                      forecast.probabilities, forecast.evidence)
    costs, risks = evaluate_plans(snapshot, plans, responses, config, parameters)
    candidates = [dict(action=name, cost=float(costs[i]), eligible=risk["collision_probability"] == 0., **risk)
                  for i, (name, risk) in enumerate(zip(ACTIONS, risks))]
    eligible = [i for i, row in enumerate(candidates) if row["eligible"]]
    if not eligible:
        return fallback, "no_collision_free_candidate", candidates
    return min(eligible, key=lambda i: costs[i]), None, candidates


def fault_checks(snapshot, plans, observation, forecast, config, parameters, fallback):
    key = forecast.key
    collision_xy = observation.frame.to_local(plans.states[0, 1, :2])
    cases = {
        "missing_forecast": None,
        "stale_forecast": replace(forecast, key=replace(key, timestamp_us=key.timestamp_us - STEP_US)),
        "future_forecast": replace(forecast, key=replace(key, timestamp_us=key.timestamp_us + STEP_US)),
        "forecast_identity_mismatch": replace(forecast, key=replace(key, track_id=key.track_id + 1)),
        "invalid_forecast_shape_or_clock": replace(forecast, step_us=STEP_US // 2),
        "invalid_forecast_values": replace(forecast, probabilities=np.zeros_like(forecast.probabilities)),
        "no_collision_free_candidate": replace(forecast, paths=np.broadcast_to(collision_xy, forecast.paths.shape))
    }
    results = {}
    for expected, supplied in cases.items():
        action, reason, _ = choose_action(snapshot, plans, observation, supplied, config, parameters, fallback)
        if (action, reason) != (fallback, expected):
            raise RuntimeError(f"Injected {expected} selected {(ACTIONS[action], reason)}")
        results[expected] = dict(action=ACTIONS[action], reason=reason)
    return results


def run_planar(config, mvp, bank, report):
    dt = config["dt_s"]
    if dt != DT:
        raise ValueError("Planar and forecast clocks differ")
    p = pack_parameters(config)
    steps = round(config["simulation_horizon_s"] / dt)
    future_steps = round(config["prediction_horizon_s"] / dt)
    stride = round(config["replan_interval_s"] / dt)
    times = np.arange(steps + 1) * dt
    times_us = np.arange(steps + 1) * STEP_US
    scenarios = {row["scenario_id"]: row for row in scenario_grid(config, p)}
    fallback = ACTIONS.index(mvp["fallback_action"])
    results, trajectories, faults = [], {}, {}
    for scenario_id in mvp["scenario_ids"]:
        scenario = scenarios[scenario_id]
        start_ego = np.asarray(scenario["initial_ego"])
        start_ped = np.asarray(scenario["initial_pedestrian"])
        cruise, overlap, margin, hold = (scenario[k] for k in
            ("cruise_speed_mps", "route_overlap", "actual_gap_margin_s", "actual_safe_evidence_s"))
        free_ego, free_ped = free_times(start_ego, start_ped, cruise, steps, p)
        for method in METHODS:
            ego, ped = np.zeros((steps + 1, 5)), np.zeros((steps + 1, 6))
            ego[0], ped[0] = start_ego, start_ped
            fallback_counts = Counter()
            actions = []
            for step in range(steps):
                if step % stride == 0:
                    snapshot = snapshot_at(ego, ped, times, step, cruise, overlap)
                    plans = generate_ego_plans(snapshot, future_steps, p)
                    first = max(0, step - 20)
                    key = ObservationKey(scenario_id, 1, int(times_us[step]))
                    # The planar map defines a northbound walking axis, including when the track is stationary.
                    observation = planar_observation(key, times_us[first:step + 1], ped[first:step + 1, :2], np.pi / 2)
                    forecast, unavailable = None, None
                    try:
                        forecast = predict(observation, future_steps, method, bank, mvp["rule"])
                    except ForecastUnavailable as error:
                        unavailable = str(error)
                    action, reason, candidates = choose_action(snapshot, plans, observation, forecast, config, p,
                                                              fallback, unavailable)
                    if reason:
                        fallback_counts[reason] += 1
                    actions.append(ACTIONS[action])
                    report(dict(scenario_id=scenario_id, method=method, time_us=key.timestamp_us, track_id=key.track_id,
                                ego_state=snapshot.ego.tolist(), pedestrian_state=snapshot.pedestrian.tolist(),
                                frame_origin_m=observation.frame.origin_xy_m.tolist(), heading_rad=observation.frame.heading_rad,
                                history_valid=observation.valid.tolist(), local_history_xy_m=observation.local_history_xy_m.tolist(),
                                forecast=None if forecast is None else dict(step_us=forecast.step_us,
                                    paths=forecast.paths.tolist(), probabilities=forecast.probabilities.tolist(),
                                    modes=forecast.modes, delays_s=forecast.transition_delay_s, evidence=forecast.evidence),
                                candidates=candidates, selected=ACTIONS[action], fallback_reason=reason))
                    if not faults and forecast is not None and step >= 20:
                        faults = fault_checks(snapshot, plans, observation, forecast, config, p, fallback)
                    plan_start = step
                    selected_plan = plans.states[action]
                ego[step + 1] = ego_step(ego[step], action, cruise, p)
                if not np.allclose(ego[step + 1], selected_plan[step + 1 - plan_start], atol=1e-9, rtol=0.):
                    raise RuntimeError("Executed step differs from the selected candidate")
                ped[step + 1] = pedestrian_step(ped[step], ego[step + 1], margin, hold, overlap, p)
            trajectories[f"{scenario_id}_{method}_ego"] = ego
            trajectories[f"{scenario_id}_{method}_pedestrian"] = ped[:, :4]
            results.append(dict(scenario_id=scenario_id, phase=scenario["phase"], method=method, actions=actions,
                                fallback_counts=dict(fallback_counts), executed_steps=steps,
                                **rollout_metrics(ego, ped, p, free_ego, free_ped)))
    return results, trajectories, faults
