"""Build explicit development-only initial-state cards from reviewed open approaches."""
import argparse
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path


def aabb_gap(first, second):
    def extents(actor):
        length, width = actor["half_extent_m"]
        heading = actor["initial_heading_rad"]
        return (abs(math.cos(heading)) * length + abs(math.sin(heading)) * width,
                abs(math.sin(heading)) * length + abs(math.cos(heading)) * width)
    a, b = extents(first), extents(second)
    pa, pb = first["initial_sl_m"], second["initial_sl_m"]
    return math.hypot(max(0.0, abs(pa[0] - pb[0]) - a[0] - b[0]),
                      max(0.0, abs(pa[1] - pb[1]) - a[1] - b[1]))


def make_cards(geography, roads, config):
    if config.get("split") != "development_only" or config.get("physical_status") != "unverified":
        raise ValueError("cards require explicit development and unverified physical status")
    geo = {x["source_group"]: x for x in geography["candidates"]}
    all_roles = {role: {x["source_group"]: x for x in data["candidates"]} for role, data in roads["roles"].items()}
    family_ids = [x["id"] for x in config["families"]]
    if len(set(family_ids)) != len(family_ids) or len(set(config["targets"])) != len(config["targets"]):
        raise ValueError("duplicate family or target")
    result = []
    for family in config["families"]:
        source, role = family["source_group"], family["source_role"]
        if source not in geo or source not in all_roles[role]:
            raise ValueError("family source is not a screened role candidate")
        evidence = geo[source]
        if not evidence["map"]["verified"] or evidence["prior_uses"] or evidence["component_has_prior_use"]:
            raise ValueError("family source has unverified map or known development reuse")
        view = all_roles[role][source]
        if not any(x["role"] == role and x["source_frame"] == view["source_frame"] for x in evidence["views"]):
            raise ValueError("geography and source-frame metadata disagree")
        conflict = family["conflict_s_m"]
        speed, distance = view["speed_mps"], view["distance_m"]
        ego_spawn = conflict - distance - speed * config["common_prefix_s"]
        for index, target in enumerate(config["targets"]):
            primary = family["primary"]
            ego_spec, actor_spec = config["actors"]["ego"], config["actors"][primary]
            actors = [{"actor_id": "ego", "kind": "vehicle", "blueprint": ego_spec["blueprint"],
                       "initial_sl_m": [round(ego_spawn, 4), 0.0], "branch_reference_sl_m": [round(conflict - distance, 4), 0.0],
                       "initial_heading_rad": 0.0, "initial_speed_mps": speed, "initial_speed_status": "design_target_not_physically_verified",
                       "goal_sl_m": [conflict + 14.0, 0.0],
                       "half_extent_m": ego_spec["half_extent_m"], "information": ego_spec["information"]}]
            start_l = 1.0 if target == "risk_recedes" else actor_spec["outside_l_m"]
            heading = math.pi / 2 if target == "risk_recedes" else (0.0 if target == "normal_pass" else -math.pi / 2)
            goal = ([conflict + 8.0, start_l] if target == "normal_pass" else
                    [conflict, config["outward_goal_l_m"]] if target == "risk_recedes" else
                    [conflict, config["lane_crossing_goal_l_m"]])
            actors.append({"actor_id": primary, "kind": primary, "blueprint": actor_spec["blueprint"],
                           "initial_sl_m": [conflict, start_l], "initial_heading_rad": round(heading, 8),
                           "initial_speed_mps": 0.0, "reference_speed_mps": actor_spec["reference_speed_mps"],
                           "goal_sl_m": goal, "half_extent_m": actor_spec["half_extent_m"], "information": actor_spec["information"],
                           "pre_branch_behavior": "hold_initial_pose", "first_decision_frame": round(config["common_prefix_s"] / config["physics_dt_s"])})
            secondary = family.get("secondary")
            if secondary == "merge_vehicle":
                spec = config["actors"][secondary]
                actors.append({"actor_id": secondary, "kind": "vehicle", "blueprint": spec["blueprint"],
                               "initial_sl_m": spec["initial_sl_m"], "initial_heading_rad": 0.0,
                               "initial_speed_mps": spec["reference_speed_mps"], "initial_speed_status": "design_target_not_physically_verified",
                               "goal_sl_m": spec["goal_sl_m"],
                               "half_extent_m": spec["half_extent_m"], "information": spec["information"]})
            elif secondary == "pedestrian":
                spec = config["actors"]["pedestrian"]
                cross = target in ("risk_recedes", "multi_round")
                actors.append({"actor_id": "pedestrian_secondary", "kind": "pedestrian", "blueprint": spec["blueprint"],
                               "initial_sl_m": [conflict - 6.0, -3.0], "initial_heading_rad": round(math.pi / 2 if cross else 0.0, 8),
                               "initial_speed_mps": 0.0, "reference_speed_mps": spec["reference_speed_mps"],
                               "goal_sl_m": [conflict - 6.0, 3.6] if cross else [conflict + 2.0, -3.0],
                               "half_extent_m": spec["half_extent_m"], "information": spec["information"]})
            pairs = [{"actors": [a["actor_id"], b["actor_id"]], "aabb_separation_lower_bound_m": round(aabb_gap(a, b), 4)}
                     for a, b in combinations(actors, 2)]
            blockers = ["physical_map_and_spawn_unverified", "source_and_road_are_development", "role_camera_and_model_inputs_unverified",
                        "vehicle_initial_speed_and_recorded_preapproach_unverified"]
            if any(a["kind"] == "pedestrian" for a in actors):
                blockers.append("pedestrian_prompt_memory_and_pose_review_pending")
            if any(a["kind"] == "bicycle" for a in actors):
                blockers.append("independent_bicycle_sensor_policy_pending")
            if secondary == "merge_vehicle":
                blockers.append("independent_merge_vehicle_sensor_verification_pending")
            if secondary == "pedestrian":
                blockers.append("pedestrian_bicycle_three_actor_assembly_pending")
            if any(p["aabb_separation_lower_bound_m"] < .3 for p in pairs):
                blockers.append("initial_pair_separation_requires_review")
            result.append({"card_id": f"{family['id']}:{target}", "family": family["id"], "target": target,
                           "source_group": source, "source_role": role, "source_frame": view["source_frame"],
                           "source_city": view["city"], "source_crosswalk_id": view["crosswalk_id"],
                           "source_lane_id": view["lane_id"], "source_approach_distance_m": distance,
                           "source_approach_speed_mps": speed, "source_lane_width_m": view["source_lane_width_m"],
                           "source_mapping": "real_ego_approach_with_new_synthetic_actors", "split": "development_only",
                           "map": config["map"], "conflict_s_m": conflict, "physics_dt_s": config["physics_dt_s"],
                           "common_prefix_frames": round(config["common_prefix_s"] / config["physics_dt_s"]),
                           "ego_interventions": config["ego_interventions"], "release_after_branch_s": config["intervention_release_s"],
                           "actors": actors, "initial_pair_bounds": pairs, "seed": 9300 + index,
                           "status": "design_not_runspec", "approach_timing_status": "nominal_requires_recorded_preapproach",
                           "physical_verified": False, "blocking_reasons": blockers})
    return {"schema_version": "b100.phase2_scenario_cards_result.v1", "cards": result,
            "physical_samples": 0, "final_holdout_sources": 0,
            "limitations": ["actor future actions arise from closed-loop policies; target names are not outcome labels",
                            "configured vehicle speed and the one-second branch coordinates assume motion that the current CARLA reset and warmup do not initialize",
                            "AABB checks are conservative geometry prechecks, not CARLA collision or spawn validation",
                            "shared Town10HD development road does not provide a held-out simulation road"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--geography", type=Path, required=True)
    parser.add_argument("--roads", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    paths = {"geography": args.geography, "roads": args.roads, "config": args.config}
    raw = {key: path.read_bytes() for key, path in paths.items()}
    result = make_cards(json.loads(raw["geography"]), json.loads(raw["roads"]), json.loads(raw["config"]))
    result["input_sha256"] = {key: sha256(value).hexdigest() for key, value in sorted(raw.items())}
    result["producer_sha256"] = sha256(Path(__file__).read_bytes()).hexdigest()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"cards": len(result["cards"]), "physical_samples": 0, "heldout": 0}))


if __name__ == "__main__":
    main()
