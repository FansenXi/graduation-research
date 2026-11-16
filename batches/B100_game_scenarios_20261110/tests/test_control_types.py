import copy
import json
import math
from pathlib import Path
import tempfile
import unittest

import test_memory_permission as fixture


class TypedControlTests(unittest.TestCase):
    def test_real_walker_control_is_supported_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = fixture.make_memory_case(root, walker=True)
            result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
            self.assertTrue(all(row["valid"] for row in result["episodes"]))
            self.assertTrue(all(row["permission_status"] == "verified_structured_prompt_and_memory_v9" for row in result["episodes"]))
            self.assertTrue(result["paired_precheck"])
            self.assertTrue(result["safe_baseline_precheck"])

    def test_typed_control_rejects_mismatches_and_invalid_values(self):
        audit = fixture.fixture.audit_mod
        walker = {"speed_mps": 0.0, "heading_rad": 0.0, "direction_sl": [1.0, 0.0], "jump": False}
        self.assertTrue(audit.typed_controls_match(walker, copy.deepcopy(walker)))
        variants = []
        for key, value in (("direction_sl", [1.0]), ("direction_sl", [1, 0.0]), ("direction_sl", [float("nan"), 0.0]),
                           ("direction_sl", [float("inf"), 0.0]), ("jump", 0), ("speed_mps", 0), ("speed_mps", float("nan"))):
            changed = copy.deepcopy(walker)
            changed[key] = value
            variants.append(changed)
        variants.append({"speed_mps": 0.0, "direction_sl": [1.0, 0.0], "jump": False})
        for index, actual in enumerate(variants):
            with self.subTest(index=index):
                self.assertFalse(audit.typed_controls_match(walker, actual))
        self.assertFalse(audit.typed_controls_match({"flag": False}, {"flag": 0}))
        self.assertFalse(audit.typed_controls_match({"count": 1}, {"count": 1.0}))
        self.assertFalse(audit.typed_controls_match({"vector": [1.0, 2.0]}, {"vector": [1.0]}))

    def test_automatic_gear_rule_preserves_types_and_manual_gear(self):
        audit = fixture.fixture.audit_mod
        automatic = {"throttle": 0.3, "manual_gear_shift": False, "gear": 0}
        actual = {"throttle": 0.3, "manual_gear_shift": False, "gear": 2}
        self.assertTrue(audit.typed_controls_match(automatic, actual, automatic_gear=True))
        self.assertEqual(automatic["gear"], 0)
        self.assertEqual(actual["gear"], 2)
        self.assertFalse(audit.typed_controls_match(automatic, {**actual, "gear": 2.0}, automatic_gear=True))
        manual = {**automatic, "manual_gear_shift": True, "gear": 1}
        self.assertFalse(audit.typed_controls_match(manual, {**actual, "manual_gear_shift": True}, automatic_gear=True))
        self.assertTrue(audit.typed_controls_match(manual, {**manual}, automatic_gear=True))
        for value in (-1, 0):
            self.assertFalse(audit.typed_controls_match(automatic, {**actual, "gear": value}, automatic_gear=True))
        self.assertFalse(audit.typed_controls_match({**automatic, "gear": -1}, actual, automatic_gear=True))
        self.assertFalse(audit.typed_controls_match({**manual, "gear": 0}, {**manual, "gear": 0}, automatic_gear=True))

    def test_overflow_and_out_of_range_controls_fail_through_full_audit(self):
        audit = fixture.fixture.audit_mod
        oversized = 10 ** 400
        for value in ({"throttle": oversized}, {"throttle": 1.1}, {"brake": -0.1}, {"steer": 1.1},
                      {"speed_mps": -0.1}, {"direction_sl": [oversized, 0.0]}):
            with self.subTest(value=str(value)[:50]):
                self.assertFalse(audit.valid_control_map(value))
                self.assertFalse(audit.typed_controls_match(value, value))
                sample = fixture.fixture.synthetic_sample()
                sample["arms"][0]["frames"][0]["controls"]["ego"] = value
                result = audit.audit({"samples": [sample]}, fixture.fixture.CFG, Path("."))["groups"][0]
                self.assertFalse(result["episodes"][0]["valid"])
                self.assertIn("frame_0:invalid_controls", result["episodes"][0]["integrity_errors"])

    def test_full_audit_rejects_nonforward_automatic_gear(self):
        sample = fixture.fixture.synthetic_sample()
        for frame in sample["arms"][0]["frames"]:
            frame["controls"]["ego"].update(manual_gear_shift=False, gear=0)
            frame["execution"]["ego"]["control_readback"].update(manual_gear_shift=False, gear=1)
        sample["arms"][0]["frames"][3]["execution"]["ego"]["control_readback"]["gear"] = -1
        result = fixture.fixture.audit_mod.audit({"samples": [sample]}, fixture.fixture.CFG, Path("."))["groups"][0]
        self.assertFalse(result["episodes"][0]["valid"])
        self.assertIn("frame_3:invalid_forward_gear_readback", result["episodes"][0]["integrity_errors"])

    def test_walker_native_projection_and_periodic_heading(self):
        audit = fixture.fixture.audit_mod
        command = {"speed_mps": 0.8, "heading_rad": 2 * math.pi, "direction_sl": [1.0, 0.0], "jump": False}
        measured = copy.deepcopy(command)
        native = {"control_values": {"world_direction_xyz": [0.0, 1.0, 0.0], "road_direction_sl": [1.0, 0.0],
                                      "speed_mps": 0.8, "jump": False},
                  "conversion": {"road_axes_xy": [[0.0, 1.0], [-1.0, 0.0]], "heading_reference_rad": 2 * math.pi}}
        axes = [[0.0, 1.0], [-1.0, 0.0]]
        self.assertTrue(audit.issued_readback_matches(command, measured, native, axes))
        changes = (
            lambda raw: raw["control_values"].update(world_direction_xyz=[0.0, 0.0, 0.0], road_direction_sl=[0.0, 0.0]),
            lambda raw: raw["control_values"].update(world_direction_xyz=[0.0, 1.0, 1.0]),
            lambda raw: raw["control_values"].update(road_direction_sl=[0.0, 1.0]),
            lambda raw: raw["control_values"].update(speed_mps=0.7),
            lambda raw: raw["control_values"].update(jump=True),
            lambda raw: raw["control_values"].update(jump=0),
            lambda raw: raw["conversion"].update(road_axes_xy=[[1.0, 0.0], [0.0, 1.0]]),
            lambda raw: raw["conversion"].update(road_axes_xy=[[0.0, 2.0], [-1.0, 0.0]]),
            lambda raw: raw["conversion"].update(heading_reference_rad=0.0),
            lambda raw: raw.pop("conversion"),
        )
        for index, change in enumerate(changes):
            with self.subTest(index=index):
                changed = copy.deepcopy(native)
                change(changed)
                self.assertFalse(audit.issued_readback_matches(command, measured, changed, axes))
        self.assertFalse(audit.issued_readback_matches(command, {**measured, "heading_rad": 0.0}, native, axes))
        self.assertFalse(audit.issued_readback_matches(command, measured, None, axes))
        self.assertFalse(audit.issued_readback_matches(command, measured, native, [[1.0, 0.0], [0.0, 1.0]]))

    def test_walker_native_record_is_bound_to_independent_physical_readback(self):
        for change in (lambda raw: raw["control_values"].update(speed_mps=0.1),
                       lambda raw: raw["conversion"].update(heading_reference_rad=0.2)):
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = fixture.make_memory_case(root, walker=True)
                fixture.rewrite_capture(root, sample, cfg, "execution",
                    lambda trace: change(trace["events"][0]["feedback"]["walker_native"]))
                result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])

    def test_all_walker_frames_require_anchored_road_axes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = fixture.make_memory_case(root, walker=True)
            cfg["trusted_road_receipts"] = []
            result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
            self.assertTrue(all(row["permission_status"] == "unverified_action_memory_evidence" for row in result["episodes"]))
            self.assertFalse(result["paired_precheck"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = fixture.make_memory_case(root, walker=True)
            def forge_axis(rows):
                native = rows[8]["execution"]["ped"]["walker_native"]
                native["control_values"]["world_direction_xyz"] = [0.0, 1.0, 0.0]
                native["conversion"]["road_axes_xy"] = [[0.0, 1.0], [-1.0, 0.0]]
            fixture.rewrite_physics(root, sample, cfg, forge_axis)
            result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_control_readback")
            self.assertFalse(result["paired_precheck"])

    def test_trusted_rotated_road_reference_accepts_matching_walker_frames(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = fixture.make_memory_case(root, walker=True)
            rotated = [[0.0, 1.0], [-1.0, 0.0]]
            def update_native(native):
                native["control_values"]["world_direction_xyz"] = [0.0, 1.0, 0.0]
                native["conversion"]["road_axes_xy"] = copy.deepcopy(rotated)
            fixture.rewrite_physics(root, sample, cfg,
                lambda rows: [update_native(row["execution"]["ped"]["walker_native"]) for row in rows])
            fixture.rewrite_capture(root, sample, cfg, "execution",
                lambda trace: [update_native(event["feedback"]["walker_native"]) for event in trace["events"]])
            arm = sample["arms"][0]
            receipt_ref = arm["evidence"]["runtime_receipt"]
            receipt = json.loads((root / receipt_ref["path"]).read_text(encoding="utf-8"))
            reference = json.loads((root / receipt["road_reference"]["path"]).read_text(encoding="utf-8"))
            reference.update(yaw_rad=math.pi / 2, axes=rotated)
            receipt["road_reference"] = fixture.fixture.put(root, receipt["road_reference"]["path"], reference)
            updated = fixture.fixture.put(root, receipt_ref["path"], receipt)
            arm["evidence"]["runtime_receipt"] = updated
            cfg["trusted_memory_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]
            cfg["trusted_road_receipts"][0].update(runtime_receipt_sha256=updated["sha256"],
                road_reference_sha256=receipt["road_reference"]["sha256"])
            result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
            self.assertEqual(result["episodes"][0]["permission_status"], "verified_structured_prompt_and_memory_v9")

    def test_control_divergence_rejects_incomparable_vector_shapes(self):
        audit = fixture.fixture.audit_mod
        def arm(control):
            return {"frames": [{"execution": {"ego": {"control_readback": control}}}]}
        left = arm({"throttle": 0.1, "vector": [1.0, 0.0]})
        right = arm({"throttle": 0.1, "vector": [1.0]})
        frame, reason = audit.first_applied_divergence(left, right, 0, fixture.fixture.CFG)
        self.assertIsNone(frame)
        self.assertEqual(reason, "incomparable_control_readback_fields")
        invalid = arm({"throttle": float("nan"), "vector": [1.0, 0.0]})
        frame, reason = audit.first_applied_divergence(left, invalid, 0, fixture.fixture.CFG)
        self.assertIsNone(frame)
        self.assertEqual(reason, "invalid_control_readback")


if __name__ == "__main__":
    unittest.main()
