import sys
from pathlib import Path
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from audit_time_coverage import observed_distance, observed_mask, prefix_lengths


class TimeCoverageTest(unittest.TestCase):
    def test_equal_observation_counts_can_have_different_contiguous_horizons(self):
        mask = np.array([[1, 1, 1, 0, 0], [1, 0, 1, 1, 0]], dtype=bool)
        np.testing.assert_array_equal(mask.sum(axis=1), [3, 3])
        np.testing.assert_array_equal(prefix_lengths(mask), [3, 1])

    def test_history_cannot_use_a_later_observation(self):
        times = [0.901, 1.001]
        queries = np.array([[0.9, 1.0]])
        np.testing.assert_array_equal(observed_mask(times, queries, 0.005, cutoff=np.array([[1.0]])), [[True, False]])

    def test_short_clip_and_internal_gap_remain_distinct(self):
        queries = np.array([[0.1, 0.2, 0.3, 0.4]])
        short = observed_mask([0, 0.1, 0.2], queries, 0.005)
        gap = observed_mask([0, 0.1, 0.3], queries, 0.005)
        np.testing.assert_array_equal(prefix_lengths(short), [2])
        np.testing.assert_array_equal(prefix_lengths(gap), [1])
        self.assertEqual(int(gap.sum()), 2)

    def test_long_track_does_not_fill_missing_times(self):
        queries = np.array([[0.1, 0.2, 0.3]])
        np.testing.assert_array_equal(observed_mask([0, 0.1, 0.3, 8.0], queries, 0.005), [[True, False, True]])

    def test_timing_distance_distinguishes_absent_frame_from_absent_target(self):
        query = np.array([[0.1, 0.2]])
        frame_distance = observed_distance([0, 0.12, 0.2], query)
        target_distance = observed_distance([0, 0.12], query)
        np.testing.assert_allclose(frame_distance, [[0.02, 0.0]])
        np.testing.assert_allclose(target_distance, [[0.02, 0.08]])
        np.testing.assert_array_equal(frame_distance <= 0.005, [[False, True]])


if __name__ == "__main__":
    unittest.main()
