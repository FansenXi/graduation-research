"""Reproduce the future-memory counterexample using synthetic physical-shaped fixtures only."""
import argparse
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import tempfile

import test_b100 as fixture


def reproduce(audit, root):
    fixture.audit_mod = audit
    sample = fixture.make_physical(fixture.synthetic_sample(), root)
    event = {"action": "STOP", "phase": "executing", "proposed_frame": 6, "effective_frame": 7}
    for arm in sample["arms"]:
        decision = arm["decisions"][0]
        request = json.loads((root / decision["request_path"]).read_text(encoding="utf-8"))
        request["fields"]["own_action_state"] = dict(event)
        request["fields"]["executed_action_history"] = [dict(event)]
        decision["input_fields"] += ["own_action_state", "executed_action_history"]
        request["prompt"] = audit.render_visual_prompt(request["actor"], request["decision_frame"], request["fields"])
        ref = fixture.put(root, decision["request_path"], request)
        decision["request_sha256"] = ref["sha256"]
        arm["evidence"]["decisions"] = fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
        old = arm["evidence"]["input_manifest"]
        manifest = json.loads((root / old["path"]).read_text(encoding="utf-8"))
        manifest["role_inputs"][0]["request_sha256"] = ref["sha256"]
        manifest["role_inputs"][0]["prompt_sha256"] = sha256(request["prompt"].encode("utf-8")).hexdigest()
        arm["evidence"]["input_manifest"] = fixture.put(root, old["path"], manifest)
    group = audit.audit({"samples": [sample]}, fixture.CFG, root)["groups"][0]
    return {"schema_version": "b100.synthetic_future_memory_counterexample.v1",
            "input_kind": "synthetic_physical_shaped_test_fixture", "decision_actor": "ped", "decision_frame": 5,
            "inserted_event_in_both_memory_fields_and_arms": event, "prompt_request_and_manifest_hashes_rebound": True,
            "episode_valid": [row["valid"] for row in group["episodes"]],
            "permission_status": [row.get("permission_status") for row in group["episodes"]],
            "paired_precheck": group["paired_precheck"], "safe_baseline_precheck": group["safe_baseline_precheck"],
            "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-file", type=Path, default=Path(__file__).resolve().parents[1] / "audit_bundle.py")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    spec = importlib.util.spec_from_file_location("b100_counterexample_audit", args.audit_file)
    audit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(audit)
    with tempfile.TemporaryDirectory() as directory:
        result = reproduce(audit, Path(directory))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
