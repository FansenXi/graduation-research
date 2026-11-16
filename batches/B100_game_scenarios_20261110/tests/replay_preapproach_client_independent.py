"""Replay synthetic participant cleanup and abort cases for a committed client."""
import argparse
from copy import deepcopy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types


ROOT = Path(__file__).resolve().parents[3]
SOURCE = "batches/B100_game_scenarios_20261110/preapproach_calibration_client.py"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    commit = subprocess.check_output(["git", "rev-parse", "--verify", args.source_commit + "^{commit}"],
                                     cwd=ROOT, text=True).strip()
    raw = subprocess.check_output(["git", "show", commit + ":" + SOURCE], cwd=ROOT)
    observations = []
    with tempfile.TemporaryDirectory(prefix="b100_client_review_") as temp:
        temp = Path(temp)
        source = temp / "preapproach_calibration_client.py"
        source.write_bytes(raw)
        package = types.ModuleType("trajectory_game")
        cli = types.ModuleType("trajectory_game.cli")
        cli.main = lambda *args: None
        sys.modules["trajectory_game"] = package
        sys.modules["trajectory_game.cli"] = cli
        spec = importlib.util.spec_from_file_location("center_client_under_review", source)
        client = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(client)

        run_id = "case_00"
        target = temp / "case"
        episode = target / run_id
        episode.mkdir(parents=True)
        record_path = episode / "carla_cleanup.json"
        world_path = episode / "carla_world.json"
        cleanup = {"owned_actor_ids": ["11", "12", "13"], "destroyed_actor_ids": ["11", "12", "13"],
                   "errors": [], "world_ticks_requested": 0}
        summary = {"status": "passed", "fault": None, "episodes": [{"episode_id": run_id, "fault": None,
                   "frame_count": 121, "task_outcome": "timeout", "artifact_manifest": {"cleanup": cleanup}}]}
        record = {"status": "passed", "requested_world_tick": False, "owned_actor_ids": [11, 12, 13],
                  "errors": [], "remaining_actor_ids": [], "absence_rpc": {
                      str(value): "unable to destroy actor: not found" for value in (11, 12, 13)}}
        world = {"map": "Town10HD_Opt", "origin_xyz_m": [0., 0., 0.], "yaw_rad": 0.,
                 "axes": [[1., 0.], [0., 1.]], "first_native_frame": 100,
                 "client_version": "0.9.15", "server_version": "0.9.15",
                 "actor_ids": {"ego": 11, "ped_01": 12},
                 "blueprints": {"ego": "vehicle.lincoln.mkz_2020", "ped_01": "walker.pedestrian.0001"}}
        world_path.write_text(json.dumps(world), encoding="utf-8")

        def cleanup_check(name, change, expected):
            value, receipt = deepcopy(summary), deepcopy(record)
            change(value, receipt)
            record_path.write_text(json.dumps(receipt), encoding="utf-8")
            try:
                actual = client._cleanup_ok(value, target, run_id)
                detail = None
            except Exception as exc:
                actual, detail = "error", type(exc).__name__ + ": " + str(exc)
            observations.append({"case": name, "expected": expected, "observed": actual,
                                 "passed": actual is expected, "detail": detail})

        cleanup_check("matching participant cleanup", lambda value, receipt: None, True)
        for name, change in (
                ("raw failed", lambda value, receipt: receipt.update(status="failed")),
                ("raw world tick", lambda value, receipt: receipt.update(requested_world_tick=True)),
                ("raw cleanup error", lambda value, receipt: receipt.update(errors=["failure"])),
                ("raw actor set differs", lambda value, receipt: receipt.update(owned_actor_ids=[11, 12, 99])),
                ("raw absence missing", lambda value, receipt: receipt.update(absence_rpc={})),
                ("raw absence failure", lambda value, receipt: receipt["absence_rpc"].update({"13": "timeout"})),
                ("raw remaining actor", lambda value, receipt: receipt.update(remaining_actor_ids=[13])),
                ("summary world tick", lambda value, receipt: value["episodes"][0]["artifact_manifest"]["cleanup"].update(world_ticks_requested=1)),
                ("summary cleanup error", lambda value, receipt: value["episodes"][0]["artifact_manifest"]["cleanup"].update(errors=["failure"])),
                ("summary missing destroyed actor", lambda value, receipt: value["episodes"][0]["artifact_manifest"]["cleanup"].update(destroyed_actor_ids=["11", "12"])),
                ("summary duplicate actor", lambda value, receipt: value["episodes"][0]["artifact_manifest"]["cleanup"].update(owned_actor_ids=["11", "12", "12"])),
                ("episode identity differs", lambda value, receipt: value["episodes"][0].update(episode_id="other"))):
            cleanup_check(name, change, False)
        for name, actor_ids in (("world actor not owned", {"ego": 11, "ped_01": 99}),
                                ("world duplicated actor", {"ego": 11, "ped_01": 11}),
                                ("world missing actor", {"ego": 11}),
                                ("world unexpected actor", {"ego": 11, "ped_01": 12, "other": 13}),
                                ("world invalid actor", {"ego": 11, "ped_01": 0})):
            record_path.write_text(json.dumps(record), encoding="utf-8")
            changed_world = deepcopy(world)
            changed_world["actor_ids"] = actor_ids
            world_path.write_text(json.dumps(changed_world), encoding="utf-8")
            actual = client._cleanup_ok(summary, target, run_id)
            observations.append({"case": name, "expected": False, "observed": actual,
                                 "passed": actual is False, "detail": None})
        world_path.unlink()
        actual = client._cleanup_ok(summary, target, run_id)
        observations.append({"case": "world actor file missing", "expected": False, "observed": actual,
                             "passed": actual is False, "detail": None})
        world_path.write_text(json.dumps(world), encoding="utf-8")
        empty = deepcopy(summary)
        empty_receipt = empty["episodes"][0]["artifact_manifest"]["cleanup"]
        empty_receipt.update(owned_actor_ids=[], destroyed_actor_ids=[])
        spawn_fault = {"stage": "world_reset", "type": "RuntimeError", "message": "Spawn failed because of collision"}
        empty.update(status="failed", fault=spawn_fault)
        empty["episodes"][0]["fault"] = spawn_fault
        record_path.unlink()
        value = client._cleanup_ok(empty, target, run_id)
        observations.append({"case": "spawn collision with no actors needs no raw cleanup file", "expected": True,
                             "observed": value, "passed": value is True, "detail": None})
        empty_success = deepcopy(empty)
        empty_success.update(status="passed", fault=None)
        empty_success["episodes"][0]["fault"] = None
        value = client._cleanup_ok(empty_success, target, run_id)
        observations.append({"case": "successful episode cannot have no owned actors", "expected": False,
                             "observed": value, "passed": value is False, "detail": None})
        missing = client._cleanup_ok(summary, target, run_id)
        observations.append({"case": "missing raw cleanup for owned actors", "expected": False,
                             "observed": missing, "passed": missing is False, "detail": None})

        def run_sequence(kind):
            out = temp / ("run_" + kind)
            out.mkdir()
            prepared = [({"run_id": f"case_{number:02d}", "config_sha256": "synthetic"}, source)
                        for number in range(14)]
            calls = []

            def invoke(argv):
                dest = Path(argv[argv.index("--out") + 1])
                case = dest.name
                calls.append(case)
                dest.mkdir()
                fault = None
                owned = deepcopy(cleanup)
                if case == "case_03" and kind in ("spawn", "unexpected"):
                    message = "Spawn failed because of collision" if kind == "spawn" else "RPC disappeared"
                    fault = {"stage": "world_reset", "type": "RuntimeError", "message": message}
                    if kind == "spawn":
                        owned.update(owned_actor_ids=[], destroyed_actor_ids=[])
                if case == "case_03" and kind == "empty_success":
                    owned.update(owned_actor_ids=[], destroyed_actor_ids=[])
                if owned["owned_actor_ids"]:
                    folder = dest / case
                    folder.mkdir()
                    value = deepcopy(record)
                    if case == "case_03" and kind == "cleanup_failure":
                        value["absence_rpc"] = {}
                    (folder / "carla_cleanup.json").write_text(json.dumps(value), encoding="utf-8")
                    (folder / "carla_world.json").write_text(json.dumps(world), encoding="utf-8")
                pilot = {"status": "failed" if fault else "passed", "fault": fault,
                         "episodes": [{"episode_id": case, "fault": fault,
                                       "frame_count": 0 if fault else 121,
                                       "task_outcome": "incomplete" if fault else "timeout",
                                       "artifact_manifest": {"cleanup": owned}}]}
                code = int(fault is not None)
                if case == "case_03":
                    if kind == "terminal_exit":
                        code = 1
                    elif kind == "terminal_status":
                        pilot["status"] = "failed"
                    elif kind == "terminal_outer_fault":
                        pilot["fault"] = {"type": "RuntimeError", "message": "synthetic"}
                        pilot["episodes"][0]["fault"] = pilot["fault"]
                    elif kind == "terminal_inner_fault":
                        pilot["episodes"][0]["fault"] = {"type": "RuntimeError", "message": "synthetic"}
                    elif kind == "terminal_missing_fault":
                        del pilot["episodes"][0]["fault"]
                    elif kind == "terminal_bool_exit":
                        code = False
                (dest / "pilot_summary.json").write_text(json.dumps(pilot), encoding="utf-8")
                return code

            def health(port):
                return kind != "unhealthy" or len(calls) < 4

            code = client._run_cases(prepared, out, invoke, health, 22600)
            state = json.loads((out / "pilot_summary.json").read_bytes())
            return {"code": code, "status": state["status"], "attempted": len(calls),
                    "unattempted": state["unattempted"],
                    "case_03_preserved": (out / "cases/case_03/pilot_summary.json").is_file()}

        for kind, expected in (("normal", (0, "completed", 14, 0)),
                               ("spawn", (0, "completed", 14, 0)),
                               ("empty_success", (1, "aborted", 4, 10)),
                               ("cleanup_failure", (1, "aborted", 4, 10)),
                               ("unexpected", (1, "aborted", 4, 10)),
                               ("unhealthy", (1, "aborted", 4, 10)),
                               ("terminal_exit", (1, "aborted", 4, 10)),
                               ("terminal_status", (1, "aborted", 4, 10)),
                               ("terminal_outer_fault", (1, "aborted", 4, 10)),
                               ("terminal_inner_fault", (1, "aborted", 4, 10)),
                               ("terminal_missing_fault", (1, "aborted", 4, 10)),
                               ("terminal_bool_exit", (1, "aborted", 4, 10))):
            actual = run_sequence(kind)
            value = (actual["code"], actual["status"], actual["attempted"], actual["unattempted"])
            observations.append({"case": "batch " + kind, "expected": list(expected), "observed": actual,
                                 "passed": value == expected and actual["case_03_preserved"], "detail": None})

    report = {"schema_version": "b100.preapproach_client_independent_replay.v1", "source_commit": commit,
              "source_sha256": hashlib.sha256(raw).hexdigest(),
              "status": "passed" if all(item["passed"] for item in observations) else "findings",
              "checks": observations, "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0,
              "scope": "Synthetic CLI, health and CARLA cleanup data; no server connection."}
    with args.out.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(report, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(json.dumps({"status": report["status"], "checks": len(observations),
                      "findings": [item for item in observations if not item["passed"]]}, ensure_ascii=False))
    return int(report["status"] != "passed")


if __name__ == "__main__":
    raise SystemExit(main())
