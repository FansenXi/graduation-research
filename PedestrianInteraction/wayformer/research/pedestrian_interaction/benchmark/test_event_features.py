import numpy as np
import pytest
import hashlib
from event_features import interval_valid, match_offset, source_role, summarize_values, track_features


def config():
    return {'lags_s': [0.5, 1.0], 'max_source_gap_s': .11,
            'time_tolerance_s': .005, 'numeric_epsilon_m': 1e-8}


def fixture():
    times = 1700000000000000 + np.arange(41, dtype=np.int64) * 100000
    state = np.zeros((41, 9))
    state[:, 0] = np.arange(41) * .1
    state[:, -1] = 1
    return times, state


def test_integer_time_and_observation_boundaries():
    t = np.array([1700000000000000, 1700000000100000, 1700000000200000], dtype=np.int64)
    idx, valid = match_offset(t, -100000, 5000)
    assert valid.tolist() == [False, True, True]
    assert idx[valid].tolist() == [0, 1]


def test_bad_edge_outside_interval_does_not_remove_valid_segment():
    bad = np.array([False, True, False, False])
    assert interval_valid(np.array([1]), np.array([3]), np.zeros(4, bool), bad).tolist() == [True]
    assert interval_valid(np.array([0]), np.array([3]), np.zeros(4, bool), bad).tolist() == [False]
    points = np.array([False, True, False, False])
    assert not interval_valid(np.array([1]), np.array([3]), points, np.zeros(4, bool))[0]


def test_translation_and_rotation_preserve_physical_features():
    t, state = fixture()
    flags = np.zeros(len(t), dtype=np.uint16)
    a, _, _ = track_features(t, state, flags, flags, config())
    transformed = state.copy()
    transformed[:, :2] = state[:, :2] @ np.array([[0., -1.], [1., 0.]]) + [30., 90.]
    b, _, _ = track_features(t, transformed, flags, flags, config())
    for name in a:
        np.testing.assert_allclose(a[name], b[name], atol=1e-5)
    np.testing.assert_allclose(a['past_speed_1s'], 1., atol=1e-8)


def test_reverse_is_not_stationary_when_endpoint_returns():
    t, state = fixture()
    state[:, 0] = np.minimum(np.arange(41), 40 - np.arange(41)) * .1
    z = np.zeros(len(t), dtype=np.uint16)
    metrics, _, _ = track_features(t, state, z, z, config())
    assert metrics['direction_change_1s'].max() == pytest.approx(180.)
    assert state[0, 0] == state[-1, 0] and np.diff(state[:, 0]).any()


def test_missing_interior_observation_invalidates_endpoint_pair():
    t, state = fixture()
    t, state = np.delete(t, 15), np.delete(state, 15, axis=0)
    z = np.zeros(len(t), dtype=np.uint16)
    metrics, _, counts = track_features(t, state, z, z, config())
    assert counts['past_eligible_1s'] < len(t) - 10
    np.testing.assert_allclose(metrics['past_speed_1s'], 1.)


def test_source_reservation_is_deterministic_and_preserves_old_validation():
    p = {'seed': 'frozen', 'test_fraction_from_original_train': .1}
    assert source_role('CAR/DAY', 'val', p) == 'development'
    assert source_role('CAR/DAY', 'train', p) == source_role('CAR/DAY', 'train', p)
    with pytest.raises(ValueError):
        source_role('CAR/DAY', 'test', p)


def test_an_earlier_invalid_point_does_not_poison_later_clean_path():
    t, state = fixture()
    state[0, :2] = np.nan
    flags = np.zeros(len(t), dtype=np.uint16)
    flags[0] = 1
    metrics, _, _ = track_features(t, state, flags, np.zeros_like(flags), config())
    assert np.isfinite(metrics['future_path_efficiency_1s']).all()
    np.testing.assert_allclose(metrics['future_path_efficiency_1s'], 1.)


def test_histogram_accounts_for_edges_and_outliers():
    a = summarize_values([-1., 0., .5, 1., 2.], [0., .5, 1.])
    assert a['count'] == int(a['histogram'].sum()) + a['underflow'] + a['overflow']
    assert a['histogram'].tolist() == [1, 2]


def test_empty_generation_receipt_omits_zero_counter_but_is_accounted(tmp_path):
    from calibrate_event_features import process_clip
    cache = tmp_path / 'empty.npz'
    np.savez_compressed(cache, track_id=np.empty(0, dtype=np.int64),
                        timestamp_us=np.empty(0, dtype=np.int64), state=np.empty((0, 9)),
                        receipt_sha256=np.asarray('receipt'))
    entry = {'clip': 'CAR/DAY/TIME', 'group': 'CAR/DAY', 'source_role': 'calibration',
             'status': 'MATCHED', 'counts': {}, 'cache_path': str(cache),
             'cache_sha256': hashlib.sha256(cache.read_bytes()).hexdigest(),
             'receipt_sha256': 'receipt'}
    result = process_clip(entry)
    assert result['status'] == 'COMPLETE'
    assert result['counts'].get('emitted', 0) == 0
