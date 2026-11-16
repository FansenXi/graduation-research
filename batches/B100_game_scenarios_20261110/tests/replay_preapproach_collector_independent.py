"""Replay synthetic collection cases against an exact committed center version."""
import argparse
from copy import deepcopy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[3]
PREFIX = "batches/B100_game_scenarios_20261110/"
SOURCE_NAMES = ("preapproach_calibration_collect.py", "preapproach_calibration_dispatch.py",
                "road_probe_dispatch.py", "tests/test_preapproach_calibration_collect_cpu.py")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    commit = subprocess.check_output(["git", "rev-parse", "--verify", args.source_commit + "^{commit}"],
                                     cwd=ROOT, text=True).strip()
    observations = []
    with tempfile.TemporaryDirectory(prefix="b100_collector_review_") as temp:
        batch = Path(temp) / "batch"
        hashes = {}
        for name in SOURCE_NAMES:
            raw = subprocess.check_output(["git", "show", commit + ":" + PREFIX + name], cwd=ROOT)
            path = batch / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
            hashes[name] = hashlib.sha256(raw).hexdigest()
        sys.path.insert(0, str(batch))
        spec = importlib.util.spec_from_file_location("center_collection_fixture", batch / SOURCE_NAMES[-1])
        fixture = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fixture)
        collect = fixture.collect

        def fresh():
            data = fixture.make_receipt()
            cleanup = json.loads(data[-1]["run/renderer_cleanup.json"])
            cleanup["targets"][0]["forced"] = False
            fixture.replace_artifact(data[-1], "renderer_cleanup.json", json.dumps(cleanup).encode())
            return data

        def verify(data):
            run, cfg, manifest, frozen, files = data
            with patch.object(collect.dispatch, "frozen_batch", return_value=(cfg, manifest, frozen, {})):
                return collect.verify(run, files)[0]

        def check(name, data, expected):
            try:
                result = verify(data)
                observed, detail = result["status"], None
            except Exception as exc:
                observed, detail = "rejected", type(exc).__name__ + ": " + str(exc)
            observations.append({"case": name, "expected": expected, "observed": observed,
                                 "passed": observed == expected, "detail": detail})

        check("complete successful case", fresh(), "passed")
        for episode_name in collect.EPISODE_FILES:
            data = fresh()
            case = data[2]["runs"][2]["run_id"]
            fixture.remove_artifact(data[-1], f"cases/{case}/{case}/{episode_name}")
            check("successful case missing " + episode_name, data, "rejected")

        data = fresh()
        for item in data[2]["runs"]:
            for episode_name in collect.EPISODE_FILES:
                case = item["run_id"]
                fixture.remove_artifact(data[-1], f"cases/{case}/{case}/{episode_name}")
        check("successful cases missing all 98 episode files", data, "rejected")

        for field, value in (("status", "failed"), ("fault", {"type": "RuntimeError"}),
                             ("cli_exit_code", 1), ("config_sha256", "wrong")):
            data = fresh()
            summary = json.loads(data[-1]["run/pilot_summary.json"])
            summary["cases"][2][field] = value
            fixture.replace_artifact(data[-1], "pilot_summary.json", json.dumps(summary).encode())
            check("batch disagrees on " + field, data, "rejected")

        for name in ("status.json", "renderer_cleanup.json"):
            for field in ("error", "cleanup_error"):
                data = fresh()
                value = json.loads(data[-1]["run/" + name])
                value[field] = "synthetic failure"
                fixture.replace_artifact(data[-1], name, json.dumps(value).encode())
                check(name + " contradicts success with " + field, data, "rejected")

        for name, mutate in (
                ("target error", lambda value: value["targets"][0].update(error="failed")),
                ("target invalid forced flag", lambda value: value["targets"][0].update(forced="false")),
                ("duplicate target PID", lambda value: value["targets"].append(deepcopy(value["targets"][0])))):
            data = fresh()
            value = json.loads(data[-1]["run/renderer_cleanup.json"])
            mutate(value)
            fixture.replace_artifact(data[-1], "renderer_cleanup.json", json.dumps(value).encode())
            check(name, data, "rejected")

        data = fresh()
        item, files = data[2]["runs"][2], data[-1]
        case = item["run_id"]
        fault = {"stage": "world_reset", "type": "RuntimeError", "message": "Spawn failed because of collision"}
        pilot = {"status": "failed", "fault": fault, "episodes": [{"episode_id": case,
                 "frame_count": 0, "task_outcome": "incomplete", "fault": fault}]}
        fixture.replace_artifact(files, f"cases/{case}/pilot_summary.json", json.dumps(pilot).encode())
        summary = json.loads(files["run/pilot_summary.json"])
        summary["cases"][2].update(status="failed", cli_exit_code=1, fault=fault)
        fixture.replace_artifact(files, "pilot_summary.json", json.dumps(summary).encode())
        for episode_name in collect.EPISODE_FILES:
            fixture.remove_artifact(files, f"cases/{case}/{case}/{episode_name}")
        check("spawn collision with partial evidence", data, "passed")
        with patch.object(collect, "BATCH", Path(temp) / "saved"):
            collect.BATCH.mkdir()
            target = collect.save(data[0], files, data[2])
        observations.append({"case": "partial failure preserved on disk", "expected": True,
                             "observed": (target / case / "pilot_summary.json").is_file()
                             and not (target / case / case / "steps.jsonl").exists(),
                             "detail": None})
        observations[-1]["passed"] = observations[-1]["observed"] is True

    report = {"schema_version": "b100.preapproach_collector_independent_replay.v1",
              "source_commit": commit, "source_sha256": hashes,
              "status": "passed" if all(item["passed"] for item in observations) else "findings",
              "checks": observations, "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0,
              "scope": "Synthetic collector inputs and mocked committed-source loader only."}
    with args.out.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(report, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(json.dumps({"status": report["status"], "checks": len(observations),
                      "findings": [item for item in observations if not item["passed"]]}, ensure_ascii=False))
    return int(report["status"] != "passed")


if __name__ == "__main__":
    raise SystemExit(main())
