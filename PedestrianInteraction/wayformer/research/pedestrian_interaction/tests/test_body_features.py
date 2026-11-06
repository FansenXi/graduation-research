import sys
from pathlib import Path
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from body_features import derive_features


def standing_person(frames=3):
    xy = np.zeros((frames, 17, 2))
    xy[:, 5] = [-1, -2]
    xy[:, 6] = [1, -2]
    xy[:, 11] = [-1, 0]
    xy[:, 12] = [1, 0]
    xy[:, 13] = [-1, 2]
    xy[:, 15] = [-1, 4]
    xy[:, 14] = [1, 2]
    xy[:, 16] = [1, 4]
    return xy


class BodyFeaturesTest(unittest.TestCase):
    def test_camera_translation_and_scale_preserve_relative_pose(self):
        xy = standing_person()
        valid = np.ones((3, 17), bool)
        times = np.array([0.0, 0.1, 0.3])
        reference = derive_features(xy, valid, times)
        transformed = derive_features(xy * 4 + [123, 71], valid, times)
        np.testing.assert_allclose(reference["joint_xy_body"], transformed["joint_xy_body"])
        np.testing.assert_allclose(reference["joint_angle_rad"], transformed["joint_angle_rad"])
        np.testing.assert_allclose(reference["joint_angle_rad"][:, 2:], np.pi)

    def test_missing_hip_masks_normalization_and_temporal_difference(self):
        xy = standing_person()
        valid = np.ones((3, 17), bool)
        valid[1, 11] = False
        xy[1, 11] = np.nan
        result = derive_features(xy, valid, [0, 0.1, 0.3])
        self.assertFalse(result["joint_xy_body_mask"][1].any())
        self.assertFalse(result["joint_velocity_mask"].any())
        self.assertTrue(np.isfinite(result["joint_xy_body"]).all())

    def test_actual_frame_times_determine_limb_speed(self):
        xy = standing_person()
        xy[:, 9, 0] = [0, 0.2, 0.6]
        result = derive_features(xy, np.ones((3, 17), bool), [0, 0.1, 0.3])
        np.testing.assert_allclose(result["joint_velocity_per_s"][1:, 9, 0], [1, 1])

    def test_duplicate_timestamps_are_rejected(self):
        with self.assertRaises(ValueError):
            derive_features(standing_person(), np.ones((3, 17), bool), [0, 0.1, 0.1])


if __name__ == "__main__":
    unittest.main()
