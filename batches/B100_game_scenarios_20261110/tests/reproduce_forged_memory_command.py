"""Reproduce a forged memory command/readback ID using synthetic fixtures only."""
import argparse
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import tempfile

import test_memory_permission as fixture


def reproduce(audit, root):
    fixture.fixture.audit_mod = audit
    sample, cfg = fixture.make_memory_case(root)
    def forge(trace):
        trace["events"][0]["command"]["command_id"] = "fabricated-command"
        feedback = trace["events"][0]["feedback"]
        if "adapter_associated_command_id" in feedback:
            feedback["adapter_pending_command_id"] = "fabricated-command"
            feedback["adapter_associated_command_id"] = "fabricated-command"
        else:
            feedback["applied_command_id"] = "fabricated-command"
    fixture.rewrite_capture(root, sample, cfg, "execution", forge)
    group = audit.audit({"samples": [sample]}, cfg, root)["groups"][0]
    return {"schema_version": "b100.synthetic_forged_memory_command.v1",
            "input_kind": "synthetic_physical_shaped_test_fixture", "decision_actor": "ped", "decision_frame": 5,
            "original_command_id": "command-past", "forged_command_and_feedback_id": "fabricated-command",
            "execution_receipt_and_test_anchor_rebound": True,
            "first_episode_valid": group["episodes"][0]["valid"],
            "first_permission_status": group["episodes"][0]["permission_status"],
            "paired_precheck": group["paired_precheck"], "safe_baseline_precheck": group["safe_baseline_precheck"],
            "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-file", type=Path, default=Path(__file__).resolve().parents[1] / "audit_bundle.py")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    spec = importlib.util.spec_from_file_location("b100_forged_command_audit", args.audit_file)
    audit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(audit)
    with tempfile.TemporaryDirectory() as directory:
        result = reproduce(audit, Path(directory))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
