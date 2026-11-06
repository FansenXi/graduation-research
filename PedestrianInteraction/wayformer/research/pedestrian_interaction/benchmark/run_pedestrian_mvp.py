"""Regress the shared predictor on recorded motion and execute it in the planar loop."""
import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess
import sys

import numpy as np

from build_mvp_controls import read, verified
from forecast_events import KINDS, event_probabilities, motion_events_for_modes
from mvp_planar_loop import run_planar
from pedestrian_forecast import METHODS, ObservationKey, TargetFrame, predict, recorded_observation
from pilot_case_pack import digest, save


def read_lines(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def recorded_input(root, row):
    allowed = {}
    for ref in row["files"]:
        path = Path(ref["path"])
        if path.name in ("input.npz", "context_input.npz"):
            allowed[path.name] = verified(root / path, ref["sha256"])
    key = ObservationKey(row["event"]["clip"], row["event"]["track_id"], row["anchor_timestamp_us"])
    with np.load(allowed["context_input.npz"], allow_pickle=False) as context:
        target_times, ego_times = context["target_timestamp_us"], context["ego_timestamp_us"]
        if (not len(target_times) or target_times[-1] != key.timestamp_us
                or np.any(target_times > key.timestamp_us) or np.any(ego_times > key.timestamp_us)
                or not context["current_target_world_yaw_valid"][0]):
            raise ValueError("Recorded context has a mismatched clock or missing current frame")
        frame = TargetFrame(context["target_world_xy"][-1], float(context["current_target_world_yaw_rad"][0]))
    with np.load(allowed["input.npz"], allow_pickle=False) as sample:
        history = sample["agent_history"][:, 0]
        observation = recorded_observation(key, history, sample["agent_history_mask"][:, 0], frame)
    return observation, history


def forecast_pack(pack, rows, method, bank, policy, rules, output):
    output.mkdir(parents=True)
    event_results = {}
    for row in rows:
        observation, history = recorded_input(pack, row)
        result = predict(observation, 50, method, bank, policy)
        key = result.key
        np.savez_compressed(output / (row["query_id"] + ".npz"), clip=key.scene, track_id=key.track_id,
                            timestamp_us=key.timestamp_us, paths=result.paths, probabilities=result.probabilities)
        motion = motion_events_for_modes(history[None], result.paths[None], 3., rules)
        mass = event_probabilities(motion, result.probabilities[None])
        top = int(result.probabilities.argmax())
        event_results[row["query_id"]] = dict(evidence=result.evidence, modes=result.modes,
            transition_delay_s=result.transition_delay_s, probabilities=result.probabilities.tolist(),
            complete_event_probability=dict(zip(KINDS, mass["probability"][0].tolist())),
            unresolved_probability=dict(zip(KINDS, mass["boundary_or_unresolved_mass"][0].tolist())),
            top_mode_events={kind: motion["onset"][0, top, j].tolist() for j, kind in enumerate(KINDS)
                             if motion["present"][0, top, j]})
    return event_results


def evaluate_pack(pack, rows, path, event_results, output, method):
    scorer = Path(__file__).with_name("score_pilot_case_pack.py")
    subprocess.run([sys.executable, str(scorer), "--pack", str(pack), "--predictions-dir", str(path),
                    "--output", str(output)], check=True)
    references = {row["query_id"]: row for row in rows}
    scored = read_lines(output / "scores.jsonl")
    cv_max_error = 0.
    for score in scored:
        key = score["query_id"]
        row = references[key]
        events = event_results[key]
        score.update(events)
        expected = row["event"]["event_type"]
        if expected in KINDS:
            onset = events["top_mode_events"].get(expected)
            if onset:
                lower = (row["event"]["event_time_lower_us"] - row["anchor_timestamp_us"]) / 1e6
                upper = (row["event"]["event_time_upper_us"] - row["anchor_timestamp_us"]) / 1e6
                score["top_event_distance_to_reference_interval_s"] = max(0., lower - onset[0], onset[0] - upper)
            if method == "cv":
                baseline = row["metrics_3s"]["history_fit_cv_1s"]
                fields = ("top1_ADE_m", "top1_FDE_m", "minK_ADE_m", "minK_FDE_m")
                cv_max_error = max(cv_max_error, *(abs(score["metrics"][name] - baseline[name]) for name in fields))
    if cv_max_error > 1e-9:
        raise RuntimeError(f"Shared CV diverges from the frozen case scores: {cv_max_error}")
    return scored, cv_max_error


def describe(rows):
    summary = {}
    for kind in sorted({row["event_type"] for row in rows}):
        cohort = [row for row in rows if row["event_type"] == kind]
        summary[kind] = dict(queries=len(cohort),
            mean_top1_ADE_m=float(np.mean([row["metrics"]["top1_ADE_m"] for row in cohort])),
            mean_top1_FDE_m=float(np.mean([row["metrics"]["top1_FDE_m"] for row in cohort])),
            mean_best_ADE_m=float(np.mean([row["metrics"]["minK_ADE_m"] for row in cohort])),
            top_mode_matching_event=sum(kind in row["top_mode_events"] for row in cohort),
            top_mode_any_event=sum(bool(row["top_mode_events"]) for row in cohort),
            selected_evidence=dict(Counter(row["evidence"] for row in cohort)))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("positive-pack", "controls", "config", "bank", "motion-rules", "planar-protocol", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    cfg = read(args.config)
    bank = read(verified(args.bank, cfg["bank_sha256"]))
    rules = read(verified(args.motion_rules, cfg["motion_rules_sha256"]))
    planar = read(verified(args.planar_protocol, cfg["planar_protocol_sha256"]))
    positive_manifest = read(verified(args.positive_pack / "manifest.json", cfg["positive_manifest_sha256"]))
    controls_manifest = read(args.controls / "manifest.json")
    if controls_manifest["query_manifest_sha256"] != cfg["control_query_manifest_sha256"]:
        raise ValueError("Control cohort changed")
    packs = {"positive": args.positive_pack, "control": args.controls}
    manifests = {"positive": positive_manifest, "control": controls_manifest}
    rows = {cohort: read_lines(verified(pack / "queries.jsonl", manifests[cohort]["query_manifest_sha256"]))
            for cohort, pack in packs.items()}
    if len(rows["positive"]) != 40 or Counter(row["event"]["event_type"] for row in rows["control"]) != {
            "continue_waiting": 4, "continue_walking": 4}:
        raise ValueError("Incomplete regression cohort")

    args.output.mkdir(parents=True, exist_ok=False)
    forecasts, real = {}, {}
    for method in METHODS:
        for cohort, pack in packs.items():
            path = args.output / "predictions" / method / cohort
            forecasts[method, cohort] = (path, forecast_pack(pack, rows[cohort], method, bank, cfg["rule"], rules, path))
    # Prediction is complete before the evaluator opens the future-answer files.
    for method in METHODS:
        scored, max_cv_error = [], 0.
        for cohort, pack in packs.items():
            path, events = forecasts[method, cohort]
            scores, error = evaluate_pack(pack, rows[cohort], path, events,
                                          args.output / "scores" / method / cohort, method)
            scored.extend(scores)
            max_cv_error = max(max_cv_error, error)
        save(args.output / f"recorded_{method}.json", scored)
        real[method] = dict(queries=len(scored), by_behavior=describe(scored),
                            frozen_cv_max_error_m=max_cv_error if method == "cv" else None)

    trace = args.output / "decisions.jsonl"
    with trace.open("x", encoding="utf-8") as log:
        rollouts, trajectories, faults = run_planar(planar, cfg, bank,
            lambda row: log.write(json.dumps(row, allow_nan=False, separators=(",", ":")) + "\n"))
    save(args.output / "rollouts.json", rollouts)
    np.savez_compressed(args.output / "rollout_trajectories.npz", **trajectories)
    groups = {method: [row for row in rollouts if row["method"] == method] for method in METHODS}
    if len(faults) != 7 or any(len(group) != len(cfg["scenario_ids"]) for group in groups.values()):
        raise RuntimeError("Incomplete rollout or fault-check coverage")
    decisions = sum(len(row["actions"]) for row in rollouts)
    pairs = sum(a["actions"] != b["actions"] for a, b in zip(*(groups[method] for method in METHODS)))
    summary = dict(status="COMPLETE", config_sha256=digest(args.config), recorded=real,
        planar=dict(scenarios=len(cfg["scenario_ids"]), rollouts=len(rollouts), decisions=decisions,
            pairs_with_changed_actions=pairs, fallback_fault_checks=faults,
            by_method={method: dict(collisions=sum(row["collision"] for row in group),
                both_finished=sum(not row["ego_goal_censored"] and not row["pedestrian_goal_censored"] for row in group),
                fallback_counts=dict(sum((Counter(row["fallback_counts"]) for row in group), Counter())))
                for method, group in groups.items()}), decisions_sha256=digest(trace),
        training_enabled=False, physical_gpus=[])
    save(args.output / "summary.json", summary)
    print(json.dumps(dict(status="COMPLETE", queries_per_method=48, rollouts=len(rollouts), decisions=decisions)))


if __name__ == "__main__":
    main()
