"""Screen previously unused AV2-derived approaches from the B085 road summary."""
import argparse
from hashlib import sha256
import json
import math
from pathlib import Path


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def screen_candidates(roads, used_ids, used_crosswalks, cfg):
    a = cfg["nominal_deceleration_mps2"]
    if not isinstance(a, (int, float)) or not math.isfinite(a) or a <= 0:
        raise ValueError("invalid nominal deceleration")
    result = {}
    for role, spec in sorted(cfg["roles"].items()):
        candidates, excluded = {}, 0
        for road in roads:
            source = road["scenario_id"]
            crosswalk = (road["city"], str(road["crosswalk_id"]))
            if source in used_ids or crosswalk in used_crosswalks:
                excluded += 1
                continue
            speed, distance, width = road["speed_mps"], road["distance_m"], road["source_lane_width_m"]
            if any(not isinstance(x, (int, float)) or isinstance(x, bool) or not math.isfinite(x) for x in (speed, distance, width)):
                raise ValueError("nonfinite road summary")
            reserve = distance - speed * speed / (2 * a) - cfg["reserve_margin_m"]
            if not (spec["speed_mps"][0] <= speed <= spec["speed_mps"][1]
                    and spec["distance_m"][0] <= distance <= spec["distance_m"][1]
                    and cfg["lane_width_m"][0] <= width <= cfg["lane_width_m"][1]
                    and reserve >= cfg["minimum_nominal_reserve_m"]):
                continue
            score = abs(speed - spec["preferred_speed_mps"]) + abs(distance - spec["preferred_distance_m"]) / 10
            row = {"source_group": source, "city": road["city"], "crosswalk_id": road["crosswalk_id"],
                   "lane_id": road["source_lane_id"], "source_frame": road["source_frame"],
                   "distance_m": distance, "speed_mps": speed, "source_lane_width_m": width,
                   "nominal_stopping_reserve_m": round(reserve, 4), "selection_score": round(score, 6),
                   "status": "unassigned_requires_geographic_policy_and_physical_review"}
            old = candidates.get(source)
            if old is None or (score, road["source_frame"]) < (old[0], old[1]["source_frame"]):
                candidates[source] = (score, row)
        rows = [pair[1] for pair in sorted(candidates.values(), key=lambda x: (x[0], x[1]["source_group"]))]
        result[role] = {"excluded_source_or_crosswalk_frames": excluded, "unique_source_candidates": len(rows), "candidates": rows}
    return result


def screen_roads(root, config):
    root = root.resolve()
    sources = {
        "catalog": config["source_catalog"],
        "b083": "batches/B083_av2_crossings_20261105/results/screen_expand_v4.json",
        "b085": "batches/B085_av2_custom_crossings_20261105/configs/physical_cases_v4.json",
        "b087": "batches/B087_cyclist_response_capture_20261105/configs/physical_cases.json",
        "b088": "batches/B088_targeted_game_production_20261105/results/pilot/manifest.json",
        "b088_exclusions": "batches/B088_targeted_game_production_20261105/configs/campaign.json",
    }
    def read(name):
        return json.loads((root / sources[name]).read_text(encoding="utf-8"))
    catalog, b083, b088, campaign = read("catalog"), read("b083"), read("b088"), read("b088_exclusions")
    used_ids = set(campaign["excluded_sources"])
    used_crosswalks = set()
    for item in b083["candidates"]:
        used_ids.add(item["scenario_id"])
        used_crosswalks.add((item["city"], str(item["map"]["nearest_crosswalk_id"])))
    for name in ("b085", "b087"):
        for case in read(name)["cases"]:
            arm_sources = [arm["source_manifest"]["road_source"] for arm in case["arms"].values()]
            if len({x["scenario_id"] for x in arm_sources}) != 1:
                raise ValueError("source differs across arms")
            for source in arm_sources:
                used_ids.add(source["scenario_id"])
                used_crosswalks.add((source["city"], str(source["crosswalk_id"])))
    for item in b088["attempts"]:
        source = item["source"]
        used_ids.add(source["scenario_id"])
        used_crosswalks.add((source["city"], str(source["crosswalk_id"])))
    return {"schema_version": "b100.open_road_candidates.v1", "source_frames": len(catalog["roads"]),
            "known_used_source_groups": len(used_ids), "known_used_crosswalks": len(used_crosswalks),
            "input_sha256": {name: digest(root / path) for name, path in sorted(sources.items())},
            "roles": screen_candidates(catalog["roads"], used_ids, used_crosswalks, config),
            "limitations": ["AV2 approach only; no inserted participant observation or trajectory",
                            "same source and exact city/crosswalk excluded; spatial overlap, other past uses and future splits require review",
                            "candidate parameters require simulator and execution calibration"],
            "assigned_holdout_sources": 0, "physical_samples": 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    raw = args.config.read_bytes()
    result = screen_roads(args.repo, json.loads(raw))
    result["config_sha256"] = sha256(raw).hexdigest()
    result["producer_sha256"] = digest(Path(__file__))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"unique_source_candidates": {k: v["unique_source_candidates"] for k, v in result["roles"].items()}, "physical_samples": 0}))


if __name__ == "__main__":
    main()
