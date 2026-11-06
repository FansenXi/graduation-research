"""Observed motion-event candidates and offline positional boundary refinement."""
from collections import Counter
import hashlib
import numpy as np

from event_features import interval_valid, match_offset


def match_queries(times_us, query_us, tolerance_us):
    times_us = np.asarray(times_us, dtype=np.int64)
    query_us = np.asarray(query_us, dtype=np.int64)
    at = np.searchsorted(times_us, query_us)
    lo, hi = np.clip(at - 1, 0, len(times_us) - 1), np.clip(at, 0, len(times_us) - 1)
    sentinel = np.iinfo(np.int64).max
    dl = np.where(at > 0, np.abs(times_us[lo] - query_us), sentinel)
    dh = np.where(at < len(times_us), np.abs(times_us[hi] - query_us), sentinel)
    return np.where(dl <= dh, lo, hi), np.minimum(dl, dh) <= tolerance_us


def cluster_hits(indexes, times_us, gap_s):
    if not len(indexes):
        return []
    groups = np.flatnonzero(np.diff(times_us[indexes]) > round(gap_s * 1e6)) + 1
    return np.split(indexes, groups)


def motion_features(times_us, state, point_flags, edge_flags, config):
    n = len(times_us)
    t = np.asarray(times_us, dtype=np.int64)
    if n and (np.any(np.diff(t) <= 0) or state.shape != (n, 9)):
        raise ValueError('Unexpected track shape or time order')
    xy = state[:, :2]
    point_bad = (np.asarray(point_flags) != 0) | ~np.isfinite(xy).all(axis=1)
    edge_bad = np.asarray(edge_flags) != 0
    edge_bad = edge_bad.copy()
    edge_bad[1:] |= np.diff(t) > round(config['max_source_gap_s'] * 1e6)
    current = np.arange(n)
    lag = round(config['motion_speed_window_s'] * 1e6)
    p, pm = match_offset(t, -lag, round(config['time_tolerance_s'] * 1e6))
    f, fm = match_offset(t, lag, round(config['time_tolerance_s'] * 1e6))
    eligible = pm & fm & (state[:, -1] > 0)
    eligible &= interval_valid(p, f, point_bad, edge_bad)
    past, future = np.full(n, np.nan), np.full(n, np.nan)
    pd, fd = xy - xy[p], xy[f] - xy
    past[eligible] = np.linalg.norm(pd[eligible], axis=1) / ((t[eligible] - t[p[eligible]]) / 1e6)
    future[eligible] = np.linalg.norm(fd[eligible], axis=1) / ((t[f[eligible]] - t[eligible]) / 1e6)
    angular = np.full(n, np.nan)
    directional = eligible & (past > config['numeric_epsilon']) & (future > config['numeric_epsilon'])
    a, b = pd[directional], fd[directional]
    cosine = np.sum(a * b, axis=1) / (np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1))
    angular[directional] = np.degrees(np.arccos(np.clip(cosine, -1., 1.)))
    return {'eligible': eligible, 'past_speed': past, 'future_speed': future,
            'angle': angular, 'point_bad': point_bad, 'edge_bad': edge_bad}


def _flank(times, xy, knot, offsets, point_bad, edge_bad, config):
    q = knot + np.rint(np.asarray(offsets) * 1e6).astype(np.int64)
    indexes, valid = match_queries(times, q, round(config['time_tolerance_s'] * 1e6))
    if not valid.all() or len(np.unique(indexes)) != len(indexes):
        return None
    if not interval_valid(np.array([indexes.min()]), np.array([indexes.max()]), point_bad, edge_bad)[0]:
        return None
    return xy[indexes], times[indexes]


