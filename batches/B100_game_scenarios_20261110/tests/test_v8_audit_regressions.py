import copy
from dataclasses import asdict
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import sys
import unittest

import test_memory_permission as fixture


def edit_capture(root, sample, cfg, index, kind, change):
    arm = sample["arms"][index]
    ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    capture = receipt["role_memory_captures"][0]
    child = capture[kind]
    data = json.loads((root / child["path"]).read_text(encoding="utf-8"))
    change(data)
    capture[kind] = fixture.fixture.put(root, child["path"], data)
    updated = fixture.fixture.put(root, ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][index]["runtime_receipt_sha256"] = updated["sha256"]


def reanchor(root, sample, cfg, index, change):
    arm = sample["arms"][index]
    ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    change(receipt)
    updated = fixture.fixture.put(root, ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][index]["runtime_receipt_sha256"] = updated["sha256"]


def shift_submission(root, sample, cfg, index, eligible):
    """Move STOP submission to frame 1, with recorded activation at frame 3."""
    arm = sample["arms"][index]
    request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
    memory = {key: copy.deepcopy(request["fields"][key]) for key in fixture.fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
    memory["own_action_state"]["proposed_frame"] = 1
    fixture.rebind_request(arm, root, memory)
    query = next(row for row in arm["decisions"] if row["decision_frame"] == 2)
    query_request = json.loads((root / query["request_path"]).read_text(encoding="utf-8"))
    query["images"][0].update(capture_frame=-1, available_frame=0)
    query_request["decision_frame"] = 1
    query_request["fields"]["images"][0].update(capture_frame=-1, available_frame=0)
    query_request["prompt"] = fixture.fixture.audit_mod.render_visual_prompt("ped", 1, query_request["fields"])
    qref = fixture.fixture.put(root, f"arm{index}/shifted_query_v8.json", query_request)
    old_hash = query["request_sha256"]
    query.update(decision_frame=1, proposed_frame=1, effective_frame=2, request_path=qref["path"], request_sha256=qref["sha256"])
    arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
    manifest_ref = arm["evidence"]["input_manifest"]
    manifest = json.loads((root / manifest_ref["path"]).read_text(encoding="utf-8"))
    model_input = next(row for row in manifest["role_inputs"] if row["request_sha256"] == old_hash)
    model_input.update(decision_frame=1, request_sha256=qref["sha256"],
                       prompt_sha256=sha256(query_request["prompt"].encode("utf-8")).hexdigest())
    arm["evidence"]["input_manifest"] = fixture.fixture.put(root, manifest_ref["path"], manifest)
    def change_snapshot(data):
        data["fields"] = copy.deepcopy(memory)
        data["scheduler"]["active"]["proposed_frame"] = 1
    edit_capture(root, sample, cfg, index, "snapshot", change_snapshot)
    edit_capture(root, sample, cfg, index, "execution",
                 lambda data: data["events"][1]["event"].update(proposed_frame=1))
    def change_policy(data):
        data["records"] = [row for row in data["records"] if row["frame"] != 1]
        call = next(row for row in data["records"] if row["intent_id"] == "intent-now")
        call.update(frame=1, proposed_frame=1, model_queried=True, model_query_frame=1,
                    request_sha256=qref["sha256"], action_source="model_query")
        call["decision_record"]["frame"] = 1
    edit_capture(root, sample, cfg, index, "policy_decisions", change_policy)
    def change_submissions(data):
        data["records"] = [row for row in data["records"] if row.get("status") != "no_op"]
        record = next(row for row in data["records"] if row["intent_id"] == "intent-now")
        record.update(submit_frame=1, eligible_frame=eligible)
        for snap in (record["before"], record["after"]):
            snap["frame"] = 1
            snap["active_intent"]["age_frames"] = 0
        item = record["after"]["pending_intents"][0]
        item["intent"]["proposed_frame"] = 1
        item.update(eligible_frame=eligible, delay_frames=eligible - 1)
        data["coverage"][1]["submit_called"] = True
        data["coverage"][2]["submit_called"] = False
    edit_capture(root, sample, cfg, index, "scheduler_submissions", change_submissions)
    def change_frames(data):
        data["frames"][2]["pending_intents"] = [{"intent": {"actor_id": "ped", "intent_id": "intent-now",
            "sequence": 2, "action": "STOP", "proposed_frame": 1}, "eligible_frame": eligible, "delay_frames": eligible - 1}]
        for frame in data["frames"][3:]:
            frame["active_intent"]["intent"]["proposed_frame"] = 1
    edit_capture(root, sample, cfg, index, "scheduler_frames", change_frames)
    reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
        model_decisions_sha256=arm["evidence"]["decisions"]["sha256"],
        input_manifest_sha256=arm["evidence"]["input_manifest"]["sha256"]))


