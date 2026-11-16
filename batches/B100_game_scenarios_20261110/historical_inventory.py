"""Verify existing source manifests and summarize distinct evidence scopes."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(root):
    root = root.resolve()
    bases = {
        "b083": "batches/B083_av2_crossings_20261105",
        "b084": "batches/B084_av2_npc_calibration_20261105",
        "b085": "batches/B085_av2_custom_crossings_20261105",
        "b086": "batches/B086_response_dataset_20261105",
        "b087": "batches/B087_cyclist_response_capture_20261105",
        "b088": "batches/B088_targeted_game_production_20261105",
        "b089": "batches/B089_negotiation_events_20261105",
        "b090": "batches/B090_role_visual_models_20261105",
        "b092": "batches/B092_failure_attribution_20261106",
        "b096": "batches/B096_pure_visual_carla_20261110",
        "b040": "batches/B040_real_pedestrian_features_20261102",
        "b041": "batches/B041_feature_calibrated_npc_20261102",
        "b058": "batches/B058_n08_behavior_priors_20261103",
    }
    def load(base, path):
        return json.loads((root / bases[base] / path).read_text(encoding="utf-8"))
    checks = []
    def check(base, relative, expected):
        path = root / bases[base] / relative
        actual = digest(path) if path.is_file() else None
        checks.append({"path": f"{bases[base]}/{relative}", "expected": expected,
                       "actual": actual, "ok": actual == expected and actual is not None})
    screen = load("b083", "results/screen_expand_v4.json")
    check("b083", "records/av2_val_expand_v2.json", screen["manifest_sha256"])
    roads = load("b085", "results/road_approaches.json")
    check("b083", "records/av2_val_expand_v2.json", roads["manifest_sha256"])
    m86 = load("b086", "results/v3/manifest.json")
    check("b086", "results/v3/response_pairs.jsonl", m86["sha256"])
    m88 = load("b088", "results/pilot/manifest.json")
    for name, expected in sorted(m88["file_sha256"].items()):
        check("b088", "results/pilot/" + name, expected)
    m89 = load("b089", "results/v1/manifest.json")
    check("b089", "results/v1/negotiation_events.jsonl", m89["sha256"])
    check("b089", "configs/annotation.json", m89["protocol_sha256"])
    m90 = load("b090", "results/dataset_index/manifest.json")
    for name, expected in sorted(m90["files"].items()):
        check("b090", "results/dataset_index/" + name, expected)
    check("b090", "configs/dataset_acceptance.json", m90["acceptance_config_sha256"])
    events = [json.loads(s) for s in (root / bases["b089"] / "results/v1/negotiation_events.jsonl").read_text(encoding="utf-8").splitlines() if s.strip()]
    labels = dict(Counter(k for row in events for k, val in row["labels"].items() if val))
    event_stats = load("b040", "results/features_v1/event_distributions.json")
    aggregate = load("b041", "results/source_aggregate_v3/aggregate_features.json")
    prior = load("b058", "results/aggregate_comparison.json")
    calibration = load("b084", "results/calibration_point_v1.json")
    b96 = load("b096", "results/physical_memory_v2.json")
    selected_files = {}
    for base in sorted(bases):
        path = root / bases[base] / "report.md"
        selected_files[f"{bases[base]}/report.md"] = digest(path)
    return {
        "schema_version": "b100.inventory.v1", "source_report_sha256": selected_files,
        "manifest_checks": checks, "all_manifest_checks_passed": all(row["ok"] for row in checks),
        "AV2": {"split": "validation", "scenarios": screen["source_scenarios"],
                "path_intersections": {"pedestrian": screen["screening_counts"]["pedestrian_path_intersections"], "cyclist": screen["screening_counts"]["cyclist_path_intersections"]},
                "selected": screen["candidate_counts"], "road_unique_sources": roads["unique_scenarios"],
                "road_branch_frames": len(roads["roads"]), "license": "CC BY-NC-SA 4.0",
                "license_source": "https://www.argoverse.org/av2.html"},
        "aggregate_scope": {"b040_multi_frame_supported_events": event_stats["multi_frame_supported_units"],
                            "b040_exact_units": event_stats["exact_observation_units"],
                            "b040_source_groups": event_stats["source_groups"],
                            "b041_source_groups": aggregate["scope_groups"], "b041_clips": aggregate["scope_clips"],
                            "b041_group_split": prior["source_group_split"],
                            "b041_pedestrian_fit_transitions": aggregate["counts"]["transitions/fit/pedestrian"],
                            "b041_bicycle_fit_transitions": aggregate["counts"]["transitions/fit/bicycle"],
                            "b041_source_states_exported": aggregate["source_states_exported"]},
        "b084": {"backend": calibration["backend"], "episodes": calibration["episodes"]},
        "b086": m86["counts"],
        "b087": {"evidence": f"{bases['b087']}/report.md", "additional_cyclist_source_groups": 1,
                 "already_included_in_b086_v3": True},
        "b088_rule_response": {"groups": m88["counts"]["target"], "by_role": m88["accepted_initial_states"],
                               "scope": "rule_policy_risk_before_order_swap_not_pure_visual"},
        "b089": {"episodes": len(events), "labels": labels, "label_count_matches_manifest": labels == m89["labels"]},
        "b090": {"encounters": m90["encounters"], "target": m90["target"], "diagnostic": m90["diagnostic"],
                 "review_windows": m90["review_windows"], "scope": "rgb_plus_simulator_local_states"},
        "b092": {"scope": "rgb_plus_simulator_local_states", "pure_visual_target": False,
                 "source": "src/trajectory_game/role_model_adapter.py", "original_request_check": "see source_inventory.md"},
        "b096_v2": {"scope": "pure_visual_pedestrian", "cases": {k: {"outcome": v["outcome"], "frames": v["frames"],
                     "contact_count": len(v["contact_events"]), "queries": len(v["queries"])} for k, v in b96["cases"].items()},
                    "matching_prefix_not_established": True},
        "four_target_safe_baseline_accepted": {k: 0 for k in ("normal_pass", "path_entry", "risk_recedes", "multi_round")},
        "four_target_note": "B090/B096 evidence does not establish a complete pure-visual safe-baseline target; B088 uses another scope",
        "training_allowed": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    result = inventory(args.repo)
    result["producer_sha256"] = digest(Path(__file__))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"manifest_checks": len(result["manifest_checks"]), "passed": result["all_manifest_checks_passed"], "b089_labels_match": result["b089"]["label_count_matches_manifest"]}))
    if not result["all_manifest_checks_passed"] or not result["b089"]["label_count_matches_manifest"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
