"""Measure multi-frame support without changing the candidate labels."""
import numpy as np


def candidate_occurrence_key(event):
    """Keep distinct coarse clusters even when refinement shares a timestamp."""
    return (event['event_id'], event['reference_status'], event['coarse_first_us'], event['coarse_last_us'])


def spatial_median(vectors, tolerance=1e-8, iterations=100):
    """Rotation-equivariant robust location of pairwise velocity vectors."""
    vectors = np.asarray(vectors, dtype=float)
    if not len(vectors):
        return np.full(2, np.nan)
    center = vectors.mean(axis=0)
    for _ in range(iterations):
        distance = np.linalg.norm(vectors - center, axis=1)
        weight = 1. / np.maximum(distance, tolerance)
        updated = np.sum(vectors * weight[:, None], axis=0) / weight.sum()
        if np.linalg.norm(updated - center) <= tolerance:
            return updated
        center = updated
    return center


def angle_degrees(a, b):
    norm = np.linalg.norm(a) * np.linalg.norm(b)
    if norm <= 1e-10:
        return None
    return float(np.degrees(np.arccos(np.clip(np.dot(a, b) / norm, -1., 1.))))


def segment_support(times_us, xy, minimum_pair_span_s=.2):
    t = np.asarray(times_us, dtype=np.int64)
    xy = np.asarray(xy, dtype=float)
    if len(t) < 3 or xy.shape != (len(t), 2) or not np.isfinite(xy).all() or np.any(np.diff(t) <= 0):
        return {'status': 'INSUFFICIENT_OR_INVALID_OBSERVATIONS'}
    dt = np.diff(t) / 1e6
    steps = np.diff(xy, axis=0)
    lengths = np.linalg.norm(steps, axis=1)
    a, b = np.triu_indices(len(t), 1)
    span = (t[b] - t[a]) / 1e6
    selected = span >= minimum_pair_span_s
    if not selected.any():
        return {'status': 'INSUFFICIENT_PAIR_SPAN'}
    velocities = (xy[b[selected]] - xy[a[selected]]) / span[selected, None]
    robust = spatial_median(velocities)
    robust_speed = float(np.linalg.norm(robust))
    endpoint = (xy[-1] - xy[0]) / ((t[-1] - t[0]) / 1e6)
    arc = float(lengths.sum())
    out = {'status': 'MEASURED', 'observations': len(t), 'duration_s': float((t[-1] - t[0]) / 1e6),
           'largest_source_gap_s': float(dt.max()), 'endpoint_velocity_mps': endpoint.tolist(),
           'endpoint_speed_mps': float(np.linalg.norm(endpoint)), 'robust_velocity_mps': robust.tolist(),
           'robust_speed_mps': robust_speed, 'adjacent_median_speed_mps': float(np.median(lengths / dt)),
           'largest_step_m': float(lengths.max()), 'arc_length_m': arc,
           'largest_step_fraction': float(lengths.max() / arc) if arc > 1e-10 else 0.,
           'path_efficiency': float(np.linalg.norm(xy[-1] - xy[0]) / arc) if arc > 1e-10 else 0.,
           'endpoint_robust_angle_deg': angle_degrees(endpoint, robust)}
    if robust_speed > 1e-6:
        projected = (steps @ (robust / robust_speed)) / dt
        out.update(projected_speed_quantiles_mps=np.quantile(projected, [.1, .5, .9]).tolist(),
                   progress_fraction_ge_0p2_mps=float((projected >= .2).mean()),
                   progress_fraction_ge_0p5_mps=float((projected >= .5).mean()))
    return out


def event_support(times_us, state, event, config):
    t = np.asarray(times_us, dtype=np.int64)
    center = event['event_time_us']
    span = round(config['flank_duration_s'] * 1e6)
    tolerance = round(config['time_tolerance_s'] * 1e6)
    out = {}
    for name, lower, upper in [('past', center - span, center), ('future', center, center + span)]:
        selected = (t >= lower - tolerance) & (t <= upper + tolerance)
        ts, xy = t[selected], state[selected, :2]
        measured = segment_support(ts, xy, config['minimum_pair_span_s'])
        if measured['status'] == 'MEASURED':
            measured['covers_requested_flank'] = bool(abs(int(ts[0]) - lower) <= tolerance and
                                                       abs(int(ts[-1]) - upper) <= tolerance)
            measured['continuous_source'] = measured['largest_source_gap_s'] <= config['max_source_gap_s']
        out[name] = measured
    if all(out[side]['status'] == 'MEASURED' for side in ('past', 'future')):
        out['robust_direction_angle_deg'] = angle_degrees(out['past']['robust_velocity_mps'],
                                                         out['future']['robust_velocity_mps'])
    return out
