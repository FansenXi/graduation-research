import copy
import unittest

import actuation_audit as aa
import diagnose
from test_protocol import row


class DiagnosisTests(unittest.TestCase):
    def test_threshold_crossing_uses_actual_actor_kinematics(self):
        a = [row(i) for i in range(5)]
        b = copy.deepcopy(a)
        b[2]["actors"]["ego"]["velocity_sl_m"][0] = 0.21
        event = aa.first_physical_divergence(a, b, "ego", 1, 5, 0.15, 0.2)
        self.assertEqual(event["frame"], 2)
        self.assertIsNone(aa.first_physical_divergence(a, b, "ego", 1, 2, 0.15, 0.2))

    def test_terminal_wait_requires_both_pending_and_explicit_wait_actions(self):
        rows = [row(i) for i in range(50)]
        for i, r in enumerate(rows):
            r["ego_evidence"] = {"reason": "occupied_crossing" if i >= 10 else "cruise", "target_speed_mps": 0}
            r["active_intents"] = {"ped_01": {"action": "WAIT"}}
        case = {"rows": rows, "config": {"scene": {"timeout_frames": 50}, "clock": {"physics_step_ns": 50_000_000}},
                "summary": {"participants": {"ego": {"complete": False}, "ped_01": {"complete": False}}}}
        protocol = {"waiting": {"speed_below_mps": 0.2, "minimum_duration_s": 2.0}}
        self.assertEqual(diagnose.terminal_joint_wait_start(case, protocol)["start_frame"], 10)
        case["summary"]["participants"]["ego"]["complete"] = True
        self.assertIsNone(diagnose.terminal_joint_wait_start(case, protocol))


if __name__ == "__main__":
    unittest.main(verbosity=2)
