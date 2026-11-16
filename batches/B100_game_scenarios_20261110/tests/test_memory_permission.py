import copy
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest

import test_b100 as fixture


def rebind_request(arm, root, memory):
    decision = arm["decisions"][0]
    request = json.loads((root / decision["request_path"]).read_text(encoding="utf-8"))
    for key in fixture.audit_mod.MEMORY_FIELDS:
        request["fields"].pop(key, None)
    request["fields"].update(copy.deepcopy(memory))
    decision["input_fields"] = list(request["fields"])
    request["prompt"] = fixture.audit_mod.render_visual_prompt(request["actor"], request["decision_frame"], request["fields"])
    ref = fixture.put(root, decision["request_path"], request)
    decision["request_sha256"] = ref["sha256"]
    arm["evidence"]["decisions"] = fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
    old = arm["evidence"]["input_manifest"]
    manifest = json.loads((root / old["path"]).read_text(encoding="utf-8"))
    manifest["role_inputs"][0]["request_sha256"] = ref["sha256"]
    manifest["role_inputs"][0]["prompt_sha256"] = sha256(request["prompt"].encode("utf-8")).hexdigest()
    arm["evidence"]["input_manifest"] = fixture.put(root, old["path"], manifest)


def make_memory_case(root, pending=False, waiting=False, initialized=False, walker=False, record_cache=True):
    sample = fixture.synthetic_sample()
    if walker:
        control = {"speed_mps": 0.0, "heading_rad": 0.0, "direction_sl": [1.0, 0.0], "jump": False}
        native = {"control_values": {"world_direction_xyz": [1.0, 0.0, 0.0], "road_direction_sl": [1.0, 0.0],
                                      "speed_mps": 0.0, "jump": False},
                  "conversion": {"road_axes_xy": [[1.0, 0.0], [0.0, 1.0]], "heading_reference_rad": 0.0}}
        for arm in sample["arms"]:
            for row in arm["frames"]:
                row["controls"]["ped"] = copy.deepcopy(control)
                row["execution"]["ped"]["control_readback"] = copy.deepcopy(control)
                row["execution"]["ped"]["walker_native"] = copy.deepcopy(native)
    sample = fixture.make_physical(sample, root)
    cfg = copy.deepcopy(fixture.CFG)
    cfg["trusted_memory_receipts"] = []
    cfg["trusted_road_receipts"] = []
    for index, arm in enumerate(sample["arms"]):
        for row in arm["frames"]:
            row["native_frame"] = 1000 + row["frame"]
            row["execution"]["ped"]["own_task_status"] = "active"
        past = {"event_id": "past", "intent_id": "intent-past", "sequence": 1, "origin": "policy_submission", "actor": "ped",
                "action": "WAIT", "phase": "stopped", "proposed_frame": 0,
                "effective_frame": 1, "readback_frame": 2, "end_frame": 3}
        if pending:
            current = {"event_id": "next", "intent_id": "intent-next", "sequence": 2, "origin": "policy_submission",
                       "actor": "ped", "action": "PROCEED", "phase": "pending", "proposed_frame": 4,
                       "effective_frame": None, "readback_frame": None, "end_frame": None, "scheduled_frame": 8}
        elif waiting:
            current = {"event_id": "now", "intent_id": "intent-now", "sequence": 2, "origin": "policy_submission",
                       "actor": "ped", "action": "STOP", "phase": "awaiting_readback", "proposed_frame": 4,
                       "effective_frame": 5, "readback_frame": None, "end_frame": None}
        elif initialized:
            current = {"event_id": "init", "intent_id": "intent-init", "sequence": 0, "origin": "initialization", "actor": "ped",
                       "action": "WAIT", "phase": "executing", "proposed_frame": None,
                       "effective_frame": 0, "readback_frame": 1, "end_frame": None}
        else:
            current = {"event_id": "now", "intent_id": "intent-now", "sequence": 2, "origin": "policy_submission", "actor": "ped",
                       "action": "STOP", "phase": "executing", "proposed_frame": 2,
                       "effective_frame": 3, "readback_frame": 4, "end_frame": None}
        memory = {"own_action_state": current, "executed_action_history": [] if initialized else [past]}
        rebind_request(arm, root, memory)
        query_refs = {}
        if record_cache and not initialized:
            manifest_ref = arm["evidence"]["input_manifest"]
            manifest = json.loads((root / manifest_ref["path"]).read_text(encoding="utf-8"))
            for event in (past, current):
                frame = event["proposed_frame"]
                image = copy.deepcopy(arm["decisions"][0]["images"][0])
                image.update(capture_frame=frame - 2, available_frame=frame - 1)
                image_input = {key: image[key] for key in ("capture_frame", "available_frame", "sha256")}
                fields = {"images": [image_input], "own_state": {"x_m": 4.0, "y_m": 3.0},
                          "own_goal": {"x_m": 5.0, "y_m": 3.0}, "candidates": ["WAIT", "STOP", "PROCEED"]}
                prompt = fixture.audit_mod.render_visual_prompt("ped", frame, fields)
                request = {"schema_version": "b100.actual_role_request.v1", "actor": "ped", "decision_frame": frame,
                           "model": "frozen", "prompt_version": "b100.visual_prompt.v1", "fields": fields, "prompt": prompt}
                query_refs[frame] = fixture.put(root, f"arm{index}/query_{frame}.json", request)
                qref = query_refs[frame]
                arm["decisions"].append({"actor": "ped", "decision_frame": frame, "valid": True,
                    "raw_output": json.dumps({"action": event["action"]}, separators=(",", ":")), "output": event["action"],
                    "candidates": fields["candidates"], "input_fields": list(fields), "request_path": qref["path"],
                    "request_sha256": qref["sha256"], "proposed_frame": frame, "effective_frame": frame + 1, "images": [image]})
                manifest["role_inputs"].append({"actor": "ped", "decision_frame": frame, "model": "frozen",
                    "prompt_version": "b100.visual_prompt.v1", "request_sha256": qref["sha256"],
                    "prompt_sha256": sha256(prompt.encode("utf-8")).hexdigest(), "image_sha256": [image["sha256"]]})
            arm["evidence"]["decisions"] = fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
            arm["evidence"]["input_manifest"] = fixture.put(root, manifest_ref["path"], manifest)
        ref = arm["evidence"]["runtime_receipt"]
        receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
        identity = {"group_id": sample["group_id"], "arm_id": arm["arm_id"], "run_id": receipt["run_id"],
                    "actor": "ped", "decision_frame": 5}
        if walker:
            road_reference = {"map": "TownX", "origin_xyz_m": [0.0, 0.0, 0.0], "yaw_rad": 0.0,
                              "axes": [[1.0, 0.0], [0.0, 1.0]], "first_native_frame": 1000}
            receipt["road_reference"] = fixture.put(root, f"arm{index}/carla_world.json", road_reference)
            receipt["road_reference_source"] = "carla_world_json"
            receipt["road_reference_capture_phase"] = "route_initialization"
        keys = ("event_id", "intent_id", "sequence", "origin", "actor", "action", "proposed_frame", "effective_frame")
        intent = {key: current[key] for key in keys}
        if pending:
            intent["scheduled_frame"] = current["scheduled_frame"]
        snapshot = {"schema_version": "b100.role_memory_snapshot.v1", **identity,
                    "capture_phase": "post_advance_pre_decide", "fields": copy.deepcopy(memory),
                    "scheduler": {"active": None if pending else intent, "pending": [intent] if pending else []}}
        records = []
        events = [current] if initialized else [past] if pending or waiting else [past, current]
        for event in events:
            readback = event["readback_frame"]
            issued = readback - 1
            command_id = "command-" + event["event_id"]
            arm["frames"][issued]["execution"]["ped"].update(issued_actor="ped", issued_event_id=event["event_id"],
                issued_intent_id=event["intent_id"], issued_command_id=command_id, issued_frame=issued, apply_frame=readback,
                active_intent=event["action"], active_intent_id=event["intent_id"])
            feedback_identity = {"adapter_pending_command_id": command_id, "adapter_associated_command_id": command_id,
                                 "association_source": "adapter_pending_attribution", "control_readback_source": "carla_get_control",
                                 "native_command_id": None, "native_command_id_status": "unknown",
                                 "readback_native_frame": 1000 + readback}
            arm["frames"][readback]["execution"]["ped"].update(feedback_actor="ped", readback_frame=readback, **feedback_identity)
            records.append({"event": copy.deepcopy(event),
                            "command": {"actor": "ped", "event_id": event["event_id"], "command_id": command_id,
                                        "intent_id": event["intent_id"], "origin": event["origin"],
                                        "issued_frame": issued, "apply_frame": readback,
                                        "control_values": copy.deepcopy(arm["frames"][issued]["controls"]["ped"])},
                            "feedback": {"actor": "ped", "frame": readback, **feedback_identity,
                                         "control_readback": copy.deepcopy(arm["frames"][readback]["execution"]["ped"]["control_readback"])}})
            if walker:
                records[-1]["feedback"]["walker_native"] = copy.deepcopy(arm["frames"][readback]["execution"]["ped"]["walker_native"])
        if waiting:
            prior_id, prior_intent = "command-previous", "intent-past"
            arm["frames"][4]["execution"]["ped"].update(issued_actor="ped", issued_event_id="previous", issued_intent_id=prior_intent,
                issued_command_id=prior_id, issued_frame=4, apply_frame=5, active_intent="WAIT", active_intent_id=prior_intent)
            arm["frames"][5]["execution"]["ped"].update(feedback_actor="ped", adapter_pending_command_id=prior_id,
                adapter_associated_command_id=prior_id, association_source="adapter_pending_attribution", control_readback_source="carla_get_control",
                native_command_id=None, native_command_id_status="unknown", readback_frame=5, readback_native_frame=1005,
                active_intent=current["action"], active_intent_id=current["intent_id"])
            snapshot["own_feedback"] = {"actor": "ped", "frame": 5, "adapter_associated_command_id": prior_id,
                                        "adapter_associated_intent_id": prior_intent, "native_command_id": None, "native_command_id_status": "unknown",
                                        "control_readback": copy.deepcopy(arm["frames"][5]["execution"]["ped"]["control_readback"])}
        config_ref = receipt["config"]
        config = json.loads((root / config_ref["path"]).read_text(encoding="utf-8"))
        config["pure_visual_policy"]["ped"].update(decision_start_frame=0, stop_speed_epsilon_mps=0.1)
        config["scheduler_initial_intents"] = {"ped": {"actor_id": "ped", "intent_id": "intent-init", "sequence": 0,
                                                       "action": "WAIT", "proposed_frame": 0}}
        if initialized:
            config["initial_intents"] = [{key: current[key] for key in ("actor", "event_id", "intent_id", "origin", "action", "effective_frame")}]
        receipt["config"] = fixture.put(root, config_ref["path"], config)
        receipt["config_sha256"] = receipt["config"]["sha256"]
        execution = {"schema_version": "b100.role_memory_execution.v1", **identity, "events": records}
        policy_events = [event for event in ([current] if initialized else [past, current]) if event["origin"] == "policy_submission"]
        scheduler_frames = []
        for frame in range(6):
            if initialized:
                active_event, activated = current, 0
            elif frame == 0:
                active_event = {"actor": "ped", "intent_id": "intent-init", "sequence": 0, "action": "WAIT", "proposed_frame": 0}
                activated = 0
            elif not pending and frame >= current["effective_frame"]:
                active_event, activated = current, current["effective_frame"]
            else:
                active_event, activated = past, past["effective_frame"]
            active = {"intent": {"actor_id": "ped", "intent_id": active_event["intent_id"],
                                   "sequence": active_event["sequence"], "action": active_event["action"],
                                   "proposed_frame": active_event["proposed_frame"] if active_event["proposed_frame"] is not None else 0},
                      "activated_frame": activated, "age_frames": frame - activated}
            pending_records = []
            if pending and current["proposed_frame"] < frame < current["scheduled_frame"]:
                pending_records.append({"intent": {"actor_id": "ped", "intent_id": current["intent_id"],
                    "sequence": current["sequence"], "action": current["action"], "proposed_frame": current["proposed_frame"]},
                    "eligible_frame": current["scheduled_frame"], "delay_frames": current["scheduled_frame"] - current["proposed_frame"]})
            scheduler_frames.append({"actor_id": "ped", "frame": frame, "capture_phase": "scheduler_post_advance_pre_decide",
                                     "active_intent": active, "pending_intents": pending_records})
            arm["frames"][frame]["execution"]["ped"].update(active_intent=active_event["action"],
                active_intent_id=active_event["intent_id"], active_intent_sequence=active_event["sequence"])
        arm["evidence"]["physics_trace"] = fixture.put(root, arm["evidence"]["physics_trace"]["path"], arm["frames"])
        decisions = [{"actor": "ped", "frame": event["proposed_frame"], "proposed_frame": event["proposed_frame"],
                      "intent_id": event["intent_id"], "sequence": event["sequence"], "action": event["action"], "policy_called": True,
                      "model_queried": False, "model_query_frame": None, "request_sha256": None} for event in policy_events]
        for call, event in zip(decisions, policy_events):
            selected = "candidate-" + event["action"]
            call["decision_record"] = {"actor": "ped", "frame": event["proposed_frame"],
                "candidates": [{"candidate_id": selected, "action": event["action"]}], "selected_candidate_id": selected,
                "intent": {"actor_id": "ped", "intent_id": event["intent_id"], "sequence": event["sequence"], "action": event["action"]}}
            if event["proposed_frame"] in query_refs:
                call.update(action_source="model_query", model_queried=True, model_query_frame=event["proposed_frame"],
                            request_sha256=query_refs[event["proposed_frame"]]["sha256"])
        submissions = []
        for event in policy_events:
            submitted = event["proposed_frame"]
            eligible = event["scheduled_frame"] if event["phase"] == "pending" else event["effective_frame"]
            previous = ({"actor_id": "ped", "intent_id": "intent-init", "sequence": 0, "action": "WAIT", "proposed_frame": 0}
                        if event["sequence"] == 1 else
                        {"actor_id": "ped", "intent_id": "intent-past", "sequence": 1, "action": "WAIT", "proposed_frame": 0})
            active = {"intent": previous, "activated_frame": 0 if event["sequence"] == 1 else 1,
                      "age_frames": submitted if event["sequence"] == 1 else submitted - 1}
            before = {"actor_id": "ped", "frame": submitted, "active_intent": active, "pending_intents": []}
            after = copy.deepcopy(before)
            after["pending_intents"].append({"intent": {"actor_id": "ped", "intent_id": event["intent_id"],
                "sequence": event["sequence"], "action": event["action"], "proposed_frame": submitted},
                "eligible_frame": eligible, "delay_frames": eligible - submitted})
            submissions.append({"actor": "ped", "submit_frame": submitted, "intent_id": event["intent_id"],
                "sequence": event["sequence"], "action": event["action"], "accepted": True, "status": "accepted",
                "status_source": "snapshot_delta", "snapshot_source": "scheduler_pre_post_submit",
                "eligible_frame": eligible, "before": before, "after": after})
        if record_cache and not initialized:
            before = {key: copy.deepcopy(scheduler_frames[1][key]) for key in ("actor_id", "frame", "active_intent", "pending_intents")}
            submissions.append({"actor": "ped", "submit_frame": 1, "intent_id": past["intent_id"],
                "sequence": 1, "action": "WAIT", "accepted": False, "status": "no_op",
                "status_source": "snapshot_delta", "snapshot_source": "scheduler_pre_post_submit",
                "before": before, "after": copy.deepcopy(before)})
            decisions.append({"actor": "ped", "frame": 1, "proposed_frame": 0, "intent_id": past["intent_id"],
                "sequence": 1, "action": "WAIT", "policy_called": True, "model_queried": False,
                "model_query_frame": None, "request_sha256": None, "action_source": "cached_model",
                "cached_query_frame": 0, "cached_request_sha256": query_refs[0]["sha256"],
                "decision_record": {"actor": "ped", "frame": 1,
                    "candidates": [{"candidate_id": "candidate-WAIT", "action": "WAIT"}],
                    "selected_candidate_id": "candidate-WAIT", "intent": {"actor_id": "ped",
                        "intent_id": past["intent_id"], "sequence": 1, "action": "WAIT"}}})
        capture = {"actor": "ped", "decision_frame": 5,
                   "physics_trace_sha256": arm["evidence"]["physics_trace"]["sha256"],
                   "model_decisions_sha256": arm["evidence"]["decisions"]["sha256"],
                   "input_manifest_sha256": arm["evidence"]["input_manifest"]["sha256"],
                   "snapshot": fixture.put(root, f"arm{index}/memory_snapshot.json", snapshot),
                   "execution": fixture.put(root, f"arm{index}/memory_execution.json", execution),
                   "scheduler_frames": fixture.put(root, f"arm{index}/scheduler_frames.json",
                       {"schema_version": "b100.role_scheduler_frames.v1", **identity, "frames": scheduler_frames}),
                   "policy_decisions": fixture.put(root, f"arm{index}/policy_decisions.json",
                       {"schema_version": "b100.role_policy_decisions.v1", **identity, "records": decisions}),
                   "scheduler_submissions": fixture.put(root, f"arm{index}/scheduler_submissions.json",
                       {"schema_version": "b100.role_scheduler_submissions.v1", **identity, "records": submissions,
                        "coverage": [{"frame": frame, "submit_called": any(row["submit_frame"] == frame for row in submissions)}
                                     for frame in range(identity["decision_frame"])]})}
        receipt["role_memory_captures"] = [capture]
        updated = fixture.put(root, ref["path"], receipt)
        arm["evidence"]["runtime_receipt"] = updated
        cfg["trusted_memory_receipts"].append({**identity, "runtime_receipt_sha256": updated["sha256"]})
        if walker:
            cfg["trusted_road_receipts"].append({"group_id": sample["group_id"], "arm_id": arm["arm_id"],
                "run_id": receipt["run_id"], "runtime_receipt_sha256": updated["sha256"],
                "road_reference_sha256": receipt["road_reference"]["sha256"]})
    return sample, cfg


