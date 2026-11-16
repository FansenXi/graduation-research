"""Replay independent-audit counterexamples in both synthetic arms."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import tempfile

import test_memory_permission as fixture
import test_v8_audit_regressions as cases


def run_case(name, mutation=None):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        sample, cfg = fixture.make_memory_case(root)
        if mutation:
            mutation(root, sample, cfg)
        group = fixture.fixture.audit_mod.audit({"samples": [sample]}, cfg, root)["groups"][0]
        return {"case": name, "episode_valid": [row["valid"] for row in group["episodes"]],
                "permission_status": [row["permission_status"] for row in group["episodes"]],
                "paired_precheck": group["paired_precheck"], "safe_baseline_precheck": group["safe_baseline_precheck"]}


def raw_change(frame, raw):
    def apply(root, sample, cfg):
        for index, arm in enumerate(sample["arms"]):
            next(row for row in arm["decisions"] if row["decision_frame"] == frame)["raw_output"] = raw
            arm["evidence"]["decisions"] = fixture.fixture.put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
            cases.reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
                model_decisions_sha256=arm["evidence"]["decisions"]["sha256"]))
    return apply


def cross_stream(root, sample, cfg):
    for index, arm in enumerate(sample["arms"]):
        arm["frames"][2]["execution"]["ped"].update(active_intent="STOP", active_intent_id="intent-now", active_intent_sequence=2)
        arm["evidence"]["physics_trace"] = fixture.fixture.put(root, arm["evidence"]["physics_trace"]["path"], arm["frames"])
        cases.reanchor(root, sample, cfg, index, lambda receipt: receipt["role_memory_captures"][0].update(
            physics_trace_sha256=arm["evidence"]["physics_trace"]["sha256"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    records = [run_case("baseline"),
        run_case("due_3_activates_3", lambda r, s, c: [cases.shift_submission(r, s, c, i, 3) for i in range(2)]),
        run_case("due_2_remains_pending", lambda r, s, c: [cases.shift_submission(r, s, c, i, 2) for i in range(2)]),
        run_case("long_due_53_activates_53", lambda r, s, c: [cases.extend_pending_to_frame_53(r, s, c, i, 53) for i in range(2)]),
        run_case("due_2_pending_51_frames", lambda r, s, c: [cases.extend_pending_to_frame_53(r, s, c, i, 2) for i in range(2)]),
        run_case("raw_cached_mismatch", raw_change(0, '{"action":"PROCEED"}')),
        run_case("raw_direct_mismatch", raw_change(2, '{"action":"PROCEED"}')),
        run_case("raw_unknown_mislabeled_valid", raw_change(2, '{"action":"UNKNOWN"}')),
        run_case("scheduler_physics_mismatch", cross_stream)]
    for record in records:
        expected = record["case"] in ("baseline", "due_3_activates_3", "long_due_53_activates_53")
        if record["paired_precheck"] != expected or record["safe_baseline_precheck"] != expected:
            raise AssertionError("unexpected counterexample result: " + record["case"])
    audit = fixture.fixture.audit_mod
    result = {"schema_version": "b100.v8_independent_counterexamples.v1", "input_kind": "synthetic_only",
              "audit_producer_sha256": sha256(Path(audit.__file__).read_bytes()).hexdigest(), "cases": records,
              "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    print(json.dumps({"case_count": len(records), "producer_sha256": result["audit_producer_sha256"]}))


if __name__ == "__main__":
    main()
