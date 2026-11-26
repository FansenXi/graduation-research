"""Verify frozen inputs, upstream receipts, result semantics, tests and CPU replay."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import evaluate as ev

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def require(value, message):
    if not value:
        raise AssertionError(message)


def main():
    checks = []
    def record(name, ok=True):
        require(ok, name)
        checks.append(name)

    for name in ("freeze_v2.json", "diagnosis_freeze.json", "actuation_freeze.json"):
        frozen = ev.read_json(BATCH/"records"/name)
        for path, expected in frozen["inputs"].items():
            record(f"{name}:{path}", ev.digest(BATCH/path) == expected)
    old_freeze = ev.read_json(BATCH/"records/freeze_v1.json")
    record("first_failed_source_preserved", ev.digest(BATCH/"records/failed_run_01/evaluate.py") == old_freeze["inputs"]["tools/evaluate.py"])

    evaluation = ev.read_json(BATCH/"results/evaluation.json")
    diagnosis = ev.read_json(BATCH/"results/failure_diagnosis.json")
    actuation = ev.read_json(BATCH/"results/actuation_audit.json")
    evidence = ev.read_json(BATCH/"results/evidence_frames.json")
    groups = [("v3", evaluation["sources"]),
              ("v1", {evaluation["additional_component_fault_example"]["case"]: evaluation["additional_component_fault_example"]["sources"]})]
    source_files = 0
    for version, cases in groups:
        run = f"n07_temporal_holdout_{version}"
        raw = ROOT/f"batches/B052_n07_temporal_holdout_20261103/records/raw/{run}"
        receipt = ROOT/f"batches/B052_n07_temporal_holdout_20261103/records/receipts/{run}/raw_manifest.json"
        manifest = {entry["path"]: entry for entry in ev.read_json(receipt)}
        for sources in cases.values():
            for source in sources.values():
                path = ROOT/source["path"]
                relative = path.relative_to(raw).as_posix()
                expected = manifest[relative]
                record(f"upstream:{version}:{relative}", ev.digest(path) == source["sha256"] == expected["sha256"] and path.stat().st_size == expected["bytes"])
                source_files += 1
    record("27_original_files_match_archived_receipts", source_files == 27)

    pairs = {p["case_id"]: p for p in evaluation["pairs"]}
    record("all_four_common_prefixes_match", len(pairs) == 4 and all(p["prefix"]["matches"] and p["prefix"]["canonical_hashes_identical"] for p in pairs.values()))
    expected = {"belief_hold_s7301__belief_reactive_s7301": (63, 104, "complete", "mutual_wait"),
                "belief_hold_s9203__belief_reactive_s9203": (82, 97, "single_actor_timeout", "mutual_wait"),
                "rule_hold_s7301__rule_reactive_s7301": (63, 109, "complete", "complete"),
                "rule_hold_s9203__rule_reactive_s9203": (None, None, "complete", "complete")}
    for name, (command, response, baseline_outcome, intervention_outcome) in expected.items():
        p = pairs[name]
        record(f"pair_result:{name}", (p["first_command_difference_frame"], p["opponent_response"]["first_frame"],
               p["baseline_outcome"]["class"], p["intervention_outcome"]["class"]) == (command, response, baseline_outcome, intervention_outcome))
        record(f"pair_readback:{name}", (all(x["confirmed"] for x in p["command_readback"].values()) if command is not None
               else not p["intervention_effective"] and p["opponent_response"]["observed"] is None))
        record(f"response_frame_present:{name}", ("opponent_response" in evidence[name]) == (response is not None))

    actual = {p["case_id"]: p for p in actuation["pairs"]}
    for name, frame in (("belief_hold_s7301__belief_reactive_s7301", 67),
                        ("belief_hold_s9203__belief_reactive_s9203", 86),
                        ("rule_hold_s7301__rule_reactive_s7301", 67)):
        record(f"ego_actual_motion:{name}", actual[name]["first_ego_physical_difference_at_threshold"]["frame"] == frame)
    record("safety_events_separately_counted", len(actuation["safety_events"]) == 8 and all(v["total_events"] == 0 for v in actuation["safety_events"].values()))
    stage = {s["case"]: s for s in diagnosis["terminal_wait_stage_evidence"]}
    record("s7301_ranking_evidence", stage["belief_reactive_s7301"]["first_comparable_decision_frame"] == 545
           and stage["belief_reactive_s7301"]["decision_witness"]["stage_observations"]["final_goal_proceed_candidate_count"] == 3)
    record("s9203_candidate_goal_evidence", stage["belief_reactive_s9203"]["first_comparable_decision_frame"] == 210
           and stage["belief_reactive_s9203"]["decision_witness"]["stage_observations"]["final_goal_proceed_candidate_count"] == 0)
    record("prediction_not_mistaken_for_causal_verdict", all("not assessed" in s["prediction_witness"]["verdict"] for s in stage.values()))
    record("blocked_event_separate_from_terminal_outcome", diagnosis["transient_motion_obstruction"]["first_blocked_frame"] == 472
           and pairs["belief_hold_s7301__belief_reactive_s7301"]["intervention_outcome"]["class"] == "mutual_wait")
    record("archived_component_fault_separate", evaluation["additional_component_fault_example"]["outcome"]["class"] == "component_fault"
           and evaluation["additional_component_fault_example"]["fault_frame_reported_by_summary"] == 551)
    record("unobserved_counterfactuals_explicit", bool(evaluation["missing_fields"]) and bool(diagnosis["missing_to_attribute_cause"]))
    fields = ev.read_json(BATCH/"configs/evaluation_fields.json")
    record("field_proposal_distinguishes_no_trigger_and_no_response",
           {"intervention_not_triggered", "no_threshold_crossing_within_window", "insufficient_data"}
           <= set(fields["pair"]["response_status_values"]))
    report = (BATCH/"report.md").read_text(encoding="utf-8")
    links = re.findall(r"\]\(([^)]+)\)", report)
    record("report_links_resolve", bool(links) and all((BATCH/link).is_file() for link in links))

    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    tests = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", str(BATCH/"tools"), "-p", "test_*.py", "-v"],
                           cwd=ROOT, text=True, capture_output=True, encoding="utf-8", env=env)
    (BATCH/"records/unit_tests.txt").write_text(tests.stdout+tests.stderr, encoding="utf-8")
    record("8_boundary_tests", tests.returncode == 0 and "Ran 8 tests" in tests.stderr)

    # All three tools are deterministic and only rewrite this batch's result files.
    result_paths = [BATCH/"results"/p for p in ("evaluation.json", "evidence_frames.json", "failure_diagnosis.json", "actuation_audit.json")]
    before = {p.name: ev.digest(p) for p in result_paths}
    replay = []
    for script in ("evaluate.py", "diagnose.py", "actuation_audit.py"):
        run = subprocess.run([sys.executable, str(BATCH/"tools"/script)], cwd=ROOT, text=True,
                             capture_output=True, encoding="utf-8", env=env)
        require(run.returncode == 0, f"replay {script}: {run.stderr}")
        replay.append({"script": script, "exit_code": run.returncode, "stdout": run.stdout.strip()})
    after = {p.name: ev.digest(p) for p in result_paths}
    record("four_results_byte_identical_after_cpu_replay", before == after)
    result = {"schema": "n08.delivery_verification.v1", "status": "passed", "checks_passed": len(checks),
              "checks": checks, "original_files_verified_against_upstream_receipts": source_files,
              "unit_test_count": 8, "cpu_replay": replay, "result_sha256": after,
              "tests_log": "records/unit_tests.txt"}
    (BATCH/"records/verification.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"status": "passed", "checks_passed": len(checks), "original_files": source_files,
                      "unit_tests": 8, "byte_identical_replay_results": len(after)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
