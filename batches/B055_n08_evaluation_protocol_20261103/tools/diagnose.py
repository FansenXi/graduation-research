"""Locate observed terminal-wait, candidate, ranking and motion evidence in archived runs."""
import hashlib
import json
import math
from pathlib import Path

import evaluate as ev

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def ref(path):
    return {"path": path.relative_to(ROOT).as_posix(), "sha256": ev.digest(path)}


def terminal_joint_wait_start(case, protocol):
    rows, summary = case["rows"], case["summary"]
    if any(summary["participants"][actor]["complete"] for actor in ev.ACTORS):
        return None
    end = min(case["config"]["scene"]["timeout_frames"], len(rows))
    threshold = protocol["waiting"]["speed_below_mps"]
    def is_waiting(r):
        ego, ped = (r["actors"][a] for a in ev.ACTORS)
        signal = r["ego_evidence"]
        return (ev.speed(ego) < threshold and ev.speed(ped) < threshold and signal is not None
                and signal.get("reason") == "occupied_crossing" and signal.get("target_speed_mps") == 0
                and r["active_intents"].get("ped_01", {}).get("action") in ("WAIT", "STOP"))
    cursor = end
    while cursor > 0 and is_waiting(rows[cursor-1]):
        cursor -= 1
    dt = case["config"]["clock"]["physics_step_ns"]/1e9
    if (end-cursor)*dt < protocol["waiting"]["minimum_duration_s"]:
        return None
    return {"start_frame": cursor, "end_frame_inclusive": end-1, "duration_s": (end-cursor)*dt,
            "definition": "both actual speeds below threshold; ego requests yield and pedestrian active intent is WAIT or STOP"}


def locate_stages(case, protocol):
    interval = terminal_joint_wait_start(case, protocol)
    if interval is None:
        return {"terminal_wait": None}
    rows = case["rows"]
    selected_frame = None
    prediction_frame = None
    for i in range(interval["start_frame"], interval["end_frame_inclusive"]+1):
        d = rows[i]["decision"]
        if not d:
            continue
        selected = next((c for c in d["candidates"] if c["candidate_id"] == d["selected_candidate_id"]), None)
        active = rows[i]["active_intents"].get("ped_01", {})
        if not selected or selected["action"] not in ("WAIT", "STOP"):
            continue
        if selected["action"] != active.get("action") or selected["goal"]["goal_ref"] != active.get("goal_ref"):
            continue
        if selected_frame is None:
            selected_frame = i
        if prediction_frame is None and ev.witness(case, i, protocol).get("prediction_observation", {}).get("status") == "descriptive_observed_action_only":
            prediction_frame = i
        if prediction_frame is not None:
            break
    stage_witness = ev.witness(case, selected_frame, protocol) if selected_frame is not None else None
    stages = stage_witness["stage_observations"] if stage_witness else None
    if not stages:
        locator = "decision_not_available"
    elif stages["final_goal_proceed_candidate_count"] == 0:
        locator = "active_goal_and_candidate_coverage"
    else:
        locator = "recorded_candidate_score_order"
    prediction = ev.witness(case, prediction_frame, protocol)["prediction_observation"] if prediction_frame is not None else None
    return {"case": case["name"], "source": case["sources"]["steps"], "terminal_wait": interval,
            "first_comparable_decision_frame": selected_frame, "earliest_observed_decision_boundary": locator,
            "decision_witness": stage_witness, "first_stable_prediction_origin_frame": prediction_frame,
            "prediction_witness": prediction,
            "causal_diagnosis": "open: candidate feasibility and outcome of alternatives require same-state replay"}


def blocked_evidence(case):
    rows = case["rows"]
    blocked = next((r["frame"] for r in rows if r["plans"].get("ped_01", {}).get("phase") == "BLOCKED"), None)
    if blocked is None:
        return None
    start = blocked
    while start > 0:
        r = rows[start-1]
        control = r["commands"].get("ped_01", {}).get("control_values", {})
        if control.get("speed_mps", 0) < 0.1 or ev.speed(r["actors"]["ped_01"]) >= 0.05:
            break
        start -= 1
    r0, r1 = rows[start], rows[blocked-1]
    return {"case": case["name"], "source": case["sources"]["steps"], "first_blocked_frame": blocked,
            "sustained_prior_request_interval": {"start_frame": start, "end_frame_inclusive": blocked-1,
                "request_speed_threshold_mps": 0.1, "actual_speed_below_mps": 0.05,
                "net_displacement_m": math.dist(r0["actors"]["ped_01"]["position_sl_m"], r1["actors"]["ped_01"]["position_sl_m"])},
            "frame_before_block": {"frame": blocked-1, "actor": r1["actors"]["ped_01"],
                "command": r1["commands"].get("ped_01"), "feedback": r1["feedback"].get("ped_01"),
                "plan": r1["plans"].get("ped_01")},
            "frame_at_block": {"frame": blocked, "actor": rows[blocked]["actors"]["ped_01"],
                "plan": rows[blocked]["plans"].get("ped_01")},
            "interpretation": "An emitted BLOCKED phase and the prior motion request identify a motion obstruction event. The terminal outcome is classified separately."}


