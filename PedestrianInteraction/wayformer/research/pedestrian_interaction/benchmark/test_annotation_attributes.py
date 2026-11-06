import pytest
from audit_annotation_attributes import clock_offset_s, value_at


def test_missing_point_count_is_not_a_zero_observation():
    assert value_at({}, 'num_lidar_pts', 0, 1, -1) == -1
    assert value_at({'num_lidar_pts': [-1]}, 'num_lidar_pts', 0, 1, -1) == -1
    assert value_at({'num_lidar_pts': [0]}, 'num_lidar_pts', 0, 1, -1) == 0
    assert value_at({'valid': []}, 'valid', 0, 1, -1) == -1


def test_raw_occlusion_code_is_preserved_without_semantic_inversion():
    assert value_at({'occluded': [1]}, 'occluded', 0, 1, -1) == 1
    assert value_at({'occluded': [0]}, 'occluded', 0, 1, -1) == 0


def test_epoch_clock_conversion_retains_five_millisecond_boundary():
    t = 1700000000000000
    base = t * 1000
    assert clock_offset_s(base + 50_000_000, t, 1e9) == pytest.approx(.05)
    assert clock_offset_s(base + 4_999_999, t, 1e9) < .005
    assert clock_offset_s(base + 5_000_001, t, 1e9) > .005