def rewrite_capture(root, sample, cfg, kind, change):
    arm = sample["arms"][0]
    ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    capture = receipt["role_memory_captures"][0]
    event_ref = capture[kind]
    content = json.loads((root / event_ref["path"]).read_text(encoding="utf-8"))
    change(content)
    capture[kind] = fixture.put(root, event_ref["path"], content)
    updated = fixture.put(root, ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]
    if cfg.get("trusted_road_receipts"):
        cfg["trusted_road_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]


def rewrite_physics(root, sample, cfg, change):
    arm = sample["arms"][0]
    change(arm["frames"])
    arm["evidence"]["physics_trace"] = fixture.put(root, arm["evidence"]["physics_trace"]["path"], arm["frames"])
    ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    receipt["role_memory_captures"][0]["physics_trace_sha256"] = arm["evidence"]["physics_trace"]["sha256"]
    updated = fixture.put(root, ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]
    if cfg.get("trusted_road_receipts"):
        cfg["trusted_road_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]


def rewrite_config(root, sample, cfg, change):
    arm = sample["arms"][0]
    ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    config_ref = receipt["config"]
    config = json.loads((root / config_ref["path"]).read_text(encoding="utf-8"))
    change(config)
    receipt["config"] = fixture.put(root, config_ref["path"], config)
    receipt["config_sha256"] = receipt["config"]["sha256"]
    updated = fixture.put(root, ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]
    if cfg.get("trusted_road_receipts"):
        cfg["trusted_road_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]


def bind_model_evidence(root, sample, cfg):
    arm = sample["arms"][0]
    ref = arm["evidence"]["runtime_receipt"]
    receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    capture = receipt["role_memory_captures"][0]
    capture["model_decisions_sha256"] = arm["evidence"]["decisions"]["sha256"]
    capture["input_manifest_sha256"] = arm["evidence"]["input_manifest"]["sha256"]
    updated = fixture.put(root, ref["path"], receipt)
    arm["evidence"]["runtime_receipt"] = updated
    cfg["trusted_memory_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]
    if cfg.get("trusted_road_receipts"):
        cfg["trusted_road_receipts"][0]["runtime_receipt_sha256"] = updated["sha256"]


class MemoryPermissionTests(unittest.TestCase):
    def audit(self, sample, cfg, root):
        return fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]

    def test_valid_external_memory_pending_and_activated_awaiting_readback(self):
        for pending, waiting, initialized in ((False, False, False), (True, False, False), (False, True, False), (False, False, True)):
            with self.subTest(pending=pending, waiting=waiting, initialized=initialized), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root, pending, waiting, initialized)
                result = self.audit(sample, cfg, root)
                self.assertTrue(all(row["valid"] for row in result["episodes"]))
                self.assertTrue(all(row["permission_status"] == "verified_structured_prompt_and_memory_v9" for row in result["episodes"]))
                self.assertTrue(result["paired_precheck"])
                self.assertTrue(result["safe_baseline_precheck"])

    def test_forged_ids_and_same_frame_proposal_counterexamples_fail(self):
        import reproduce_forged_memory_command
        import reproduce_same_frame_memory
        with tempfile.TemporaryDirectory() as tmp:
            result = reproduce_forged_memory_command.reproduce(fixture.audit_mod, Path(tmp))
            self.assertEqual(result["first_permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["paired_precheck"])
            self.assertFalse(result["safe_baseline_precheck"])
        with tempfile.TemporaryDirectory() as tmp:
            result = reproduce_same_frame_memory.reproduce(fixture.audit_mod, Path(tmp))
            self.assertEqual(result["episode_valid"], [False, False])
            self.assertFalse(result["paired_precheck"])
            self.assertFalse(result["safe_baseline_precheck"])

    def test_missing_policy_and_scheduler_submission_evidence_is_unverified(self):
        import reproduce_missing_policy_submission
        with tempfile.TemporaryDirectory() as tmp:
            result = reproduce_missing_policy_submission.reproduce(fixture.audit_mod, Path(tmp))
        self.assertEqual(result["recorded_model_query_frames"], [[5], [5]])
        self.assertEqual(result["permission_status"], ["unverified_action_memory_evidence", "unverified_action_memory_evidence"])
        self.assertFalse(result["paired_precheck"])
        self.assertFalse(result["safe_baseline_precheck"])

    def test_policy_call_and_scheduler_acceptance_must_match_intent(self):
        cases = (("policy_decisions", lambda trace: trace["records"][0].update(actor="ego")),
                 ("policy_decisions", lambda trace: trace["records"][0].update(intent_id="other")),
                 ("policy_decisions", lambda trace: trace["records"][0].update(action="PROCEED")),
                 ("policy_decisions", lambda trace: trace["records"][0].update(policy_called=False)),
                 ("policy_decisions", lambda trace: trace["records"][0].update(model_queried=True, model_query_frame=0, request_sha256="a" * 64)),
                 ("policy_decisions", lambda trace: trace["records"][0].update(model_query_frame=1)),
                 ("scheduler_submissions", lambda trace: trace["records"][0].update(actor="ego")),
                 ("scheduler_submissions", lambda trace: trace["records"][0].update(intent_id="other")),
                 ("scheduler_submissions", lambda trace: trace["records"][0].update(action="PROCEED")),
                 ("scheduler_submissions", lambda trace: trace["records"][0].update(accepted=False)),
                 ("scheduler_submissions", lambda trace: trace["records"][0].update(eligible_frame=0)),
                 ("scheduler_submissions", lambda trace: trace["records"][0].update(eligible_frame=2)))
        for index, (kind, change) in enumerate(cases):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, kind, change)
                result = self.audit(sample, cfg, root)
                self.assertTrue(result["episodes"][0]["valid"])
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])

    def test_scheduler_acceptance_requires_exact_captured_queue_delta(self):
        def no_op(record):
            record["after"] = copy.deepcopy(record["before"])
        def multiple_additions(record):
            record["after"]["pending_intents"].append(copy.deepcopy(record["after"]["pending_intents"][0]))
        def old_sequence(record):
            record["before"]["active_intent"]["intent"]["sequence"] = 1
            record["after"]["active_intent"]["intent"]["sequence"] = 1
        cases = (
            no_op, multiple_additions, old_sequence,
            lambda row: row.pop("before"),
            lambda row: row.update(snapshot_source="inferred_afterward"),
            lambda row: row.update(status_source="control_batch"),
            lambda row: row.update(status="no_op"),
            lambda row: row["before"].update(actor_id="ego"),
            lambda row: row["after"].update(frame=1),
            lambda row: row["after"]["active_intent"]["intent"].update(action="STOP"),
            lambda row: row["after"]["pending_intents"][0]["intent"].update(actor_id="ego"),
            lambda row: row["after"]["pending_intents"][0]["intent"].update(intent_id="other"),
            lambda row: row["after"]["pending_intents"][0]["intent"].update(action="STOP"),
            lambda row: row["after"]["pending_intents"][0]["intent"].update(sequence=True),
            lambda row: row["after"]["pending_intents"][0]["intent"].update(proposed_frame=1),
            lambda row: row["after"]["pending_intents"][0].update(delay_frames=0),
            lambda row: row["after"]["pending_intents"][0].update(eligible_frame=2),
            lambda row: row["after"].pop("pending_intents"),
        )
        for index, change in enumerate(cases):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, "scheduler_submissions", lambda trace: change(trace["records"][0]))
                result = self.audit(sample, cfg, root)
                self.assertTrue(result["episodes"][0]["valid"])
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])
                self.assertFalse(result["safe_baseline_precheck"])

    def test_scheduler_preserves_existing_queue_items_with_exact_types(self):
        audit = fixture.audit_mod
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, _ = make_memory_case(root)
            receipt_ref = sample["arms"][0]["evidence"]["runtime_receipt"]
            receipt = json.loads((root / receipt_ref["path"]).read_text(encoding="utf-8"))
            ref = receipt["role_memory_captures"][0]["scheduler_submissions"]
            record = json.loads((root / ref["path"]).read_text(encoding="utf-8"))["records"][1]
            record["sequence"] = record["after"]["pending_intents"][0]["intent"]["sequence"] = 3
            prior = {"intent": {"actor_id": "ped", "intent_id": "older", "sequence": 2,
                                "action": "WAIT", "proposed_frame": 0}, "eligible_frame": 3, "delay_frames": 1}
            record["before"]["pending_intents"].append(copy.deepcopy(prior))
            record["after"]["pending_intents"].insert(0, copy.deepcopy(prior))
            self.assertTrue(audit.scheduler_acceptance_matches(record, "ped", 2, "intent-now", "STOP", 3))
            record["after"]["pending_intents"][0]["delay_frames"] = True
            self.assertFalse(audit.scheduler_acceptance_matches(record, "ped", 2, "intent-now", "STOP", 3))

    def test_first_activation_requires_current_and_previous_scheduler_frames(self):
        import reproduce_activation_frame
        with tempfile.TemporaryDirectory() as tmp:
            result = reproduce_activation_frame.reproduce(fixture.audit_mod, Path(tmp))
            self.assertEqual(result["claimed_effective_frame"], 2)
            self.assertEqual(result["frame_2_active_intent"], "intent-past")
            self.assertEqual(result["permission_status"], "unverified_action_memory_evidence")
        changes = (
            lambda trace: trace["frames"].pop(2),
            lambda trace: trace["frames"][2].update(actor_id="ego"),
            lambda trace: trace["frames"][3].update(capture_phase="post_submit"),
            lambda trace: trace["frames"][2]["active_intent"]["intent"].update(sequence=2),
            lambda trace: trace["frames"][3]["active_intent"].update(activated_frame=2),
            lambda trace: trace["frames"][3]["active_intent"]["intent"].update(intent_id="other"),
            lambda trace: trace["frames"][3]["active_intent"]["intent"].update(sequence=True),
            lambda trace: trace["frames"][3]["active_intent"]["intent"].update(action="WAIT"),
            lambda trace: trace["frames"][3]["active_intent"]["intent"].update(proposed_frame=1),
        )
        for index, change in enumerate(changes):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, "scheduler_frames", change)
                result = self.audit(sample, cfg, root)
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])

    def test_policy_call_can_bind_actual_model_query_without_requiring_every_call_to_query(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            arm = sample["arms"][0]
            receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_text(encoding="utf-8"))
            policy = json.loads((root / receipt["role_memory_captures"][0]["policy_decisions"]["path"]).read_text(encoding="utf-8"))
            self.assertTrue(policy["records"][0]["model_queried"])
            self.assertEqual(policy["records"][2]["action_source"], "cached_model")
            self.assertFalse(policy["records"][2]["model_queried"])
            result = self.audit(sample, cfg, root)
            self.assertTrue(result["episodes"][0]["valid"])
            self.assertEqual(result["episodes"][0]["permission_status"], "verified_structured_prompt_and_memory_v9")

    def test_model_selection_and_cached_query_require_real_matching_evidence(self):
        import reproduce_model_selection
        with tempfile.TemporaryDirectory() as tmp:
            result = reproduce_model_selection.reproduce(fixture.audit_mod, Path(tmp))
            self.assertEqual(result["model_output"], "STOP")
            self.assertEqual(result["submitted_action"], "WAIT")
            self.assertEqual(result["permission_status"], "unverified_action_memory_evidence")
        changes = (
            (1, lambda row: row["decision_record"].update(selected_candidate_id="other")),
            (1, lambda row: row["decision_record"]["candidates"][0].update(action="WAIT")),
            (1, lambda row: row["decision_record"]["intent"].update(intent_id="other")),
            (1, lambda row: row["decision_record"]["intent"].update(sequence=True)),
            (2, lambda row: row.update(cached_query_frame=2)),
            (2, lambda row: row.update(cached_request_sha256="a" * 64)),
            (1, lambda row: row.update(action_source="unrecorded_override")),
        )
        for index, (record_index, change) in enumerate(changes):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, "policy_decisions", lambda trace: change(trace["records"][record_index]))
                result = self.audit(sample, cfg, root)
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])

    def test_explicit_invalid_model_fallback_uses_frozen_speed_rule(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            arm = sample["arms"][0]
            query = next(row for row in arm["decisions"] if row["decision_frame"] == 0)
            query.update(valid=False, raw_output="invalid", output=None)
            arm["evidence"]["decisions"] = fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
            rewrite_capture(root, sample, cfg, "policy_decisions", lambda trace: trace["records"][0].update(
                action_source="fallback_invalid_model", own_speed_mps=0.0, task_status="active"))
            rewrite_capture(root, sample, cfg, "policy_decisions", lambda trace: trace["records"][2].update(
                action_source="fallback_invalid_model", own_speed_mps=0.0, task_status="active"))
            bind_model_evidence(root, sample, cfg)
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "verified_structured_prompt_and_memory_v9")
            self.assertIn("invalid_model_output", result["episodes"][0]["outcome_labels"])
            self.assertFalse(result["safe_baseline_precheck"])

    def test_issued_intent_action_and_readback_ids_bind_to_independent_physical_frames(self):
        changes = ((1, "issued_event_id", "other-event"), (1, "issued_intent_id", "other-intent"),
                   (1, "issued_command_id", "other-command"), (1, "active_intent", "PROCEED"),
                   (1, "active_intent_id", "other-intent"), (2, "feedback_actor", "ego"),
                   (2, "adapter_pending_command_id", "other-command"), (2, "adapter_associated_command_id", "other-command"),
                   (2, "native_command_id", "invented-native-id"), (2, "native_command_id_status", "known"),
                   (2, "association_source", "carla"), (2, "control_readback_source", "request"),
                   (2, "readback_frame", 3), (2, "readback_native_frame", 1003))
        for frame, key, value in changes:
            with self.subTest(frame=frame, key=key), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_physics(root, sample, cfg, lambda rows: rows[frame]["execution"]["ped"].update({key: value}))
                result = self.audit(sample, cfg, root)
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])

    def test_initialization_requires_frozen_role_intent_and_action(self):
        cases = (lambda config: config.update(initial_intents=[]),
                 lambda config: config["initial_intents"][0].update(actor="ego"),
                 lambda config: config["initial_intents"][0].update(intent_id="other"),
                 lambda config: config["initial_intents"][0].update(action="PROCEED"))
        for index, change in enumerate(cases):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root, initialized=True)
                rewrite_config(root, sample, cfg, change)
                result = self.audit(sample, cfg, root)
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])

    def test_awaiting_readback_cannot_claim_a_readback_or_hide_missing_own_feedback(self):
        for readback in (5, 6):
            with self.subTest(readback=readback), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root, waiting=True)
                arm = sample["arms"][0]
                request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
                memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
                memory["own_action_state"]["readback_frame"] = readback
                rebind_request(arm, root, memory)
                result = self.audit(sample, cfg, root)
                self.assertFalse(result["episodes"][0]["valid"])
                self.assertFalse(result["paired_precheck"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root, waiting=True)
            rewrite_capture(root, sample, cfg, "snapshot", lambda snap: snap.pop("own_feedback"))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["paired_precheck"])

    def test_awaiting_readback_must_not_enter_executed_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root, waiting=True)
            arm = sample["arms"][0]
            request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
            memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
            unexecuted = copy.deepcopy(memory["own_action_state"])
            unexecuted["event_id"] = "not-executed"
            memory["executed_action_history"] = [unexecuted]
            rebind_request(arm, root, memory)
            rewrite_capture(root, sample, cfg, "snapshot", lambda snap: snap.update(fields=copy.deepcopy(memory)))
            rewrite_capture(root, sample, cfg, "execution", lambda trace: trace.update(events=[]))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["paired_precheck"])
            self.assertFalse(result["safe_baseline_precheck"])

    def test_awaiting_readback_requires_activation_now_and_prior_different_intent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root, waiting=True)
            arm = sample["arms"][0]
            request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
            memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
            memory["own_action_state"].update(proposed_frame=2, effective_frame=3)
            rebind_request(arm, root, memory)
            def update_snapshot(snap):
                snap["fields"] = copy.deepcopy(memory)
                snap["scheduler"]["active"].update(proposed_frame=2, effective_frame=3)
            rewrite_capture(root, sample, cfg, "snapshot", update_snapshot)
            rewrite_capture(root, sample, cfg, "policy_decisions", lambda trace: trace["records"][1].update(frame=2, proposed_frame=2))
            def update_submission(trace):
                row = trace["records"][1]
                row.update(submit_frame=2, eligible_frame=3)
                row["before"]["frame"] = row["after"]["frame"] = 2
                row["before"]["active_intent"]["age_frames"] = row["after"]["active_intent"]["age_frames"] = 1
                row["after"]["pending_intents"][0]["intent"]["proposed_frame"] = 2
                row["after"]["pending_intents"][0].update(eligible_frame=3, delay_frames=1)
            rewrite_capture(root, sample, cfg, "scheduler_submissions", update_submission)
            def recorded_prior_readback(rows):
                rows[3]["execution"]["ped"].update(issued_actor="ped", issued_event_id="now", issued_intent_id="intent-now",
                    issued_command_id="command-now", issued_frame=3, apply_frame=4, active_intent="STOP", active_intent_id="intent-now")
                rows[4]["execution"]["ped"].update(feedback_actor="ped", adapter_pending_command_id="command-now",
                    adapter_associated_command_id="command-now", association_source="adapter_pending_attribution", control_readback_source="carla_get_control",
                    native_command_id=None, native_command_id_status="unknown", readback_frame=4, readback_native_frame=1004)
            rewrite_physics(root, sample, cfg, recorded_prior_readback)
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["paired_precheck"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root, waiting=True)
            rewrite_capture(root, sample, cfg, "snapshot", lambda snap: snap["own_feedback"].update(adapter_associated_intent_id="intent-now"))
            rewrite_physics(root, sample, cfg, lambda rows: rows[4]["execution"]["ped"].update(issued_intent_id="intent-now"))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["safe_baseline_precheck"])

    def test_current_action_cannot_already_be_ended(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            arm = sample["arms"][0]
            request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
            memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
            memory["own_action_state"]["end_frame"] = 5
            rebind_request(arm, root, memory)
            result = self.audit(sample, cfg, root)
            self.assertFalse(result["episodes"][0]["valid"])
            self.assertIn("decision:current_action_already_ended", result["episodes"][0]["integrity_errors"])
            self.assertFalse(result["paired_precheck"])

    def test_pending_cannot_claim_activation_and_schedule_must_match_snapshot(self):
        for effective in (4, 8):
            with self.subTest(effective=effective), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root, pending=True)
                arm = sample["arms"][0]
                request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
                memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
                memory["own_action_state"]["effective_frame"] = effective
                rebind_request(arm, root, memory)
                result = self.audit(sample, cfg, root)
                self.assertFalse(result["episodes"][0]["valid"])
                self.assertFalse(result["paired_precheck"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root, pending=True)
            rewrite_capture(root, sample, cfg, "snapshot", lambda snap: snap["scheduler"]["pending"][0].update(scheduled_frame=9))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["safe_baseline_precheck"])

    def test_self_consistent_files_without_independent_receipt_anchor_are_unverified(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            cfg["trusted_memory_receipts"] = []
            result = self.audit(sample, cfg, root)
            self.assertTrue(all(row["valid"] for row in result["episodes"]))
            self.assertTrue(all(row["permission_status"] == "unverified_action_memory_evidence" for row in result["episodes"]))
            self.assertFalse(result["paired_precheck"])
            self.assertEqual(result["pairs"][0]["reason"], "role_permission_unverified")
            self.assertFalse(result["safe_baseline_precheck"])

    def test_future_or_cross_role_events_fail_even_when_request_hashes_are_rebound(self):
        cases = (("proposed_frame", 6), ("proposed_frame", 5), ("effective_frame", 7), ("readback_frame", 6),
                 ("end_frame", 6), ("actor", "ego"), ("proposed_frame", 4))
        for field, value in cases:
            with self.subTest(field=field, value=value), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                memory = {"own_action_state": {"event_id": "now", "intent_id": "intent-now", "origin": "policy_submission",
                                              "actor": "ped", "action": "STOP", "phase": "executing",
                                              "proposed_frame": 2, "effective_frame": 3, "readback_frame": 4, "end_frame": None},
                          "executed_action_history": []}
                memory["own_action_state"][field] = value
                rebind_request(sample["arms"][0], root, memory)
                result = self.audit(sample, cfg, root)
                self.assertFalse(result["episodes"][0]["valid"])
                self.assertFalse(result["paired_precheck"])
                self.assertFalse(result["safe_baseline_precheck"])

    def test_wrong_actor_command_or_readback_does_not_verify(self):
        cases = (lambda e: e["events"][0]["command"].update(actor="ego"),
                 lambda e: e["events"][0]["command"].update(apply_frame=3),
                 lambda e: e["events"][0]["feedback"].update(adapter_associated_command_id="other"),
                 lambda e: e["events"][0]["feedback"].update(control_readback={"speed": 9.0}))
        for index, change in enumerate(cases):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, "execution", change)
                result = self.audit(sample, cfg, root)
                self.assertTrue(result["episodes"][0]["valid"])
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])
                self.assertFalse(result["safe_baseline_precheck"])

    def test_adapter_association_native_unknown_and_actual_values_are_required(self):
        cases = (lambda trace: trace["events"][0]["feedback"].pop("native_command_id"),
                 lambda trace: trace["events"][0]["feedback"].update(native_command_id="invented"),
                 lambda trace: trace["events"][0]["feedback"].update(native_command_id_status="known"),
                 lambda trace: trace["events"][0]["feedback"].update(association_source="carla_native"),
                 lambda trace: trace["events"][0]["feedback"].update(control_readback_source="requested_control"),
                 lambda trace: trace["events"][0]["feedback"].update(adapter_pending_command_id="other"),
                 lambda trace: trace["events"][0]["feedback"].update(readback_native_frame=999))
        for index, change in enumerate(cases):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, "execution", change)
                result = self.audit(sample, cfg, root)
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            rewrite_physics(root, sample, cfg, lambda rows: rows[2].update(native_frame=1200))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")

    def test_actual_carla_control_value_matches_issued_value_with_tolerance(self):
        for value, expected in ((0.000005, "verified_structured_prompt_and_memory_v9"),
                                (0.00002, "unverified_action_memory_evidence")):
            with self.subTest(value=value), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_physics(root, sample, cfg, lambda rows: rows[2]["execution"]["ped"].update(control_readback={"speed": value}))
                rewrite_capture(root, sample, cfg, "execution", lambda trace: trace["events"][0]["feedback"].update(control_readback={"speed": value}))
                result = self.audit(sample, cfg, root)
                self.assertEqual(result["episodes"][0]["permission_status"], expected)

    def test_snapshot_must_be_predecision_role_and_scheduler_state(self):
        cases = (lambda snap: snap.update(capture_phase="post_submit"),
                 lambda snap: snap.update(actor="ego"),
                 lambda snap: snap["scheduler"]["active"].update(actor="ego"),
                 lambda snap: snap["scheduler"]["active"].update(effective_frame=4),
                 lambda snap: snap["fields"]["own_action_state"].update(action="PROCEED"))
        for index, change in enumerate(cases):
            with self.subTest(index=index), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sample, cfg = make_memory_case(root)
                rewrite_capture(root, sample, cfg, "snapshot", change)
                result = self.audit(sample, cfg, root)
                self.assertTrue(result["episodes"][0]["valid"])
                self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
                self.assertFalse(result["paired_precheck"])
                self.assertFalse(result["safe_baseline_precheck"])

    def test_unrecorded_recent_choice_and_missing_predecision_snapshot_are_unverified(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            request = json.loads((root / sample["arms"][0]["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
            memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
            memory["recent_choices"] = ["STOP"]
            rebind_request(sample["arms"][0], root, memory)
            rewrite_capture(root, sample, cfg, "snapshot", lambda snap: snap["fields"].update(recent_choices=["STOP"]))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["paired_precheck"])
            snap_ref = json.loads((root / sample["arms"][0]["evidence"]["runtime_receipt"]["path"]).read_text(encoding="utf-8"))["role_memory_captures"][0]["snapshot"]
            (root / snap_ref["path"]).unlink()
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["safe_baseline_precheck"])

    def test_claimed_own_speed_must_match_physical_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample, cfg = make_memory_case(root)
            arm = sample["arms"][0]
            request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
            memory = {key: request["fields"][key] for key in fixture.audit_mod.MEMORY_FIELDS if key in request["fields"]}
            memory["own_action_state"]["speed_mps"] = 1.5
            rebind_request(arm, root, memory)
            rewrite_capture(root, sample, cfg, "snapshot", lambda snap: snap["fields"]["own_action_state"].update(speed_mps=1.5))
            rewrite_capture(root, sample, cfg, "execution", lambda data: data["events"][1]["event"].update(speed_mps=1.5))
            result = self.audit(sample, cfg, root)
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_action_memory_evidence")
            self.assertFalse(result["paired_precheck"])


if __name__ == "__main__":
    unittest.main()
