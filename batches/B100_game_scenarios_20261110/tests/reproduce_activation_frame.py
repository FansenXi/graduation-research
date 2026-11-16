"""Reproduce an action-memory activation one frame earlier than scheduler evidence."""
import argparse
import copy
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import tempfile

import test_memory_permission as fixture


def reproduce(audit, root):
    fixture.fixture.audit_mod = audit
    sample, cfg = fixture.make_memory_case(root)
    arm = sample["arms"][0]
    request = json.loads((root / arm["decisions"][0]["request_path"]).read_text(encoding="utf-8"))
    memory = {key: request["fields"][key] for key in audit.MEMORY_FIELDS if key in request["fields"]}
    memory["own_action_state"].update(proposed_frame=1, effective_frame=2)
    fixture.rebind_request(arm, root, memory)
    def snapshot_change(snapshot):
        snapshot["fields"] = copy.deepcopy(memory)
        snapshot["scheduler"]["active"].update(proposed_frame=1, effective_frame=2)
    fixture.rewrite_capture(root, sample, cfg, "snapshot", snapshot_change)
    fixture.rewrite_capture(root, sample, cfg, "execution",
        lambda trace: trace["events"][1]["event"].update(proposed_frame=1, effective_frame=2))
    query = next(item for item in arm["decisions"] if item["decision_frame"] == 2)
    old_request = json.loads((root / query["request_path"]).read_text(encoding="utf-8"))
    image = query["images"][0]
    image.update(capture_frame=-1, available_frame=0)
    old_request["decision_frame"] = 1
    old_request["fields"]["images"][0].update(capture_frame=-1, available_frame=0)
    old_request["prompt"] = audit.render_visual_prompt("ped", 1, old_request["fields"])
    ref = fixture.fixture.put(root, "arm0/shifted_query.json", old_request)
    old_sha = query["request_sha256"]
    query.update(decision_frame=1, proposed_frame=1, effective_frame=2, request_path=ref["path"], request_sha256=ref["sha256"])
    arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
    manifest_ref = arm["evidence"]["input_manifest"]
    manifest = json.loads((root / manifest_ref["path"]).read_text(encoding="utf-8"))
    record = next(row for row in manifest["role_inputs"] if row["request_sha256"] == old_sha)
    record.update(decision_frame=1, request_sha256=ref["sha256"],
                  prompt_sha256=sha256(old_request["prompt"].encode("utf-8")).hexdigest())
    arm["evidence"]["input_manifest"] = fixture.fixture.put(root, manifest_ref["path"], manifest)
    def policy_change(trace):
        call = trace["records"][1]
        call.update(frame=1, proposed_frame=1, model_queried=True, model_query_frame=1,
                    request_sha256=query["request_sha256"], action_source="model_query")
        call["decision_record"]["frame"] = 1
    fixture.rewrite_capture(root, sample, cfg, "policy_decisions", policy_change)
    fixture.rewrite_capture(root, sample, cfg, "policy_decisions", lambda trace: trace["records"].pop(2))
    def submission_change(trace):
        record = trace["records"][1]
        record.update(submit_frame=1, eligible_frame=2)
        for snapshot in (record["before"], record["after"]):
            snapshot["frame"] = 1
            snapshot["active_intent"]["age_frames"] = 0
        item = record["after"]["pending_intents"][0]
        item["intent"]["proposed_frame"] = 1
        item.update(eligible_frame=2, delay_frames=1)
        trace["records"] = [row for row in trace["records"] if row.get("status") != "no_op"]
        trace["coverage"][2]["submit_called"] = False
    fixture.rewrite_capture(root, sample, cfg, "scheduler_submissions", submission_change)
    fixture.rewrite_capture(root, sample, cfg, "scheduler_frames", lambda trace: trace["frames"][2].update(
        pending_intents=[{"intent": {"actor_id": "ped", "intent_id": "intent-now", "sequence": 2,
                                      "action": "STOP", "proposed_frame": 1}, "eligible_frame": 2, "delay_frames": 1}]))
    def frame_change(frames):
        frames[2]["execution"]["ped"].update(active_intent="WAIT", active_intent_id="intent-past")
        frames[3]["execution"]["ped"].update(active_intent="STOP", active_intent_id="intent-now")
    fixture.rewrite_physics(root, sample, cfg, frame_change)
    fixture.bind_model_evidence(root, sample, cfg)
    group = audit.audit({"samples": [sample]}, cfg, root)["groups"][0]
    return {"schema_version": "b100.synthetic_activation_frame_counterexample.v1", "input_kind": "synthetic_only",
            "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest(), "actor": "ped",
            "proposed_frame": 1, "eligible_frame": 2, "claimed_effective_frame": 2,
            "frame_2_active_intent": "intent-past", "frame_3_active_intent": "intent-now",
            "issued_frame": 3, "readback_frame": 4, "episode_valid": group["episodes"][0]["valid"],
            "permission_status": group["episodes"][0]["permission_status"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-file", type=Path, default=Path(__file__).resolve().parents[1] / "audit_bundle.py")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location("b100_activation_audit", args.audit_file)
    audit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(audit)
    with tempfile.TemporaryDirectory() as directory:
        result = reproduce(audit, Path(directory))
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