def extend_pending_to_frame_53(root, sample, cfg, index, eligible):
    shift_submission(root, sample, cfg, index, eligible)
    arm = sample["arms"][index]
    frames = arm["frames"]
    issued = copy.deepcopy(frames[3]["execution"]["ped"])
    feedback = copy.deepcopy(frames[4]["execution"]["ped"])
    for frame in range(2, 53):
        frames[frame]["execution"]["ped"].update(active_intent="WAIT", active_intent_id="intent-past", active_intent_sequence=1)
    for key in ("issued_actor", "issued_event_id", "issued_intent_id", "issued_command_id", "issued_frame", "apply_frame"):
        frames[3]["execution"]["ped"].pop(key, None)
    for key in ("feedback_actor", "readback_frame", "adapter_pending_command_id", "adapter_associated_command_id",
                "association_source", "control_readback_source", "native_command_id", "native_command_id_status", "readback_native_frame"):
        frames[4]["execution"]["ped"].pop(key, None)
    for frame in range(53, 56):
        frames[frame]["execution"]["ped"].update(active_intent="STOP", active_intent_id="intent-now", active_intent_sequence=2)
    frames[53]["execution"]["ped"].update(issued)
    frames[53]["execution"]["ped"].update(issued_frame=53, apply_frame=54, active_intent_sequence=2)
    frames[54]["execution"]["ped"].update(feedback)
    frames[54]["execution"]["ped"].update(readback_frame=54, readback_native_frame=1054, active_intent_sequence=2)
    arm["evidence"]["physics_trace"] = fixture.fixture.put(root, arm["evidence"]["physics_trace"]["path"], frames)
    decision = arm["decisions"][0]
    request = json.loads((root / decision["request_path"]).read_text(encoding="utf-8"))
    request["fields"]["own_action_state"].update(effective_frame=53, readback_frame=54)
    request["fields"]["executed_action_history"][0]["end_frame"] = 53
    decision["images"][0].update(capture_frame=53, available_frame=54)
    request["fields"]["images"][0].update(capture_frame=53, available_frame=54)
    request["decision_frame"] = 55
    request["prompt"] = fixture.fixture.audit_mod.render_visual_prompt("ped", 55, request["fields"])
    qref = fixture.fixture.put(root, decision["request_path"], request)
    decision.update(decision_frame=55, proposed_frame=55, effective_frame=56, request_sha256=qref["sha256"])
    arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
    manifest_ref = arm["evidence"]["input_manifest"]
    manifest = json.loads((root / manifest_ref["path"]).read_text(encoding="utf-8"))
    manifest["role_inputs"][0].update(decision_frame=55, request_sha256=qref["sha256"],
        prompt_sha256=sha256(request["prompt"].encode("utf-8")).hexdigest())
    arm["evidence"]["input_manifest"] = fixture.fixture.put(root, manifest_ref["path"], manifest)
    memory = {key: request["fields"][key] for key in fixture.fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
    def snapshot_change(data):
        data["decision_frame"] = 55
        data["fields"] = copy.deepcopy(memory)
        data["scheduler"]["active"].update(effective_frame=53)
    edit_capture(root, sample, cfg, index, "snapshot", snapshot_change)
    def execution_change(data):
        data["decision_frame"] = 55
        data["events"][0]["event"]["end_frame"] = 53
        data["events"][1]["event"].update(effective_frame=53, readback_frame=54)
        data["events"][1]["command"].update(issued_frame=53, apply_frame=54)
        data["events"][1]["feedback"].update(frame=54, readback_native_frame=1054)
    edit_capture(root, sample, cfg, index, "execution", execution_change)
    edit_capture(root, sample, cfg, index, "policy_decisions", lambda data: data.update(decision_frame=55))
    def submissions_change(data):
        data["decision_frame"] = 55
        data["coverage"] = [{"frame": frame, "submit_called": frame in (0, 1)} for frame in range(55)]
    edit_capture(root, sample, cfg, index, "scheduler_submissions", submissions_change)
    def frames_change(data):
        data["decision_frame"] = 55
        initial = copy.deepcopy(data["frames"][0])
        previous = copy.deepcopy(data["frames"][1]["active_intent"])
        current = copy.deepcopy(data["frames"][3]["active_intent"])
        current["activated_frame"] = 53
        pending = {"intent": copy.deepcopy(current["intent"]), "eligible_frame": eligible, "delay_frames": eligible - 1}
        snapshots = [initial]
        for frame in range(1, 56):
            active = copy.deepcopy(previous if frame < 53 else current)
            active["age_frames"] = frame - active["activated_frame"]
            snapshots.append({"actor_id": "ped", "frame": frame, "capture_phase": "scheduler_post_advance_pre_decide",
                              "active_intent": active, "pending_intents": [copy.deepcopy(pending)] if 2 <= frame < 53 else []})
        data["frames"] = snapshots
    edit_capture(root, sample, cfg, index, "scheduler_frames", frames_change)
    def rebind_receipt(receipt):
        capture = receipt["role_memory_captures"][0]
        capture.update(decision_frame=55, physics_trace_sha256=arm["evidence"]["physics_trace"]["sha256"],
                       model_decisions_sha256=arm["evidence"]["decisions"]["sha256"],
                       input_manifest_sha256=arm["evidence"]["input_manifest"]["sha256"])
    reanchor(root, sample, cfg, index, rebind_receipt)
    cfg["trusted_memory_receipts"][index]["decision_frame"] = 55


class V8RegressionTests(unittest.TestCase):
    def assert_rejected(self, sample, cfg, root):
        result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
        self.assertTrue(all(row["permission_status"] != "verified_structured_prompt_and_memory_v9" or not row["valid"]
                            for row in result["episodes"]))
        self.assertFalse(result["paired_precheck"])
        self.assertFalse(result["safe_baseline_precheck"])

    def test_due_intent_replay_has_valid_and_invalid_two_arm_controls(self):
        for eligible, accepted in ((3, True), (2, False)):
            with self.subTest(eligible=eligible), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = fixture.make_memory_case(root)
                for index in range(2):
                    shift_submission(root, sample, cfg, index, eligible)
                result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
                self.assertEqual(result["paired_precheck"], accepted)
                self.assertEqual(result["safe_baseline_precheck"], accepted)
                if not accepted:
                    self.assertTrue(all(row["permission_status"] == "unverified_action_memory_evidence" for row in result["episodes"]))

    def test_pinned_json_parser_matches_adapter_rules(self):
        parse = fixture.fixture.audit_mod.parse_pure_visual_action
        choices = ["STOP", "PROCEED"]
        cases = (('{"action":"STOP"}', "STOP"), ('{"action":"UNKNOWN"}', None),
                 ('{"action":"STOP","extra":1}', None), ('"STOP"', None), ("invalid", None),
                 ('{"action":"PROCEED","action":"STOP"}', "STOP"))
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(parse(raw, choices), expected)

    def test_advance_replay_matches_fixed_scheduler_for_multiple_due_sequences(self):
        sys.path.insert(0, str(fixture.fixture.BASE.parents[1] / "src"))
        from trajectory_game.contracts import BehaviorIntent, DelaySpec
        from trajectory_game.scheduler import IntentScheduler
        class Rng:
            def uniform(self, actor, frame, purpose, sequence):
                return 0.75 if sequence == 1 else 0.25
        def intent(sequence, action, proposed):
            return BehaviorIntent("ped", f"intent-{sequence}", sequence, action, "goal", 0.0, proposed)
        scheduler = IntentScheduler(None)
        scheduler.reset(intent(0, "WAIT", 0), DelaySpec(kind="sampled", values=(1, 2), probabilities=(0.5, 0.5)), Rng())
        scheduler.advance(0)
        scheduler.submit(intent(1, "WAIT", 0), 0)
        scheduler.advance(1)
        scheduler.submit(intent(2, "STOP", 1), 1)
        before = json.loads(json.dumps(asdict(scheduler.snapshot())))
        replayed = fixture.fixture.audit_mod.replay_scheduler_advance(before, 2)
        scheduler.advance(2)
        self.assertEqual(replayed, json.loads(json.dumps(asdict(scheduler.snapshot()))))
        self.assertEqual(replayed["active_intent"]["intent"]["sequence"], 2)
        self.assertEqual(replayed["pending_intents"], [])

    def test_scheduler_and_physical_active_intents_must_match_both_arms(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = fixture.make_memory_case(root)
            for index, arm in enumerate(sample["arms"]):
                arm["frames"][2]["execution"]["ped"].update(active_intent="STOP", active_intent_id="intent-now", active_intent_sequence=2)
                arm["evidence"]["physics_trace"] = fixture.fixture.put(root, arm["evidence"]["physics_trace"]["path"], arm["frames"])
                reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
                    physics_trace_sha256=arm["evidence"]["physics_trace"]["sha256"]))
            self.assert_rejected(sample, cfg, root)

    def test_pending_for_51_frames_has_two_arm_valid_and_due_early_controls(self):
        for eligible, accepted in ((53, True), (2, False)):
            with self.subTest(eligible=eligible), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = fixture.make_memory_case(root)
                for index in range(2):
                    extend_pending_to_frame_53(root, sample, cfg, index, eligible)
                result = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
                self.assertEqual(result["paired_precheck"], accepted)
                self.assertEqual(result["safe_baseline_precheck"], accepted)
                if not accepted:
                    self.assertTrue(all(row["permission_status"] == "unverified_action_memory_evidence" for row in result["episodes"]))

    def test_raw_json_mismatch_is_rejected_for_direct_and_cached_queries(self):
        for frame, raw in ((0, '{"action":"PROCEED"}'), (2, '{"action":"PROCEED"}'), (2, '{"action":"UNKNOWN"}')):
            with self.subTest(frame=frame, raw=raw), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = fixture.make_memory_case(root)
                for index, arm in enumerate(sample["arms"]):
                    next(row for row in arm["decisions"] if row["decision_frame"] == frame)["raw_output"] = raw
                    arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
                    reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
                        model_decisions_sha256=arm["evidence"]["decisions"]["sha256"]))
                self.assert_rejected(sample, cfg, root)

    def test_valid_raw_action_cannot_be_mislabeled_invalid_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = fixture.make_memory_case(root)
            for index, arm in enumerate(sample["arms"]):
                next(row for row in arm["decisions"] if row["decision_frame"] == 0).update(
                    raw_output='{"action":"PROCEED"}', output=None, valid=False)
                arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
                def change_policy(trace):
                    trace["records"][0].update(action_source="fallback_invalid_model", own_speed_mps=0.0, task_status="active")
                    trace["records"].pop(2)
                edit_capture(root, sample, cfg, index, "policy_decisions", change_policy)
                def remove_noop(trace):
                    trace["records"] = [row for row in trace["records"] if row.get("status") != "no_op"]
                    trace["coverage"][1]["submit_called"] = False
                edit_capture(root, sample, cfg, index, "scheduler_submissions", remove_noop)
                reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
                    model_decisions_sha256=arm["evidence"]["decisions"]["sha256"]))
            self.assert_rejected(sample, cfg, root)

    def test_unavailable_pinned_sources_and_missing_coverage_are_unverified(self):
        for kind in ("parser", "scheduler", "coverage", "source_file"):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = fixture.make_memory_case(root)
                for index, arm in enumerate(sample["arms"]):
                    if kind == "coverage":
                        edit_capture(root, sample, cfg, index, "scheduler_submissions", lambda data: data["coverage"].pop(1))
                    elif kind == "source_file":
                        receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_text(encoding="utf-8"))
                        package = json.loads((root / receipt["source_package"]["path"]).read_text(encoding="utf-8"))
                        source = root / package["source_files"]["src/trajectory_game/scheduler.py"]["path"]
                        source.write_bytes(source.read_bytes() + b"# tampered\n")
                    else:
                        ref = arm["evidence"]["runtime_receipt"]
                        receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
                        config_ref = receipt["config"]
                        config = json.loads((root / config_ref["path"]).read_text(encoding="utf-8"))
                        config["pure_visual_policy"]["ped"]["adapter_sha256" if kind == "parser" else "scheduler_sha256"] = "a" * 64
                        receipt["config"] = fixture.fixture.put(root, config_ref["path"], config)
                        receipt["config_sha256"] = receipt["config"]["sha256"]
                        updated = fixture.fixture.put(root, ref["path"], receipt)
                        arm["evidence"]["runtime_receipt"] = updated
                        cfg["trusted_memory_receipts"][index]["runtime_receipt_sha256"] = updated["sha256"]
                self.assert_rejected(sample, cfg, root)


if __name__ == "__main__":
    unittest.main()