def refine_boundary(times_us, xy, hits, event_type, point_bad, edge_bad, config):
    """Fit constant-to-linear or linear-to-constant motion on common observations."""
    t = np.asarray(times_us, dtype=np.int64)
    pad = round(config['boundary_search_padding_s'] * 1e6)
    lower, upper = t[hits[0]] - pad, t[hits[-1]] + pad
    knots = np.flatnonzero((t >= lower) & (t <= upper))
    low_duration = config['minimum_low_state_duration_s']
    moving_duration = config['minimum_moving_state_duration_s']
    before = low_duration if event_type == 'start' else moving_duration
    after = moving_duration if event_type == 'start' else low_duration
    fit = np.flatnonzero((t >= lower - round(before * 1e6)) & (t <= upper + round(after * 1e6)))
    if len(fit) < config['minimum_fit_observations']:
        return None, 'insufficient_fit_observations'
    if not interval_valid(np.array([fit[0]]), np.array([fit[-1]]), point_bad, edge_bad)[0]:
        return None, 'fit_window_quality_or_gap'
    dt = config['dt_s']
    low_offsets = np.arange(round(low_duration / dt) + 1) * dt
    moving_offsets = np.arange(round(moving_duration / dt) + 1) * dt
    time = (t[fit] - t[hits[0]]) / 1e6
    positions = xy[fit]
    results = []
    for k in knots:
        knot = int(t[k])
        low_data = _flank(t, xy, knot, -low_offsets[::-1] if event_type == 'start' else low_offsets,
                          point_bad, edge_bad, config)
        moving_data = _flank(t, xy, knot, moving_offsets if event_type == 'start' else -moving_offsets[::-1],
                             point_bad, edge_bad, config)
        if low_data is None or moving_data is None:
            continue
        low, low_times = low_data
        moving, moving_times = moving_data
        low_speed = float(np.linalg.norm(low[-1] - low[0]) / ((low_times[-1] - low_times[0]) / 1e6))
        moving_speed = float(np.linalg.norm(moving[-1] - moving[0]) / ((moving_times[-1] - moving_times[0]) / 1e6))
        if low_speed > config['low_motion_speed_upper_mps'] or moving_speed < config['moving_speed_lower_mps']:
            continue
        sub_steps = round(config['low_subwindow_s'] / dt)
        sub_speeds = np.linalg.norm(low[sub_steps:] - low[:-sub_steps], axis=1) / ((low_times[sub_steps:] - low_times[:-sub_steps]) / 1e6)
        if sub_speeds.max() > config['low_motion_speed_upper_mps']:
            continue
        a, b = np.triu_indices(len(moving), 1)
        pair_speeds = np.linalg.norm(moving[b] - moving[a], axis=1) / ((moving_times[b] - moving_times[a]) / 1e6)
        robust_moving_speed = float(np.median(pair_speeds))
        if robust_moving_speed < config['moving_speed_lower_mps']:
            continue
        differences = np.diff(low, axis=0)
        residual_steps = differences - np.median(differences, axis=0)
        noise_var = float(np.median(np.square(residual_steps).sum(axis=1)) / (4 * np.log(2)))
        low_radius = float(np.linalg.norm(low - low.mean(axis=0), axis=1).max())
        allowed_radius = (config['low_motion_speed_upper_mps'] * low_duration +
                          config['low_radius_noise_multiplier'] * np.sqrt(max(noise_var, 0.)))
        if low_radius > allowed_radius:
            continue
        offset = (knot - t[hits[0]]) / 1e6
        basis = np.maximum(time - offset, 0.) if event_type == 'start' else np.minimum(time - offset, 0.)
        centered = basis - basis.mean()
        denominator = float(np.dot(centered, centered))
        if denominator <= config['numeric_epsilon']:
            continue
        velocity = np.sum(centered[:, None] * (positions - positions.mean(axis=0)), axis=0) / denominator
        if np.linalg.norm(velocity) < config['moving_speed_lower_mps']:
            continue
        center = positions.mean(axis=0) - velocity * basis.mean()
        errors = positions - (center + basis[:, None] * velocity)
        sse = float(np.square(errors).sum())
        results.append({'knot_us': knot, 'sse': sse, 'velocity': velocity.tolist(),
                        'center': center.tolist(), 'low_speed_mps': low_speed,
                        'max_low_subwindow_speed_mps': float(sub_speeds.max()),
                        'moving_flank_speed_mps': moving_speed, 'low_radius_m': low_radius,
                        'robust_moving_flank_speed_mps': robust_moving_speed,
                        'noise_variance_m2': noise_var})
    if not results:
        return None, 'no_supported_constant_moving_boundary'
    best = min(results, key=lambda row: (row['sse'], row['knot_us']))
    variance = max(best['noise_variance_m2'], best['sse'] / max(2 * len(fit) - 4, 1), config['numeric_epsilon'])
    support = [r for r in results if r['sse'] <= best['sse'] + config['boundary_support_cost_multiplier'] * variance]
    resolution = round(config['dt_s'] * 1e6 / 2)
    interval = [min(r['knot_us'] for r in support) - resolution,
                max(r['knot_us'] for r in support) + resolution]
    best.update(event_time_us=best['knot_us'], event_time_lower_us=interval[0], event_time_upper_us=interval[1],
                boundary_method='constant_linear_position_change_point',
                boundary_interval_kind='noise_scaled_fit_support_plus_temporal_resolution',
                fit_observations=len(fit), fit_rmse_m=float(np.sqrt(best['sse'] / len(fit))),
                fit_window_lower_us=int(t[fit[0]]), fit_window_upper_us=int(t[fit[-1]]),
                fit_moving_speed_mps=float(np.linalg.norm(best['velocity'])))
    flags = []
    if (interval[1] - interval[0]) / 1e6 > config['wide_boundary_interval_s']:
        flags.append('wide_boundary_interval')
    if best['fit_rmse_m'] > config['review_fit_rmse_m']:
        flags.append('high_position_fit_residual')
    best['review_flags'] = flags
    return best, None


