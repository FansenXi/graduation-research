import copy
import json
from pathlib import Path
import tempfile
import unittest

import test_memory_permission as fixture
import test_v8_audit_regressions as helpers


class V9RegressionTests(unittest.TestCase):
    def group(self, root, sample, cfg):
        return fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]

    def assert_verified(self, group):
        self.assertTrue(all(row["permission_status"] == "verified_structured_prompt_and_memory_v9"
                            for row in group["episodes"]))
        self.assertTrue(group["paired_precheck"])
        self.assertTrue(group["safe_baseline_precheck"])

    def assert_unverified(self, group):
        self.assertTrue(all(row["permission_status"] != "verified_structured_prompt_and_memory_v9"
                            for row in group["episodes"]))
        self.assertFalse(group["paired_precheck"])
        self.assertFalse(group["safe_baseline_precheck"])

    def test_initialization_is_cross_checked_against_every_physical_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, cfg = fixture.make_memory_case(root, initialized=True)
            self.assert_verified(self.group(root, sample, cfg))
            for index, arm in enumerate(sample["arms"]):
                arm["frames"][5]["execution"]["ped"].update(active_intent="STOP", active_intent_id="intent-foreign",
                                                                active_intent_sequence=1)
                arm["evidence"]["physics_trace"] = fixture.fixture.put(root, arm["evidence"]["physics_trace"]["path"], arm["frames"])
                helpers.reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
                    physics_trace_sha256=arm["evidence"]["physics_trace"]["sha256"]))
            self.assert_unverified(self.group(root, sample, cfg))

    def test_initialization_requires_complete_scheduler_and_policy_identity(self):
        for field in ("coverage", "policy_identity"):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                sample, cfg = fixture.make_memory_case(root, initialized=True)
                self.assert_verified(self.group(root, sample, cfg))
                for index in range(2):
                    if field == "coverage":
                        helpers.edit_capture(root, sample, cfg, index, "scheduler_submissions", lambda value: value.update(coverage=[]))
                    else:
                        helpers.edit_capture(root, sample, cfg, index, "policy_decisions", lambda value: value.update(actor="other"))
                self.assert_unverified(self.group(root, sample, cfg))

    def test_memory_current_action_must_match_raw_scheduler_snapshot(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, cfg = fixture.make_memory_case(root)
            arm = sample["arms"][0]
            receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_bytes())
            capture = receipt["role_memory_captures"][0]
            identity = {"group_id": sample["group_id"], "arm_id": arm["arm_id"], "run_id": receipt["run_id"],
                        "actor": "ped", "decision_frame": 5}
            audit = fixture.fixture.audit_mod
            self.assertTrue(audit.verify_activation_frames([], identity, capture, arm, root, sample))
            def set_initial(value):
                value["fields"]["own_action_state"].update(origin="initialization", intent_id="intent-init", sequence=0,
                    action="WAIT", proposed_frame=None, effective_frame=0)
            helpers.edit_capture(root, sample, cfg, 0, "snapshot", set_initial)
            receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_bytes())
            self.assertFalse(audit.verify_activation_frames([], identity, receipt["role_memory_captures"][0], arm, root, sample))

    def test_terminal_policy_prefix_uses_terminal_fallback_not_cached_model(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, cfg = fixture.make_memory_case(root)
            audit = fixture.fixture.audit_mod
            for arm in sample["arms"]:
                receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_bytes())
                capture = receipt["role_memory_captures"][0]
                policy = json.loads((root / capture["policy_decisions"]["path"]).read_bytes())
                submissions = json.loads((root / capture["scheduler_submissions"]["path"]).read_bytes())
                call = copy.deepcopy(next(item for item in policy["records"] if item["frame"] == 1))
                submission = next(item for item in submissions["records"] if item["submit_frame"] == 1)
                self.assertTrue(audit.verify_captured_policy_call(call, submission, "ped", 1, arm, sample, root))
                for frame in arm["frames"][1:]:
                    frame["execution"]["ped"]["own_task_status"] = "terminated"
                # Only the prefix through the terminal call is inspected. Terminal status remains set thereafter.
                arm["decisions"] = [item for item in arm["decisions"] if item["decision_frame"] < 1]
                self.assertFalse(audit.verify_captured_policy_call(call, submission, "ped", 1, arm, sample, root))
                call.update(action_source="fallback_terminal", own_speed_mps=0.0, task_status="terminated")
                self.assertTrue(audit.verify_captured_policy_call(call, submission, "ped", 1, arm, sample, root))


if __name__ == "__main__":
    unittest.main()
