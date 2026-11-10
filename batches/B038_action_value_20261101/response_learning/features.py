"""Prefix-causal conditional features for a shared point-query response network."""
import numpy as np

HISTORY_DIM = 39
FUTURE_STEPS = 30
INPUT_DIM = 100


def build(history, future_ego, query_s, conditional, mean=None, scale=None):
    history = np.asarray(history, dtype=np.float32); future_ego = np.asarray(future_ego, dtype=np.float32)
    query = np.asarray(query_s, dtype=np.float32).reshape(-1)
    if history.ndim != 2 or history.shape[1] != HISTORY_DIM or future_ego.shape != (len(history), FUTURE_STEPS, 2) or len(query) != len(history):
        raise ValueError('Typed history, future candidate and query batches required')
    if not np.isfinite(history).all() or not np.isfinite(future_ego).all() or not np.isfinite(query).all() or np.any(query < .2-1e-6) or np.any(query > 6.+1e-6):
        raise ValueError('Finite features and query in0.2..6seconds required')
    permitted = np.arange(1, FUTURE_STEPS+1, dtype=np.float32)[None, :] * .2 <= query[:, None] + 1e-6
    if not conditional: permitted[:] = False
    prefix = np.where(permitted[:, :, None], future_ego, 0.).reshape(len(history), -1)
    value = np.concatenate([history, prefix, query[:, None]], axis=1)
    if mean is not None or scale is not None:
        if mean is None or scale is None: raise ValueError('Paired fitted normalization required')
        mean = np.asarray(mean, dtype=np.float32); scale = np.asarray(scale, dtype=np.float32)
        if mean.shape != (INPUT_DIM,) or scale.shape != (INPUT_DIM,) or not np.isfinite(mean).all() or not np.isfinite(scale).all() or np.any(scale <= 0):
            raise ValueError('Finite fitted normalization with positive scale required')
        value = (value - mean) / scale
    value[:, HISTORY_DIM:HISTORY_DIM+2*FUTURE_STEPS] = np.where(np.repeat(permitted, 2, axis=1), value[:, HISTORY_DIM:HISTORY_DIM+2*FUTURE_STEPS], 0.)
    return value
