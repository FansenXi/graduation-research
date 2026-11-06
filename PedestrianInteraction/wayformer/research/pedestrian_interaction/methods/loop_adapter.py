"""Thin adapters over inherited Vehicle/settle/menu/Route geometry."""
from copy import deepcopy
from dataclasses import replace
import math


def adapt_initial(seed, engine, base, common, limits, ramp_seconds=1.):
    """Keep B069 route construction and restore the measured initial acceleration."""
    acceleration = float(seed["ego_accel_mps2"])
    if not math.isfinite(acceleration) or not (-limits["max_deceleration_mps2"] <= acceleration
                                               <= limits["max_acceleration_mps2"]):
        raise ValueError("Initial acceleration exceeds inherited bounds")
    geometry_seed = dict(seed, ego_accel_mps2=0.)
    scene = base.adapt(geometry_seed, engine, common, ramp_seconds)
    return replace(scene, initial=engine.Vehicle(scene.initial.x, scene.initial.speed, acceleration),
                   initial_measured_a=seed["vehicle_observed_acceleration_mps2"])


def recovery_gate(history, now_us, clear_progress_m, config):
    """Use only ego-observed pedestrian positions through the current clock."""
    if not history or any(row["time_us"] > now_us for row in history):
        raise ValueError("Recovery history is empty or extends past the cutoff")
    if history[-1]["time_us"] != now_us:
        return False, "current_pedestrian_unobserved"
    span_us = config["clear_confirmation_us"]
    recent = [row for row in history if row["time_us"] >= now_us-span_us]
    if not recent or recent[0]["time_us"] > now_us-span_us:
        return False, "insufficient_clear_history"
    if any(not row["observable_to_ego"] for row in recent):
        return False, "pedestrian_observation_missing"
    if any(not 0 < b["time_us"]-a["time_us"] <= config["maximum_observation_gap_us"]
           for a,b in zip(recent,recent[1:])):
        return False, "pedestrian_observation_gap"
    limit = clear_progress_m + config["extra_clearance_m"]
    if any(not math.isfinite(row["progress_m"]) or row["progress_m"] < limit for row in recent):
        return False, "pedestrian_not_clear"
    return True, "observed_clear"


def observation_menu(engine, rolling, scene, design, observed, now_us, times,
                     actions, pedestrian_history, config):
    """Retain original menu and profiles; supply a current-observation release gate."""
    allowed, reason = recovery_gate(pedestrian_history, now_us, scene.clear, config)
    adapted = deepcopy(design)
    now = now_us/1e6
    if allowed:
        release = now
    else:
        limit = design["vehicle_limits"]
        guard = (observed.speed/limit["max_deceleration_mps2"]
                 + 2*limit["max_deceleration_mps2"]/limit["max_abs_jerk_mps3"]
                 + abs(observed.acceleration)/limit["max_abs_jerk_mps3"] + 1.)
        release = now + times[-1] + guard
    adapted["action_profiles"]["early_stop"]["restart_time_s"] = release
    plans, unavailable = rolling.menu(engine, {"vehicle_speed_mps": scene.settings["nominal_speed_mps"]},
                                      adapted, scene.settings, observed, now, times, actions)
    return plans, unavailable, dict(recovery_allowed=allowed, recovery_reason=reason,
                                   evaluated_at_us=now_us, internal_release_s=release,
                                   pedestrian_visible_through_us=pedestrian_history[-1]["time_us"])


def backup(engine, rolling, geometry, scene, state, design, times, pedestrian_xy):
    """Assess inherited bounded braking even when the safe-stop menu rejects it."""
    limits = design["vehicle_limits"]
    try:
        segments = rolling.settle(state, -max(0., state.speed), limits["max_deceleration_mps2"],
                                  limits["max_abs_jerk_mps3"])
        stopped = rolling.advance(state, segments)
        states = rolling.sample(state, segments, times)
        rolling.bound_check(states, design["clock_s"], limits,
                            max(scene.settings["nominal_speed_mps"],state.speed))
        if abs(stopped.speed)>1e-7 or abs(stopped.acceleration)>1e-7:
            raise ValueError("Inherited profile does not terminate at rest")
    except ValueError as error:
        return dict(classification="inherited_braking_profile_unavailable", physically_executable=False,
                    reason=str(error), stop_before_conflict=False, states=None)
    stop_limit = scene.settings["crossing_x"]-scene.settings["length_offset"]-scene.settings["stop_buffer"]
    stops_before = stopped.x <= stop_limit+1e-8
    surveyed = stopped.x <= scene.route.s[-1]+1e-8
    witness = [tuple(pedestrian_xy) for _ in states]
    gaps = geometry.series(scene.route, states, witness, scene.footprint, engine.swept_clearance)
    known = [v for v in gaps if v is not None]
    classification = ("surveyed_route_ends_before_stop" if not surveyed else
                      "stop_before_conflict_feasible" if stops_before else
                      "stop_buffer_unavailable_but_physical_braking")
    return dict(classification=classification, physically_executable=True,
                stop_before_conflict=stops_before, stopping_station_m=stopped.x,
                stop_limit_m=stop_limit, stopping_time_s=sum(t for t,_ in segments),
                route_supported_through_stop=surveyed, states=states,
                stationary_pedestrian_witness_minimum_clearance_m=min(known) if known else None,
                witness_is_future_assumption=True,
                safety_status="requires_common_response_and_reachable-set_safety_filter")
