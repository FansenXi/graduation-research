"""Run production v2 on two synthetic public-schema sources and phase cases."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import development_behavior_v2 as v2
import test_development_behavior as fixture
import test_development_behavior_v2 as cases
from test_secure_development_input import synthetic_dir


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists() or not args.out.resolve().is_relative_to(BASE):
        raise ValueError("output must be a new B100 path")
    with synthetic_dir() as root:
        first = fixture.write_source(root, fixture.SID, fixture.rows(fixture.SID))
        data = fixture.rows(fixture.OTHER_SID)
        for i, row in enumerate([row for row in data if row["track_id"] == "ped-1"]):
            row["object_category"] = 1 if i % 2 == 0 else 2
        second = fixture.write_source(root, fixture.OTHER_SID, data)
        base = fixture.protocol()
        base.update(expected_source_count=2, expected_heldout_count=1)
        cfg = cases.config()
        manifest = {"sample_count": 2, "scenarios": [first, second]}
        catalog = {"candidate_sources": [{"source_id": fixture.HELD_SID}], "behavior_inspected": False}
        inputs = [(record, (root / record["files"]["tracks"]["relative_path"]).read_bytes()) for record in (first, second)]
        report, pairs = v2.analyze(manifest, catalog, base, cfg, cases.SyntheticGuard(inputs), "synthetic-anchor")
        if not report["complete"] or len(pairs) != 2 or report["category_issues"].get("multiple_values") != 1:
            raise AssertionError("synthetic source quality or unknown-category handling failed")
        results = []
        for case in cases.cases()["phase_sequence_cases"]:
            def convert(rows):
                return [{"state": state, "start_frame": start, "end_frame": end} for state, start, end in rows]
            actual = v2.phase_candidates(convert(case["vehicle"]), convert(case["other"]), cfg)
            selected = {key: actual[key] for key in ("loose", "vehicle_sequence", "both_sequences")}
            if selected != case["expected"]:
                raise AssertionError("synthetic phase mismatch: " + case["name"])
            results.append({"name": case["name"], "actual": selected})
        output = {"schema_version": "b100.development_behavior_v2_implementation_check.v1", "input_kind": "synthetic_only",
                  "protocol_sha256": v2.PROTOCOL_SHA256,
                  "producer_path_sha256_after_import": sha256(Path(v2.__file__).read_bytes()).hexdigest(),
                  "base_producer_path_sha256_after_import": sha256(Path(v2.v1.__file__).read_bytes()).hexdigest(),
                  "loaded_code_identity": "trusted_host_assumption_not_verified_from_loaded_bytes",
                  "completed_sources": report["completed_sources"], "failed_sources": report["failed_sources"],
                  "category_issues": report["category_issues"], "quality_overall": report["quality_overall"],
                  "pair_flow": report["pair_flow"], "candidate_summary": report["candidate_summary"],
                  "phase_cases": results, "development_behavior_inspected": False, "heldout_behavior_inspected": False,
                  "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(output, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({"synthetic_sources": output["completed_sources"], "phase_cases": len(results),
                      "producer_path_sha256_after_import": output["producer_path_sha256_after_import"]}))


if __name__ == "__main__":
    main()
