"""Index authorized open-derived point episodes without fabricating B100 physical evidence."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path


def digest(path):
    h = sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def within_root(root, relative):
    relative = Path(relative)
    if relative.is_absolute():
        raise ValueError("episode path must be relative to approved root")
    path = (root / relative).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError("episode path escapes approved root")
    return path


def value_types(value, counter):
    if isinstance(value, bool):
        counter["boolean"] += 1
    elif isinstance(value, (int, float)) and math.isfinite(value):
        counter["numeric_scalar"] += 1
    elif isinstance(value, list):
        counter["vector_or_list"] += 1
        for item in value:
            value_types(item, counter)
    elif isinstance(value, dict):
        for item in value.values():
            value_types(item, counter)
    else:
        counter["other_or_nonfinite"] += 1


def values_match(expected, actual, tolerance):
    if isinstance(expected, bool):
        return isinstance(actual, bool) and expected == actual
    if isinstance(expected, (int, float)) and not isinstance(expected, bool):
        return isinstance(actual, (int, float)) and not isinstance(actual, bool) and math.isfinite(expected) and math.isfinite(actual) and abs(expected - actual) <= tolerance
    if isinstance(expected, list):
        return isinstance(actual, list) and len(expected) == len(actual) and all(values_match(a, b, tolerance) for a, b in zip(expected, actual))
    if isinstance(expected, dict):
        return isinstance(actual, dict) and all(k in actual and values_match(v, actual[k], tolerance) for k, v in expected.items())
    return expected == actual


def collect_episode(run_dir, frozen_contract):
    """Return a source/timing index; actual frame data and prompts are never exported."""
    root = Path(frozen_contract["approved_episode_root"]).resolve()
    path = Path(run_dir).resolve()
    if not path.is_relative_to(root):
        raise ValueError("episode is outside approved root")
    if frozen_contract.get("source_class") != "open_derived_point" or frozen_contract.get("allowed_source_batch") != "B085_av2_custom_crossings_20261105":
        raise ValueError("first-stage exporter permits only the explicitly approved open-derived point source")
    names = ("resolved_run_spec.json", "source_manifest.json", "episode_summary.json", "steps.jsonl")
    missing_files = [name for name in names if not (path / name).is_file()]
    if missing_files:
        return {"status": "invalid_source", "relative_episode": path.relative_to(root).as_posix(),
                "integrity_errors": ["missing_file:" + name for name in missing_files], "missing_evidence": []}
    spec = json.loads((path / names[0]).read_text(encoding="utf-8"))
    source = json.loads((path / names[1]).read_text(encoding="utf-8"))
    summary = json.loads((path / names[2]).read_text(encoding="utf-8"))
    files = {name: digest(path / name) for name in names}
    errors = []
    if source.get("batch") != frozen_contract["allowed_source_batch"]:
        errors.append("source_batch_not_authorized")
    if spec.get("source_manifest") != source:
        errors.append("resolved_spec_source_manifest_mismatch")
    if spec.get("resources", {}).get("backend") != "point" or summary.get("artifact_manifest", {}).get("backend") != "point":
        errors.append("source_backend_not_authorized_point")
    source_id = source.get("road_source", {}).get("scenario_id")
    if not isinstance(source_id, str) or len(source_id) != 36:
        errors.append("missing_open_source_scenario_id")
    if files["steps.jsonl"] != summary.get("artifact_manifest", {}).get("steps_sha256"):
        errors.append("steps_sha256_mismatch")
    episodes = spec.get("episodes", [])
    if len(episodes) != 1 or episodes[0].get("episode_id") != summary.get("episode_id"):
        errors.append("episode_identity_mismatch")
    actors = {item["actor_id"] for item in spec["scene"]["actors"]}
    step_ns = spec["clock"]["physics_step_ns"]
    if step_ns != 50000000:
        errors.append("physics_clock_not_20hz")
    count, previous_native, previous_commands = 0, None, None
    initial_state_sha256 = None
    readback_pairs, initial_empty, query_count = 0, 0, 0
    command_types, readback_types, polygon_vertices = Counter(), Counter(), Counter()
    contact_kinds = Counter()
    with (path / "steps.jsonl").open(encoding="utf-8") as stream:
        for line in stream:
            try:
                row = json.loads(line)
                world = row["world_frame"]
                frame, native = world["frame"], world["native_frame"]
                if frame != count or world["time_ns"] != count * step_ns:
                    errors.append(f"frame_clock_mismatch:{count}")
                    break
                if previous_native is not None and native != previous_native + 1:
                    errors.append(f"native_frame_gap:{count}")
                    break
                if set(world["actors"]) != actors or set(world["feedback"]) != actors:
                    errors.append(f"actor_set_mismatch:{count}")
                    break
                if count == 0:
                    for actor in sorted(actors):
                        feedback = world["feedback"][actor]
                        if feedback["applied_command_id"] is not None:
                            errors.append(f"initial_unexpected_applied_command:{actor}")
                        if feedback["control_readback"] != {}:
                            errors.append(f"initial_unexpected_control_readback:{actor}")
                        if feedback["frame"] != frame:
                            errors.append(f"initial_feedback_frame_mismatch:{actor}")
                        if feedback["applied_command_id"] is None and feedback["control_readback"] == {}:
                            initial_empty += 1
                    initial_bytes = json.dumps(world["actors"], sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
                    initial_state_sha256 = sha256(initial_bytes).hexdigest()
                elif previous_commands is None or set(previous_commands) != actors:
                    errors.append(f"prior_command_set_missing:{count}")
                    break
                else:
                    for actor in actors:
                        command, feedback = previous_commands[actor], world["feedback"][actor]
                        if (command["issued_frame"] != frame - 1 or command["apply_frame"] != frame
                                or feedback["frame"] != frame or feedback["applied_command_id"] != command["command_id"]):
                            errors.append(f"command_readback_time_or_id_mismatch:{count}:{actor}")
                            continue
                        expected = dict(command["control_values"])
                        if "gear" in expected and not expected.get("manual_gear_shift", False):
                            expected.pop("gear")
                        if not values_match(expected, feedback["control_readback"], frozen_contract["control_tolerance"]):
                            errors.append(f"control_readback_value_mismatch:{count}:{actor}")
                        readback_pairs += 1
                for actor in actors:
                    state, feedback = world["actors"][actor], world["feedback"][actor]
                    if state["actor_id"] != actor or feedback["actor_id"] != actor:
                        errors.append(f"actor_identity_mismatch:{count}:{actor}")
                    polygon_vertices[len(state["box_vertices_sl_m"])] += 1
                    value_types(feedback["control_readback"], readback_types)
                for event in world["contact_events"]:
                    contact_kinds[event["event_kind"]] += 1
                query_count += len(row["decisions"])
                commands = row["issued_commands"]
                previous_commands = {command["actor_id"]: command for command in commands}
                if len(previous_commands) != len(commands) or not set(previous_commands).issubset(actors):
                    errors.append(f"duplicate_or_unknown_command:{count}")
                for command in commands:
                    value_types(command["control_values"], command_types)
                previous_native = native
                count += 1
            except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
                errors.append(f"invalid_trace_row:{count}:{type(exc).__name__}")
                break
    if summary.get("frame_count") != count or summary.get("artifact_manifest", {}).get("steps_rows") != count:
        errors.append("summary_frame_count_mismatch")
    if previous_commands:
        errors.append("terminal_command_readback_missing")
    model_root = path / "model_inputs"
    missing = ["nonphysical_point_backend", "pre_decision_scheduler_snapshot_not_recorded",
               "external_point_episode_source_anchor_not_found",
               "per_frame_role_image_availability_not_recorded", "b100_native_prompt_binding_not_recorded",
               "independent_all_pair_risk_and_corridor_evaluation_not_recorded", "physical_runtime_and_gpu_receipts_not_applicable",
               "typed_control_and_polygon_bridge_not_implemented", "b100_physical_bundle_export_not_implemented"]
    if not model_root.is_dir():
        missing.append("model_inputs_directory_absent")
    return {"status": "integrity_failed" if errors else "source_timing_checked",
            "relative_episode": path.relative_to(root).as_posix(), "episode_id": summary.get("episode_id"),
            "source_batch": source.get("batch"), "source_group": source_id,
            "backend": spec.get("resources", {}).get("backend"), "seed": episodes[0].get("seed") if len(episodes) == 1 else None,
            "initial_state_sha256": initial_state_sha256,
            "actors": sorted(actors), "outcome": summary.get("task_outcome"), "fault_recorded": summary.get("fault") is not None,
            "file_sha256": files, "frames": count, "checked_readback_pairs": readback_pairs,
            "initial_feedback_without_prior_command": initial_empty, "query_records": query_count,
            "command_value_types": dict(sorted(command_types.items())), "readback_value_types": dict(sorted(readback_types.items())),
            "polygon_vertex_counts": {str(k): v for k, v in sorted(polygon_vertices.items())},
            "contact_event_kinds": dict(sorted(contact_kinds.items())), "model_inputs_directory_present": model_root.is_dir(),
            "integrity_errors": sorted(set(errors)), "missing_evidence": sorted(missing)}


def build_arm(index, split_manifest):
    errors = list(index["integrity_errors"])
    if index.get("source_group") != split_manifest.get("source_group"):
        errors.append("split_source_group_mismatch")
    if split_manifest.get("split") != "development_only":
        errors.append("source_was_development_screened")
    return {"arm_id": index.get("arm_id"), "episode": index, "split": split_manifest.get("split"),
            "status": "invalid_source_or_timing" if errors else "point_diagnostic_retained",
            "integrity_errors": sorted(set(errors)), "b100_physical_arm": None}


def build_group(arms, pairing_manifest):
    errors = []
    if not arms:
        errors.append("no_arms")
    if any(arm["integrity_errors"] for arm in arms):
        errors.append("one_or_more_arms_failed_integrity")
    for key in ("source_group", "seed", "actors", "initial_state_sha256"):
        values = [json.dumps(arm["episode"].get(key), sort_keys=True) for arm in arms]
        if len(set(values)) > 1:
            errors.append("arm_" + key + "_mismatch")
    branch = pairing_manifest.get("proposed_branch_frame")
    if not isinstance(branch, int) or branch < 0:
        errors.append("invalid_branch_frame")
    return {"group_id": pairing_manifest.get("group_id"), "arms": arms,
            "status": "invalid_or_inconsistent" if errors else "point_diagnostic_retained",
            "integrity_errors": sorted(set(errors)), "pre_branch_history": "single_initial_state_only" if branch == 0 and not errors else "not_verified_by_this_stage",
            "causal_pair_validated": False, "b100_physical_bundle": None, "physical_samples": 0}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--contract", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    raw = args.contract.read_bytes()
    contract = json.loads(raw)
    if contract.get("schema_version") != "b100.offline_export_contract.v1":
        raise ValueError("unsupported frozen contract")
    root = Path(contract["approved_episode_root"]).resolve()
    arms = []
    for requested in contract["arms"]:
        index = collect_episode(within_root(root, requested["relative_episode"]), contract)
        index["arm_id"] = requested["arm_id"]
        arms.append(build_arm(index, contract["split_manifest"]))
    result = build_group(arms, contract["pairing_manifest"])
    result.update(schema_version="b100.offline_export_index.v1", contract_sha256=sha256(raw).hexdigest(),
                  producer_sha256=digest(Path(__file__)))
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"status": result["status"], "arms": len(arms), "physical_samples": 0}))
    if result["integrity_errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
