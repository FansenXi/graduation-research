"""Reproduce a model output that differs from the submitted policy intent."""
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
    arm = sample["arms"][0]
    decision = next(row for row in arm["decisions"] if row["decision_frame"] == 0)
    decision.update(raw_output='{"action":"STOP"}', output="STOP")
    arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
    fixture.bind_model_evidence(root, sample, cfg)
    group = audit.audit({"samples": [sample]}, cfg, root)["groups"][0]
    return {"schema_version": "b100.synthetic_model_selection_counterexample.v1", "input_kind": "synthetic_only",
            "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest(),
            "actor": "ped", "frame": 0, "model_output": "STOP", "selected_action": "WAIT", "submitted_action": "WAIT",
            "episode_valid": group["episodes"][0]["valid"], "permission_status": group["episodes"][0]["permission_status"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-file", type=Path, default=Path(__file__).resolve().parents[1] / "audit_bundle.py")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location("b100_model_selection_audit", args.audit_file)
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
