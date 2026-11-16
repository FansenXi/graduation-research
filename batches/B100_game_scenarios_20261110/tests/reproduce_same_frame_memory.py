"""Reproduce a same-frame pre-decision proposal using synthetic fixtures only."""
import argparse
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import tempfile

import test_memory_permission as fixture


def reproduce(audit, root):
    fixture.fixture.audit_mod = audit
    sample, cfg = fixture.make_memory_case(root, waiting=True)
    for index, arm in enumerate(sample["arms"]):
        decision = arm["decisions"][0]
        request = json.loads((root / decision["request_path"]).read_text(encoding="utf-8"))
        memory = {key: request["fields"][key] for key in audit.MEMORY_FIELDS if key in request["fields"]}
        memory["own_action_state"]["proposed_frame"] = 5
        fixture.rebind_request(arm, root, memory)
        ref = arm["evidence"]["runtime_receipt"]
        receipt = json.loads((root / ref["path"]).read_text(encoding="utf-8"))
        capture = receipt["role_memory_captures"][0]
        snap_ref = capture["snapshot"]
        snapshot = json.loads((root / snap_ref["path"]).read_text(encoding="utf-8"))
        snapshot["fields"]["own_action_state"]["proposed_frame"] = 5
        snapshot["scheduler"]["active"]["proposed_frame"] = 5
        capture["snapshot"] = fixture.fixture.put(root, snap_ref["path"], snapshot)
        updated = fixture.fixture.put(root, ref["path"], receipt)
        arm["evidence"]["runtime_receipt"] = updated
        cfg["trusted_memory_receipts"][index]["runtime_receipt_sha256"] = updated["sha256"]
    group = audit.audit({"samples": [sample]}, cfg, root)["groups"][0]
    return {"schema_version": "b100.synthetic_same_frame_memory.v1",
            "input_kind": "synthetic_physical_shaped_test_fixture", "decision_actor": "ped", "decision_frame": 5,
            "proposed_frame": 5, "effective_frame": 5, "phase": "awaiting_readback",
            "request_snapshot_receipt_and_test_anchor_rebound": True,
            "episode_valid": [x["valid"] for x in group["episodes"]],
            "permission_status": [x["permission_status"] for x in group["episodes"]],
            "paired_precheck": group["paired_precheck"], "safe_baseline_precheck": group["safe_baseline_precheck"],
            "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-file", type=Path, default=Path(__file__).resolve().parents[1] / "audit_bundle.py")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    spec = importlib.util.spec_from_file_location("b100_same_frame_audit", args.audit_file)
    audit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(audit)
    with tempfile.TemporaryDirectory() as directory:
        result = reproduce(audit, Path(directory))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
