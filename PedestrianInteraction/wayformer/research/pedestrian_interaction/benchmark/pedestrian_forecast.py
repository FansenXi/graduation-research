"""Shared pedestrian forecasting contract for recorded queries and the planar loop."""
from dataclasses import dataclass

import numpy as np

from causal_baselines import position_history_statistics
from scene_geometry import target_local_to_world
from timed_transition_bank import transition_paths


STEP_US = 100_000
DT = STEP_US / 1e6
HISTORY_POINTS = 21
METHODS = ("cv", "behavior_rule")


class ForecastUnavailable(ValueError):
    """An expected input or forecast failure with a stable diagnostic reason."""


@dataclass(frozen=True)
class ObservationKey:
    scene: str
    track_id: int
    timestamp_us: int


@dataclass(frozen=True)
class TargetFrame:
    origin_xy_m: np.ndarray
    heading_rad: float

    def __post_init__(self):
        if (np.shape(self.origin_xy_m) != (2,) or not np.isfinite(self.origin_xy_m).all()
                or not np.isfinite(self.heading_rad)):
            raise ForecastUnavailable("invalid_target_frame")

    def to_scene(self, local_xy):
        return target_local_to_world(local_xy, self.origin_xy_m, self.heading_rad)

    def to_local(self, scene_xy):
        basis = target_local_to_world(np.eye(2), np.zeros(2), self.heading_rad)
        return (scene_xy - self.origin_xy_m) @ basis.T


@dataclass(frozen=True)
class Observation:
    key: ObservationKey
    frame: TargetFrame
    local_history_xy_m: np.ndarray
    valid: np.ndarray

    def observed_suffix(self):
        points, valid = self.local_history_xy_m, self.valid
        if points.shape != (HISTORY_POINTS, 2) or valid.shape != (HISTORY_POINTS,) or valid.dtype != bool:
            raise ForecastUnavailable("invalid_history_shape")
        if not valid[-1]:
            raise ForecastUnavailable("missing_current_observation")
        missing = np.flatnonzero(~valid)
        suffix = points[missing[-1] + 1:] if len(missing) else points
        if not np.isfinite(suffix).all() or not np.allclose(suffix[-1], 0., atol=1e-4):
            raise ForecastUnavailable("invalid_history_values")
        if len(suffix) < 2:
            raise ForecastUnavailable("insufficient_history")
        return suffix


@dataclass(frozen=True)
class Forecast:
    key: ObservationKey
    step_us: int
    paths: np.ndarray  # [mode, future sample, local xy]. The first sample is t0 + step_us.
    probabilities: np.ndarray
    modes: tuple[str, ...]
    transition_delay_s: tuple[float | None, ...]
    evidence: str

    def check(self, key, steps):
        if self.key.scene != key.scene or self.key.track_id != key.track_id:
            raise ForecastUnavailable("forecast_identity_mismatch")
        if self.key.timestamp_us < key.timestamp_us:
            raise ForecastUnavailable("stale_forecast")
        if self.key.timestamp_us > key.timestamp_us:
            raise ForecastUnavailable("future_forecast")
        paths, weights = self.paths, self.probabilities
        if (self.step_us != STEP_US or paths.ndim != 3 or not 1 <= len(paths) <= 6
                or paths.shape[1] < steps or paths.shape[2] != 2 or weights.shape != (len(paths),)
                or len(self.modes) != len(paths) or len(self.transition_delay_s) != len(paths)):
            raise ForecastUnavailable("invalid_forecast_shape_or_clock")
        if (not np.isfinite(paths).all() or not np.isfinite(weights).all() or (weights < 0).any()
                or not np.isclose(weights.sum(), 1., rtol=0., atol=1e-7)):
            raise ForecastUnavailable("invalid_forecast_values")

    def scene_paths(self, observation, steps):
        self.check(observation.key, steps)
        local = np.concatenate((np.zeros((len(self.paths), 1, 2)), self.paths[:, :steps]), axis=1)
        return observation.frame.to_scene(local)


