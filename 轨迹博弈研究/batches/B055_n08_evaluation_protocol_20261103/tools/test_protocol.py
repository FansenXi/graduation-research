"""Boundary cases for matching, intervention verification, outcome classification and response."""
import copy
import unittest

import evaluate as ev


def row(frame, ego_speed=0.0, ped_speed=0.0):
    actors = {name: {"position_sl_m": [0.0, 0.0], "velocity_sl_m": [v, 0.0],
                     "body_heading_rad": 0.0, "availability": "live"}
              for name, v in (("ego", ego_speed), ("ped_01", ped_speed))}
    commands = {name: {"command_id": f"{name}.{frame}", "issued_frame": frame,
                       "apply_frame": frame+1, "control_values": {"speed": 1.0}}
                for name in actors}
    return {"frame": frame, "actors": actors, "commands": commands,
            "feedback": {name: {"applied_command_id": f"{name}.{frame-1}",
                                "control_readback": {"speed": 1.0}, "tracking_error": {}} for name in actors}}


class ProtocolTests(unittest.TestCase):
    def test_prefix_includes_physical_divergence_frame_but_not_its_new_command(self):
        a = [row(i) for i in range(4)]
        b = copy.deepcopy(a)
        b[2]["commands"]["ego"]["control_values"]["speed"] = 0.0
        tol = {"position_m": 1e-4, "velocity_mps": 1e-4, "heading_rad": 1e-4, "control": 1e-5}
        self.assertEqual(ev.first_command_difference(a, b, "ego", 1e-5), 2)
        self.assertTrue(ev.match_prefix(a, b, 2, tol)["matches"])
        b[2]["actors"]["ped_01"]["velocity_sl_m"][0] = 0.1
        self.assertFalse(ev.match_prefix(a, b, 2, tol)["matches"])

    def test_readback_requires_the_command_id_and_matching_values(self):
        case = {"rows": [row(i) for i in range(3)]}
        self.assertTrue(ev.readback(case, 1, 1e-5)["confirmed"])
        case["rows"][2]["feedback"]["ego"]["applied_command_id"] = "wrong"
        self.assertFalse(ev.readback(case, 1, 1e-5)["confirmed"])

    def test_response_threshold_and_window(self):
        a, b = [row(i) for i in range(4)], [row(i) for i in range(4)]
        b[2]["actors"]["ped_01"]["position_sl_m"][0] = 0.16
        thresholds = {"position_difference_m": 0.15, "speed_difference_mps": 0.2}
        self.assertEqual(ev.response_pair(a, b, 1, 4, thresholds)["first_frame"], 2)
        self.assertFalse(ev.response_pair(a, b, 1, 2, thresholds)["observed"])

    def test_witness_uses_last_recorded_frame_when_baseline_ends_earlier(self):
        self.assertEqual(ev.available_witness_frame(600, [row(i) for i in range(298)]), 297)
        self.assertEqual(ev.available_witness_frame(200, [row(i) for i in range(298)]), 200)
        with self.assertRaises(ValueError):
            ev.available_witness_frame(10, [])

    def test_joint_wait_excludes_after_a_participant_finishes(self):
        rows = [row(i) for i in range(50)]
        intervals = ev.low_speed_intervals(rows, 0, 50, 0.2, 40, {"ego": 20, "ped_01": 100})
        self.assertEqual(intervals, [])
        intervals = ev.low_speed_intervals(rows, 0, 50, 0.2, 40, {"ego": 100, "ped_01": 100})
        self.assertEqual(intervals[0]["samples"], 50)

    def test_classification_keeps_faults_and_terminal_outcomes_separate(self):
        summary = {"fault": None, "task_outcome": "timeout",
                   "participants": {"ego": {"complete": False}, "ped_01": {"complete": False}}}
        self.assertEqual(ev.task_class(summary, True), "mutual_wait")
        self.assertEqual(ev.task_class(summary, False, True), "motion_blocked")
        summary["participants"]["ego"]["complete"] = True
        self.assertEqual(ev.task_class(summary, True, True), "single_actor_timeout")
        summary["fault"] = {"message": "fault"}
        self.assertEqual(ev.task_class(summary, True), "component_fault")
        summary["fault"] = None
        summary["task_outcome"] = "complete"
        self.assertEqual(ev.task_class(summary, True, True), "complete")


if __name__ == "__main__":
    unittest.main(verbosity=2)
