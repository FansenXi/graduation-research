"""Physical-time motion features with explicit observation and quality coverage."""
import hashlib
import numpy as np


def source_role(group, original_split, policy):
    if original_split == 'val':
        return 'development'
    if original_split != 'train':
        raise ValueError('Unexpected original split: ' + original_split)
    digest = hashlib.sha256((policy['seed'] + ':' + group).encode()).hexdigest()
    fraction = int(digest[:16], 16) / 2**64
    return 'reserved_test' if fraction < policy['test_fraction_from_original_train'] else 'calibration'


def match_offset(times_us, offset_us, tolerance_us):
    times_us = np.asarray(times_us, dtype=np.int64)
    if len(times_us) == 0:
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=bool)
    query = times_us + int(offset_us)
    at = np.searchsorted(times_us, query)
    lower = np.clip(at - 1, 0, len(times_us) - 1)
    upper = np.clip(at, 0, len(times_us) - 1)
    sentinel = np.iinfo(np.int64).max
    dl = np.where(at > 0, np.abs(times_us[lower] - query), sentinel)
    du = np.where(at < len(times_us), np.abs(times_us[upper] - query), sentinel)
    index = np.where(dl <= du, lower, upper)
    valid = np.minimum(dl, du) <= int(tolerance_us)
    if offset_us < 0:
        valid &= times_us[index] < times_us
    elif offset_us > 0:
        valid &= times_us[index] > times_us
    return index, valid


def interval_valid(first, last, point_bad, edge_bad):
    """edge_bad[j] describes the transition from j-1 to j."""
    point_prefix = np.r_[0, np.cumsum(point_bad, dtype=np.int64)]
    edge_prefix = np.r_[0, np.cumsum(edge_bad, dtype=np.int64)]
    first, last = np.asarray(first), np.asarray(last)
    ordered = (first >= 0) & (last >= first) & (last < len(point_bad))
    result = np.zeros(len(first), dtype=bool)
    a, b = first[ordered], last[ordered]
    result[ordered] = ((point_prefix[b + 1] - point_prefix[a] == 0) &
                       (edge_prefix[b + 1] - edge_prefix[a + 1] == 0))
    return result


def track_features(times_us, state, point_flags, edge_flags, config):
    """Return feature values only; semantic event thresholds are calibrated later."""
    times_us = np.asarray(times_us, dtype=np.int64)
    state = np.asarray(state)
    if len(times_us) != len(state) or (len(times_us) > 1 and np.any(np.diff(times_us) <= 0)):
        raise ValueError('A track requires strictly increasing integer timestamps')
    if len(times_us) == 0:
        return {}, {}, {'observations': 0, 'emitted': 0}
    xy = state[:, :2]
    current = np.arange(len(times_us))
    emitted = state[:, -1] > 0
    point_bad = (np.asarray(point_flags) != 0) | ~np.isfinite(xy).all(axis=1)
    edge_bad = np.asarray(edge_flags) != 0
    edge_bad = edge_bad.copy()
    edge_bad[1:] |= np.diff(times_us) > int(round(config['max_source_gap_s'] * 1e6))
    counts = {'observations': len(times_us), 'emitted': int(emitted.sum()),
              'emitted_bad_current_point': int((emitted & point_bad).sum())}
    metrics, joints = {}, {}
    tolerance = int(round(config['time_tolerance_s'] * 1e6))
    epsilon = config['numeric_epsilon_m']
    step_lengths = np.linalg.norm(np.diff(xy, axis=0), axis=1)
    # Invalid points are excluded by interval_valid; they must not poison later clean intervals.
    cumulative_path = np.r_[0., np.cumsum(np.nan_to_num(step_lengths, nan=0., posinf=0., neginf=0.))]
    for lag in config['lags_s']:
        tag = format(lag, 'g') + 's'
        offset = int(round(lag * 1e6))
        past, pv = match_offset(times_us, -offset, tolerance)
        future, fv = match_offset(times_us, offset, tolerance)
        pv &= emitted & interval_valid(past, current, point_bad, edge_bad)
        fv &= emitted & interval_valid(current, future, point_bad, edge_bad)
        past_dt = (times_us - times_us[past]) / 1e6
        future_dt = (times_us[future] - times_us) / 1e6
        pd = xy - xy[past]
        fd = xy[future] - xy
        pl, fl = np.linalg.norm(pd, axis=1), np.linalg.norm(fd, axis=1)
        ps, fs = np.full(len(xy), np.nan), np.full(len(xy), np.nan)
        ps[pv], fs[fv] = pl[pv] / past_dt[pv], fl[fv] / future_dt[fv]
        metrics['past_speed_' + tag] = ps[pv]
        metrics['future_speed_' + tag] = fs[fv]
        metrics['past_displacement_' + tag] = pl[pv]
        metrics['future_displacement_' + tag] = fl[fv]
        both = pv & fv
        metrics['speed_delta_' + tag] = fs[both] - ps[both]
        joints['speed_transition_' + tag] = (ps[both], fs[both], 'speed_mps', 'speed_mps')
        direction_ok = both & (pl > epsilon) & (fl > epsilon)
        cosine = np.sum(pd[direction_ok] * fd[direction_ok], axis=1) / (pl[direction_ok] * fl[direction_ok])
        angles = np.degrees(np.arccos(np.clip(cosine, -1., 1.)))
        metrics['direction_change_' + tag] = angles
        joints['direction_by_min_speed_' + tag] = (
            np.minimum(ps[direction_ok], fs[direction_ok]), angles, 'speed_mps', 'angle_deg')
        path = cumulative_path[future] - cumulative_path
        path_ok = fv & (path > epsilon)
        metrics['future_path_efficiency_' + tag] = fl[path_ok] / path[path_ok]
        counts['past_eligible_' + tag] = int(pv.sum())
        counts['future_eligible_' + tag] = int(fv.sum())
        counts['paired_eligible_' + tag] = int(both.sum())
        counts['direction_undefined_' + tag] = int((both & ~direction_ok).sum())
    return metrics, joints, counts


def metric_edges(name, config):
    if name.startswith(('past_speed_', 'future_speed_')):
        key = 'speed_mps'
    elif name.startswith(('past_displacement_', 'future_displacement_')):
        key = 'distance_m'
    elif name.startswith('speed_delta_'):
        key = 'speed_delta_mps'
    elif name.startswith('direction_change_'):
        key = 'angle_deg'
    elif name.startswith('future_path_efficiency_'):
        key = 'ratio'
    else:
        raise ValueError(name)
    return config['histogram_edges'][key]


def summarize_values(values, edges):
    values = np.asarray(values, dtype=np.float64)
    if not np.isfinite(values).all():
        raise ValueError('Nonfinite calibration feature')
    hist = np.histogram(values, edges)[0]
    return {'count': len(values), 'sum': float(values.sum()), 'squared_sum': float(np.square(values).sum()),
            'minimum': float(values.min()) if len(values) else None,
            'maximum': float(values.max()) if len(values) else None,
            'histogram': hist, 'underflow': int((values < edges[0]).sum()),
            'overflow': int((values > edges[-1]).sum())}
