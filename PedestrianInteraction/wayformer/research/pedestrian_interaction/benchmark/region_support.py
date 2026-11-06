"""Quality strata for observed region transitions, including moving ego regions."""
import numpy as np
from motion_events import match_queries
from motion_support import segment_support


def region_event_support(context, event, policy):
    selected = context['track_id'] == event['track_id']
    t = context['timestamp_us'][selected];xy = context['world_xy'][selected]
    flags = (context['point_flags'][selected] != 0) | (context['edge_flags'][selected] != 0)
    measured = {};reasons = list(event.get('review_flags', []))
    center = event['event_time_us'];span = round(policy['flank_duration_s'] * 1e6)
    tolerance = round(policy['time_tolerance_s'] * 1e6)
    if event['event_time_upper_us'] - event['event_time_lower_us'] > round(policy['maximum_precise_boundary_width_s'] * 1e6):
        reasons.append('wide_region_boundary')
    relative = xy.copy()
    if event['region_family'] == 'ego_proximity' and len(t):
        at, valid = match_queries(context['ego_timestamp_us'], t, tolerance)
        relative[valid] -= context['ego_xy'][at[valid]];relative[~valid] = np.nan
        flags |= ~valid
    for side, lower, upper in [('past', center - span, center), ('future', center, center + span)]:
        have = (t >= lower - tolerance) & (t <= upper + tolerance)
        stamps, values = t[have], relative[have]
        support = segment_support(stamps, values, policy['minimum_pair_span_s'])
        measured[side] = support
        if support['status'] != 'MEASURED':
            reasons.append(side + '_insufficient_region_context');continue
        support['covers_requested_flank'] = bool(abs(int(stamps[0]) - lower) <= tolerance and abs(int(stamps[-1]) - upper) <= tolerance)
        support['continuous_source'] = bool(support['largest_source_gap_s'] <= policy['max_source_gap_s'] and not flags[have].any())
        if not support['covers_requested_flank'] or not support['continuous_source']:
            reasons.append(side + '_incomplete_or_discontinuous_region_context')
        if support['largest_step_fraction'] >= policy['largest_step_fraction_review_lower']:
            reasons.append(side + '_concentrated_region_position_update')
    if event['reference_status'] != 'RULE_SUPPORTED':reasons.append('unresolved_region_transition')
    return dict(quality_stratum='multi_frame_supported' if not reasons else 'limited_support',
                quality_reasons=sorted(set(reasons)), region_motion_support=measured,
                support_coordinate='target_relative_to_ego' if event['region_family'] == 'ego_proximity' else 'target_world')
