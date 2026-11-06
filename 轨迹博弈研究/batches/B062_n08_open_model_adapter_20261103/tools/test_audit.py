import unittest
from types import SimpleNamespace

import audit_model as audit


class AuditTests(unittest.TestCase):
    def setUp(self):
        self.settings = SimpleNamespace(carla_fps=20, data_save_freq=5, wp_dilation=1)

    def test_speed_uses_first_and_third_points_in_float32(self):
        points = [[0.0, 0.0], [99.0, 99.0], [0.3, 0.4], [100.0, 100.0]]
        self.assertAlmostEqual(audit.recompute(points, self.settings), 1.0, places=6)

    def test_missing_or_nonfinite_waypoints_are_rejected(self):
        with self.assertRaises(AssertionError):
            audit.recompute([[0.0, 0.0], [1.0, 1.0]], self.settings)
        with self.assertRaises(AssertionError):
            audit.recompute([[0.0, 0.0], [1.0, 1.0], [float('nan'), 0.0]], self.settings)

    def test_control_difference_separates_actuator_channels(self):
        a = {'steer': 0.1, 'throttle': 0.6, 'brake': 0.0}
        b = {'steer': 0.1, 'throttle': 0.2, 'brake': 0.1}
        d = audit.control_difference(a, b)
        self.assertAlmostEqual(d['steer'], 0.0)
        self.assertAlmostEqual(d['throttle'], 0.4)
        self.assertAlmostEqual(d['brake'], 0.1)


if __name__ == '__main__':
    unittest.main(verbosity=2)