def historical_examples():
    p37 = ROOT/"batches/B037_independent_transfer_20261031/results/transfer30_joint_waiting_v1/joint_waiting.json"
    p38 = ROOT/"batches/B038_action_value_20261101/results/action24_value_v1/action_values.json"
    j37, j38 = ev.read_json(p37), ev.read_json(p38)
    c37 = next(c for c in j37["cases"] if c["episode_id"] == "vehicle_merge_s97_vapproach6_courteous_pi_hold_mlp_unconditioned")
    segment = c37["sustained_joint_waiting"][0]
    plan = segment["first_sampled_plan"]
    displacements = {o["candidate"]: o["predicted_NPC_displacement"]["6.0"]["NPC_forward_displacement_m"] for o in plan["options"]}
    group = next(g for g in j38["groups"] if g["seed"] == 97 and g["variant"] == "approach6" and g["NPC_style"] == "courteous")
    return {"B037": {"source": ref(p37), "episode_id": c37["episode_id"], "terminal_status": c37["status"],
        "first_wait_interval_s": [segment["start_s"], segment["last_sample_s"]],
        "observed_npc_progress_range_m": segment["NPC_progress_range_m"],
        "prediction_origin_s": plan["time_s"], "selected_candidate": plan["selected"],
        "six_second_predicted_npc_progress_by_candidate_m": displacements,
        "limitation": "Closed-loop targets switch during the six-second horizon; this comparison is an observed prediction discrepancy, not a fixed-action counterfactual."},
        "B038": {"source": ref(p38), "group": {k: group[k] for k in ("seed", "variant", "NPC_style")},
            "cases": [{k: c[k] for k in ("episode_id", "method", "status", "collision", "both_goals_time_s", "peak_overlap_m2")} for c in group["cases"]],
            "limitation": "Different batch; the original B038 paired-action audit supplies the matching evidence."}}


def main():
    protocol_path = BATCH/"configs/protocol_v1.json"
    protocol = ev.read_json(protocol_path)
    run = ROOT/protocol["source_run"]
    names = ("belief_reactive_s7301", "belief_reactive_s9203", "belief_hold_s9203")
    cases = {name: ev.load_case(run, name, protocol) for name in names}
    obj = {"schema": "n08.failure_diagnosis.v1", "status": "completed", "analysis_kind": "post_hoc_cpu",
           "analyzer": ref(Path(__file__)), "protocol": ref(protocol_path),
           "terminal_wait_stage_evidence": [locate_stages(cases[name], protocol) for name in names[:2]],
           "transient_motion_obstruction": blocked_evidence(cases[names[0]]),
           "single_actor_timeout_witness": ev.witness(cases[names[2]], 500, protocol),
           "historical_context": historical_examples(),
           "missing_to_attribute_cause": ["same-state replay of each candidate under the same exogenous random stream",
               "full own-candidate rollout plus independent physical feasibility and safety assessment",
               "registered prediction thresholds, baselines and enough matched future samples",
               "controlled cost or response-prediction swap with preserved candidates and controller",
               "controller-versus-physical-obstruction test from the same state"]}
    target = BATCH/"results/failure_diagnosis.json"
    target.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False)+"\n", encoding="utf-8")
    print(json.dumps({"status": obj["status"], "stages": [{"case": x["case"], "terminal_wait": x["terminal_wait"],
         "earliest_boundary": x["earliest_observed_decision_boundary"], "frame": x["first_comparable_decision_frame"],
         "prediction_origin_frame": x["first_stable_prediction_origin_frame"]} for x in obj["terminal_wait_stage_evidence"]],
         "blocked": obj["transient_motion_obstruction"]["first_blocked_frame"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
