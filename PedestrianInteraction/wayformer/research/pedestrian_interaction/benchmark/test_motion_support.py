import numpy as np
import pytest
from motion_support import segment_support, angle_degrees, candidate_occurrence_key


def test_distinct_coarse_clusters_with_same_refined_time_are_retained():
    a = {'event_id': 'same_time', 'reference_status': 'RULE_SUPPORTED', 'coarse_first_us': 0, 'coarse_last_us': 100000}
    b = dict(a, coarse_first_us=500000, coarse_last_us=600000)
    c = dict(a, reference_status='UNRESOLVED')
    assert candidate_occurrence_key(a) != candidate_occurrence_key(b)
    assert candidate_occurrence_key(a) != candidate_occurrence_key(c)
    assert candidate_occurrence_key(a) == candidate_occurrence_key(dict(a))


def test_continuous_motion_and_coordinate_transform_preserve_support():
    t = 1760000000000000 + np.arange(11) * 100000
    xy = np.arange(11)[:, None] * np.array([[.12, .05]])
    a = segment_support(t, xy)
    theta = .731
    rotation = np.array([[np.cos(theta), -np.sin(theta)], [np.sin(theta), np.cos(theta)]])
    b = segment_support(t, xy @ rotation + [71., -41.])
    assert a['robust_speed_mps'] == pytest.approx(1.3)
    assert b['robust_speed_mps'] == pytest.approx(a['robust_speed_mps'])
    assert a['largest_step_fraction'] == pytest.approx(.1)
    assert b['largest_step_fraction'] == pytest.approx(a['largest_step_fraction'])
    assert b['progress_fraction_ge_0p5_mps'] == 1


def test_block_step_has_net_displacement_but_no_median_adjacent_progress():
    t = 1760000000000000 + np.arange(11) * 100000
    xy = np.zeros((11, 2));xy[6:, 0] = 1.
    out = segment_support(t, xy)
    assert out['endpoint_speed_mps'] == 1.
    assert out['largest_step_fraction'] == 1.
    assert out['adjacent_median_speed_mps'] == 0.
    assert out['progress_fraction_ge_0p5_mps'] == .1


def test_isolated_center_excursion_has_robust_zero_flank_velocity():
    t = 1760000000000000 + np.arange(11) * 100000
    xy = np.zeros((11, 2));xy[-1, 0] = 1.
    out = segment_support(t, xy)
    assert out['endpoint_speed_mps'] == 1.
    assert out['robust_speed_mps'] < 1e-6


def test_gap_and_invalid_values_are_explicit():
    t = np.arange(11) * 100000
    xy = np.zeros((11, 2))
    out = segment_support(t[[0, 1, 9, 10]], xy[[0, 1, 9, 10]])
    assert out['largest_source_gap_s'] == .8
    xy[3] = np.nan
    assert segment_support(t, xy)['status'] == 'INSUFFICIENT_OR_INVALID_OBSERVATIONS'
    assert angle_degrees([0., 0.], [1., 0.]) is None
