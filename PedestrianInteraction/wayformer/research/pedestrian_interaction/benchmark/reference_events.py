"""Canonical motion-reference units, quality strata and censored binary labels."""
from collections import defaultdict
import hashlib
import json
import numpy as np

from motion_support import candidate_occurrence_key

KINDS = ('start', 'stop', 'turn', 'reverse')


def event_query_supported(native_future_steps, horizon_s, confirmation_s, dt_s):
    if native_future_steps < 0 or horizon_s <= 0 or confirmation_s < 0 or dt_s <= 0:
        raise ValueError('Invalid native horizon or event context')
    needed = (horizon_s + confirmation_s) / dt_s
    if abs(needed - round(needed)) > 1e-7:
        raise ValueError('Event context must align to prediction steps')
    return native_future_steps >= round(needed)


def occurrence_id(event):
    return hashlib.sha256(json.dumps(candidate_occurrence_key(event)).encode()).hexdigest()[:24]


def support_reasons(event, motion_rules, policy):
    reasons = list(event.get('review_flags', []))
    support = event['motion_support']
    kind = event['event_type']
    sides = ['future'] if kind == 'start' else ['past'] if kind == 'stop' else ['past', 'future']
    for side in sides:
        segment = support[side]
        if (segment['status'] != 'MEASURED' or not segment['covers_requested_flank'] or
                not segment['continuous_source']):
            reasons.append(side + '_incomplete_or_discontinuous_flank')
            continue
        if segment['largest_step_fraction'] >= policy['largest_step_fraction_review_lower']:
            reasons.append(side + '_concentrated_position_update')
        if segment['robust_speed_mps'] < motion_rules['moving_speed_lower_mps']:
            reasons.append(side + '_robust_motion_below_threshold')
        if (segment['endpoint_speed_mps'] >= motion_rules['moving_speed_lower_mps'] and
                segment['adjacent_median_speed_mps'] < motion_rules['low_motion_speed_upper_mps']):
            reasons.append(side + '_endpoint_and_typical_step_disagree')
    if kind in ('turn', 'reverse'):
        angle = support.get('robust_direction_angle_deg')
        lower = motion_rules['reverse_angle_lower_deg' if kind == 'reverse' else 'turn_angle_lower_deg']
        if angle is None or angle < lower:
            reasons.append('robust_direction_below_class_threshold')
        elif kind == 'turn' and angle >= motion_rules['reverse_angle_lower_deg']:
            reasons.append('robust_direction_in_reverse_band')
    return sorted(set(reasons))


def canonicalize_supported(events, policy, motion_rules):
    groups = defaultdict(list)
    for event in events:
        if event['reference_status'] != 'RULE_SUPPORTED':
            raise ValueError('Canonical positive units require rule-supported candidates')
        groups[(event['clip'], event['track_id'], event['event_type'])].append(event)
    output = []
    for key, rows in sorted(groups.items()):
        rows = sorted(rows, key=lambda e: (e['event_time_us'], occurrence_id(e)))
        clusters = []
        diameter = round(policy['maximum_group_diameter_s'][key[2]] * 1e6)
        for row in rows:
            if not clusters or row['event_time_us'] - clusters[-1][0]['event_time_us'] > diameter:
                clusters.append([row])
            else:
                clusters[-1].append(row)
        for members in clusters:
            roles = {(e['source_group'], e['source_role']) for e in members}
            if len(roles) != 1:
                raise ValueError('An event unit crosses source roles')
            # Lower median remains an observed member time, with deterministic ties.
            representative = members[(len(members) - 1) // 2]
            member_ids = sorted(occurrence_id(e) for e in members)
            if len(member_ids) != len(set(member_ids)):
                raise ValueError('Duplicate candidate occurrence in canonical input')
            identity = [policy['version'], *key, member_ids]
            canonical = dict(representative)
            canonical['event_id'] = hashlib.sha256(json.dumps(identity).encode()).hexdigest()[:24]
            lower = min(e['event_time_lower_us'] for e in members)
            upper = max(e['event_time_upper_us'] for e in members)
            reasons = sorted(set(reason for e in members for reason in support_reasons(e, motion_rules, policy)))
            if upper - lower > round(policy['maximum_precise_boundary_width_s'] * 1e6):
                reasons.append('wide_canonical_boundary')
            canonical.update(event_time_lower_us=lower, event_time_upper_us=upper,
                canonical_policy_version=policy['version'], member_candidate_occurrence_ids=member_ids,
                member_source_event_ids=sorted(set(e['event_id'] for e in members)),
                member_count=len(members), source_primary_time_span_s=(members[-1]['event_time_us'] - members[0]['event_time_us']) / 1e6,
                reference_origin='observed_position_rule', evidence_level='E0',
                quality_stratum='multi_frame_supported' if not reasons else 'limited_support',
                quality_reasons=sorted(set(reasons)))
            output.append(canonical)
    return sorted(output, key=lambda e: (e['clip'], e['track_id'], e['event_time_us'], e['event_type']))


def event_presence_label(anchor_us, horizon_s, kind, events, uncertain, reference_observed):
    """Existence is known once a positive is supported; negatives need full coverage."""
    if kind not in KINDS or horizon_s <= 0:
        raise ValueError('Invalid event query')
    end = anchor_us + round(horizon_s * 1e6)
    relevant = [e for e in events if e['event_type'] == kind]
    if any(anchor_us < e['event_time_lower_us'] and e['event_time_upper_us'] <= end for e in relevant):
        return 1
    if not reference_observed:
        return -1
    if any(e['event_time_upper_us'] > anchor_us and e['event_time_lower_us'] <= end for e in relevant):
        return -1
    for candidate in uncertain:
        kinds = candidate.get('uncertain_event_types', [candidate['event_type']])
        if kind in kinds and candidate['event_time_upper_us'] > anchor_us and candidate['event_time_lower_us'] <= end:
            return -1
    return 0


def event_labels_for_anchors(anchors_us, horizon_s, kind, events, uncertain, reference_observed, allowed_kinds=KINDS):
    """Vectorized reference labels for one clip/track and a fixed query horizon."""
    anchor = np.asarray(anchors_us, dtype=np.int64)
    observed = np.asarray(reference_observed, dtype=bool)
    if anchor.ndim != 1 or observed.shape != anchor.shape or horizon_s <= 0 or kind not in allowed_kinds:
        raise ValueError('Aligned reference anchors and a valid event query are required')
    end = anchor + round(horizon_s * 1e6)
    output = np.where(observed, 0, -1).astype(np.int8)
    positive = np.zeros(len(anchor), dtype=bool)
    for event in events:
        if event['event_type'] != kind:continue
        overlaps = (event['event_time_upper_us'] > anchor) & (event['event_time_lower_us'] <= end)
        output[overlaps] = -1
        positive |= (anchor < event['event_time_lower_us']) & (event['event_time_upper_us'] <= end)
    for event in uncertain:
        if kind not in event.get('uncertain_event_types', [event['event_type']]):continue
        output[(event['event_time_upper_us'] > anchor) & (event['event_time_lower_us'] <= end)] = -1
    output[positive] = 1
    return output
