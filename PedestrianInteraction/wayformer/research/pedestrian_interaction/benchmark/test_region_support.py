import numpy as np
from region_support import region_event_support

POLICY = dict(flank_duration_s=1, time_tolerance_s=.005, maximum_precise_boundary_width_s=.5,
              minimum_pair_span_s=.2, max_source_gap_s=.11, largest_step_fraction_review_lower=.5)


def fixture():
    t = np.arange(-10, 11, dtype=np.int64) * 100000 + 2000000
    c = dict(timestamp_us=t, track_id=np.ones(len(t)), world_xy=np.column_stack([np.arange(len(t)) * .1, np.zeros(len(t))]),
             point_flags=np.zeros(len(t), dtype=int), edge_flags=np.zeros(len(t), dtype=int),
             ego_timestamp_us=t, ego_xy=np.zeros((len(t), 2)))
    e = dict(track_id=1, event_time_us=2000000, event_time_lower_us=1800000, event_time_upper_us=2200000,
             region_family='crosswalk', reference_status='RULE_SUPPORTED', review_flags=[])
    return c, e


def test_continuous_boundary_and_moving_ego():
    c, e = fixture();assert region_event_support(c, e, POLICY)['quality_stratum'] == 'multi_frame_supported'
    e['region_family'] = 'ego_proximity';c['ego_xy'][:, 0] = -np.arange(21) * .1;c['world_xy'][:] = 0
    r = region_event_support(c, e, POLICY)
    assert r['quality_stratum'] == 'multi_frame_supported' and r['support_coordinate'] == 'target_relative_to_ego'


def test_wide_boundary_and_source_jump_are_limited():
    c, e = fixture();e['event_time_upper_us'] += 200000
    assert 'wide_region_boundary' in region_event_support(c, e, POLICY)['quality_reasons']
    c, e = fixture();c['world_xy'][:10] = 0;c['world_xy'][10:] = 4
    assert 'past_concentrated_region_position_update' in region_event_support(c, e, POLICY)['quality_reasons']


def test_incomplete_and_flagged_context_are_limited():
    c, e = fixture();c['point_flags'][2] = 1
    assert 'past_incomplete_or_discontinuous_region_context' in region_event_support(c, e, POLICY)['quality_reasons']
    c, e = fixture();e['event_time_us'] = 1900000
    assert 'past_incomplete_or_discontinuous_region_context' in region_event_support(c, e, POLICY)['quality_reasons']


def test_missing_same_time_ego_is_unknown():
    c, e = fixture();e['region_family'] = 'ego_proximity';c['ego_timestamp_us'] += 20000
    r = region_event_support(c, e, POLICY)
    assert r['quality_stratum'] == 'limited_support'
