"""Observed region-entry candidates with explicit boundary and persistence support."""
from collections import Counter
import numpy as np


def region_transition_candidates(times_us, signed_distance_m, point_bad, edge_bad, config):
    """Positive signed distance is inside; a boundary band remains uncertain."""
    t, signed = np.asarray(times_us, dtype=np.int64), np.asarray(signed_distance_m, dtype=float)
    if len(t) != len(signed) or np.any(np.diff(t) <= 0):raise ValueError('Invalid aligned region timeline')
    if len(t) == 0:return [], {'observations': 0}
    point_bad = np.asarray(point_bad, dtype=bool) | ~np.isfinite(signed)
    edge_bad = np.asarray(edge_bad, dtype=bool).copy()
    edge_bad[1:] |= np.diff(t) > round(config['max_source_gap_s'] * 1e6)
    state = np.full(len(t), -1, dtype=np.int8)
    state[(signed < -config['boundary_band_m']) & ~point_bad] = 0
    state[(signed > config['boundary_band_m']) & ~point_bad] = 1
    known = np.flatnonzero(state >= 0)
    counts = Counter(observations=len(t), known_outside=int((state == 0).sum()),
                     known_inside=int((state == 1).sum()), unknown=int((state < 0).sum()))
    if not len(known):return [], dict(counts)
    segment = np.cumsum(point_bad | edge_bad)
    cuts = np.flatnonzero((state[known[1:]] != state[known[:-1]]) | (segment[known[1:]] != segment[known[:-1]])) + 1
    runs = np.split(known, cuts)
    minimum_us = round((config['minimum_state_support_s'] - config['time_tolerance_s']) * 1e6)
    minimum_count = round(config['minimum_state_support_s'] / config['dt_s']) + 1
    output = []
    for before, after in zip(runs, runs[1:]):
        if state[before[-1]] != 0 or state[after[0]] != 1:continue
        lo, hi = int(before[-1]), int(after[0])
        lower, upper = int(t[lo]), int(t[hi])
        reasons = []
        if segment[lo] != segment[hi]:reasons.append('source_quality_or_gap')
        for name, indexes in [('outside', before), ('inside', after)]:
            if len(indexes) < minimum_count or t[indexes[-1]] - t[indexes[0]] < minimum_us:
                reasons.append(name + '_insufficient_state_support')
        if upper - lower > round(config['maximum_transition_interval_s'] * 1e6):
            reasons.append('transition_interval_too_wide')
        observed = np.flatnonzero((signed[lo:hi + 1] >= 0.) & ~point_bad[lo:hi + 1])
        reference = lo + int(observed[0]) if len(observed) else hi
        event = {'event_time_us': int(t[reference]), 'event_time_lower_us': lower, 'event_time_upper_us': upper,
                 'boundary_method': 'observed_signed_distance_crossing_interval',
                 'reference_status': 'RULE_SUPPORTED' if not reasons else 'UNRESOLVED',
                 'outside_support_observations': len(before), 'inside_support_observations': len(after),
                 'outside_support_duration_s': float((t[before[-1]] - t[before[0]]) / 1e6),
                 'inside_support_duration_s': float((t[after[-1]] - t[after[0]]) / 1e6),
                 'boundary_band_m': config['boundary_band_m'], 'review_flags': reasons,
                 'evidence_level': 'E0', 'reference_origin': 'observed_region_geometry'}
        output.append(event);counts[event['reference_status']] += 1
    return output, dict(counts)
