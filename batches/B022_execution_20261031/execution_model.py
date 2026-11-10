"""Small control-aware longitudinal model and the original candidate integrator."""
from dataclasses import dataclass
import itertools
import math


@dataclass(frozen=True)
class ActuatorModel:
    coefficients: tuple
    physics_dt_s: float = .05
    maximum_speed_mps: float = 6.
    throttle_gain: float = .55
    brake_gain: float = .6
    maximum_throttle: float = .7
    maximum_brake: float = 1.

    def __post_init__(self):
        if len(self.coefficients) != 5 or any(not math.isfinite(x) or x < 0 for x in self.coefficients):
            raise ValueError('Five nonnegative actuator coefficients required')
        if any(not math.isfinite(x) or x <= 0 for x in [self.physics_dt_s, self.maximum_speed_mps,
                self.throttle_gain, self.brake_gain, self.maximum_throttle, self.maximum_brake]):
            raise ValueError('Positive actuator settings required')

    def acceleration(self, speed, throttle, brake):
        if any(not math.isfinite(x) for x in [speed, throttle, brake]) or min(speed, throttle, brake) < 0:
            raise ValueError('Invalid actuator inputs')
        a, b, c, d, e = self.coefficients
        return a * throttle - b * brake - c * speed - d * speed * speed - e

    def rollout(self, position, speed, targets, candidate_dt_s=.2):
        ratio = round(candidate_dt_s / self.physics_dt_s)
        if ratio < 1 or abs(ratio * self.physics_dt_s - candidate_dt_s) > 1e-8:
            raise ValueError('Candidate and actuator clocks differ')
        if any(not math.isfinite(x) for x in [position, speed]) or speed < 0:
            raise ValueError('Invalid initial motion')
        result = [(position, speed, 0.)]
        for target in targets:
            if not math.isfinite(target) or not 0 <= target <= self.maximum_speed_mps:
                raise ValueError('Invalid candidate speed')
            previous = speed
            for _ in range(ratio):
                error = target - speed
                throttle = max(0., min(self.maximum_throttle, self.throttle_gain * error))
                brake = max(0., min(self.maximum_brake, -self.brake_gain * error))
                updated = max(0., min(self.maximum_speed_mps,
                    speed + self.acceleration(speed, throttle, brake) * self.physics_dt_s))
                position += (speed + updated) * .5 * self.physics_dt_s
                speed = updated
            result.append((position, speed, (speed - previous) / candidate_dt_s))
        return tuple(result)


def nominal_states(position, speed, target, dt_s=.2, horizon_steps=30, acceleration_mps2=2., braking_mps2=4.):
    result = [(position, speed, 0.)]
    for _ in range(horizon_steps):
        acceleration = max(-braking_mps2, min(acceleration_mps2, (target - speed) / dt_s))
        updated = max(0., speed + acceleration * dt_s)
        position += (speed + updated) * .5 * dt_s
        speed = updated
        result.append((position, speed, acceleration))
    return tuple(result)


def interpolate(states, elapsed_s, dt_s):
    location = elapsed_s / dt_s
    lower = int(math.floor(location + 1e-10))
    if abs(location - lower) < 1e-8:
        return states[lower][:2]
    fraction = location - lower
    return tuple(states[lower][i] * (1 - fraction) + states[lower + 1][i] * fraction for i in [0, 1])


def fit_nonnegative(matrix, labels):
    import numpy as np
    x, y = np.asarray(matrix, dtype=float), np.asarray(labels, dtype=float)
    if x.ndim != 2 or x.shape[1] != 5 or x.shape[0] < 50 or y.shape != (x.shape[0],):
        raise ValueError('An adequately sampled five-feature fit is required')
    if not np.isfinite(x).all() or not np.isfinite(y).all():
        raise ValueError('Nonfinite fit data')
    best = None; feasible = 0
    for bits in itertools.product([False, True], repeat=5):
        active = np.flatnonzero(bits); coefficients = np.zeros(5)
        if len(active):
            values = np.linalg.lstsq(x[:, active], y, rcond=None)[0]
            if np.any(values < -1e-9):
                continue
            coefficients[active] = np.maximum(values, 0.)
        feasible += 1
        residual = x @ coefficients - y
        error = float(residual @ residual)
        if best is None or error < best[0]:
            best = error, coefficients
    error, coefficients = best
    gradient = x.T @ (x @ coefficients - y)
    tolerance = 1e-7 * max(1., float(np.linalg.norm(x.T @ y)))
    active = coefficients > 1e-8
    assert np.all(np.abs(gradient[active]) <= tolerance)
    assert np.all(gradient[~active] >= -tolerance)
    return tuple(float(v) for v in coefficients), {'samples': len(y), 'feasible_subsets': feasible,
        'enumerated_subsets': 32, 'acceleration_RMSE_mps2': math.sqrt(error / len(y)),
        'KKT_gradient': gradient.tolist(), 'KKT_tolerance': tolerance, 'KKT_optimality': 'passed'}
