"""Explicit observation, post-transition motion and simulator-command clocks."""
from copy import deepcopy
from dataclasses import asdict, dataclass
import math

import numpy as np


class ClockContractError(ValueError):
    pass


def ego_visible_history(transition):
    """Build H^e_t from the existing B103 observation, never from its labels."""
    source = transition["observation"]
    forbidden = ("factual_", "command", "control", "proposal", "candidate", "future", "label")
    if any(any(word in key.lower() for word in forbidden) for key in source):
        raise ClockContractError("Non-observation field in ego history")
    cutoff = int(source["actual_cutoff_us"])
    out = {"actual_cutoff_us": cutoff, "observer": "ego", "observable_to_ego": True,
           "pedestrian_visibility": "unknown", "known_dispatched_control": None,
           "clock": "measurement_timestamp; source arrival latency unknown"}
    for actor in ("target", "ego"):
        times = np.asarray(source[f"{actor}_timestamp_us"], dtype=np.int64)
        mask = np.asarray(source[f"{actor}_history_mask"], dtype=bool)
        if times.shape != mask.shape or not mask[-1] or (times[mask] > cutoff).any():
            raise ClockContractError("Observation exceeds measurement cutoff")
        if (np.diff(times[mask]) <= 0).any():
            raise ClockContractError("Visible clock is not increasing")
        out[f"{actor}_timestamp_us"] = np.where(mask, times, 0)
        out[f"{actor}_history_mask"] = mask.copy()
        out[f"{actor}_information_age_us"] = cutoff-int(times[-1])
        for kind, field, mask_field in (
            ("position", "history_xy_m", "history_mask"),
            ("velocity", "velocity_xy_mps", "velocity_mask"),
            ("acceleration", "acceleration_xy_mps2", "acceleration_mask"),
        ):
            values = np.asarray(source[f"{actor}_{field}"]).copy()
            valid = np.asarray(source[f"{actor}_{mask_field}"], dtype=bool) & mask
            if values.shape != (len(mask), 2) or not np.isfinite(values[valid]).all():
                raise ClockContractError("Invalid historical motion")
            values[~valid] = 0.
            out[f"{actor}_{field}"] = values
            if kind != "position":
                out[f"{actor}_{mask_field}"] = valid
    return out


def completed_motion_interval(transition, observed_through_us):
    """Describe the factual interval only after both endpoint measurements exist."""
    labels = transition["labels"]
    observation = ego_visible_history(transition)
    cutoff = observation["actual_cutoff_us"]
    begin_ego = int(observation["ego_timestamp_us"][-1])
    begin_target = int(observation["target_timestamp_us"][-1])
    end_ego = int(labels["factual_ego_next_timestamp_us"])
    end_target = int(labels["target_next_timestamp_us"])
    available_after = max(end_ego, end_target)
    if (end_ego <= begin_ego or end_target <= begin_target
            or available_after <= cutoff or available_after > int(observed_through_us)):
        raise ClockContractError("The factual interval has not completed at this clock")
    if not labels["factual_ego_next_mask"] or not labels["target_next_mask"]:
        raise ClockContractError("Interval endpoint is missing")
    return {"kind": "observed_motion_interval", "decision_cutoff_us": cutoff,
            "ego_begin_us": begin_ego, "pedestrian_begin_us": begin_target,
            "ego_end_us": end_ego, "pedestrian_end_us": end_target,
            "ego_interval_dt_s": (end_ego-begin_ego)/1e6,
            "pedestrian_interval_dt_s": (end_target-begin_target)/1e6,
            "available_after_measurement_us": available_after,
            "ego_start_xy_m": observation["ego_history_xy_m"][-1].copy(),
            "ego_end_xy_m": np.asarray(labels["factual_ego_next_xy_m"]).copy(),
            "pedestrian_end_xy_m": np.asarray(labels["target_next_xy_m"]).copy(),
            "known_dispatched_control": None,
            "clock_evidence": "endpoint measurement clocks; packet arrival clock unknown"}


@dataclass(frozen=True)
class ControlProposal:
    issued_at_us: int
    effective_from_us: int
    duration_us: int
    jerk_mps3: float
    proposal_id: str
    origin: str = "simulator_candidate"

    def validate(self, now_us, delay_us):
        if self.issued_at_us != now_us or self.effective_from_us != now_us + delay_us:
            raise ClockContractError("Control issue/effect clock differs from declared delay")
        if self.duration_us <= 0 or not math.isfinite(self.jerk_mps3):
            raise ClockContractError("Invalid control duration or jerk")
        if self.origin != "simulator_candidate":
            raise ClockContractError("No verified recorded command is available")
        return asdict(self)


def pedestrian_view(now_us, ego_history, pedestrian_xy_m, visibility):
    """H^p_t for the declared single-person unobstructed simulator scope."""
    if visibility["occlusion"] != "none_explicit_scope":
        raise ClockContractError("This adapter supports the declared unobstructed scope")
    visible = []
    for row in ego_history:
        if int(row["time_us"]) > now_us:
            raise ClockContractError("Future executed vehicle sample in pedestrian history")
        distance = math.dist(row["ego_xy_m"], row["pedestrian_xy_m"])
        if distance <= visibility["range_m"]:
            visible.append(deepcopy(row))
    current_visible = bool(visible and visible[-1]["time_us"] == now_us)
    return {"observer": "pedestrian", "actual_cutoff_us": int(now_us),
            "self_xy_m": tuple(pedestrian_xy_m), "visible_vehicle_history": visible,
            "ego_visible_now": current_visible, "visibility_source": "explicit_simulator_assumption"}


def execute_tick(engine, vehicle, actor, ego_history, proposal, now_us,
                 settings, opponent, confirmation_steps, visibility, delay_us=0):
    """Choose pedestrian motion from H^p_t, then advance both actors to t+1."""
    if delay_us != 0:
        raise ClockContractError("Nonzero actuator delay requires an execution queue")
    command = proposal.validate(now_us, delay_us)
    view = pedestrian_view(now_us, ego_history,
                           (settings["crossing_x"], actor.y), visibility)
    if view["ego_visible_now"]:
        observed = view["visible_vehicle_history"][-1]
        actor.decide(engine.ObservedVehicle(observed["station_m"], observed["speed_mps"],
                                            observed["observed_acceleration_mps2"]),
                     now_us/1e6, confirmation_steps, opponent, settings)
    # Both controls for this interval have now been selected; no future ego state
    # was supplied to actor.decide. Its own move uses the inherited actor model.
    duration = proposal.duration_us / 1e6
    actor.move(duration, settings)
    next_vehicle = vehicle.advance(duration, proposal.jerk_mps3)
    next_time = now_us + proposal.duration_us
    next_row = dict(time_us=next_time, station_m=next_vehicle.x,
                    ego_xy_m=(next_vehicle.x, 0.), pedestrian_xy_m=(settings["crossing_x"], actor.y),
                    speed_mps=next_vehicle.speed,
                    observed_acceleration_mps2=(next_vehicle.speed-vehicle.speed)/duration)
    return next_vehicle, next_row, {"issued_command": command,
            "executed_interval_end_us": next_time, "pedestrian_public_view": view,
            "next_observation_available_at_us": next_time,
            "delay_assumption_us": delay_us}
