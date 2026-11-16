"""Replay initialization and terminal-call controls in synthetic fixtures."""
import argparse
import copy
from hashlib import sha256
import json
from pathlib import Path
import tempfile

import test_memory_permission as fixture
import test_v8_audit_regressions as helpers


def initialization(mismatch):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        sample, cfg = fixture.make_memory_case(root, initialized=True)
        if mismatch:
            for index, arm in enumerate(sample["arms"]):
                arm["frames"][5]["execution"]["ped"].update(active_intent="STOP", active_intent_id="intent-foreign",
                                                                active_intent_sequence=1)
                arm["evidence"]["physics_trace"] = fixture.fixture.put(root, arm["evidence"]["physics_trace"]["path"], arm["frames"])
                helpers.reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
                    physics_trace_sha256=arm["evidence"]["physics_trace"]["sha256"]))
        group = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
        return {"case": "initialization_physics_mismatch" if mismatch else "initialization_consistent",
                "permission_status": [row["permission_status"] for row in group["episodes"]],
                "paired_precheck": group["paired_precheck"], "safe_baseline_precheck": group["safe_baseline_precheck"]}


def terminal_prefix():
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        sample, cfg = fixture.make_memory_case(root)
        audit = fixture.fixture.audit_mod
        results = []
        for arm in sample["arms"]:
            receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_bytes())
            capture = receipt["role_memory_captures"][0]
            policy = json.loads((root / capture["policy_decisions"]["path"]).read_bytes())
            submissions = json.loads((root / capture["scheduler_submissions"]["path"]).read_bytes())
            call = copy.deepcopy(next(item for item in policy["records"] if item["frame"] == 1))
            submission = next(item for item in submissions["records"] if item["submit_frame"] == 1)
            active_cached = audit.verify_captured_policy_call(call, submission, "ped", 1, arm, sample, root)
            for frame in arm["frames"][1:]:
                frame["execution"]["ped"]["own_task_status"] = "terminated"
            arm["decisions"] = [item for item in arm["decisions"] if item["decision_frame"] < 1]
            terminal_cached = audit.verify_captured_policy_call(call, submission, "ped", 1, arm, sample, root)
            call.update(action_source="fallback_terminal", own_speed_mps=0.0, task_status="terminated")
            terminal_fallback = audit.verify_captured_policy_call(call, submission, "ped", 1, arm, sample, root)
            results.append({"active_cached": active_cached, "terminal_cached": terminal_cached,
                            "terminal_fallback": terminal_fallback})
        return {"case": "terminal_policy_prefix", "scope": "local_call_with_persistent_terminal_status", "arms": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    records = [initialization(False), initialization(True), terminal_prefix()]
    if (not records[0]["paired_precheck"] or not records[0]["safe_baseline_precheck"]
            or records[1]["paired_precheck"] or records[1]["safe_baseline_precheck"]
            or any(row != {"active_cached": True, "terminal_cached": False, "terminal_fallback": True}
                   for row in records[2]["arms"])):
        raise AssertionError("unexpected synthetic replay result")
    audit = fixture.fixture.audit_mod
    result = {"schema_version": "b100.v9_independent_counterexamples.v1", "input_kind": "synthetic_only",
              "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest(), "cases": records,
              "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    print(json.dumps({"cases": len(records), "producer_sha256": result["audit_producer_sha256"]}))


if __name__ == "__main__":
    main()
