"""Reproduce the post-hoc stop-displacement diagnostic from v1 derived output."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path


PAIR_SHA256 = "027786d3784f029c26e9e04575f5a817dbea8cdc2a943fcc5fb8ff3504d2b771"
REPORT_SHA256 = "8dc9631557dd0045f58e067142f06fe4422ddf396ee336215fb19d47fcc52397"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("report", "pairs", "out"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parents[1]
    if not args.out.resolve().is_relative_to(batch) or args.out.exists():
        raise ValueError("output must be a new path inside B100")
    report_bytes, pair_bytes = args.report.read_bytes(), args.pairs.read_bytes()
    if sha256(report_bytes).hexdigest() != REPORT_SHA256 or sha256(pair_bytes).hexdigest() != PAIR_SHA256:
        raise ValueError("v1 result hash mismatch")
    report, pairs = json.loads(report_bytes), json.loads(pair_bytes)["pairs"]
    source_hash = {s["scenario_id"]: s["track_file_sha256"] for s in report["sources"] if s["status"] == "ok"}
    stops, candidate_flags = {}, []
    for pair in pairs:
        for episode in pair["episodes"]:
            flagged = []
            actors = (("vehicle", pair["vehicle_track_id"], episode["vehicle_motion_bouts"]),
                      (pair["other_type"], pair["other_track_id"], episode["other_motion_bouts"]))
            for role, track, bouts in actors:
                for bout in bouts:
                    if bout["state"] != "stopped":
                        continue
                    key = (pair["scenario_id"], role, track, bout["start_frame"], bout["end_frame"])
                    suspicious = bout["displacement_m"] > 0.1 * bout["duration_s"] + 0.2
                    stops[key] = suspicious
                    if suspicious:
                        flagged.append({"role": role, "track_id": track, "start_frame": bout["start_frame"],
                                        "end_frame": bout["end_frame"], "displacement_m": bout["displacement_m"]})
            if episode["multi_round_motion_candidate"]:
                candidate_flags.append({"scenario_id": pair["scenario_id"], "source_sha256": source_hash[pair["scenario_id"]],
                    "vehicle_track_id": pair["vehicle_track_id"], "other_track_id": pair["other_track_id"],
                    "start_frame": episode["start_frame"], "end_frame": episode["end_frame"], "flagged_stops": flagged})
    per_source = defaultdict(Counter)
    for key, flagged in stops.items():
        sid, role, _, _, _ = key
        per_source[(sid, role)]["unique_stop_intervals"] += 1
        per_source[(sid, role)]["flagged_intervals"] += int(flagged)
    summaries = []
    totals = defaultdict(Counter)
    for (sid, role), counts in sorted(per_source.items()):
        summaries.append({"scenario_id": sid, "source_sha256": source_hash[sid], "role": role, **counts})
        totals[role].update(counts)
        totals[role]["sources_with_flagged_intervals"] += int(counts["flagged_intervals"] > 0)
    result = {"schema_version": "b100.development_stop_diagnostic.v1", "scope": "post_hoc_development_diagnostic",
              "definition": "net displacement > 0.1 m/s * elapsed seconds + 0.2 m",
              "unit": "unique source, role, track, start frame, end frame; overlapping different intervals remain distinct",
              "interpretation": "heuristic selected after v1; flag for review, not a formal exclusion or causal label",
              "source_report_sha256": REPORT_SHA256, "pairs_sha256": PAIR_SHA256,
              "producer_sha256": sha256(Path(__file__).read_bytes()).hexdigest(),
              "totals_by_role": {role: dict(counts) for role, counts in sorted(totals.items())},
              "candidate_flags": candidate_flags, "per_source_role": summaries, "heldout_behavior_inspected": False}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        stream.write("\n")
    print(json.dumps(result["totals_by_role"]))


if __name__ == "__main__":
    main()
