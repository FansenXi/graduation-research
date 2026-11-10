"""Recompute B052 paired interventions and bounded failure evidence on CPU."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BATCH = Path(__file__).resolve().parents[1]
ACTORS = ("ego", "ped_01")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def control_error(a, b):
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            return math.inf
        return max((control_error(a[k], b[k]) for k in a), default=0.0)
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return math.inf
        return max((control_error(x, y) for x, y in zip(a, b)), default=0.0)
    if isinstance(a, bool) or isinstance(b, bool):
        return 0.0 if a is b else math.inf
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a-b)
    return 0.0 if a == b else math.inf


def speed(actor):
    return math.hypot(*actor["velocity_sl_m"])


def compact_row(row, horizon):
    world = row["world_frame"]
    actors = {k: {f: a[f] for f in ("position_sl_m", "velocity_sl_m", "body_heading_rad", "availability")}
              for k, a in world["actors"].items()}
    cmds = {c["actor_id"]: {f: c[f] for f in ("command_id", "issued_frame", "apply_frame", "control_values")}
            for c in row["issued_commands"]}
    feedback = {k: {f: v[f] for f in ("applied_command_id", "control_readback", "tracking_error")}
                for k, v in world["feedback"].items()}
    decision = row["decisions"].get("ped_01")
    short_decision = None
    if decision:
        short_decision = {k: decision[k] for k in ("frame", "candidates", "scores", "selected_candidate_id", "proposed_intent", "policy_version")}
        response = decision.get("responses") or {}
        selected = decision["selected_candidate_id"]
        branches = []
        for branch in response.get("branches", []):
            if branch["candidate_id"] != selected or not branch["validity"]:
                continue
            samples = branch["trajectory"]["samples"]
            sample = next((s for s in samples if s["frame"] == world["frame"]+horizon), None)
            if sample:
                branches.append({"hypothesis": branch["hypothesis"], "probability": branch["probability"],
                                 "other_actor_id": branch["other_actor_id"], "sample": sample})
        short_decision["prediction_origin_frame"] = response.get("origin_frame")
        short_decision["selected_response_branches"] = branches
    plans = {k: {"phase": v["phase"], "intent_id": v["intent_id"],
                 "first_sample": v["samples"][0] if v["samples"] else None}
             for k, v in row["plans"].items()}
    active = {k: v["intent"] for k, v in row["active_intents"].items()}
    return {"frame": world["frame"], "time_ns": world["time_ns"], "actors": actors,
            "commands": cmds, "feedback": feedback, "contact_events": world["contact_events"],
            "active_intents": active, "plans": plans, "decision": short_decision,
            "task_result": row["task_result"], "ego_evidence": row["ego_evidence"].get("ego")}


def load_case(run_root, name, protocol):
    case_root = run_root/"core"/name
    episode = case_root/name
    summary_path = episode/"episode_summary.json"
    config_path = case_root/"source"/"input_config.json"
    steps_path = episode/"steps.jsonl"
    summary, config = read_json(summary_path), read_json(config_path)
    rows, h = [], hashlib.sha256()
    with steps_path.open("rb") as stream:
        for frame, line in enumerate(stream):
            h.update(line)
            row = compact_row(json.loads(line), protocol["prediction_witness_horizon_frames"])
            if row["frame"] != frame or row["time_ns"] != frame*config["clock"]["physics_step_ns"]:
                raise ValueError(f"{name}: frame or time discontinuity at {frame}")
            rows.append(row)
    if h.hexdigest() != summary["artifact_manifest"]["steps_sha256"] or len(rows) != summary["frame_count"]:
        raise ValueError(f"{name}: raw steps digest or row count mismatch")
    return {"name": name, "run": run_root.name, "rows": rows, "config": config, "summary": summary,
            "sources": {"steps": {"path": steps_path.relative_to(ROOT).as_posix(), "sha256": h.hexdigest(), "rows": len(rows)},
                        "summary": {"path": summary_path.relative_to(ROOT).as_posix(), "sha256": digest(summary_path)},
                        "config": {"path": config_path.relative_to(ROOT).as_posix(), "sha256": digest(config_path)}}}


def same_config(a, b):
    ca, cb = a["config"], b["config"]
    sa, sb = ca["scene"], cb["scene"]
    aa = {x["actor_id"]: x for x in sa["actors"]}
    ab = {x["actor_id"]: x for x in sb["actors"]}
    excluded = {"behavior", "observation", "feature_spec"}
    ego_a, ego_b = ({k: v for k, v in actor.items() if k not in excluded} for actor in (aa["ego"], ab["ego"]))
    scene_keys = ("map", "road_frame", "public_geometry", "timeout_frames", "tail_frames", "warmup_frames")
    checks = {"seed": ca["episodes"][0]["seed"] == cb["episodes"][0]["seed"],
              "clock": ca["clock"] == cb["clock"], "scene": all(sa.get(k) == sb.get(k) for k in scene_keys),
              "pedestrian_configuration": aa["ped_01"] == ab["ped_01"], "ego_common_configuration": ego_a == ego_b}
    return {"checks": checks, "matches": all(checks.values()),
            "intended_difference": "ego reactive-yield behavior and its observation/feature configuration"}


def command_values(row, actor):
    command = row["commands"].get(actor)
    return command["control_values"] if command else None


def first_command_difference(a, b, actor, tolerance):
    for i, (ra, rb) in enumerate(zip(a, b)):
        ca, cb = command_values(ra, actor), command_values(rb, actor)
        if ca is not None and cb is not None and control_error(ca, cb) > tolerance:
            return i
    return None


def match_prefix(a, b, first_difference, tolerances):
    limit = min(len(a), len(b)) if first_difference is None else first_difference+1
    max_pos = max_vel = max_heading = max_ctrl = 0.0
    hashes = [hashlib.sha256(), hashlib.sha256()]
    for i in range(limit):
        for actor in ACTORS:
            aa, ab = a[i]["actors"][actor], b[i]["actors"][actor]
            max_pos = max(max_pos, math.dist(aa["position_sl_m"], ab["position_sl_m"]))
            max_vel = max(max_vel, math.dist(aa["velocity_sl_m"], ab["velocity_sl_m"]))
            max_heading = max(max_heading, abs(aa["body_heading_rad"]-ab["body_heading_rad"]))
            if aa["availability"] != ab["availability"]:
                max_pos = math.inf
            # The state at the divergence frame precedes the newly issued command.
            if first_difference is None or i < first_difference:
                max_ctrl = max(max_ctrl, control_error(command_values(a[i], actor), command_values(b[i], actor)))
        for row, h in zip((a[i], b[i]), hashes):
            signature = {"frame": i, "actors": row["actors"]}
            if first_difference is None or i < first_difference:
                signature["control_values"] = {k: command_values(row, k) for k in ACTORS}
            h.update(canonical(signature)+b"\n")
    valid = (limit > 0 and max_pos <= tolerances["position_m"] and max_vel <= tolerances["velocity_mps"]
             and max_heading <= tolerances["heading_rad"] and max_ctrl <= tolerances["control"])
    return {"matches": valid, "frame_start": 0, "state_frame_end_inclusive": limit-1,
            "controls_checked_through_frame": limit-1 if first_difference is None else limit-2,
            "max_position_difference_m": max_pos, "max_velocity_difference_mps": max_vel,
            "max_heading_difference_rad": max_heading, "max_control_difference": max_ctrl,
            "canonical_prefix_sha256": [h.hexdigest() for h in hashes],
            "canonical_hashes_identical": hashes[0].digest() == hashes[1].digest(),
            "full_length_equal": len(a) == len(b)}


def readback(case, frame, tolerance):
    rows = case["rows"]
    if frame is None or frame+1 >= len(rows):
        return {"confirmed": False, "reason": "no next-frame readback"}
    command = rows[frame]["commands"].get("ego")
    feedback = rows[frame+1]["feedback"].get("ego")
    if not command or not feedback:
        return {"confirmed": False, "reason": "missing command or readback"}
    error = control_error(command["control_values"], feedback["control_readback"])
    confirmed = (command["issued_frame"] == frame and command["apply_frame"] == frame+1
                 and feedback["applied_command_id"] == command["command_id"] and error <= tolerance)
    return {"confirmed": confirmed, "issued_frame": frame, "readback_frame": frame+1,
            "command_id": command["command_id"], "issued": command["control_values"],
            "readback": feedback["control_readback"], "maximum_control_error": error}


def event_horizon(a, b):
    end = min(len(a["rows"]), len(b["rows"]))
    reason = "end_of_shorter_trace"
    for case in (a, b):
        for participant in case["summary"]["participants"].values():
            for event in participant["goal_events"]:
                if event["kind"] == "final" and event["frame"] < end:
                    end, reason = event["frame"], "first_final_goal_in_either_run"
        for row in case["rows"]:
            if row["frame"] >= end:
                break
            if row["contact_events"]:
                end, reason = row["frame"], "first_contact_or_overlap_in_either_run"
                break
            if any(row["actors"].get(k, {}).get("availability") != "live" for k in ACTORS):
                end, reason = row["frame"], "first_missing_actor_in_either_run"
                break
    return end, reason


def response_pair(a, b, start, end, thresholds):
    for i in range(start, end):
        aa, ab = a[i]["actors"]["ped_01"], b[i]["actors"]["ped_01"]
        pos = math.dist(aa["position_sl_m"], ab["position_sl_m"])
        dv = abs(speed(aa)-speed(ab))
        if pos >= thresholds["position_difference_m"] or dv >= thresholds["speed_difference_mps"]:
            return {"observed": True, "first_frame": i, "position_difference_m": pos,
                    "speed_difference_mps": dv,
                    "baseline_position_sl_m": aa["position_sl_m"], "intervention_position_sl_m": ab["position_sl_m"],
                    "baseline_speed_mps": speed(aa), "intervention_speed_mps": speed(ab)}
    return {"observed": False, "first_frame": None, "reason": "no threshold crossing within the eligible interval"}


def low_speed_intervals(rows, start, end, threshold, minimum_frames, goals):
    intervals, begin = [], None
    for i in range(start, end+1):
        live = (i < end and all(i < goals[k] and k in rows[i]["actors"]
                                and rows[i]["actors"][k]["availability"] == "live" for k in ACTORS))
        slow = live and all(speed(rows[i]["actors"][k]) < threshold for k in ACTORS)
        if slow and begin is None:
            begin = i
        if not slow and begin is not None:
            if i-begin >= minimum_frames:
                intervals.append({"start_frame": begin, "end_frame_inclusive": i-1, "samples": i-begin})
            begin = None
    return intervals


def task_class(summary, terminal_joint_wait, blocked_terminal=False):
    if summary.get("fault"):
        return "component_fault"
    outcome = summary["task_outcome"]
    if outcome in ("contact", "overlap"):
        return outcome
    if outcome == "complete":
        return "complete"
    if outcome == "timeout":
        pending = sum(not p["complete"] for p in summary["participants"].values())
        if pending == 1:
            return "single_actor_timeout"
        if pending == 2 and terminal_joint_wait:
            return "mutual_wait"
        if blocked_terminal:
            return "motion_blocked"
        return "timeout_unresolved"
    return "incomplete_unresolved"


def available_witness_frame(requested, rows):
    if not rows:
        raise ValueError("no recorded frame available")
    return min(requested, len(rows)-1)


def classify(case, first_applied, protocol):
    rows, summary, config = case["rows"], case["summary"], case["config"]
    dt = config["clock"]["physics_step_ns"]/1e9
    wait = protocol["waiting"]
    count = math.ceil(wait["minimum_duration_s"]/dt-1e-12)
    # The 40-frame observation tail is not part of the decision budget.
    stop = min(config["scene"]["timeout_frames"], len(rows))
    goals = {k: min((e["frame"] for e in summary["participants"][k]["goal_events"] if e["kind"] == "final"),
                    default=10**9) for k in ACTORS}
    start = first_applied if first_applied is not None else 0
    intervals = low_speed_intervals(rows, start, stop, wait["speed_below_mps"], count, goals)
    terminal = next((x for x in intervals if x["end_frame_inclusive"] == stop-1), None)
    action_fraction = 0.0
    if terminal:
        window = rows[max(terminal["start_frame"], stop-count):stop]
        agreed = sum(1 for r in window if r["ego_evidence"] and r["ego_evidence"]["reason"] == "occupied_crossing"
                     and r["ego_evidence"]["target_speed_mps"] == 0
                     and r["active_intents"].get("ped_01", {}).get("action") in ("WAIT", "STOP"))
        action_fraction = agreed/len(window) if window else 0.0
    mutually_waiting = terminal is not None and action_fraction >= wait["terminal_action_match_fraction"]
    blocked_frames = [r["frame"] for r in rows[:stop] if r["plans"].get("ped_01", {}).get("phase") == "BLOCKED"]
    blocked_terminal = bool(blocked_frames and blocked_frames[-1] == stop-1)
    return {"class": task_class(summary, mutually_waiting, blocked_terminal), "task_outcome": summary["task_outcome"],
            "participant_complete": {k: summary["participants"][k]["complete"] for k in ACTORS},
            "final_goal_frames": {k: (None if goals[k] == 10**9 else goals[k]) for k in ACTORS},
            "joint_low_speed_intervals": intervals, "terminal_mutual_wait": mutually_waiting,
            "terminal_wait_action_fraction": action_fraction, "decision_budget_end_frame_exclusive": stop,
            "blocked_frames": blocked_frames,
            "component_fault": ({k: summary["fault"][k] for k in ("stage", "type", "message")}
                                if summary.get("fault") else None)}


def witness(case, frame, protocol):
    rows = case["rows"]
    row = rows[frame]
    result = {"frame": frame, "time_s": row["time_ns"]/1e9, "source": case["sources"]["steps"],
              "actors": row["actors"], "commands": row["commands"], "feedback": row["feedback"],
              "ego_evidence": row["ego_evidence"], "active_intents": row["active_intents"],
              "plans": row["plans"], "task_result": row["task_result"], "decision": row["decision"]}
    decision = row["decision"]
    if not decision:
        result["stage_observations"] = {"decision": "not recorded at this frame"}
        return result
    candidates, scores = decision["candidates"], decision["scores"]
    selected = next((c for c in candidates if c["candidate_id"] == decision["selected_candidate_id"]), None)
    progress = [c for c in candidates if c["action"] == "PROCEED" and c["goal"]["kind"] == "final"]
    score_map = {s["candidate_id"]: s for s in scores}
    progress_scores = [score_map[c["candidate_id"]] for c in progress if c["candidate_id"] in score_map and score_map[c["candidate_id"]]["feasible"]]
    selected_score = score_map.get(decision["selected_candidate_id"])
    result["stage_observations"] = {
        "candidate_count": len(candidates), "final_goal_proceed_candidate_count": len(progress),
        "candidate_goal_kinds": sorted({c["goal"]["kind"] for c in candidates}),
        "selected_candidate": selected, "selected_score": selected_score,
        "best_feasible_final_proceed_score": min(progress_scores, key=lambda x: x["total_cost"]) if progress_scores else None,
        "interpretation": "Candidate coverage and configured scores are observable; physical feasibility, optimality and causation require a same-state counterfactual."}
    horizon = protocol["prediction_witness_horizon_frames"]
    end = frame+horizon
    active = row["active_intents"].get("ped_01", {})
    stable = (selected is not None and active.get("action") == selected["action"]
              and active.get("goal_ref") == selected["goal"]["goal_ref"] and end < len(rows)
              and end < case["config"]["scene"]["timeout_frames"]
              and all(r["active_intents"].get("ped_01", {}).get("action") == active["action"]
                      and r["active_intents"].get("ped_01", {}).get("goal_ref") == active["goal_ref"]
                      and not r["contact_events"] for r in rows[frame:end+1]))
    branches = decision["selected_response_branches"]
    if stable and branches and decision["prediction_origin_frame"] == frame:
        actual = rows[end]["actors"]["ego"]["position_sl_m"]
        mass = sum(b["probability"] for b in branches)
        mean = [sum(b["probability"]*b["sample"]["position_sl_m"][j] for b in branches)/mass for j in (0, 1)]
        result["prediction_observation"] = {"status": "descriptive_observed_action_only", "horizon_frames": horizon,
            "actual_frame": end, "actual_other_position_sl_m": actual, "probability_mass": mass,
            "weighted_mean_prediction_sl_m": mean, "weighted_mean_position_error_m": math.dist(mean, actual),
            "branches": [{"hypothesis": b["hypothesis"], "probability": b["probability"],
                          "predicted_position_sl_m": b["sample"]["position_sl_m"],
                          "position_error_m": math.dist(b["sample"]["position_sl_m"], actual)} for b in branches],
            "verdict": "not assessed: no preregistered calibration/error threshold or counterfactual"}
    else:
        result["prediction_observation"] = {"status": "not_evaluated", "reason": "no matching executed action, stable horizon, valid branch, or in-budget endpoint"}
    return result


def pair_analysis(a, b, spec, protocol):
    tol = protocol["matching"]
    config_match = same_config(a, b)
    first = first_command_difference(a["rows"], b["rows"], "ego", tol["control"])
    prefix = match_prefix(a["rows"], b["rows"], first, tol)
    readbacks = {"baseline": readback(a, first, tol["control"]), "intervention": readback(b, first, tol["control"])}
    reason = b["rows"][first]["ego_evidence"] if first is not None else None
    activated = bool(first is not None and config_match["matches"] and prefix["matches"]
                     and all(v["confirmed"] for v in readbacks.values())
                     and reason and reason.get("reason") == "occupied_crossing" and reason.get("target_speed_mps") == 0)
    end, end_reason = event_horizon(a, b)
    response = (response_pair(a["rows"], b["rows"], first+1, end, protocol["response"]) if activated
                else {"observed": None, "first_frame": None, "reason": "no verified intervention to evaluate"})
    summary = {"case_id": f"{a['name']}__{b['name']}", "baseline": a["name"], "intervention": b["name"],
        "seed": a["config"]["episodes"][0]["seed"], "configuration_match": config_match, "prefix": prefix,
        "intervention_effective": activated, "first_command_difference_frame": first,
        "first_command_difference_evidence": reason, "command_readback": readbacks,
        "response_window": {"start_frame_inclusive": first+1 if activated else None, "end_frame_exclusive": end, "end_reason": end_reason},
        "opponent_response": response,
        "response_interpretation": "Threshold crossing is paired closed-loop divergence after verified control; subsequent histories can differ and the response is not an isolated causal effect.",
        "baseline_outcome": classify(a, first+1 if activated else None, protocol),
        "intervention_outcome": classify(b, first+1 if activated else None, protocol)}
    # Completed paired episodes may be shorter than the failure witness interval.
    baseline_frame = available_witness_frame(spec["witness_frame"], a["rows"])
    frames = {"baseline_witness": witness(a, baseline_frame, protocol),
              "intervention_witness": witness(b, spec["witness_frame"], protocol)}
    for label, frame in (("intervention", first), ("applied", first+1 if first is not None else None),
                         ("opponent_response", response["first_frame"])):
        if frame is not None and frame < min(len(a["rows"]), len(b["rows"])):
            frames[label] = {"baseline": witness(a, frame, protocol), "intervention": witness(b, frame, protocol)}
    return summary, frames


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--protocol", type=Path, default=BATCH/"configs/protocol_v1.json")
    parser.add_argument("--out", type=Path, default=BATCH/"results")
    args = parser.parse_args()
    protocol = read_json(args.protocol)
    run_root = ROOT/protocol["source_run"]
    names = {spec[key] for spec in protocol["pairs"] for key in ("baseline", "intervention")}
    cases = {name: load_case(run_root, name, protocol) for name in sorted(names)}
    pairs, evidence = [], {}
    for spec in protocol["pairs"]:
        result, frames = pair_analysis(cases[spec["baseline"]], cases[spec["intervention"]], spec, protocol)
        pairs.append(result)
        evidence[result["case_id"]] = frames
    extra = {}
    for item in protocol["additional_witnesses"]:
        extra[item["case"]] = witness(cases[item["case"]], item["frame"], protocol)
    blocked = {}
    for name, case in cases.items():
        outcome = classify(case, None, protocol)
        if outcome["blocked_frames"]:
            frame = outcome["blocked_frames"][0]
            wanted = sorted(set([max(0, frame-1), frame, min(frame+3, len(case["rows"])-1),
                                 min(outcome["blocked_frames"][-1]+1, len(case["rows"])-1)]))
            blocked[name] = [witness(case, f, protocol) for f in wanted]
    old = load_case(ROOT/protocol["additional_fault_run"], protocol["component_fault_example"], protocol)
    old_outcome = classify(old, None, protocol)
    old_summary = old["summary"]
    old_fault = {"run": old["run"], "case": old["name"], "sources": old["sources"],
                 "outcome": old_outcome, "fault_frame_reported_by_summary": old_summary["artifact_manifest"]["last_world_frame"],
                 "last_recorded_frame": old["rows"][-1]["frame"],
                 "stop_attempt": {k: old_summary["fault"]["stop_attempt"][k] for k in ("issued", "read_back", "world_tick_requested")}}
    evidence["additional_witnesses"] = extra
    evidence["motion_blocked_events"] = blocked
    evidence["component_fault_last_recorded_frame"] = witness(old, old["rows"][-1]["frame"], protocol)
    missing = [
        {"field": "counterfactual_outcome_by_candidate", "needed_for": "compare unexecuted candidate feasibility and causal effect at identical state"},
        {"field": "candidate_own_full_preview_and_independent_feasibility_oracle", "needed_for": "separate candidate coverage, physical feasibility and score ranking"},
        {"field": "prediction_calibration_threshold_and_repeated_matched_cases", "needed_for": "judge prediction error as a systematic deficiency rather than a descriptive sample"},
        {"field": "counterfactual_score_swap_and_action_replay", "needed_for": "attribute a changed selection or outcome to a score or prediction component"},
        {"field": "same_state_alternative_controller_tracking_trial", "needed_for": "attribute tracking deviation to controller rather than physical constraint"}
    ]
    result = {"schema": "n08.evaluation_result.v1", "status": "completed", "analysis_kind": "post_hoc_cpu",
              "protocol": {"path": args.protocol.relative_to(ROOT).as_posix(), "sha256": digest(args.protocol)},
              "analyzer": {"path": Path(__file__).relative_to(ROOT).as_posix(), "sha256": digest(Path(__file__))},
              "sources": {k: v["sources"] for k, v in cases.items()}, "pairs": pairs,
              "additional_component_fault_example": old_fault, "missing_fields": missing,
              "evidence_file": "evidence_frames.json", "prediction_interpretation": protocol["prediction_status"]}
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out/"evaluation.json").write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)+"\n", encoding="utf-8")
    (args.out/"evidence_frames.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2, allow_nan=False)+"\n", encoding="utf-8")
    print(json.dumps({"status": result["status"], "pairs": [{"pair": p["case_id"], "prefix": p["prefix"]["matches"],
         "effective": p["intervention_effective"], "response_frame": p["opponent_response"]["first_frame"],
         "outcomes": [p["baseline_outcome"]["class"], p["intervention_outcome"]["class"]]} for p in pairs],
         "component_fault": old_outcome["class"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
