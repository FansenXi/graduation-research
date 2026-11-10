"""Recompute archived SimLingo proposals, sensor clocks, candidate choice and control traces."""
import hashlib
import json
import math
import sys
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.dont_write_bytecode = True
BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/"src"))
from trajectory_game.model_adapter import official_speed_proposal


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def control_difference(a, b):
    return {k: abs(float(a[k])-float(b[k])) for k in ("steer", "throttle", "brake")}


def manifest_for(receipt):
    return {r["path"]: r for r in read(receipt)}


def check_archived_file(path, archive_root, manifest, sources):
    rel = path.relative_to(archive_root).as_posix()
    registered = manifest[rel]
    actual = sha(path)
    require(path.stat().st_size == registered["bytes"] and actual == registered["sha256"], f"archive mismatch: {path}")
    sources.append({"path": path.relative_to(ROOT).as_posix(), "bytes": path.stat().st_size, "sha256": actual})


def recompute(points, settings):
    # The runtime function is exercised; the independent expression uses its documented indices.
    p = np.asarray(points, dtype=np.float32)
    require(p.ndim == 2 and len(p) >= 3 and np.isfinite(p).all(), "invalid speed waypoint array")
    runtime = official_speed_proposal(np, p, settings)
    independent = float(np.linalg.norm(p[0]-p[2])*np.float32(2.0))
    require(abs(runtime-independent) <= 1e-7, "runtime and independent formula differ")
    return runtime


