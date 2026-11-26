import sys
from pathlib import Path
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from profile_quality import previous_indices
from build_quality_manifests import REASONS, state_flags, window_flags
from audit_time_coverage import observed_mask


class QualityProfileTest(unittest.TestCase):
    def test_missing_observation_is_not_replaced_by_current_or_future_point(self):
        times = np.array([0, 100000, 300000, 400000], dtype=np.int64)
        previous, ok = previous_indices(times, 0.1, 0.005)
        np.testing.assert_array_equal(ok, [False, True, False, True])
        np.testing.assert_array_equal(previous[ok], [0, 2])

    def test_physical_lag_uses_timestamps_and_not_array_distance(self):
        times = np.array([0, 100000, 300000, 500000], dtype=np.int64)
        previous, ok = previous_indices(times, 0.5, 0.005)
        self.assertTrue(ok[-1])
        self.assertEqual(previous[-1], 0)

    def test_timestamp_jitter_and_tolerance_are_integer_safe(self):
        times = np.array([1764000000000000, 1764000000095000, 1764000000200000], dtype=np.int64)
        previous, ok = previous_indices(times, 0.1, 0.005)
        np.testing.assert_array_equal(ok, [False, True, True])
        np.testing.assert_array_equal(previous[ok], [0, 1])


class QualitySelectionTest(unittest.TestCase):
    # Test fixture limits are chosen to separate the synthetic cases, not to select real data.
    recipe = {"max_horizontal_extent_m": 3, "exclude_group_targets": True,
              "position_discontinuity": {"noise_allowance_m": 1, "speed_allowance_mps": 10},
              "velocity_disagreement": {"noise_allowance_m": 1, "velocity_allowance_mps": 5}}
    config = {"history_segments": 2, "future_steps": 10, "dt": 0.1, "time_tolerance_s": .005}

    def make_state(self, positions):
        state = np.zeros((len(positions), 9))
        state[:, :2] = positions
        state[:, 4:7] = [.6, .6, 1.7]
        return state

    def test_stop_and_turnback_remain_eligible(self):
        t = np.arange(15, dtype=np.int64) * 100000
        state = self.make_state(np.column_stack((np.r_[np.arange(5) * .1, [.4] * 5, np.arange(4, -1, -1) * .1], np.zeros(15))))
        points, edges = state_flags(t, state, self.recipe)
        result = window_flags(t, points, edges, [200000], self.config, [1.0])
        self.assertEqual(result["flags"][1.0][0], 0)

    def test_identity_jump_excludes_crossing_window_but_preserves_later_segment(self):
        t = np.arange(30, dtype=np.int64) * 100000
        xy = np.zeros((30, 2));xy[10:, 0] = 100
        points, edges = state_flags(t, self.make_state(xy), self.recipe)
        result = window_flags(t, points, edges, [500000, 1600000], self.config, [1.0])
        self.assertTrue(result["flags"][1.0][0] & REASONS["position_discontinuity"])
        self.assertEqual(result["flags"][1.0][1], 0)

    def test_future_quality_does_not_change_history_or_shorter_horizon_flags(self):
        t = np.arange(20, dtype=np.int64) * 100000
        state = self.make_state(np.zeros((20, 2)));state[10, 5] = 27
        points, edges = state_flags(t, state, self.recipe)
        result = window_flags(t, points, edges, [200000], self.config, [.5, 1.0])
        self.assertEqual(result["history_flags"][0], 0)
        self.assertEqual(result["flags"][.5][0], 0)
        self.assertTrue(result["flags"][1.0][0] & REASONS["box_geometry"])

    def test_missing_future_stays_missing_in_coverage(self):
        t = np.delete(np.arange(20, dtype=np.int64) * 100000, 5)
        state = self.make_state(np.zeros((len(t), 2)))
        points, edges = state_flags(t, state, self.recipe)
        result = window_flags(t, points, edges, [200000], self.config, [1.0])
        self.assertEqual(result["future_valid"][0], 9)
        self.assertEqual(result["future_prefix"][0], 2)
        self.assertEqual(result["flags"][1.0][0], 0)

    def test_far_reappearance_jump_is_checked_across_missing_observations(self):
        t = np.array([0, 100000, 200000, 800000, 900000, 1000000])
        xy = np.zeros((len(t), 2));xy[3:, 0] = 100
        points, edges = state_flags(t, self.make_state(xy), self.recipe)
        result = window_flags(t, points, edges, [200000], self.config, [1.0])
        self.assertTrue(result["flags"][1.0][0] & REASONS["position_discontinuity"])

    def test_history_lookup_rejects_observation_after_anchor(self):
        t = np.array([0, 100000, 205000, 300000])
        points = np.zeros(4, dtype=np.uint16);points[2] = REASONS["box_geometry"]
        result = window_flags(t, points, np.zeros(4, dtype=np.uint16), [200000], self.config, [.1])
        self.assertEqual(result["history_flags"][0], 0)
        self.assertEqual(result["history_valid"][0], 1)

    def test_large_epoch_tolerance_boundaries_match_existing_dataset_masks(self):
        t = 1764000000000000 + np.arange(20, dtype=np.int64) * 100000
        t[5:9] += 5000
        anchors_us = t[[2, 5, 8]]
        points = np.zeros(len(t), dtype=np.uint16)
        result = window_flags(t, points, points, anchors_us, self.config, [1.0])
        anchors = anchors_us.astype(float) / 1e6
        source_times = t.astype(float) / 1e6
        past = anchors[:, None] - np.arange(2, -1, -1)[None, :] * .1
        hm = observed_mask(source_times, past, .005, cutoff=anchors[:, None])
        future = anchors[:, None] + np.arange(1, 11)[None, :] * .1
        fm = observed_mask(source_times, future, .005)
        np.testing.assert_array_equal(result["history_valid"], (hm[:, :-1] & hm[:, 1:]).sum(axis=1))
        np.testing.assert_array_equal(result["future_valid"], fm.sum(axis=1))


if __name__ == "__main__":
    unittest.main()
