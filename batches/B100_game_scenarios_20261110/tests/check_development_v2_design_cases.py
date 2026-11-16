"""Check registered v2 arithmetic on synthetic fixtures without source data."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path


BASE = Path(__file__).resolve().parents[1]
PROTOCOL = BASE / "configs/development_behavior_protocol_v2.json"
FIXTURES = BASE / "tests/fixtures/development_behavior_v2_cases.json"
SECURE_CASES = BASE / "tests/fixtures/development_secure_input_cases.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if not args.out.resolve().is_relative_to(BASE) or args.out.exists():
        raise ValueError("output must be a new path inside B100")
    cfg_bytes, fixture_bytes, secure_bytes = PROTOCOL.read_bytes(), FIXTURES.read_bytes(), SECURE_CASES.read_bytes()
    cfg, fixtures, secure = json.loads(cfg_bytes), json.loads(fixture_bytes), json.loads(secure_bytes)
    if fixtures.get("input_kind") != "synthetic_only":
        raise ValueError("fixtures must be synthetic")
    if secure.get("input_kind") != "synthetic_metadata_only":
        raise ValueError("path fixtures must be synthetic metadata")
    if (cfg.get("source_access_policy") != "b100.development_secure_input.v2_persistent_guard"
            or cfg.get("expected_source_count") != 576
            or cfg.get("guard_states") != ["acquiring", "ready", "anchored", "reading", "complete", "aborted"]):
        raise ValueError("unexpected persistent guard protocol")
    def category_bucket(values):
        unique = set(values)
        value = next(iter(unique)) if len(unique) == 1 else None
        return str(value) if type(value) is int and str(value) in cfg["track_category_labels"] else "unknown"
    results = []
    for case in fixtures["cases"]:
        frames, pos, vel, observed = (case[key] for key in ("frames", "position_x", "velocity_x", "observed"))
        center, radius, dt = case["center_index"], cfg["position_speed_window_radius_frames"], cfg["dt_s"]
        tolerance = cfg["v2_comparison_absolute_tolerance"]
        if not (len(frames) == len(pos) == len(vel) == len(observed)):
            raise ValueError("unequal synthetic fixture lengths")
        valid = (center >= radius and center + radius < len(frames)
                 and frames[center-radius:center+radius+1] == list(range(frames[center]-radius, frames[center]+radius+1)))
        source_stopped = abs(vel[center]) <= cfg["source_stopped_max_speed_mps"]
        net, path_speed, state = None, None, "unknown"
        if valid:
            start, end = center - radius, center + radius
            net = abs(pos[end] - pos[start]) / ((end - start) * dt)
            path_speed = sum(abs(pos[i+1] - pos[i]) for i in range(start, end)) / ((end - start) * dt)
            if (abs(vel[center]) <= cfg["source_stopped_max_speed_mps"] + tolerance
                    and net <= cfg["position_stopped_max_net_speed_mps"] + tolerance
                    and path_speed <= cfg["position_stopped_max_path_speed_mps"] + tolerance):
                state = "stopped"
            elif (abs(vel[center]) >= cfg["source_moving_min_speed_mps"] - tolerance
                  and net >= cfg["position_moving_min_net_speed_mps"] - tolerance):
                state = "moving"
        steps = [i for i in range(len(frames) - 1) if frames[i+1] == frames[i] + 1]
        residual = [abs((pos[i+1] - pos[i]) - (vel[i] + vel[i+1]) * dt / 2) for i in steps]
        actual = {"window_valid": valid, "state": state, "source_stopped": source_stopped,
                  "net_speed": round(net, 8) if net is not None else None,
                  "path_speed": round(path_speed, 8) if path_speed is not None else None,
                  "position_path_length": round(sum(abs(pos[i+1] - pos[i]) for i in steps), 8),
                  "source_integral_distance": round(sum((abs(vel[i]) + abs(vel[i+1])) * dt / 2 for i in steps), 8),
                  "residual_over_005_count": sum(x > cfg["adjacent_position_velocity_residual_bins_m"][0] + tolerance for x in residual),
                  "residual_over_020_count": sum(x > cfg["adjacent_position_velocity_residual_bins_m"][1] + tolerance for x in residual),
                  "observed_transition_count": sum(observed[i] != observed[i+1] for i in steps)}
        for key, expected in case["expected"].items():
            value = actual[key]
            if isinstance(expected, (int, float)) and not isinstance(expected, bool) and isinstance(value, (int, float)):
                if not math.isclose(value, expected, rel_tol=0, abs_tol=1e-8):
                    raise AssertionError(f"{case['name']}: {key}: {value} != {expected}")
            elif value != expected:
                raise AssertionError(f"{case['name']}: {key}: {value} != {expected}")
        actual["category_bucket"] = category_bucket(case["category_values"])
        if actual["category_bucket"] != case["expected_category_bucket"]:
            raise AssertionError(f"{case['name']}: category bucket mismatch")
        results.append({"name": case["name"], "actual": actual, "passed": True})
    joint = []
    for case in fixtures["category_pair_cases"]:
        observed_joint = category_bucket(case["vehicle_categories"]) + "|" + category_bucket(case["other_categories"])
        if observed_joint != case["expected_joint"]:
            raise AssertionError("category pair bucket mismatch")
        joint.append(observed_joint)
    comparison_results = []
    for case in fixtures["comparison_cases"]:
        value, threshold, tolerance = case["value"], case["threshold"], cfg["v2_comparison_absolute_tolerance"]
        actual = (value >= threshold - tolerance if case["kind"] == "ge" else
                  value <= threshold + tolerance if case["kind"] == "le" else value > threshold + tolerance)
        if actual != case["expected"]:
            raise AssertionError(f"{case['name']}: comparison mismatch")
        comparison_results.append({"name": case["name"], "actual": actual, "passed": True})
    def has_sequence(bouts, sequence, previous_end=-1):
        if not sequence:
            return True
        return any(state == sequence[0] and start > previous_end and end >= start
                   and has_sequence(bouts, sequence[1:], end) for state, start, end in bouts)
    phase_cases = []
    for case in fixtures["phase_sequence_cases"]:
        vehicle, other = case["vehicle"], case["other"]
        loose = (sum(row[0] == "stopped" for row in vehicle) >= cfg["multi_round_candidate_min_vehicle_stop_bouts"]
                 and sum(row[0] == "moving" for row in other) >= cfg["multi_round_candidate_min_other_move_bouts"])
        vehicle_sequence = loose and has_sequence(vehicle, cfg["strict_vehicle_phase_sequence"])
        both_sequences = vehicle_sequence and has_sequence(other, cfg["both_phase_other_sequence"])
        observed_phase = {"loose": loose, "vehicle_sequence": vehicle_sequence, "both_sequences": both_sequences}
        if observed_phase != case["expected"]:
            raise AssertionError(f"{case['name']}: phase sequence mismatch")
        phase_cases.append({"name": case["name"], "actual": observed_phase, "passed": True})
    def synthetic_windows_path(value):
        value = value.replace("\\", "/")
        if value[:8].upper() == "//?/UNC/":
            return "//" + value[8:]
        if value.startswith("//?/"):
            return value[4:]
        return value
    secure_results = []
    for case in secure["cases"]:
        expected_path = synthetic_windows_path(case["expected_path"]) if isinstance(case.get("expected_path"), str) else None
        actual_path = synthetic_windows_path(case["handle_path"]) if isinstance(case.get("handle_path"), str) else None
        case_sensitive = case.get("case_sensitive")
        same_path = (bool(expected_path) and bool(actual_path) and
                     (expected_path == actual_path if case_sensitive is True else
                      expected_path.lower() == actual_path.lower() if case_sensitive is False else False))
        volume = case.get("ledger_volume_id")
        actual = (same_path and isinstance(volume, str) and bool(volume) and volume == case.get("opened_volume_id")
                  and isinstance(case.get("ledger_directory_id"), str) and bool(case["ledger_directory_id"])
                  and case["ledger_directory_id"] == case.get("opened_directory_id")
                  and isinstance(case.get("ledger_file_id"), str) and bool(case["ledger_file_id"])
                  and case["ledger_file_id"] == case.get("opened_file_id") and type(case.get("link_count")) is int and case["link_count"] == 1
                  and case.get("directory_reparse") is False and case.get("file_reparse") is False and case.get("ledger_ids_unique") is True
                  and case.get("directory_handles_locked") is True and case.get("write_delete_sharing_blocked") is True and case.get("same_handle") is True)
        if actual != case["expected_read_allowed"]:
            raise AssertionError(f"{case['name']}: synthetic path guard mismatch")
        secure_results.append({"name": case["name"], "read_allowed": actual, "passed": True})
    auxiliary = []
    for case in secure["directory_identity_cases"]:
        paths, identities, actual = {}, {}, type(case.get("case_sensitive")) is bool
        for path, identity in case["paths_and_ids"]:
            path = synthetic_windows_path(path)
            if case.get("case_sensitive") is False:
                path = path.lower()
            if (path in paths and paths[path] != identity) or (identity in identities and identities[identity] != path):
                actual = False
            paths[path], identities[identity] = identity, path
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: directory identity mismatch")
        auxiliary.append({"name": case["name"], "actual": actual})
    for case in secure["platform_cases"]:
        actual = (case["os"] == "windows" and case["filesystem"] == "NTFS"
                  and type(case["file_id_bits"]) is int and case["file_id_bits"] == 128)
        if actual != case["expected_supported"]:
            raise AssertionError(f"{case['name']}: platform mismatch")
        auxiliary.append({"name": case["name"], "actual": actual})
    for case in secure["cache_provenance_cases"]:
        actual = (case["trusted_assumption_accepted"] is True and case["intervening_write_monitoring"] == "unknown"
                  and case["evidence_complete"] is True)
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: provenance mismatch")
        auxiliary.append({"name": case["name"], "actual": actual})
    for case in secure["read_handle_cases"]:
        actual = case["access"] == "GENERIC_READ" and case["share_write"] is False and case["share_delete"] is False
        if actual != case["expected_protects_read"]:
            raise AssertionError(f"{case['name']}: handle access mismatch")
        auxiliary.append({"name": case["name"], "actual": actual})
    for case in secure["file_metadata_cases"]:
        ledger, opened = case["ledger"], case["opened"]
        actual = (case["continuously_held"] is True and isinstance(ledger.get("id"), str) and bool(ledger["id"])
                  and type(ledger.get("size")) is int and type(ledger.get("change_time")) is int and ledger == opened)
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: file metadata mismatch")
        auxiliary.append({"name": case["name"], "actual": actual})
    for case in secure["access_anchor_cases"]:
        keys = (("trusted_anchor", "actual_anchor"), ("frozen_ledger", "supplied_ledger"),
                ("frozen_manifest", "supplied_manifest"), ("frozen_catalog", "supplied_catalog"),
                ("frozen_root", "opened_root"), ("frozen_source", "source_expected"))
        actual = all(isinstance(case.get(left), str) and bool(case[left]) and case[left] == case.get(right) for left, right in keys)
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: independent anchor mismatch")
        auxiliary.append({"name": case["name"], "actual": actual})
    guard_cases = []
    for case in secure["guard_session_cases"]:
        session = dict(secure["guard_session_defaults"])
        session.update(case["override"])
        for key in case.get("remove", []):
            session.pop(key, None)
        pid, creation, nonce = session.get("registered_pid"), session.get("registered_creation_time"), session.get("registered_nonce")
        state, read_count = session.get("state"), session.get("read_count")
        actual = ((state == "anchored" and type(read_count) is int and read_count == 0
                   or state == "reading" and type(read_count) is int and 1 <= read_count < cfg["expected_source_count"])
                  and type(session.get("expected_file_count")) is int and session["expected_file_count"] == cfg["expected_source_count"]
                  and type(session.get("locked_file_count")) is int and session["locked_file_count"] == session["expected_file_count"]
                  and type(pid) is int and pid > 0 and type(session.get("current_pid")) is int and pid == session["current_pid"]
                  and type(creation) is int and creation > 0 and type(session.get("current_creation_time")) is int
                  and creation == session["current_creation_time"]
                  and isinstance(nonce, str) and bool(nonce) and nonce == session.get("current_nonce")
                  and all(session.get(key) is True for key in ("directory_handles_live", "file_handles_live", "process_live",
                      "duplicate_handles_live", "same_kernel_objects", "object_comparison_available",
                      "controller_process_handle_live", "controller_process_handle_original", "next_source_unread",
                      "anchor_independently_delivered", "ledger_bound_to_anchor", "cache_host_assumption_accepted",
                      "control_channel_live", "original_handles_only"))
                  and session.get("content_read_before_anchor") is False)
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: guard session mismatch")
        guard_cases.append({"name": case["name"], "actual": actual})
    sequence_cases = []
    for case in secure["guard_sequence_cases"]:
        state, seen, rejected = "ready", set(), 0
        for event in case["events"]:
            if event in ("handle_lost", "handle_closed_and_number_reused", "process_exit") and state != "complete":
                state = "aborted"
            elif event == "anchor" and state == "ready":
                state = "anchored"
            elif event.startswith("read:") and state in ("anchored", "reading") and event[5:] in {"a", "b"} and event[5:] not in seen:
                seen.add(event[5:])
                state = "reading"
            elif event == "finish" and state == "reading" and seen == {"a", "b"}:
                state = "complete"
            else:
                rejected += 1
                if state != "complete":
                    state = "aborted"
        if state != case["expected_state"] or rejected != case["expected_rejected"]:
            raise AssertionError(f"{case['name']}: guard state sequence mismatch")
        sequence_cases.append({"name": case["name"], "state": state, "rejected": rejected})
    publication_cases = []
    for case in secure["publication_cases"]:
        publication = dict(secure["publication_defaults"])
        publication.update(case["override"])
        actual = (type(publication.get("worker_exit_code")) is int and publication["worker_exit_code"] == 0
                  and publication.get("guard_state") == "complete" and publication.get("analysis_complete") is True
                  and type(publication.get("received_unique_source_count")) is int
                  and publication["received_unique_source_count"] == cfg["expected_source_count"]
                  and all(publication.get(key) is True for key in ("original_process_handle_retained", "control_channel_live_through_worker",
                      "receipt_nonce_matches", "receipt_anchor_matches", "output_bytes_match", "output_files_published", "receipt_written_last",
                      "receipts_cover_frozen_sources", "source_receipts_match_session")))
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: publication mismatch")
        publication_cases.append({"name": case["name"], "actual": actual})
    metadata_cases = []
    for case in secure["metadata_input_cases"]:
        metadata = dict(secure["metadata_input_defaults"])
        metadata.update(case["override"])
        actual = (all(metadata.get(key) is True for key in ("registered_path", "registration_directory",
                      "expected_volume_and_file_id", "parent_handles_locked", "same_read_handle", "trusted_identity_delivered"))
                  and metadata.get("reparse") is False and metadata.get("source_cache_target") is False
                  and type(metadata.get("link_count")) is int and metadata["link_count"] == 1)
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: metadata input mismatch")
        metadata_cases.append({"name": case["name"], "actual": actual})
    joint_cases = []
    for case in secure["publication_joint_cases"]:
        expected, receipts = case["expected_ids"], case["receipts"]
        actual = (case["guard_state"] == "complete" and type(case["claimed_count"]) is int
                  and case["claimed_count"] == len(expected) == len(receipts)
                  and len(set(expected)) == len(expected) and len(set(receipts)) == len(receipts)
                  and set(expected) == set(receipts))
        if actual != case["expected_valid"]:
            raise AssertionError(f"{case['name']}: joint guard publication mismatch")
        joint_cases.append({"name": case["name"], "actual": actual})
    output = {"schema_version": "b100.development_behavior_v2_design_check.v1", "input_kind": "synthetic_only",
              "protocol_sha256": sha256(cfg_bytes).hexdigest(), "fixtures_sha256": sha256(fixture_bytes).hexdigest(),
              "secure_input_fixtures_sha256": sha256(secure_bytes).hexdigest(),
              "producer_sha256": sha256(Path(__file__).read_bytes()).hexdigest(), "cases": results,
              "category_bucket_counts": dict(sorted(Counter(x["actual"]["category_bucket"] for x in results).items())),
              "pair_category_buckets": joint, "phase_sequence_cases": phase_cases, "comparison_cases": comparison_results,
              "secure_input_cases": secure_results, "secure_auxiliary_cases": auxiliary, "guard_session_cases": guard_cases,
              "guard_sequence_cases": sequence_cases, "publication_cases": publication_cases, "publication_joint_cases": joint_cases,
              "metadata_input_cases": metadata_cases,
              "secure_input_check_kind": "abstract_contract_not_os_implementation",
              "development_behavior_inspected": False, "heldout_behavior_inspected": False,
              "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(output, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({"synthetic_cases_passed": len(results), "phase_cases_passed": len(phase_cases),
                      "comparison_cases_passed": len(comparison_results), "secure_input_cases_passed": len(secure_results),
                      "secure_auxiliary_cases_passed": len(auxiliary), "guard_session_cases_passed": len(guard_cases),
                      "guard_sequence_cases_passed": len(sequence_cases), "publication_cases_passed": len(publication_cases),
                      "publication_joint_cases_passed": len(joint_cases),
                      "metadata_input_cases_passed": len(metadata_cases),
                      "protocol_sha256": output["protocol_sha256"]}))


if __name__ == "__main__":
    main()
