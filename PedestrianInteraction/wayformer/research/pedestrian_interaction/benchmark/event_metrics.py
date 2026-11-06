"""Event probabilities, independent-unit scores and actionable warning times."""
import numpy as np


def event_probability_from_logits(mode_events, logits):
    logits, events = np.asarray(logits, float), np.asarray(mode_events)
    if logits.shape != events.shape or logits.ndim < 1:
        raise ValueError('Mode scores and event indicators must have the same shape')
    if not np.isfinite(logits).all() or not np.isin(events, [0, 1]).all():
        raise ValueError('All modes need finite logits and known binary indicators')
    shifted = logits - logits.max(axis=-1, keepdims=True)
    weights = np.exp(shifted)
    weights /= weights.sum(axis=-1, keepdims=True)
    return (weights * events).sum(axis=-1)


def event_macro_weights(event_ids, event_classes):
    if len(event_ids) != len(event_classes):
        raise ValueError('Unit IDs and classes differ in length')
    counts, classes, class_units = {}, {}, {}
    for event_id, event_class in zip(event_ids, event_classes):
        if event_id in classes and classes[event_id] != event_class:
            raise ValueError('One event has conflicting classes')
        classes[event_id] = event_class
        counts[event_id] = counts.get(event_id, 0) + 1
    for event_id, event_class in classes.items():
        class_units[event_class] = class_units.get(event_class, 0) + 1
    return np.asarray([1. / (len(class_units) * class_units[c] * counts[i])
                       for i, c in zip(event_ids, event_classes)])


def known_binary(probabilities, labels, weights=None):
    p, y = np.asarray(probabilities, float), np.asarray(labels, float)
    w = np.ones(p.shape, float) if weights is None else np.asarray(weights, float)
    if p.shape != y.shape or p.shape != w.shape or p.ndim != 1:
        raise ValueError('One-dimensional aligned scores, labels and weights are required')
    if not np.isfinite(w).all() or (w < 0).any():
        raise ValueError('Invalid observation weights')
    if np.any(~(np.isin(y, [-1, 0, 1]) | np.isnan(y))):
        raise ValueError('Binary labels must be 0/1, with -1 or NaN for unknown')
    known = np.isin(y, [0, 1])
    if not np.isfinite(p[known]).all() or ((p[known] < 0) | (p[known] > 1)).any():
        raise ValueError('A known label has a missing or invalid probability')
    return p[known], y[known].astype(float), w[known], known


def binary_scores(probabilities, labels, clip_epsilon, weights=None):
    if not 0 < clip_epsilon < .5:
        raise ValueError('Probability clipping epsilon must lie between 0 and 0.5')
    p, y, w, known = known_binary(probabilities, labels, weights)
    total = w.sum()
    if total == 0:
        return {'known': int(known.sum()), 'unknown': int((~known).sum()), 'weight': 0.,
                'brier': None, 'log_score': None}
    clipped = np.clip(p, clip_epsilon, 1 - clip_epsilon)
    return {'known': int(known.sum()), 'unknown': int((~known).sum()), 'weight': float(total),
            'brier': float(np.sum(w * (p - y)**2) / total),
            'log_score': float(-np.sum(w * (y * np.log(clipped) + (1 - y) * np.log1p(-clipped))) / total)}


def reliability(probabilities, labels, bins, weights=None):
    bins = np.asarray(bins, float)
    if bins.ndim != 1 or len(bins) < 2 or bins[0] != 0 or bins[-1] != 1 or np.any(np.diff(bins) <= 0):
        raise ValueError('Reliability bins must strictly increase from 0 to 1')
    p, y, w, _ = known_binary(probabilities, labels, weights)
    index = np.clip(np.searchsorted(bins, p, side='right') - 1, 0, len(bins) - 2)
    result, ece = [], 0.
    total = w.sum()
    for i in range(len(bins) - 1):
        selected = index == i
        mass = w[selected].sum()
        pm = float(np.sum(w[selected] * p[selected]) / mass) if mass else None
        ym = float(np.sum(w[selected] * y[selected]) / mass) if mass else None
        if mass:
            ece += mass * abs(pm - ym)
        result.append({'lower': float(bins[i]), 'upper': float(bins[i + 1]),
                       'count': int(selected.sum()), 'weight': float(mass),
                       'mean_probability': pm, 'event_frequency': ym})
    return {'bins': result, 'ece': float(ece / total) if total else None}


def false_alarm_episodes(track_ids, times_us, probabilities, labels, threshold, nominal_dt_s, max_gap_s):
    arrays = [track_ids, times_us, probabilities, labels]
    if len({len(a) for a in arrays}) != 1 or nominal_dt_s <= 0 or max_gap_s <= 0 or not 0 <= threshold <= 1:
        raise ValueError('Invalid aligned natural-cohort observations')
    # Validate known-label probabilities; unknown labels have no scoring exposure.
    _, _, _, known = known_binary(probabilities, labels)
    p, y, t = np.asarray(probabilities), np.asarray(labels), np.asarray(times_us, dtype=np.int64)
    by_track = {}
    for i, track in enumerate(track_ids):
        by_track.setdefault(track, []).append(i)
    episodes = 0
    for indexes in by_track.values():
        indexes = sorted(indexes, key=lambda i: t[i])
        previous_time, previous_false = None, False
        for i in indexes:
            if previous_time is not None and t[i] == previous_time:
                raise ValueError('Duplicate track/time would double-count exposure')
            active = bool(known[i] and y[i] == 0 and p[i] >= threshold)
            contiguous = previous_time is not None and t[i] - previous_time <= round(max_gap_s * 1e6)
            episodes += int(active and not (previous_false and contiguous))
            previous_time, previous_false = int(t[i]), active
    exposure_s = int(known.sum()) * nominal_dt_s
    return {'episodes': episodes, 'scored_observed_person_seconds': exposure_s,
            'unknown_observations': int((~known).sum()),
            'episodes_per_person_minute': episodes * 60 / exposure_s if exposure_s else None}


def sustained_warning(times_us, probabilities, event_lower_us, event_upper_us,
                      threshold, sustain_s, max_gap_s):
    times, p = np.asarray(times_us, dtype=np.int64), np.asarray(probabilities, float)
    if times.shape != p.shape or times.ndim != 1 or np.any(np.diff(times) <= 0):
        raise ValueError('Warning sequence requires unique increasing timestamps')
    if event_upper_us < event_lower_us or sustain_s < 0 or max_gap_s <= 0 or not 0 <= threshold <= 1:
        raise ValueError('Invalid event interval or temporal rule')
    if not np.isfinite(p).all() or ((p < 0) | (p > 1)).any():
        raise ValueError('Invalid warning probabilities')
    start, previous = None, None
    for t, probability in zip(times, p):
        if t >= event_lower_us:
            break
        if probability < threshold:
            start, previous = None, None
            continue
        if previous is None or t - previous > round(max_gap_s * 1e6):
            start = int(t)
        previous = int(t)
        if t - start >= round(sustain_s * 1e6):
            return {'detected': True, 'run_start_us': start, 'confirmed_at_us': int(t),
                    'lead_lower_s': (event_lower_us - t) / 1e6,
                    'lead_upper_s': (event_upper_us - t) / 1e6}
    return {'detected': False, 'run_start_us': None, 'confirmed_at_us': None,
            'lead_lower_s': None, 'lead_upper_s': None}
