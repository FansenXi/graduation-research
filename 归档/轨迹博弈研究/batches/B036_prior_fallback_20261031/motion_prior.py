"""Causal current-velocity priors followed by the original route/speed projection."""
import math
import numpy as np
from projection_base import project


def current_velocity(history):
    h = np.asarray(history, dtype=np.float32)
    assert h.ndim == 2 and h.shape[1] == 39 and np.isfinite(h).all()
    return np.asarray(h[:, -2:], dtype=np.float64)


def cv_forecast(history, dt_s=.2):
    h = np.asarray(history, dtype=np.float32)
    t = np.arange(1, 31, dtype=np.float64)*dt_s
    result = current_velocity(h)[:, None, :]*t[None, :, None]
    for i, row in enumerate(h):
        y = float(row[-3]); family = int(np.argmax(row[:3]))
        if family == 0:
            result[i, :, 1] = np.clip(y+result[i, :, 1], -3.5, 0.)-y
        else:
            result[i, :, 1] = np.maximum(-4.2, y+result[i, :, 1])-y
    return result.astype(np.float32)


def transform(history, projected, method, tau_s, config):
    h = np.asarray(history, dtype=np.float32)
    points = np.asarray(projected, dtype=np.float32)
    assert points.shape == (len(h), 30, 2) and np.isfinite(points).all()
    if method == 'baseline':
        assert tau_s == 0.
        return points.copy()
    if method not in ['blend', 'velocity_anchor'] or not math.isfinite(tau_s) or tau_s <= 0:
        raise ValueError('Registered motion prior and positive time constant required')
    dt = config['dt_s']
    if method == 'blend':
        t = np.arange(1, 31, dtype=np.float64)*dt
        weight = 1.-np.exp(-t/tau_s)
        cv = cv_forecast(h, dt)
        proposed = cv+(points-cv)*weight[None, :, None]
    else:
        proposed = np.empty(points.shape, dtype=np.float64)
        position = np.zeros((len(h), 2), dtype=np.float64)
        velocity = current_velocity(h)
        alpha = dt/(tau_s+dt)
        for k in range(30):
            requested_velocity = (points[:, k]-position)/dt
            updated_velocity = velocity+alpha*(requested_velocity-velocity)
            position = position+(velocity+updated_velocity)*(.5*dt)
            proposed[:, k] = position
            velocity = updated_velocity
    return project(h, proposed.astype(np.float32), config)
