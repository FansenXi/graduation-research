import copy
from pathlib import Path
import sys
import unittest

RELEASE = Path(__file__).resolve().parents[1]/"release"
sys.path.insert(0, str(RELEASE))
import auxiliary_policy as a
import planning


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.scene = planning.Scene("vehicle_merge", 6.5, 1.4, 11.6, -3.5, 0.0, 0.0, 16.0,
                                    2.4, 0.95, 2.4, 1.08, 0.0)
        self.config = {"cruise_speed_mps": 6.0, "slow_speed_mps": 1.5,
                       "maximum_candidate_speed_mps": 6.0}

    def test_all_three_score_identical_candidates(self):
        outputs = [a.decide(method, self.scene, self.config, 4.25) for method in a.METHODS]
        signatures = [[(o['candidate'].name, o['candidate'].target_speed_mps, o['cost']['total'])
                       for o in out['options']] for out in outputs]
        self.assertEqual(signatures[0], signatures[1])
        self.assertEqual(signatures[1], signatures[2])
        self.assertEqual(outputs[1]['selected_candidate'], 'model_proposal')
        self.assertEqual(outputs[1]['target_speed_mps'], 4.25)
        self.assertEqual(outputs[2]['selected_candidate'], outputs[2]['shadow_selected'])
        self.assertIsNone(outputs[0]['target_speed_mps'])

    def test_proposal_is_capped_and_nan_does_not_prevent_native_control(self):
        self.assertEqual(a.decide('proposal_pi', self.scene, self.config, 12.0)['target_speed_mps'], 6.0)
        for invalid in (None, float('nan'), float('inf')):
            self.assertEqual(a.decide('native_after_prefix', self.scene, self.config, invalid)['status'], 'proposal_unavailable')
            for method in ('proposal_pi', 'response_pi'):
                with self.assertRaises(ValueError):
                    a.decide(method, self.scene, self.config, invalid)

    def test_prefix_and_post_handoff_control_paths(self):
        raw = {'steer': -.2, 'throttle': .4, 'brake': 0.0}
        shared = {'steer': .05, 'throttle': .7, 'brake': 0.0}
        for method in a.METHODS:
            self.assertEqual(a.control(method, True, raw, shared, None), (shared, 'shared_pi_prefix', None))
        self.assertEqual(a.control('native_after_prefix', False, raw, None, None), (raw, 'native_official', None))
        for method in ('proposal_pi', 'response_pi'):
            self.assertEqual(a.control(method, False, raw, shared, None), (shared, 'shared_pi', None))

    def test_native_exit_override_and_invalid_control(self):
        raw = {'steer': -.2, 'throttle': .4, 'brake': 0.0}
        values, mode, reason = a.control('native_after_prefix', False, raw, None, 'route_exit_boundary')
        self.assertEqual((values, mode, reason), ({'steer': 0.0, 'throttle': 0.0, 'brake': 1.0}, 'route_boundary_override', 'route_exit_boundary'))
        bad = copy.deepcopy(raw); bad['steer'] = 2.0
        with self.assertRaises(ValueError):
            a.control('native_after_prefix', False, bad, None, None)


if __name__ == '__main__':
    unittest.main(verbosity=2)
