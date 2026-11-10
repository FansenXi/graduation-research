"""Check physical ego divergence and safety events for the B052 paired traces."""
import json
import math
from collections import Counter
from pathlib import Path

import evaluate as ev

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def first_physical_divergence(a, b, actor, start, end, position_threshold, speed_threshold):
    for i in range(start, end):
        aa, bb = a[i]["actors"][actor], b[i]["actors"][actor]
        dp = math.dist(aa["position_sl_m"], bb["position_sl_m"])
        dv = abs(ev.speed(aa)-ev.speed(bb))
        if dp >= position_threshold or dv >= speed_threshold:
            return {"frame": i, "position_difference_m": dp, "speed_difference_mps": dv,
                    "baseline_position_sl_m": aa["position_sl_m"], "intervention_position_sl_m": bb["position_sl_m"],
                    "baseline_speed_mps": ev.speed(aa), "intervention_speed_mps": ev.speed(bb)}
    return None


def main():
    protocol_path = BATCH/"configs/protocol_v1.json"
    evaluation_path = BATCH/"results/evaluation.json"
    protocol, previous = ev.read_json(protocol_path), ev.read_json(evaluation_path)
    names = {spec[k] for spec in protocol["pairs"] for k in ("baseline", "intervention")}
    cases = {name: ev.load_case(ROOT/protocol["source_run"], name, protocol) for name in sorted(names)}
    safety = {}
    for name, case in cases.items():
        events = Counter(e["event_kind"] for row in case["rows"] for e in row["contact_events"])
        recorded = case["summary"]["artifact_manifest"]["contact_events"]
        if sum(events.values()) != recorded:
            raise ValueError(f"{name}: event count does not match the episode summary")
        safety[name] = {"events_by_kind": dict(events), "total_events": recorded}
    findings = []
    for pair in previous["pairs"]:
        name_a, name_b = pair["baseline"], pair["intervention"]
        a, b = cases[name_a], cases[name_b]
        end = pair["response_window"]["end_frame_exclusive"]
        first = pair["first_command_difference_frame"]
        actual = None
        if pair["intervention_effective"]:
            actual = first_physical_divergence(a["rows"], b["rows"], "ego", first+1, end,
                protocol["response"]["position_difference_m"], protocol["response"]["speed_difference_mps"])
        findings.append({"case_id": pair["case_id"], "command_difference_frame": first,
            "command_readback_confirmed": pair["intervention_effective"],
            "first_ego_physical_difference_at_threshold": actual,
            "first_pedestrian_physical_difference_at_threshold": pair["opponent_response"]["first_frame"],
            "evaluation_end_frame_exclusive": end,
            "interpretation": "The two observed threshold crossings describe paired physical divergence; the controller reacts to pedestrian observations in the same closed loop." if first is not None else "No intervention was triggered."})
    result = {"schema": "n08.actuation_audit.v1", "status": "passed", "analysis_kind": "post_hoc_cpu",
              "source_evaluation": {"path": evaluation_path.relative_to(ROOT).as_posix(), "sha256": ev.digest(evaluation_path)},
              "analyzer": {"path": Path(__file__).relative_to(ROOT).as_posix(), "sha256": ev.digest(Path(__file__))},
              "thresholds": protocol["response"], "pairs": findings, "safety_events": safety}
    (BATCH/"results/actuation_audit.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"status": result["status"], "pairs": findings, "safety_events": safety}, ensure_ascii=False))


if __name__ == "__main__":
    main()
