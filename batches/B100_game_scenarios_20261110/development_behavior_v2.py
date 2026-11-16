"""Audit position/velocity consistency and offline dual-evidence motion on B083."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import os
from pathlib import Path
import platform
import queue
import sys
import tempfile
import threading
import time

import numpy as np
import pyarrow as pa
import pyarrow.parquet as parquet

import development_behavior as v1
import secure_development_input as secure


PROTOCOL_SHA256 = "372e5fff74825b1784a8a3874a1c06bd0004bb6793f81131c6251f85d01dd1d3"
BASE_PRODUCER_SHA256 = "4a215af565cc8b848ff02d77974444259e8d721f54ebbcab8b12676b5db1e864"
STAGES = ("both_stop_and_move", "loose", "vehicle_sequence", "both_sequences")


def digest(data):
    return sha256(data).hexdigest()


def verify_base_producer(path):
    if digest(path.read_bytes()) != BASE_PRODUCER_SHA256:
        raise ValueError("v1 development behavior source SHA-256 mismatch")


def at_least(value, threshold, protocol):
    return v1.finite(value) and value >= threshold - protocol["v2_comparison_absolute_tolerance"]


def at_most(value, threshold, protocol):
    return v1.finite(value) and value <= threshold + protocol["v2_comparison_absolute_tolerance"]


def strictly_above(value, threshold, protocol):
    return v1.finite(value) and value > threshold + protocol["v2_comparison_absolute_tolerance"]


def observed_label(value):
    return "true" if value is True else "false" if value is False else "unknown"


def category_info(values, protocol):
    distinct = {(type(value).__name__, repr(value)): value for value in values}
    unique = [distinct[key] for key in sorted(distinct)]
    if len(unique) == 1 and type(unique[0]) is int and str(unique[0]) in protocol["track_category_labels"]:
        return str(unique[0]), unique, None
    reason = ("multiple_values" if len(unique) > 1 else "missing" if unique == [None]
              else "unrecognized_value")
    return "unknown", unique, reason


def percentiles(values):
    if len(values) == 0:
        return None
    return {"median": v1.rounded(np.quantile(values, 0.5, method="linear")),
            "p90": v1.rounded(np.quantile(values, 0.9, method="linear")),
            "max": v1.rounded(np.max(values))}


def extract_tracks(table, sid, base, protocol):
    data = table.to_pydict()
    if v1.single_value(data["scenario_id"], "scenario_id") != sid:
        raise ValueError("scenario_id differs from manifest")
    city = v1.single_value(data["city"], "city")
    focal = v1.single_value(data["focal_track_id"], "focal_track_id")
    groups = defaultdict(list)
    row_quality = Counter({"raw_rows": table.num_rows,
                           "missing_or_nonfinite_heading_rows": sum(not v1.finite(x) for x in data["heading"])})
    all_observed = Counter(observed_label(x) for x in data["observed"])
    for i, track_id in enumerate(data["track_id"]):
        if not isinstance(track_id, str) or not track_id:
            row_quality["missing_track_id_rows"] += 1
        else:
            groups[track_id].append(i)
    excluded, category_issues = Counter(), Counter()
    tracks = []
    for track_id, indices in sorted(groups.items()):
        kinds = {data["object_type"][i] for i in indices}
        if len(kinds) != 1 or not isinstance(next(iter(kinds)), str) or not next(iter(kinds)):
            excluded["inconsistent_or_missing_type"] += 1
            continue
        kind = next(iter(kinds))
        category, original_categories, category_issue = category_info([data["object_category"][i] for i in indices], protocol)
        if category_issue:
            category_issues[category_issue] += 1
        times = [data["timestep"][i] for i in indices if type(data["timestep"][i]) is int]
        if len(times) != len(set(times)):
            excluded["duplicate_timestep"] += 1
            continue
        valid = []
        for i in indices:
            t = data["timestep"][i]
            if type(t) is not int or not base["valid_timestep_min"] <= t <= base["valid_timestep_max"]:
                row_quality["invalid_timestep_rows"] += 1
                continue
            if not all(v1.finite(data[key][i]) for key in ("position_x", "position_y", "velocity_x", "velocity_y")):
                row_quality["invalid_kinematic_rows"] += 1
                continue
            valid.append(i)
        if len(valid) < base["min_track_valid_samples"]:
            excluded["too_few_valid_samples"] += 1
            continue
        valid.sort(key=lambda i: data["timestep"][i])
        frames = np.array([data["timestep"][i] for i in valid], dtype=np.int64)
        position = np.array([[data["position_x"][i], data["position_y"][i]] for i in valid], dtype=np.float64)
        velocity = np.array([[data["velocity_x"][i], data["velocity_y"][i]] for i in valid], dtype=np.float64)
        row_quality["valid_samples"] += len(valid)
        row_quality["tracks_with_gaps"] += int(np.any(np.diff(frames) != 1))
        tracks.append({"track_id": track_id, "object_type": kind, "category": category,
                       "original_categories": original_categories, "category_issue": category_issue,
                       "is_av": track_id == "AV", "is_focal": track_id == focal, "frames": frames,
                       "position": position, "velocity": velocity,
                       "observed": [data["observed"][i] for i in valid],
                       "category_values": [data["object_category"][i] for i in valid]})
    return {"city": city, "focal_track_id": focal, "observed_all_rows": dict(sorted(all_observed.items())),
            "row_quality": dict(sorted(row_quality.items())), "excluded_tracks": dict(sorted(excluded.items())),
            "category_issues": dict(sorted(category_issues.items()))}, tracks


def source_row(track, index):
    return {"frame": int(track["frames"][index]), "observed": track["observed"][index],
            "object_category": track["category_values"][index],
            "position_x": float(track["position"][index, 0]), "position_y": float(track["position"][index, 1]),
            "velocity_x": float(track["velocity"][index, 0]), "velocity_y": float(track["velocity"][index, 1])}


def motion_block(track, start, end, protocol):
    pos = track["position"][start:end]
    vel = track["velocity"][start:end]
    dt = protocol["dt_s"]
    with np.errstate(over="ignore", invalid="ignore"):
        position_steps = np.diff(pos, axis=0)
        velocity_steps = (vel[:-1] + vel[1:]) * dt / 2
        residuals = np.linalg.norm(position_steps - velocity_steps, axis=1)
        displacement = pos[-1] - pos[0]
        integrated = np.sum(velocity_steps, axis=0)
        position_distances = np.linalg.norm(pos - pos[0], axis=1)
        path_length = np.sum(np.linalg.norm(position_steps, axis=1))
        speed_integral = np.sum((np.linalg.norm(vel[:-1], axis=1) + np.linalg.norm(vel[1:], axis=1)) * dt / 2)
        net_difference = np.linalg.norm(displacement - integrated)
    if not all(np.all(np.isfinite(value)) for value in (pos, vel, position_steps, velocity_steps, residuals,
            displacement, integrated, position_distances, path_length, speed_integral, net_difference)):
        raise ValueError("nonfinite derived position or velocity quantity")
    observed = Counter(observed_label(x) for x in track["observed"][start:end])
    transitions = Counter(observed_label(track["observed"][i]) + "_to_" + observed_label(track["observed"][i+1])
                          for i in range(start, end - 1))
    q1, q2 = protocol["adjacent_position_velocity_residual_bins_m"]
    return {"start_frame": int(track["frames"][start]), "end_frame": int(track["frames"][end - 1]),
            "samples": end - start, "intervals": end - start - 1,
            "observed_samples": dict(sorted(observed.items())), "observed_endpoint_pairs": dict(sorted(transitions.items())),
            "position_displacement_xy_m": [v1.rounded(x) for x in displacement],
            "position_net_displacement_m": v1.rounded(np.linalg.norm(displacement)),
            "position_max_from_start_m": v1.rounded(np.max(position_distances)),
            "position_path_length_m": v1.rounded(path_length),
            "velocity_integral_xy_m": [v1.rounded(x) for x in integrated],
            "velocity_integral_displacement_m": v1.rounded(np.linalg.norm(integrated)),
            "velocity_speed_integral_m": v1.rounded(speed_integral),
            "net_vector_difference_m": v1.rounded(net_difference),
            "adjacent_residual_m": percentiles(residuals),
            "residual_over_005_m": int(np.sum(residuals > q1 + protocol["v2_comparison_absolute_tolerance"])),
            "residual_over_020_m": int(np.sum(residuals > q2 + protocol["v2_comparison_absolute_tolerance"]))}


def source_stop_bouts(track, protocol):
    speed = np.linalg.norm(track["velocity"], axis=1)
    stops = []
    for start, end in v1.contiguous_ranges(track["frames"], speed <= protocol["source_stopped_max_speed_mps"]):
        if end - start < protocol["min_bout_consecutive_samples"]:
            continue
        block = motion_block(track, start, end, protocol)
        displacement = np.linalg.norm(track["position"][start:end] - track["position"][start], axis=1)
        maximum = start + int(np.argmax(displacement))
        block["source_rows"] = {"start": source_row(track, start), "end": source_row(track, end - 1),
                                "max_position_displacement": source_row(track, maximum)}
        stops.append(block)
    return stops


def analyze_track(track, protocol):
    frames = track["frames"]
    ranges = v1.contiguous_ranges(frames, np.ones(len(frames), dtype=bool))
    blocks = [motion_block(track, start, end, protocol) for start, end in ranges]
    adjacent = np.flatnonzero(np.diff(frames) == 1)
    dt = protocol["dt_s"]
    records = []
    for i in adjacent:
        delta = track["position"][i+1] - track["position"][i]
        integral = (track["velocity"][i+1] + track["velocity"][i]) * dt / 2
        records.append({"track_id": track["track_id"], "object_type": track["object_type"], "category": track["category"],
                        "start_frame": int(frames[i]), "end_frame": int(frames[i+1]),
                        "residual_m": float(np.linalg.norm(delta - integral)),
                        "observed_pair": observed_label(track["observed"][i]) + "_to_" + observed_label(track["observed"][i+1]),
                        "start": source_row(track, i), "end": source_row(track, i+1)})
    description = {"track_id": track["track_id"], "object_type": track["object_type"], "category": track["category"],
                   "original_categories": track["original_categories"], "category_issue": track["category_issue"],
                   "is_av": track["is_av"], "is_focal": track["is_focal"], "valid_samples": len(frames),
                   "observed_samples": dict(sorted(Counter(observed_label(x) for x in track["observed"]).items())),
                   "blocks": blocks, "source_stop_bouts": source_stop_bouts(track, protocol)}
    return description, records


def classify_windows(frames, positions, velocity, observed, protocol):
    labels, reasons, transition_count = [], Counter(), 0
    radius, dt = protocol["position_speed_window_radius_frames"], protocol["dt_s"]
    with np.errstate(over="ignore", invalid="ignore"):
        speed = np.linalg.norm(velocity, axis=1)
    for i in range(len(frames)):
        lo, hi = i - radius, i + radius
        if lo < 0 or hi >= len(frames) or not np.all(np.diff(frames[lo:hi+1]) == 1):
            labels.append("unknown")
            reasons["window_incomplete"] += 1
            continue
        with np.errstate(over="ignore", invalid="ignore"):
            net = float(np.linalg.norm(positions[hi] - positions[lo])) / ((hi - lo) * dt)
            path = float(np.sum(np.linalg.norm(np.diff(positions[lo:hi+1], axis=0), axis=1))) / ((hi - lo) * dt)
        if not all(v1.finite(float(value)) for value in (speed[i], net, path)):
            labels.append("unknown")
            reasons["nonfinite_derived"] += 1
            continue
        states = [observed_label(x) for x in observed[lo:hi+1]]
        transition_count += int(len(set(states)) > 1)
        if (at_most(float(speed[i]), protocol["source_stopped_max_speed_mps"], protocol)
                and at_most(net, protocol["position_stopped_max_net_speed_mps"], protocol)
                and at_most(path, protocol["position_stopped_max_path_speed_mps"], protocol)):
            labels.append("stopped")
        elif (at_least(float(speed[i]), protocol["source_moving_min_speed_mps"], protocol)
              and at_least(net, protocol["position_moving_min_net_speed_mps"], protocol)):
            labels.append("moving")
        else:
            labels.append("unknown")
            if at_most(float(speed[i]), protocol["source_stopped_max_speed_mps"], protocol):
                reasons["source_stopped_position_disagrees"] += 1
            elif at_least(float(speed[i]), protocol["source_moving_min_speed_mps"], protocol):
                reasons["source_moving_position_disagrees"] += 1
            else:
                reasons["source_speed_threshold_gap"] += 1
    return labels, dict(sorted(reasons.items())), transition_count


def dual_bouts(frames, positions, labels, kind, protocol):
    result = []
    for state in ("stopped", "moving"):
        for start, end in v1.contiguous_ranges(frames, np.array([label == state for label in labels], dtype=bool)):
            if end - start < protocol["min_bout_consecutive_samples"]:
                continue
            displacement = float(np.linalg.norm(positions[end - 1] - positions[start]))
            if not v1.finite(displacement):
                continue
            if state == "moving" and not at_least(displacement, protocol["moving_min_displacement_m"][kind], protocol):
                continue
            result.append({"state": state, "start_frame": int(frames[start]), "end_frame": int(frames[end - 1]),
                           "samples": end - start, "duration_s": v1.rounded((frames[end - 1] - frames[start]) * protocol["dt_s"]),
                           "displacement_m": v1.rounded(displacement)})
    return sorted(result, key=lambda item: (item["start_frame"], item["end_frame"], item["state"]))


def has_sequence(bouts, sequence, previous_end=-1):
    if not sequence:
        return True
    return any(bout["state"] == sequence[0] and bout["start_frame"] > previous_end
               and has_sequence(bouts, sequence[1:], bout["end_frame"]) for bout in bouts)


def phase_candidates(vehicle, other, protocol):
    loose = (sum(x["state"] == "stopped" for x in vehicle) >= protocol["multi_round_candidate_min_vehicle_stop_bouts"]
             and sum(x["state"] == "moving" for x in other) >= protocol["multi_round_candidate_min_other_move_bouts"])
    vehicle_sequence = loose and has_sequence(vehicle, protocol["strict_vehicle_phase_sequence"])
    both_sequences = vehicle_sequence and has_sequence(other, protocol["both_phase_other_sequence"])
    both_stop_move = all(any(x["state"] == state for x in bouts)
                         for bouts in (vehicle, other) for state in ("stopped", "moving"))
    return {"loose": loose, "vehicle_sequence": vehicle_sequence,
            "both_sequences": both_sequences, "both_stop_and_move": both_stop_move}


def source_state_counts(velocity, base):
    with np.errstate(over="ignore", invalid="ignore"):
        speed = np.linalg.norm(velocity, axis=1)
    finite = np.isfinite(speed)
    stopped = finite & (speed <= base["stopped_max_speed_mps"])
    moving = finite & (speed >= base["moving_min_speed_mps"])
    return {"stopped": int(np.sum(stopped)), "moving": int(np.sum(moving)),
            "unknown": int(np.sum(~(stopped | moving)))}


def evaluate_episode(frames, vehicle, vi, other, oi, base, protocol):
    vp, vv = vehicle["position"][vi], vehicle["velocity"][vi]
    op, ov = other["position"][oi], other["velocity"][oi]
    vo = [vehicle["observed"][i] for i in vi]
    oo = [other["observed"][i] for i in oi]
    vl, vr, vt = classify_windows(frames, vp, vv, vo, protocol)
    ol, oreasons, ot = classify_windows(frames, op, ov, oo, protocol)
    vb = dual_bouts(frames, vp, vl, "vehicle", protocol)
    ob = dual_bouts(frames, op, ol, other["object_type"], protocol)
    return {"start_frame": int(frames[0]), "end_frame": int(frames[-1]), "samples": len(frames),
            "duration_s": v1.rounded((frames[-1] - frames[0]) * protocol["dt_s"]),
            "min_center_distance_m": v1.rounded(np.min(np.linalg.norm(op - vp, axis=1))),
            "vehicle_source_state_frames": source_state_counts(vv, base),
            "other_source_state_frames": source_state_counts(ov, base),
            "vehicle_dual_state_frames": dict(sorted(Counter(vl).items())),
            "other_dual_state_frames": dict(sorted(Counter(ol).items())),
            "vehicle_unknown_reasons": vr, "other_unknown_reasons": oreasons,
            "vehicle_windows_crossing_observed_boundary": vt, "other_windows_crossing_observed_boundary": ot,
            "vehicle_source_only_bouts": v1.motion_bouts(frames, vp, np.linalg.norm(vv, axis=1), "vehicle", base),
            "other_source_only_bouts": v1.motion_bouts(frames, op, np.linalg.norm(ov, axis=1), other["object_type"], base),
            "vehicle_dual_bouts": vb, "other_dual_bouts": ob, **phase_candidates(vb, ob, protocol)}


def analyze_pairs(sid, tracks, base, protocol):
    vehicles = [x for x in tracks if x["object_type"] == base["vehicle_type"]]
    flow = {kind: Counter({key: 0 for key in ("potential_pairs", "common_samples_pairs", "near_any_frame_pairs", "near_episode_pairs")})
            for kind in base["other_types"]}
    pairs = []
    for other in tracks:
        kind = other["object_type"]
        if kind not in flow:
            continue
        for vehicle in vehicles:
            counts = flow[kind]
            counts["potential_pairs"] += 1
            frames, vi, oi = np.intersect1d(vehicle["frames"], other["frames"], assume_unique=True, return_indices=True)
            if len(frames) < base["min_pair_common_samples"]:
                continue
            counts["common_samples_pairs"] += 1
            near = np.linalg.norm(other["position"][oi] - vehicle["position"][vi], axis=1) <= base["near_center_distance_m"]
            if not np.any(near):
                continue
            counts["near_any_frame_pairs"] += 1
            ranges = [(a, b) for a, b in v1.contiguous_ranges(frames, near) if b-a >= base["min_near_consecutive_samples"]]
            if not ranges:
                continue
            counts["near_episode_pairs"] += 1
            episodes = [evaluate_episode(frames[a:b], vehicle, vi[a:b], other, oi[a:b], base, protocol) for a, b in ranges]
            pairs.append({"scenario_id": sid, "vehicle_track_id": vehicle["track_id"], "vehicle_category": vehicle["category"],
                          "other_track_id": other["track_id"], "other_type": kind, "other_category": other["category"],
                          "common_samples": len(frames), "episodes": episodes})
    return {key: dict(value) for key, value in flow.items()}, sorted(pairs, key=lambda p: (p["other_type"], p["other_track_id"], p["vehicle_track_id"]))


def residual_summary(items, protocol):
    values = np.array([item["residual_m"] for item in items], dtype=float)
    low, high = protocol["adjacent_position_velocity_residual_bins_m"]
    groups = defaultdict(list)
    for item in items:
        groups[item["observed_pair"]].append(item["residual_m"])
    if not np.all(np.isfinite(values)):
        raise ValueError("nonfinite residual")
    tol = protocol["v2_comparison_absolute_tolerance"]
    return {"intervals": len(items), "adjacent_residual_m": percentiles(values),
            "residual_over_005_m": int(np.sum(values > low + tol)), "residual_over_020_m": int(np.sum(values > high + tol)),
            "observed_endpoint_pairs": {key: {"intervals": len(vals),
                "residual_over_005_m": sum(x > low + tol for x in vals), "residual_over_020_m": sum(x > high + tol for x in vals)}
                for key, vals in sorted(groups.items())}}


def block_motion_summary(tracks, dimensions):
    groups = defaultdict(Counter)
    for track in tracks:
        key = tuple(track[name] for name in dimensions)
        values = groups[key]
        values["tracks"] += 1
        for block in track["blocks"]:
            values["blocks"] += 1
            values["intervals"] += block["intervals"]
            for name in ("position_net_displacement_m", "position_path_length_m", "velocity_integral_displacement_m",
                         "velocity_speed_integral_m", "net_vector_difference_m"):
                values[name + "_sum"] += block[name]
            values["maximum_position_displacement_m"] = max(values["maximum_position_displacement_m"],
                                                               block["position_max_from_start_m"])
    return [{**dict(zip(dimensions, key)), **{name: v1.rounded(value) if isinstance(value, float) else value
                                              for name, value in sorted(values.items())}}
            for key, values in sorted(groups.items())]


def analyze_quality_source(record, base_protocol, protocol, guard, anchor):
    data, _receipt = guard.read_checked(record, anchor)
    table = parquet.read_table(pa.BufferReader(data), columns=base_protocol["columns"])
    source, tracks = extract_tracks(table, record["scenario_id"], base_protocol, protocol)
    summaries, by_role, grouped = [], defaultdict(list), defaultdict(list)
    for track in tracks:
        description, residuals = analyze_track(track, protocol)
        summaries.append(description)
        by_role[track["object_type"]].extend(residuals)
        grouped[(track["object_type"], track["category"])].extend(residuals)
    quality = []
    for (role, category), items in sorted(grouped.items()):
        quality.append({"role": role, "category": category, **residual_summary(items, protocol)})
    examples = {}
    for role, items in sorted(by_role.items()):
        selected = sorted(items, key=lambda x: (-x["residual_m"], x["track_id"], x["start_frame"]))[
            :protocol["residual_examples_per_source_role"]]
        examples[role] = [{**x, "residual_m": v1.rounded(x["residual_m"])} for x in selected]
    flow, pairs = analyze_pairs(record["scenario_id"], tracks, base_protocol, protocol)
    source.update({"scenario_id": record["scenario_id"], "track_file_sha256": digest(data), "status": "ok",
                   "track_count_by_role_category": dict(sorted(Counter(x["object_type"] + ":" + x["category"] for x in tracks).items())),
                   "quality_overall": residual_summary([item for values in by_role.values() for item in values], protocol),
                   "quality_by_role": [{"role": role, **residual_summary(items, protocol)} for role, items in sorted(by_role.items())],
                   "quality_by_role_category": quality, "largest_interval_examples_by_role": examples,
                   "block_motion_overall": block_motion_summary(summaries, ()),
                   "block_motion_by_role": block_motion_summary(summaries, ("object_type",)),
                   "block_motion_by_role_category": block_motion_summary(summaries, ("object_type", "category")),
                   "tracks": summaries, "pair_flow": flow})
    return source, pairs


def candidate_summary(pairs, roles):
    accum = {role: {stage: {"pairs": 0, "sources": set(), "vehicle_category": defaultdict(lambda: [0, set()]),
                              "other_category": defaultdict(lambda: [0, set()]), "joint_category": defaultdict(lambda: [0, set()])}
                    for stage in STAGES} for role in roles}
    for pair in pairs:
        for stage in STAGES:
            if not any(ep[stage] for ep in pair["episodes"]):
                continue
            item = accum[pair["other_type"]][stage]
            sid = pair["scenario_id"]
            item["pairs"] += 1
            item["sources"].add(sid)
            for dimension, key in (("vehicle_category", pair["vehicle_category"]), ("other_category", pair["other_category"]),
                                   ("joint_category", pair["vehicle_category"] + "|" + pair["other_category"])):
                item[dimension][key][0] += 1
                item[dimension][key][1].add(sid)
    output = {}
    for role, stages in accum.items():
        output[role] = {}
        for stage, item in stages.items():
            entry = {"pairs": item["pairs"], "sources": len(item["sources"])}
            for dimension in ("vehicle_category", "other_category", "joint_category"):
                entry[dimension] = {key: {"pairs": counts[0], "sources": len(counts[1])}
                                    for key, counts in sorted(item[dimension].items())}
            output[role][stage] = entry
    return output


def aggregate_quality(sources, field, dimensions):
    grouped = {}
    for source in sources:
        for row in source[field]:
            key = tuple(row[name] for name in dimensions)
            value = grouped.setdefault(key, {"counts": Counter(), "sources": set(), "observed": defaultdict(Counter)})
            value["counts"].update({name: row[name] for name in ("intervals", "residual_over_005_m", "residual_over_020_m")})
            if row["intervals"]:
                value["sources"].add(source["scenario_id"])
            for label, counts in row["observed_endpoint_pairs"].items():
                value["observed"][label].update(counts)
    return [{**dict(zip(dimensions, key)), **dict(value["counts"]), "sources": len(value["sources"]),
             "observed_endpoint_pairs": {label: dict(counts) for label, counts in sorted(value["observed"].items())}}
            for key, value in sorted(grouped.items())]


def motion_summary(pairs):
    groups = defaultdict(lambda: {"frames": Counter(), "bouts": Counter(),
                                   "frame_sources": defaultdict(set), "bout_sources": defaultdict(set)})
    for pair in pairs:
        for episode in pair["episodes"]:
            for role, prefix in (("vehicle", "vehicle"), (pair["other_type"], "other")):
                for stream, frame_key, bouts_key in (("source_only", prefix + "_source_state_frames", prefix + "_source_only_bouts"),
                                                      ("dual_evidence", prefix + "_dual_state_frames", prefix + "_dual_bouts")):
                    group = groups[(role, stream)]
                    group["frames"].update(episode[frame_key])
                    group["bouts"].update(item["state"] for item in episode[bouts_key])
                    for bout in episode[bouts_key]:
                        group["bout_sources"][bout["state"]].add(pair["scenario_id"])
                    for state, count in episode[frame_key].items():
                        if count:
                            group["frame_sources"][state].add(pair["scenario_id"])
    return [{"role": key[0], "stream": key[1], "frame_occurrences": dict(sorted(value["frames"].items())),
             "bouts": dict(sorted(value["bouts"].items())),
             "sources_by_frame_state": {state: len(sids) for state, sids in sorted(value["frame_sources"].items())},
             "sources_by_bout_state": {state: len(sids) for state, sids in sorted(value["bout_sources"].items())}}
            for key, value in sorted(groups.items())]


def track_coverage(sources):
    grouped = defaultdict(lambda: {"tracks": 0, "sources": set()})
    for source in sources:
        for item in source["block_motion_by_role_category"]:
            group = grouped[(item["object_type"], item["category"])]
            group["tracks"] += item["tracks"]
            if item["tracks"]:
                group["sources"].add(source["scenario_id"])
    return [{"role": key[0], "category": key[1], "tracks": value["tracks"], "sources": len(value["sources"])}
            for key, value in sorted(grouped.items())]


def analyze(manifest, catalog, base_protocol, protocol, guard, anchor):
    entries = v1.check_source_sets(manifest, catalog, base_protocol)
    sources, pairs = [], []
    for record in entries:
        try:
            source, current = analyze_quality_source(record, base_protocol, protocol, guard, anchor)
            sources.append(source)
            pairs.extend(current)
        except (OSError, ValueError, KeyError, pa.ArrowException) as exc:
            if guard.state == "aborted":
                raise
            sources.append({"scenario_id": record["scenario_id"], "status": "failed", "error_type": type(exc).__name__,
                            "error": str(exc), "track_file_sha256_expected": record.get("files", {}).get("tracks", {}).get("sha256")})
    done = [source for source in sources if source["status"] == "ok"]
    category_issues = Counter()
    for source in done:
        category_issues.update(source["category_issues"])
    flow = {kind: {step: {"pairs": sum(source["pair_flow"][kind][step] for source in done),
                          "sources": sum(source["pair_flow"][kind][step] > 0 for source in done)}
                   for step in ("potential_pairs", "common_samples_pairs", "near_any_frame_pairs", "near_episode_pairs")}
            for kind in base_protocol["other_types"]}
    report = {"schema_version": "b100.development_behavior_quality.v2", "scope": "development_only",
              "expected_sources": len(entries), "completed_sources": len(done), "failed_sources": len(entries)-len(done),
              "complete": len(done) == len(entries), "source_statistical_unit": "source_scenario",
              "heldout_behavior_inspected": False, "category_issues": dict(sorted(category_issues.items())),
              "quality_overall": aggregate_quality(done, "quality_by_role", ()),
              "quality_by_role": aggregate_quality(done, "quality_by_role", ("role",)),
              "quality_by_role_category": aggregate_quality(done, "quality_by_role_category", ("role", "category")),
              "track_coverage_by_role_category": track_coverage(done), "pair_flow": flow,
              "motion_summary_unit": "pair_episode_frame_occurrences_and_bouts; sources deduplicated",
              "motion_summary": motion_summary(pairs),
              "candidate_summary": candidate_summary(pairs, base_protocol["other_types"]),
              "pair_output_count": len(pairs), "sources": sources, "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
    return report, pairs


def _emit(value):
    print(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False), flush=True)


class _ReportingGuard:
    def __init__(self, guard):
        self.guard = guard

    @property
    def state(self):
        return self.guard.state

    def read_checked(self, record, anchor):
        data, receipt = self.guard.read_checked(record, anchor)
        try:
            _emit({"event": "source", "receipt": receipt})
        except BaseException:
            self.guard.close()
            raise
        return data, receipt


def _watch_stdin():
    alive, inbox = threading.Event(), queue.Queue()
    alive.set()
    def watch():
        try:
            line = sys.stdin.readline()
            if not line:
                inbox.put(None)
                return
            inbox.put(line)
            # The stream must remain open and contain no further commands.
            if sys.stdin.readline():
                alive.clear()
        finally:
            alive.clear()
    threading.Thread(target=watch, daemon=True).start()
    return alive, inbox


def _validate_cli_inputs(args):
    for role, supplied in (("manifest", args.manifest), ("catalog", args.catalog), ("base_protocol", args.base_protocol),
                           ("protocol", args.protocol)):
        expected = secure.FIXED_METADATA[role][0]
        if secure._absolute_lexical(supplied) != secure._absolute_lexical(expected):
            raise ValueError("metadata argument does not match registered path: " + role)
    cache = Path("D:/Grad/轨迹博弈研究/work/av2_mf")
    if secure._absolute_lexical(args.cache) != secure._absolute_lexical(cache):
        raise ValueError("cache path does not match registered B083 cache")
    run_dir = secure._validate_registration_paths(args.cache_provenance, args.identity_ledger_out, args.anchor_file)
    secure._validate_new_registration(run_dir)
    return run_dir


class _ProductionMetadataInputs:
    def __init__(self, args):
        self.run_dir = _validate_cli_inputs(args)

    def fixed(self, role, path):
        return secure._read_fixed_metadata(role, path)

    def provenance(self, args):
        return secure._read_registered_metadata(self.run_dir, "provenance", args.cache_provenance_volume,
                                                args.cache_provenance_file_id, args.cache_provenance_sha256)

    def write_ledger(self, data):
        return secure._write_registration_ledger(self.run_dir, data)

    def write_output(self, path, role, data):
        return secure._write_guard_output(path, role, data)


def _worker(args, metadata_inputs=None):
    verify_base_producer(Path(v1.__file__))
    inputs = metadata_inputs if metadata_inputs is not None else _ProductionMetadataInputs(args)
    protocol_bytes = inputs.fixed("protocol", args.protocol)
    if digest(protocol_bytes) != PROTOCOL_SHA256 or secure.PROTOCOL_SHA256 != PROTOCOL_SHA256:
        raise ValueError("v2 protocol version mismatch")
    protocol = secure._json_object(protocol_bytes)
    base_bytes = inputs.fixed("base_protocol", args.base_protocol)
    if digest(base_bytes) != protocol["base_protocol_sha256"]:
        raise ValueError("v1 protocol file hash mismatch")
    base = secure._json_object(base_bytes)
    if protocol["base_protocol_sha256"] != v1.PROTOCOL_SHA256:
        raise ValueError("v1 protocol version mismatch")
    manifest_bytes = inputs.fixed("manifest", args.manifest)
    catalog_bytes = inputs.fixed("catalog", args.catalog)
    provenance_bytes = inputs.provenance(args)
    manifest, catalog = secure._json_object(manifest_bytes), secure._json_object(catalog_bytes)
    alive, inbox = _watch_stdin()
    guard, ledger = secure.GuardSession.acquire_all(manifest_bytes, catalog_bytes, protocol_bytes, args.cache, provenance_bytes)
    try:
        guard._bind_control(alive.is_set)
        ledger_identity = inputs.write_ledger(ledger)
        _emit({"event": "ready", "ledger_sha256": digest(ledger), "guard_identity": guard._identity,
               "ledger_volume": ledger_identity["volume"], "ledger_file_id_128": ledger_identity["file_id_128"]})
        line = inbox.get(timeout=3600)
        if not line:
            raise RuntimeError("control channel closed before independent anchor")
        control = secure._json_object(line.encode("utf-8"))
        if (control.get("command") != "anchor" or control.get("nonce") != guard._identity["nonce"]
                or not isinstance(control.get("anchor_utf8"), str)):
            raise ValueError("invalid guard control message")
        anchor_bytes = control["anchor_utf8"].encode("utf-8")
        anchor_sha256 = control.get("trusted_anchor_sha256")
        guard.accept_frozen_anchor(anchor_bytes, anchor_sha256)
        _emit({"event": "anchored", "guard_identity": guard._identity, "anchor_sha256": anchor_sha256})
        report, pairs = analyze(manifest, catalog, base, protocol, _ReportingGuard(guard), anchor_sha256)
        guard.finish()
        guard._check_live()
        report_bytes, pair_bytes = _serialize_results(report, pairs, protocol)
        output_identity = {"report": inputs.write_output(args.worker_report, "report", report_bytes),
                           "pairs": inputs.write_output(args.worker_pairs, "pairs", pair_bytes)}
        guard._check_live()
        _emit({"event": "complete", "guard_state": guard.state, "guard_identity": guard._identity,
               "ledger_sha256": digest(ledger), "anchor_sha256": anchor_sha256,
               "source_ids": sorted(item["scenario_id"] for item in manifest["scenarios"]),
               "output_sha256": {"report": digest(report_bytes), "pairs": digest(pair_bytes)},
               "output_identity": output_identity})
        return 0
    finally:
        guard.close()


def _serialize_results(report, pairs, protocol):
    report.update({"protocol_sha256": PROTOCOL_SHA256, "base_protocol_sha256": v1.PROTOCOL_SHA256,
                   "manifest_sha256": protocol["manifest_sha256"], "heldout_catalog_sha256": protocol["heldout_catalog_sha256"],
                   "producer_path_sha256_after_import": digest(Path(__file__).read_bytes()),
                   "base_producer_path_sha256_after_import": digest(Path(v1.__file__).read_bytes()),
                   "loaded_code_identity": "trusted_host_assumption_not_verified_from_loaded_bytes",
                   "dependencies": {"python": platform.python_version(), "numpy": np.__version__, "pyarrow": pa.__version__}})
    pair_output = {"schema_version": "b100.development_behavior_pairs.v2", "scope": "development_only",
                   "protocol_sha256": PROTOCOL_SHA256, "manifest_sha256": protocol["manifest_sha256"],
                   "producer_path_sha256_after_import": report["producer_path_sha256_after_import"], "pairs": pairs}
    return tuple((json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
                 for value in (report, pair_output))


def _operator_message(controller, timeout=3600):
    inbox = queue.Queue()
    threading.Thread(target=lambda: inbox.put(sys.stdin.readline()), daemon=True).start()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        controller._check_process(True)
        try:
            line = inbox.get(timeout=min(0.2, deadline - time.monotonic()))
        except queue.Empty:
            continue
        if not line:
            raise RuntimeError("operator control channel closed")
        return secure._json_object(line.encode("utf-8"))
    raise TimeoutError("independent anchor wait timed out")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("manifest", "catalog", "base-protocol", "protocol", "cache", "cache-provenance", "identity-ledger-out",
                   "anchor-file", "report", "pairs", "receipt"):
        parser.add_argument("--" + option, type=Path, required=True)
    parser.add_argument("--cache-provenance-sha256", required=True)
    parser.add_argument("--cache-provenance-volume", required=True)
    parser.add_argument("--cache-provenance-file-id", required=True)
    parser.add_argument("--control-stdin", action="store_true", required=True)
    parser.add_argument("--guard-worker", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--worker-report", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--worker-pairs", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parent
    outputs = (args.identity_ledger_out, args.report, args.pairs, args.receipt)
    if (len({str(path.resolve()) for path in outputs}) != len(outputs)
            or any(path.exists() or not path.resolve().is_relative_to(batch) for path in outputs)):
        raise ValueError("ledger and result paths must be distinct new B100 files")
    if not secure._valid_sha(args.cache_provenance_sha256):
        raise ValueError("cache provenance SHA-256 required")
    run_dir = _validate_cli_inputs(args)
    secure._validate_publication_paths(run_dir, args.report, args.pairs, args.receipt)
    if args.anchor_file.exists():
        raise ValueError("anchor must be created after the guard is ready")
    if args.guard_worker:
        if (args.worker_report is None or args.worker_pairs is None or args.worker_report.exists() or args.worker_pairs.exists()
                or not args.worker_report.resolve().is_relative_to(batch / "runs")
                or not args.worker_pairs.resolve().is_relative_to(batch / "runs")):
            raise ValueError("worker temporary outputs must be new B100 run files")
        return _worker(args)
    runs = (batch / "runs").resolve()
    runs.mkdir(parents=True, exist_ok=True)
    temp = Path(tempfile.mkdtemp(prefix="v2_guard_", dir=runs)).resolve(strict=True)
    if temp.parent != runs or not temp.name.startswith("v2_guard_"):
        raise ValueError("guard workspace outside B100")
    worker_report, worker_pairs = temp / "report.json", temp / "pairs.json"
    options = {"manifest": args.manifest, "catalog": args.catalog, "base-protocol": args.base_protocol,
               "protocol": args.protocol, "cache": args.cache, "cache-provenance": args.cache_provenance,
               "cache-provenance-sha256": args.cache_provenance_sha256, "identity-ledger-out": args.identity_ledger_out,
               "cache-provenance-volume": args.cache_provenance_volume, "cache-provenance-file-id": args.cache_provenance_file_id,
               "anchor-file": args.anchor_file, "report": args.report, "pairs": args.pairs, "receipt": args.receipt,
               "worker-report": worker_report, "worker-pairs": worker_pairs}
    command = [sys._base_executable, "-B", str(Path(__file__).resolve()), "--guard-worker", "--control-stdin"]
    for key, value in options.items():
        command.extend(("--" + key, str(value)))
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(value for value in sys.path if value)
    controller = secure.GuardController.start(command, batch, env=env)
    published = False
    try:
        ready = controller.wait_ready(args.identity_ledger_out)
        _emit({"event": "ready_for_center", "ledger_sha256": ready["ledger_sha256"],
               "ledger_volume": ready["ledger_volume"], "ledger_file_id_128": ready["ledger_file_id_128"],
               "guard_identity": ready["guard_identity"]})
        message = _operator_message(controller)
        if message.get("nonce") != ready["guard_identity"]["nonce"]:
            raise ValueError("operator confirmation does not match current guard")
        anchor = secure._read_registered_metadata(run_dir, "anchor", message.get("anchor_volume"),
                                                  message.get("anchor_file_id_128"), message.get("trusted_anchor_sha256"))
        controller.accept_frozen_anchor(anchor, message.get("trusted_anchor_sha256"))
        completion = controller.wait_and_publish(worker_report, worker_pairs, args.report, args.pairs, args.receipt, run_dir)
        published = True
        _emit({"event": "complete", "guard_state": completion["guard_state"],
               "analysis_complete": completion["analysis_complete"], "source_count": completion["source_count"],
               "receipt": str(args.receipt), "receipt_volume": controller.completion_publication["volume"],
               "receipt_file_id_128": controller.completion_publication["file_id_128"],
               "receipt_sha256": controller.completion_publication["sha256"]})
        return 0 if completion["analysis_complete"] is True else 1
    finally:
        controller.close()
        if published:
            if temp.parent != runs or worker_report.parent != temp or worker_pairs.parent != temp:
                raise ValueError("guard cleanup escaped B100 run directory")
            worker_report.unlink(missing_ok=True)
            worker_pairs.unlink(missing_ok=True)
            temp.rmdir()


if __name__ == "__main__":
    raise SystemExit(main())