def main():
    cfg_path = BATCH/"configs/cpu_audit.json"
    cfg = read(cfg_path)
    pconfig = read(ROOT/cfg["proposal_config"])
    require(pconfig["values"] == {"carla_fps": 20, "data_save_freq": 5, "wp_dilation": 1}, "unexpected historical config")
    require(pconfig["upstream_declared_commit"] == cfg["upstream_commit"], "upstream revision mismatch")
    agent = ROOT/cfg["upstream_agent"]
    require(sha(agent) == cfg["upstream_agent_sha256"], "official agent hash mismatch")
    settings = SimpleNamespace(**pconfig["values"])
    base_root, b37_root = ROOT/cfg["baseline_root"], ROOT/cfg["planning_root"]
    base_manifest, b37_manifest = manifest_for(ROOT/cfg["baseline_receipt"]), manifest_for(ROOT/cfg["planning_receipt"])
    sources, counts, max_error, timestamps = [], Counter(), 0.0, []
    slow_baseline, raw_baseline_example = [], None
    for case in cfg["baseline_cases"]:
        path = base_root/case/"steps.jsonl"
        check_archived_file(path, base_root, base_manifest, sources)
        with path.open(encoding="utf-8") as stream:
            for line in stream:
                row = json.loads(line)
                counts["baseline_frames"] += 1
                points = row["predicted_speed_wps"]
                if points is None:
                    counts["baseline_empty_initial_predictions"] += 1
                    continue
                desired = recompute(points[0], settings)
                counts["baseline_speed_proposals_recomputed"] += 1
                if desired < 0.4:
                    counts["baseline_desired_below_brake_threshold"] += 1
                    require(row["control"]["brake"] >= 0.999, f"low-speed brake mismatch: {case}/{row['step']}")
                    if raw_baseline_example is None:
                        raw_baseline_example = {"case": case, "step": row["step"], "frame": row["frame"],
                                                "waypoint_0": points[0][0], "waypoint_2": points[0][2],
                                                "desired_mps": desired, "official_control": row["control"]}
    sensor_expected = {"rgb_0", "imu", "gps", "speed"}
    witness = None
    compare_threshold = cfg["control_tolerance"]
    long_threshold = cfg["large_longitudinal_difference_threshold"]
    long_differences, representative_filter_diff = [], None
    for episode in sorted(b37_root.glob("vehicle_*")):
        counts["planning_episodes"] += 1
        step_path, plan_path, summary_path = (episode/name for name in ("steps.jsonl", "plans.jsonl", "summary.json"))
        for path in (step_path, plan_path, summary_path):
            check_archived_file(path, b37_root, b37_manifest, sources)
        summary = read(summary_path)
        require({s["id"] for s in summary["sensor_specifications"]} == sensor_expected, "unexpected sensors")
        with step_path.open(encoding="utf-8") as stream:
            rows = [json.loads(line) for line in stream]
        require(len(rows) == summary["steps"], f"row count mismatch: {episode.name}")
        for i, row in enumerate(rows):
            counts["planning_frames"] += 1
            require(row["step"] == i, "episode step gap")
            md = row["model_sensor_metadata"]
            require(set(md) == sensor_expected and all(v["frame"] == row["frame"] for v in md.values()), "sensor frame mismatch")
            counts["sensor_frame_matches"] += 1
            for value in md.values():
                if "timestamp" in value:
                    timestamps.append(abs(value["timestamp"]-row["world_elapsed_seconds"]))
            require(row["action_applies_from_frame"] == row["frame"]+1, "command application frame mismatch")
            prediction = row["model_prediction"]["speed_wps"]
            logged = row["model_proposal_speed_mps"]
            if prediction is None:
                require(i == 0 and logged is None, "unexpected missing proposal")
                counts["planning_empty_initial_predictions"] += 1
            else:
                proposed = recompute(prediction[0], settings)
                error = abs(logged-proposed)
                max_error = max(max_error, error)
                require(error <= 2e-6, "logged proposal mismatch")
                counts["planning_speed_proposals_recomputed"] += 1
            own, model = row["ego_control"], row["model_control"]
            if max(control_difference(own, model).values()) > compare_threshold:
                counts["current_official_vs_shared_command_diff"] += 1
            if i:
                previous = rows[i-1]["ego_control"]
                actual = row["ego_control_at_frame"]
                require(max(control_difference(previous, actual).values()) <= compare_threshold, "previous command/readback mismatch")
                counts["previous_shared_commands_readback"] += 1
            # Agent begins at -1, calls run_step once per recorded frame, and stores a brake
            # control while self.step < 40. From step 41 its prior internal control is the
            # preceding returned control. The internal UKF input was not itself recorded.
            if i >= 41:
                expected_ukf = rows[i-1]["model_control"]
                actual = row["ego_control_at_frame"]
                d = control_difference(expected_ukf, actual)
                longitudinal = max(d["throttle"], d["brake"])
                long_differences.append(longitudinal)
                counts["post_initialization_ukf_inputs_reconstructed"] += 1
                if max(d.values()) > compare_threshold:
                    counts["reconstructed_ukf_input_diff"] += 1
                if longitudinal > long_threshold:
                    counts["reconstructed_ukf_longitudinal_diff_over_005"] += 1
                if representative_filter_diff is None and longitudinal > long_threshold:
                    representative_filter_diff = {"episode": episode.name, "step": i, "frame": row["frame"],
                        "reconstructed_ukf_previous_control": expected_ukf, "actual_applied_control": actual,
                        "longitudinal_difference": longitudinal, "basis": cfg["ukf_input_note"]}
        with plan_path.open(encoding="utf-8") as stream:
            plans = [json.loads(line) for line in stream]
        require(len(plans) == summary["plan_count"], "plan count mismatch")
        for plan in plans:
            counts["planning_queries"] += 1
            row = rows[plan["step"]]
            require(plan["frame"] == row["frame"] and plan["selected"] == row["selected_candidate"], "plan/step mismatch")
            require(abs(plan["model_proposal_speed_mps"]-row["model_proposal_speed_mps"]) <= 2e-6, "plan proposal mismatch")
            options = plan["options"]
            selected = min(options, key=lambda x: x["cost"]["total"])
            require(selected["candidate"]["name"] == plan["selected"], "logged candidate ordering mismatch")
            counts["logged_cost_order_recomputed"] += 1
            model_options = [o for o in options if o["candidate"]["name"] == "model_proposal"]
            if model_options:
                require(len(model_options) == 1, "ambiguous model candidate")
                capped = max(0.0, min(6.0, plan["model_proposal_speed_mps"]))
                require(abs(model_options[0]["candidate"]["target_speed_mps"]-capped) <= 2e-6, "candidate cap mismatch")
                counts["explicit_model_speed_candidates"] += 1
            if plan["selected"] == "model_proposal":
                counts["model_candidate_selected"] += 1
            if episode.name == cfg["witness_episode"] and plan["step"] == cfg["witness_step"]:
                points = row["model_prediction"]["speed_wps"][0]
                witness = {"episode": episode.name, "step": row["step"], "frame": row["frame"],
                    "time_s": row["time_s"], "waypoint_0": points[0], "waypoint_2": points[2],
                    "recomputed_proposal_mps": recompute(points, settings),
                    "logged_proposal_mps": row["model_proposal_speed_mps"],
                    "model_raw_control": row["model_control"], "issued_shared_control": row["ego_control"],
                    "next_frame_shared_readback": rows[plan["step"]+1]["ego_control_at_frame"],
                    "model_sensor_metadata": row["model_sensor_metadata"], "selected": plan["selected"],
                    "options": [{"candidate": o["candidate"]["name"], "target_mps": o["candidate"]["target_speed_mps"],
                                 "logged_total_cost": o["cost"]["total"]} for o in options],
                    "step_log": step_path.relative_to(ROOT).as_posix(), "plan_log": plan_path.relative_to(ROOT).as_posix()}
    require(witness is not None and raw_baseline_example is not None and representative_filter_diff is not None, "missing witnesses")
    require(max(timestamps, default=0) <= 1e-6, "sensor timestamp mismatch")
    result = {"schema": "n08.open_model_audit.v1", "status": "passed", "analysis_kind": "archived_logs_local_cpu",
        "protocol": {"path": cfg_path.relative_to(ROOT).as_posix(), "sha256": sha(cfg_path)},
        "source": {"agent_path": cfg["upstream_agent"], "agent_sha256": sha(agent),
                   "upstream_config": cfg["upstream_config"], "upstream_config_sha256": sha(ROOT/cfg["upstream_config"]),
                   "runtime_adapter": cfg["runtime_adapter"], "runtime_adapter_sha256": sha(ROOT/cfg["runtime_adapter"]),
                   "proposal_config_sha256": sha(ROOT/cfg["proposal_config"]), "source_commit": cfg["upstream_commit"]},
        "calculation": {"carla_fps": 20, "data_save_freq": 5, "wp_dilation": 1,
                        "waypoint_indices_zero_based": [0, 2], "expression": "2 * float32_norm(wp[0] - wp[2])",
                        "max_logged_error_mps": max_error, "numpy_version": np.__version__},
        "counts": dict(counts), "max_sensor_timestamp_error_s": max(timestamps, default=0),
        "filter_control_discrepancy": {"status": "reconstructed_from_source_not_directly_logged", "first_witness": representative_filter_diff,
            "longitudinal_abs_median": float(np.median(long_differences)), "longitudinal_abs_p95": float(np.quantile(long_differences, .95)),
            "longitudinal_abs_max": max(long_differences), "effect_on_ukf_state": "not recorded; causal effect requires paired replay"},
        "baseline_original_control_witness": raw_baseline_example, "planning_witness_file": "witness.json",
        "input_manifest": "records/input_manifest.json", "limitations": [
            "B000 low-speed braking checks the original logged control; it does not reconstruct PID history or all braking causes.",
            "B037 ordering is recomputed from logged costs, not from a new model inference or a new rollout.",
            "Historical UKF input is inferred from source and previous controls; internal filtered state was not saved."]}
    (BATCH/"results/analysis.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    (BATCH/"results/witness.json").write_text(json.dumps(witness, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    (BATCH/"records/input_manifest.json").write_text(json.dumps({"file_count": len(sources), "files": sources}, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"status": result["status"], "counts": result["counts"], "max_logged_error_mps": max_error,
                      "input_files": len(sources), "witness": {"episode": witness["episode"], "step": witness["step"]}}, ensure_ascii=False))


if __name__ == "__main__":
    main()
