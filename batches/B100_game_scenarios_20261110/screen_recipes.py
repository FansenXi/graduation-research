"""Screen synthetic scenario recipes without running a simulator."""
import argparse
import hashlib
import json
import math
from pathlib import Path


def screen(config):
    if config.get("source_kind") != "synthetic_design_only":
        raise ValueError("B100 recipes must be explicitly synthetic")
    splits = config["splits"]
    for key in ("source_group", "road_group", "policy_group"):
        seen = {}
        for item in splits:
            value = item[key]
            if not value or value in seen and seen[value] != item["name"]:
                raise ValueError(f"{key} crosses splits: {value}")
            seen[value] = item["name"]
    if len({s["name"] for s in splits}) != len(splits):
        raise ValueError("duplicate split")

    params = config["kinematic_screen"]
    a = params["max_nominal_deceleration_mps2"]
    if not isinstance(a, (float, int)) or not math.isfinite(a) or a <= 0:
        raise ValueError("invalid nominal deceleration")
    if len(set(config["targets"])) != len(config["targets"]):
        raise ValueError("duplicate target")
    rows = []
    for split in sorted(splits, key=lambda x: x["name"]):
        for family in sorted(config["families"], key=lambda x: x["id"]):
            for target in sorted(config["targets"]):
                reasons = []
                roles = family["roles"]
                speed, distance = family["speed_mps"], family["distance_m"]
                if (not all(isinstance(x, (int, float)) and math.isfinite(x) for x in (speed, distance))
                        or speed <= 0 or distance <= 0):
                    raise ValueError("distance and speed must be positive finite numbers")
                if len(set(roles)) != len(roles) or "ego" not in roles or family["primary"] not in roles:
                    reasons.append("invalid_roles")
                if "pedestrian" in roles and config["actor_inputs"].get("pedestrian") != "continuous_own_rgb_and_own_state":
                    reasons.append("pedestrian_input_not_pure_visual")
                design = config["target_designs"][target]
                if design.get("scripted_future") is not False or design.get("initial_corridor") not in ("outside", "occupied"):
                    reasons.append("invalid_target_design")
                if any(role not in config["actor_templates"] or not finite_positive(config["actor_templates"][role].get("nominal_speed_mps")) for role in roles if role != "ego"):
                    reasons.append("invalid_actor_template")
                width = params["chosen_lane_width_m"]
                low, high = params["lane_width_m"]
                if not low <= width <= high:
                    reasons.append("lane_width_outside_configured_range")
                reserve = distance - speed * speed / (2 * a) - params["reserve_margin_m"]
                if reserve < params["minimum_reserve_m"]:
                    reasons.append("nominal_stopping_reserve")
                rows.append({
                    "recipe_id": f"{split['name']}:{family['id']}:{target}",
                    "split": split["name"], "source_group": split["source_group"],
                    "road_group": split["road_group"], "policy_group": split["policy_group"],
                    "family": family["id"], "roles": roles, "primary": family["primary"],
                    "target": target, "distance_m": distance, "speed_mps": speed,
                    "target_design": design,
                    "actor_templates": {k: config["actor_templates"][k] for k in roles if k != "ego" and k in config["actor_templates"]},
                    "nominal_stopping_reserve_m": round(reserve, 4),
                    "ego_interventions": config["ego_interventions"],
                    "comparison_modes": config["comparison_modes"],
                    "actor_inputs": {k: config["actor_inputs"][k] for k in roles if k != "ego"},
                    "status": "synthetic_candidate" if not reasons else "rejected",
                    "reasons": reasons,
                })
    if len({x["recipe_id"] for x in rows}) != len(rows):
        raise ValueError("duplicate recipe id")
    return {"schema_version": "b100.screen_result.v1", "physical_samples": 0,
            "physical_readiness": "not_verified", "candidates": rows}


def finite_positive(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    raw = args.config.read_bytes()
    result = screen(json.loads(raw))
    result["config_sha256"] = hashlib.sha256(raw).hexdigest()
    result["producer_sha256"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"candidates": len(result["candidates"]), "rejected": sum(r["status"] == "rejected" for r in result["candidates"]), "physical_samples": 0}))


if __name__ == "__main__":
    main()
