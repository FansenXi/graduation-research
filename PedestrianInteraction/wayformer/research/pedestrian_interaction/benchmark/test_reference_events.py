import numpy as np
import pytest
from reference_events import canonicalize_supported, event_presence_label, support_reasons, event_query_supported, event_labels_for_anchors


def policy():
    return {'version': 'test', 'maximum_group_diameter_s': {'start': .3, 'stop': .3, 'turn': 0., 'reverse': 0.},
            'largest_step_fraction_review_lower': .5, 'maximum_precise_boundary_width_s': .5}


def rules():
    return {'moving_speed_lower_mps': .5, 'low_motion_speed_upper_mps': .2,
            'turn_angle_lower_deg': 45., 'reverse_angle_lower_deg': 150.}


def row(time, kind='start'):
    segment = {'status': 'MEASURED', 'covers_requested_flank': True, 'continuous_source': True,
               'largest_step_fraction': .12, 'robust_speed_mps': 1., 'endpoint_speed_mps': 1., 'adjacent_median_speed_mps': 1.}
    return {'event_id': 'source_' + str(time), 'clip': 'car/date/clip', 'track_id': 7, 'event_type': kind,
            'reference_status': 'RULE_SUPPORTED', 'source_group': 'car/date', 'source_role': 'calibration',
            'event_time_us': time, 'event_time_lower_us': time - 50000, 'event_time_upper_us': time + 50000,
            'coarse_first_us': time - 200000, 'coarse_last_us': time + 100000, 'review_flags': [],
            'motion_support': {'past': dict(segment), 'future': dict(segment), 'robust_direction_angle_deg': 90.}}


def test_bounded_groups_do_not_chain_and_ids_ignore_input_order():
    rows = [row(0), row(200000), row(400000)]
    result = canonicalize_supported(rows, policy(), rules())
    reverse = canonicalize_supported(rows[::-1], policy(), rules())
    assert [r['member_count'] for r in result] == [2, 1]
    assert [r['event_id'] for r in result] == [r['event_id'] for r in reverse]
    assert result[0]['event_time_lower_us'] == -50000
    assert result[0]['event_time_upper_us'] == 250000


def test_different_targets_classes_and_source_roles_remain_separate():
    rows = [row(0), dict(row(0), track_id=8), row(0, 'stop')]
    assert len(canonicalize_supported(rows, policy(), rules())) == 3
    with pytest.raises(ValueError, match='source roles'):
        canonicalize_supported([row(0), dict(row(200000), source_role='reserved_test')], policy(), rules())


def test_same_time_distinct_coarse_candidates_keep_all_members():
    a = row(1000000);b = dict(a, coarse_first_us=900000)
    result = canonicalize_supported([a, b], policy(), rules())
    assert len(result) == 1 and result[0]['member_count'] == 2
    assert len(set(result[0]['member_candidate_occurrence_ids'])) == 2
    with pytest.raises(ValueError, match='Duplicate'):
        canonicalize_supported([a, dict(a)], policy(), rules())


def test_quality_requires_every_member_and_direction_class_consistency():
    a = row(0);b = row(200000)
    b['motion_support']['future']['largest_step_fraction'] = .7
    result = canonicalize_supported([a, b], policy(), rules())
    assert result[0]['quality_stratum'] == 'limited_support'
    c = row(0, 'turn');c['motion_support']['robust_direction_angle_deg'] = 160.
    assert 'robust_direction_in_reverse_band' in support_reasons(c, rules(), policy())


def test_positive_existence_unknown_overlap_and_horizon_censoring():
    event = row(1000000)
    unknown = dict(row(2000000), reference_status='UNRESOLVED', uncertain_event_types=['start'])
    assert event_presence_label(0, 3., 'start', [event], [unknown], True) == 1
    assert event_presence_label(0, 1., 'start', [event], [], True) == -1
    assert event_presence_label(0, 3., 'stop', [event], [unknown], True) == 0
    assert event_presence_label(0, 3., 'start', [], [unknown], True) == -1
    assert event_presence_label(0, 3., 'start', [], [], False) == -1
    assert event_presence_label(0, 3., 'start', [], [], True) == 0


def test_uncertain_direction_censors_both_turn_and_reverse():
    uncertain = dict(row(1000000, 'turn'), uncertain_event_types=['turn', 'reverse'])
    for kind in ('turn', 'reverse'):
        assert event_presence_label(0, 3., kind, [], [uncertain], True) == -1


def test_native_horizon_keeps_confirmation_context_and_exact_last_frame():
    assert event_query_supported(65, 3., 2., .1)
    assert not event_query_supported(65, 6., 2., .1)
    assert not event_query_supported(79, 6., 2., .1)
    assert event_query_supported(80, 6., 2., .1)


def test_dense_vector_labels_preserve_censoring_and_positive_existence():
    anchors = np.arange(-1000000, 3000001, 100000, dtype=np.int64)
    events = [row(1000000), row(2000000, 'stop')]
    uncertain = [dict(row(2500000, 'turn'), uncertain_event_types=['turn', 'reverse'])]
    observed = np.arange(len(anchors)) % 3 != 0
    for kind in ('start', 'stop', 'turn', 'reverse'):
        got = event_labels_for_anchors(anchors, 1., kind, events, uncertain, observed)
        expected = [event_presence_label(t, 1., kind, events, uncertain, ok) for t, ok in zip(anchors, observed)]
        np.testing.assert_array_equal(got, expected)