def extract_motion_events(times_us, state, point_flags, edge_flags, config, rejected_candidates=None):
    t = np.asarray(times_us, dtype=np.int64)
    if not len(t):
        return [], {'observations': 0, 'emitted': 0}
    feat = motion_features(t, state, point_flags, edge_flags, config)
    counts = Counter(observations=len(t), emitted=int((state[:, -1] > 0).sum()),
                     paired_eligible=int(feat['eligible'].sum()))
    events = []
    def retain_uncertain(cluster, kind, reason):
        counts['unresolved_candidates'] += 1
        if rejected_candidates is None:
            return
        middle = cluster[len(cluster) // 2]
        selected_kind = kind
        uncertain_types = [kind]
        if kind == 'direction':
            selected_kind = 'reverse' if np.nanmax(feat['angle'][cluster]) >= config['reverse_angle_lower_deg'] else 'turn'
            uncertain_types = ['turn', 'reverse']
        pad = round(config['boundary_search_padding_s'] * 1e6)
        rejected_candidates.append({'event_type': selected_kind, 'event_time_us': int(t[middle]),
            'event_time_lower_us': int(t[cluster[0]]) - pad, 'event_time_upper_us': int(t[cluster[-1]]) + pad,
            'boundary_method': 'unresolved_coarse_candidate', 'reference_status': 'UNRESOLVED',
            'uncertain_event_types': uncertain_types, 'coarse_window_count': len(cluster),
            'coarse_first_us': int(t[cluster[0]]), 'coarse_last_us': int(t[cluster[-1]]),
            'evidence_level': 'E0', 'rule_version': config['version'], 'review_flags': [reason]})
    masks = {
        'start': feat['eligible'] & (feat['past_speed'] < config['low_motion_speed_upper_mps']) & (feat['future_speed'] >= config['moving_speed_lower_mps']),
        'stop': feat['eligible'] & (feat['past_speed'] >= config['moving_speed_lower_mps']) & (feat['future_speed'] < config['low_motion_speed_upper_mps']),
        'direction': (feat['angle'] >= config['turn_angle_lower_deg']) &
                     (feat['past_speed'] >= config['direction_min_speed_mps']) &
                     (feat['future_speed'] >= config['direction_min_speed_mps']),
    }
    for kind, mask in masks.items():
        counts[kind + '_coarse_windows'] = int(mask.sum())
        for cluster in cluster_hits(np.flatnonzero(mask), t, config['candidate_cluster_gap_s']):
            counts[kind + '_coarse_clusters'] += 1
            if kind in ('start', 'stop'):
                event, reason = refine_boundary(t, state[:, :2], cluster, kind,
                                                feat['point_bad'], feat['edge_bad'], config)
                if event is None:
                    counts['rejected_' + kind + '_' + reason] += 1
                    retain_uncertain(cluster, kind, reason)
                    continue
                event['event_type'] = kind
            else:
                if (t[cluster[-1]] - t[cluster[0]]) / 1e6 < config['minimum_direction_support_s']:
                    counts['rejected_direction_insufficient_persistence'] += 1
                    retain_uncertain(cluster, kind, 'insufficient_direction_persistence')
                    continue
                angles = feat['angle'][cluster]
                maximum = float(angles.max())
                supported = cluster[angles >= maximum - config['direction_peak_tolerance_deg']]
                middle = (int(t[supported[0]]) + int(t[supported[-1]])) // 2
                center = supported[np.argmin(np.abs(t[supported] - middle))]
                half_step = round(config['dt_s'] * 1e6 / 2)
                event = {'event_type': 'reverse' if maximum >= config['reverse_angle_lower_deg'] else 'turn',
                         'event_time_us': int(t[center]), 'event_time_lower_us': int(t[supported[0]]) - half_step,
                         'event_time_upper_us': int(t[supported[-1]]) + half_step,
                         'boundary_method': 'supported_direction_peak', 'max_angle_deg': maximum,
                         'past_speed_mps': float(feat['past_speed'][center]),
                         'future_speed_mps': float(feat['future_speed'][center]), 'review_flags': []}
                if (event['event_time_upper_us'] - event['event_time_lower_us']) / 1e6 > config['wide_boundary_interval_s']:
                    event['review_flags'].append('wide_boundary_interval')
            event.update(coarse_window_count=len(cluster), coarse_first_us=int(t[cluster[0]]),
                         coarse_last_us=int(t[cluster[-1]]), evidence_level='E0',
                         rule_version=config['version'], reference_status='RULE_SUPPORTED')
            events.append(event)
            counts[event['event_type'] + '_events'] += 1
    return sorted(events, key=lambda row: (row['event_time_us'], row['event_type'])), dict(counts)


def event_id(clip, track_id, event, config):
    key = f'{clip}|{track_id}|{event["event_type"]}|{event["event_time_us"]}|{config["version"]}'
    return hashlib.sha256(key.encode()).hexdigest()[:24]