def recorded_observation(key, history, mask, frame):
    """Adapt the generator's 20 position segments to a 21-point history."""
    if history.shape != (20, 12) or mask.shape != (20,) or not np.isin(mask, [0, 1]).all():
        raise ForecastUnavailable("invalid_recorded_history")
    present = mask.astype(bool)
    adjacent = present[1:] & present[:-1]
    if not np.allclose(history[1:, :2][adjacent], history[:-1, 2:4][adjacent], atol=1e-5, rtol=1e-6):
        raise ForecastUnavailable("discontinuous_recorded_history")
    positions = np.concatenate((history[:1, :2], history[:, 2:4])).astype(float)
    gaps = np.flatnonzero(~present)
    first = int(gaps[-1] + 1) if len(gaps) else 0
    valid = np.zeros(HISTORY_POINTS, dtype=bool)
    if first < len(present):
        positions[first] = history[first, :2]
        valid[first:] = True
    return Observation(key, frame, positions, valid)


def planar_observation(key, times_us, scene_xy, heading_rad):
    """Adapt synchronous visible positions, leaving unavailable history masked."""
    count = len(times_us)
    if (not 1 <= count <= HISTORY_POINTS or scene_xy.shape != (count, 2)
            or not np.array_equal(times_us, key.timestamp_us + np.arange(1-count, 1) * STEP_US)):
        raise ForecastUnavailable("invalid_planar_history_clock")
    frame = TargetFrame(scene_xy[-1].copy(), heading_rad)
    local = np.zeros((HISTORY_POINTS, 2))
    local[-count:] = frame.to_local(scene_xy)
    return Observation(key, frame, local, np.arange(HISTORY_POINTS) >= HISTORY_POINTS - count)


def behavior_evidence(xy, stats, bank, policy):
    speed = float(stats["speed"][0])
    short_speed = np.linalg.norm(xy[-1] - xy[-6]) / (5 * DT)
    minimum_change = policy["speed_change_mps"]
    if speed < bank["low_history_speed_upper_mps"]:
        return "starting" if short_speed - speed >= minimum_change else "waiting"
    if speed - short_speed >= minimum_change:
        return "slowing"
    if min(speed, stats["early_speed"][0]) >= policy["direction_min_speed_mps"]:
        turn = np.rad2deg(stats["turn_rate_radps"][0])  # Early and recent fit centers are one second apart.
        if abs(turn) >= policy["reverse_angle_deg"]:
            return "reversing"
        if abs(turn) >= policy["turn_angle_deg"]:
            return "turn_left" if turn > 0 else "turn_right"
    return "walking"


def predict(observation, steps, method, bank, policy):
    if method not in METHODS or steps <= 0 or bank["dt_s"] != DT:
        raise ValueError("Unknown method, horizon or forecast grid")
    xy = observation.observed_suffix()
    if len(xy) == HISTORY_POINTS:
        stats = position_history_statistics(xy[None], DT)
        velocity = stats["recent_velocity"][0]
    else:
        recent = xy[-11:]
        t = np.arange(len(recent)) * DT
        t -= t.mean()
        velocity = t @ recent / (t @ t)
    if method == "cv" or len(xy) < HISTORY_POINTS:
        paths = velocity[None, None] * (np.arange(1, steps + 1) * DT)[None, :, None]
        evidence = "short_history_cv" if len(xy) < HISTORY_POINTS else "history_cv"
        forecast = Forecast(observation.key, STEP_US, paths, np.ones(1), ("continue",), (None,), evidence)
    else:
        evidence = behavior_evidence(xy, stats, bank, policy)
        weights = np.asarray(policy["weights"][evidence], dtype=float)
        scale = policy["delay_scale"].get(evidence, 1.)
        setting = "low_history_modes" if evidence in ("starting", "waiting") else "moving_history_modes"
        timed = [dict(mode, delay_s=mode["delay_s"] * scale) for mode in bank[setting]]
        paths = transition_paths(stats, steps, dict(bank, **{setting: timed}))[0]
        modes = tuple(policy["low_modes"] if setting == "low_history_modes" else policy["moving_modes"])
        forecast = Forecast(observation.key, STEP_US, paths, weights / weights.sum(), modes,
                            (None, *(mode["delay_s"] for mode in timed)), evidence)
    forecast.check(observation.key, steps)
    return forecast
