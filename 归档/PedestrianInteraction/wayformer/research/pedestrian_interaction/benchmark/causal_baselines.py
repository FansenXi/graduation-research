"""Causal position-only predictors and history statistics on the frozen 10Hz grid."""
import numpy as np


def history_positions(history):
    h = np.asarray(history, dtype=np.float64)
    if h.ndim != 3 or h.shape[1:] != (20, 12) or not np.isfinite(h).all():raise ValueError('Expected finite [N,20,12] target history')
    positions = np.concatenate([h[:, :1, :2], h[:, :, 2:4]], axis=1)
    if not np.allclose(h[:, 1:, :2], h[:, :-1, 2:4], atol=1e-5, rtol=1e-6):raise ValueError('History segment endpoints are discontinuous')
    if not np.allclose(positions[:, -1], 0., atol=1e-4):raise ValueError('Target local frame is not anchored at current position')
    return positions


def position_history_statistics(positions, dt_s=.1):
    xy = np.asarray(positions, dtype=np.float64)
    if xy.ndim != 3 or xy.shape[1:] != (21, 2) or not np.isfinite(xy).all():raise ValueError('Expected finite [N,21,2] history positions')
    time = np.arange(11) * dt_s;time -= time.mean();denom = np.square(time).sum()
    early = (xy[:, :11] * time[None, :, None]).sum(axis=1) / denom
    recent = (xy[:, -11:] * time[None, :, None]).sum(axis=1) / denom
    recent_steps = np.diff(xy[:, -11:], axis=1) / dt_s
    median = np.median(recent_steps, axis=1)
    speed = np.linalg.norm(recent, axis=1);early_speed = np.linalg.norm(early, axis=1)
    acceleration = (recent - early) / (10 * dt_s)
    unit = np.divide(recent, speed[:, None], out=np.zeros_like(recent), where=speed[:, None] > 1e-10)
    cross = early[:, 0] * recent[:, 1] - early[:, 1] * recent[:, 0]
    turn = np.arctan2(cross, (early * recent).sum(axis=1)) / (10 * dt_s)
    return dict(early_velocity=early, recent_velocity=recent, median_step_velocity=median, speed=speed, early_speed=early_speed,
                acceleration=acceleration, parallel_acceleration=(acceleration * unit).sum(axis=1), turn_rate_radps=turn,
                robust_velocity_disagreement_mps=np.linalg.norm(median - recent, axis=1))


def simple_baselines(history, future_steps, config):
    xy = history_positions(history);stats = position_history_statistics(xy, config['dt_s'])
    times = np.arange(1, future_steps + 1) * config['dt_s'];velocity = stats['recent_velocity']
    stationary = np.zeros((len(xy), 1, future_steps, 2))
    cv = velocity[:, None, None, :] * times[None, None, :, None]
    recorded = np.asarray(history[:, -1, 4:6], dtype=np.float64)[:, None, None, :] * times[None, None, :, None]
    modes = []
    for item in config['multimodal_cv']['modes']:
        angle = np.deg2rad(item['rotation_deg']);c, s = np.cos(angle), np.sin(angle)
        rotated = np.stack([velocity[:, 0] * c - velocity[:, 1] * s, velocity[:, 0] * s + velocity[:, 1] * c], axis=-1)
        modes.append(item['speed_scale'] * rotated)
    multimodal = np.stack(modes, axis=1)[:, :, None] * times[None, None, :, None]
    return dict(stationary=stationary, history_fit_cv_1s=cv, recorded_velocity_cv=recorded, multimodal_cv_6=multimodal)


def damped_state_prediction(history, future_steps, config, calibration):
    stats = position_history_statistics(history_positions(history), config['dt_s']);rule = config['state_rule']
    velocity = stats['median_step_velocity'];speed = np.linalg.norm(velocity, axis=1)
    low = stats['speed'] < rule['low_motion_speed_upper_mps'];speed[low] = 0.
    acceleration = np.clip(stats['parallel_acceleration'], -calibration['acceleration_limit_mps2'], calibration['acceleration_limit_mps2'])
    turn = np.clip(stats['turn_rate_radps'], -calibration['turn_rate_limit_radps'], calibration['turn_rate_limit_radps'])
    turn[(stats['early_speed'] < rule['direction_min_speed_mps']) | (stats['speed'] < rule['direction_min_speed_mps'])] = 0.
    acceleration[low] = 0.;turn[low] = 0.
    theta = np.arctan2(velocity[:, 1], velocity[:, 0]);tau = rule['trend_decay_s'];dt = config['dt_s']
    midtime = (np.arange(future_steps) + .5) * dt
    integrated_decay = tau * (1. - np.exp(-midtime / tau))
    speeds = np.maximum(0., speed[:, None] + acceleration[:, None] * integrated_decay[None])
    headings = theta[:, None] + turn[:, None] * integrated_decay[None]
    step = speeds[:, :, None] * np.stack([np.cos(headings), np.sin(headings)], axis=-1) * dt
    return np.cumsum(step, axis=1)[:, None]
