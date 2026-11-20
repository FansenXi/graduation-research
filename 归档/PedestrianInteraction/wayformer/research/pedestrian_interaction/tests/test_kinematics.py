import sys
from pathlib import Path
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from audit_kinematics import pair_metrics


class KinematicAuditTest(unittest.TestCase):
    def evaluate(self, dt, displacement, velocity, ego):
        dt = np.asarray(dt, dtype=float)
        arrays = [np.asarray(a, dtype=float) for a in [displacement, velocity, ego]]
        heading = np.tile([1.0, 0.0], (len(dt), 1))
        return pair_metrics(dt, arrays[0], arrays[1], arrays[1], arrays[2], heading, arrays[1], arrays[1], 0.1)

    def test_actual_time_does_not_turn_sampling_jitter_into_acceleration(self):
        result = self.evaluate([0.1, 0.12], [[0.2, 0], [0.24, 0]], [[2, 0], [2, 0]], [[0, 0], [0, 0]])
        np.testing.assert_allclose(result["position_speed_actual_mps"], [2, 2])
        np.testing.assert_allclose(result["position_speed_nominal_mps"], [2, 2.4])
        np.testing.assert_allclose(result["absolute_velocity_error_mps"], [0, 0], atol=1e-12)

    def test_absolute_velocity_of_stationary_pedestrian_needs_no_ego_addition(self):
        result = self.evaluate([0.1], [[0, 0]], [[0, 0]], [[1, 0]])
        np.testing.assert_allclose(result["absolute_velocity_error_mps"], [0])
        np.testing.assert_allclose(result["relative_velocity_hypothesis_error_mps"], [10])

    def test_relative_velocity_hypothesis_is_explicitly_distinguishable(self):
        result = self.evaluate([0.1], [[0, 0]], [[-10, 0]], [[1, 0]])
        np.testing.assert_allclose(result["absolute_velocity_error_mps"], [10])
        np.testing.assert_allclose(result["relative_velocity_hypothesis_error_mps"], [0])

    def test_world_rotation_preserves_vector_error_and_heading_angle(self):
        args = [np.array([0.1]), np.array([[0.2, 0.1]]), np.array([[1.5, 0.5]]), np.array([[1.5, 0.5]]), np.array([[0.1, 0]]), np.array([[1, 0]]), np.array([[1.5, 0.5]]), np.array([[1.5, 0.5]])]
        original = pair_metrics(*args, nominal_dt=0.1)
        rotation = np.array([[0, -1], [1, 0]])
        rotated = [args[0]] + [a @ rotation.T for a in args[1:]]
        result = pair_metrics(*rotated, nominal_dt=0.1)
        np.testing.assert_allclose(original["absolute_velocity_error_mps"], result["absolute_velocity_error_mps"])
        np.testing.assert_allclose(original["box_heading_error_deg"], result["box_heading_error_deg"])

    def test_already_world_vector_hypothesis_is_measurable(self):
        result = pair_metrics(np.array([0.1]), np.array([[0, 0.2]]),
                              np.array([[2, 0]]), np.array([[2, 0]]),
                              np.array([[0, 0]]), np.array([[0, 1]]),
                              np.array([[0, 2]]), np.array([[0, 2]]), 0.1)
        np.testing.assert_allclose(result["raw_world_velocity_hypothesis_error_mps"], [0])
        np.testing.assert_allclose(result["absolute_velocity_error_mps"], [np.sqrt(8)])


if __name__ == "__main__":
    unittest.main()
