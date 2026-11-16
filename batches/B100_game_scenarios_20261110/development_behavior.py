"""Describe synchronized behavior in the frozen B083 development sources."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
import math
from pathlib import Path
import platform
from uuid import UUID

import numpy as np
import pyarrow
import pyarrow.parquet as parquet


PROTOCOL_SHA256 = "833b9479b23da171e6b9bc5c7c066dcdfc9041211f4c08c32b1b4265766522a0"
FLOW_STEPS = ("potential_pairs", "common_samples_pairs", "near_any_frame_pairs", "near_episode_pairs",
              "path_crossing_pairs", "both_stop_and_move_pairs", "multi_round_motion_pairs")


def digest(data):
    return sha256(data).hexdigest()


def read_pinned_json(path, expected):
    data = path.read_bytes()
    if digest(data) != expected:
        raise ValueError("pinned file SHA-256 mismatch: " + path.name)
    return json.loads(data)


def finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def rounded(value):
    return round(float(value), 6)


def identifier(value):
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except (ValueError, AttributeError):
        return False


def check_source_sets(manifest, catalog, protocol):
    entries = manifest.get("scenarios")
    candidates = catalog.get("candidate_sources")
    if (not isinstance(entries, list) or len(entries) != protocol["expected_source_count"]
            or manifest.get("sample_count") != len(entries)
            or not isinstance(candidates, list) or len(candidates) != protocol["expected_heldout_count"]):
        raise ValueError("source count mismatch")
    dev = [item.get("scenario_id") if isinstance(item, dict) else None for item in entries]
    held = [item.get("source_id") if isinstance(item, dict) else None for item in candidates]
    if (any(not identifier(x) for x in dev + held) or len(set(dev)) != len(dev) or len(set(held)) != len(held)
            or set(dev) & set(held) or catalog.get("behavior_inspected") is not False):
        raise ValueError("invalid, duplicate, overlapping, or behavior-inspected source IDs")
    return sorted(entries, key=lambda item: item["scenario_id"])


def source_bytes(record, cache):
    sid = record["scenario_id"]
    item = record["files"]["tracks"]
    expected_path = f"val/{sid}/scenario_{sid}.parquet"
    if not identifier(sid) or item.get("relative_path") != expected_path:
        raise ValueError("unexpected development source path")
    root = cache.resolve(strict=True)
    target = (root / expected_path).resolve(strict=True)
    if not target.is_relative_to(root) or not target.is_file():
        raise ValueError("development source path escapes cache")
    data = target.read_bytes()
    if len(data) != item.get("bytes") or digest(data) != item.get("sha256"):
        raise ValueError("development source byte count or SHA-256 mismatch")
    return data


def single_value(values, field):
    if not values or any(not isinstance(x, str) or not x for x in values) or len(set(values)) != 1:
        raise ValueError("missing or inconsistent " + field)
    return values[0]


def quantiles(values):
    if len(values) == 0:
        return None
    return {"median": rounded(np.quantile(values, 0.5, method="linear")), "p90": rounded(np.quantile(values, 0.9, method="linear")),
            "max": rounded(np.max(values))}


def extract_tracks(table, sid, protocol):
    data = table.to_pydict()
    if single_value(data["scenario_id"], "scenario_id") != sid:
        raise ValueError("scenario_id differs from manifest")
    city = single_value(data["city"], "city")
    focal = single_value(data["focal_track_id"], "focal_track_id")
    groups = defaultdict(list)
    missing_track_id_rows = 0
    for i, track_id in enumerate(data["track_id"]):
        if not isinstance(track_id, str) or not track_id:
            missing_track_id_rows += 1
        else:
            groups[track_id].append(i)
    quality = Counter({"raw_rows": table.num_rows, "missing_track_id_rows": missing_track_id_rows,
                       "missing_or_nonfinite_heading_rows": sum(not finite(x) for x in data["heading"])})
    all_observed = Counter("true" if value is True else "false" if value is False else "unknown" for value in data["observed"])
    invalid_tracks = Counter()
    raw_types, usable_types, categories = Counter(), Counter(), Counter()
    descriptions, tracks = [], []
    for track_id, indices in sorted(groups.items()):
        types = {data["object_type"][i] for i in indices}
        categories_seen = {data["object_category"][i] for i in indices}
        raw_type = next(iter(types)) if len(types) == 1 and isinstance(next(iter(types)), str) else "invalid_or_mixed"
        raw_types[raw_type] += 1
        if (len(types) != 1 or not isinstance(raw_type, str) or raw_type == "invalid_or_mixed"
                or len(categories_seen) != 1 or type(next(iter(categories_seen))) is not int):
            invalid_tracks["inconsistent_type_or_category"] += 1
            continue
        category = next(iter(categories_seen))
        times = [data["timestep"][i] for i in indices if type(data["timestep"][i]) is int]
        if len(times) != len(set(times)):
            invalid_tracks["duplicate_timestep"] += 1
            continue
        valid = []
        for i in indices:
            t = data["timestep"][i]
            if type(t) is not int or not protocol["valid_timestep_min"] <= t <= protocol["valid_timestep_max"]:
                quality["invalid_timestep_rows"] += 1
                continue
            if not all(finite(data[key][i]) for key in ("position_x", "position_y", "velocity_x", "velocity_y")):
                quality["invalid_kinematic_rows"] += 1
                continue
            valid.append(i)
        if len(valid) < protocol["min_track_valid_samples"]:
            invalid_tracks["too_few_valid_samples"] += 1
            continue
        valid.sort(key=lambda i: data["timestep"][i])
        frames = np.array([data["timestep"][i] for i in valid], dtype=np.int64)
        position = np.array([[data["position_x"][i], data["position_y"][i]] for i in valid], dtype=np.float64)
        velocity = np.array([[data["velocity_x"][i], data["velocity_y"][i]] for i in valid], dtype=np.float64)
        speed = np.linalg.norm(velocity, axis=1)
        consecutive = np.diff(frames) == 1
        speed_changes = np.diff(speed)[consecutive] / protocol["dt_s"]
        observed = Counter("true" if data["observed"][i] is True else "false" if data["observed"][i] is False
                           else "unknown" for i in valid)
        quality["valid_samples"] += len(valid)
        quality["tracks_with_gaps"] += int(not np.all(consecutive))
        usable_types[raw_type] += 1
        categories[f"{raw_type}:{category}"] += 1
        description = {"track_id": track_id, "object_type": raw_type, "object_category": category,
                       "is_av": track_id == "AV", "is_focal": track_id == focal,
                       "valid_samples": len(valid), "observed_samples": dict(sorted(observed.items())),
                       "has_gaps": not bool(np.all(consecutive)), "speed_mps": quantiles(speed),
                       "speed_change_mps2": quantiles(speed_changes)}
        descriptions.append(description)
        tracks.append({"track_id": track_id, "object_type": raw_type, "object_category": category,
                       "frames": frames, "position": position, "velocity": velocity, "speed": speed})
    result = {"city": city, "focal_track_id": focal, "observed_all_rows": dict(sorted(all_observed.items())),
              "raw_track_count_by_type": dict(sorted(raw_types.items())),
              "usable_track_count_by_type": dict(sorted(usable_types.items())),
              "usable_track_count_by_type_and_category": dict(sorted(categories.items())),
              "excluded_track_count_by_reason": dict(sorted(invalid_tracks.items())),
              "quality": dict(sorted(quality.items())), "tracks": descriptions}
    return result, tracks


def contiguous_ranges(frames, mask):
    indices = np.flatnonzero(mask)
    if not len(indices):
        return []
    cuts = np.flatnonzero((np.diff(indices) != 1) | (np.diff(frames[indices]) != 1)) + 1
    return [(int(group[0]), int(group[-1]) + 1) for group in np.split(indices, cuts)]


def motion_bouts(frames, position, speed, kind, protocol):
    result = []
    for label, mask in (("stopped", speed <= protocol["stopped_max_speed_mps"]),
                        ("moving", speed >= protocol["moving_min_speed_mps"])):
        for start, end in contiguous_ranges(frames, mask):
            if end - start < protocol["min_bout_consecutive_samples"]:
                continue
            displacement = float(np.linalg.norm(position[end - 1] - position[start]))
            if label == "moving" and displacement < protocol["moving_min_displacement_m"][kind]:
                continue
            result.append({"state": label, "start_frame": int(frames[start]), "end_frame": int(frames[end - 1]),
                           "samples": end - start, "duration_s": rounded((frames[end - 1] - frames[start]) * protocol["dt_s"]),
                           "displacement_m": rounded(displacement)})
    return sorted(result, key=lambda item: (item["start_frame"], item["state"]))


def crossing(frames, vehicle_position, other_position, protocol):
    if len(frames) < 2:
        return None
    a = np.diff(vehicle_position, axis=0)[:, None, :]
    b = np.diff(other_position, axis=0)[None, :, :]
    delta = other_position[None, :-1, :] - vehicle_position[:-1, None, :]
    def cross(x, y):
        return x[..., 0] * y[..., 1] - x[..., 1] * y[..., 0]
    den = cross(a, b)
    possible = np.abs(den) > protocol["path_crossing_parallel_epsilon"]
    u = np.divide(cross(delta, b), den, out=np.full(den.shape, np.nan), where=possible)
    v = np.divide(cross(delta, a), den, out=np.full(den.shape, np.nan), where=possible)
    matches = np.argwhere((u >= 0) & (u <= 1) & (v >= 0) & (v <= 1))
    if not len(matches):
        return None
    possibilities = []
    for i, j in matches:
        vehicle_frame = float(frames[i] + u[i, j])
        other_frame = float(frames[j] + v[i, j])
        gap = (other_frame - vehicle_frame) * protocol["dt_s"]
        possibilities.append((abs(gap), vehicle_frame, other_frame, gap))
    _, vehicle_frame, other_frame, gap = min(possibilities)
    if abs(gap) > protocol["near_path_crossing_max_time_gap_s"]:
        return None
    return {"vehicle_frame": rounded(vehicle_frame), "other_frame": rounded(other_frame),
            "other_minus_vehicle_time_s": rounded(gap)}


def episode_metrics(frames, vp, vv, op, ov, other_type, protocol):
    relative = op - vp
    separation = np.linalg.norm(relative, axis=1)
    minimum = int(np.argmin(separation))
    r, v = relative[minimum], (ov - vv)[minimum]
    rnorm = float(separation[minimum])
    closing = -float(np.dot(r, v)) / rnorm if rnorm > 0 else None
    v2 = float(np.dot(v, v))
    tca = (min(protocol["closest_approach_horizon_s"], max(0.0, -float(np.dot(r, v)) / v2))
           if v2 > protocol["stationary_relative_speed_squared_cutoff_m2ps2"] else 0.0)
    vehicle_bouts = motion_bouts(frames, vp, np.linalg.norm(vv, axis=1), "vehicle", protocol)
    other_bouts = motion_bouts(frames, op, np.linalg.norm(ov, axis=1), other_type, protocol)
    vs, vm = sum(x["state"] == "stopped" for x in vehicle_bouts), sum(x["state"] == "moving" for x in vehicle_bouts)
    os, om = sum(x["state"] == "stopped" for x in other_bouts), sum(x["state"] == "moving" for x in other_bouts)
    return {"start_frame": int(frames[0]), "end_frame": int(frames[-1]), "samples": len(frames),
            "duration_s": rounded((frames[-1] - frames[0]) * protocol["dt_s"]), "min_center_distance_m": rounded(rnorm),
            "min_distance_frame": int(frames[minimum]), "vehicle_speed_at_min_mps": rounded(np.linalg.norm(vv[minimum])),
            "other_speed_at_min_mps": rounded(np.linalg.norm(ov[minimum])),
            "radial_closing_speed_mps": rounded(closing) if closing is not None else None,
            "constant_velocity_closest_time_s": rounded(tca),
            "constant_velocity_closest_center_distance_m": rounded(np.linalg.norm(r + v * tca)),
            "path_crossing": crossing(frames, vp, op, protocol),
            "vehicle_motion_bouts": vehicle_bouts, "other_motion_bouts": other_bouts,
            "both_stop_and_move": vs >= 1 and vm >= 1 and os >= 1 and om >= 1,
            "multi_round_motion_candidate": vs >= protocol["multi_round_candidate_min_vehicle_stop_bouts"]
                and om >= protocol["multi_round_candidate_min_other_move_bouts"]}


def analyze_pairs(sid, tracks, protocol):
    vehicles = [x for x in tracks if x["object_type"] == protocol["vehicle_type"]]
    flow = {kind: Counter({step: 0 for step in FLOW_STEPS}) for kind in protocol["other_types"]}
    pairs = []
    for other in tracks:
        kind = other["object_type"]
        if kind not in flow:
            continue
        for vehicle in vehicles:
            counts = flow[kind]
            counts["potential_pairs"] += 1
            frames, vi, oi = np.intersect1d(vehicle["frames"], other["frames"], assume_unique=True, return_indices=True)
            if len(frames) < protocol["min_pair_common_samples"]:
                continue
            counts["common_samples_pairs"] += 1
            vp, vv = vehicle["position"][vi], vehicle["velocity"][vi]
            op, ov = other["position"][oi], other["velocity"][oi]
            near = np.linalg.norm(op - vp, axis=1) <= protocol["near_center_distance_m"]
            if not np.any(near):
                continue
            counts["near_any_frame_pairs"] += 1
            ranges = [(a, b) for a, b in contiguous_ranges(frames, near)
                      if b - a >= protocol["min_near_consecutive_samples"]]
            if not ranges:
                continue
            counts["near_episode_pairs"] += 1
            episodes = [episode_metrics(frames[a:b], vp[a:b], vv[a:b], op[a:b], ov[a:b], kind, protocol)
                        for a, b in ranges]
            counts["path_crossing_pairs"] += int(any(x["path_crossing"] is not None for x in episodes))
            counts["both_stop_and_move_pairs"] += int(any(x["both_stop_and_move"] for x in episodes))
            counts["multi_round_motion_pairs"] += int(any(x["multi_round_motion_candidate"] for x in episodes))
            pairs.append({"scenario_id": sid, "vehicle_track_id": vehicle["track_id"],
                          "vehicle_object_category": vehicle["object_category"], "other_track_id": other["track_id"],
                          "other_type": kind, "other_object_category": other["object_category"],
                          "common_samples": len(frames), "episodes": episodes})
    return {k: dict(v) for k, v in flow.items()}, sorted(pairs, key=lambda x: (x["other_type"], x["other_track_id"], x["vehicle_track_id"]))


def analyze_source(record, protocol, cache):
    data = source_bytes(record, cache)
    table = parquet.read_table(pyarrow.BufferReader(data), columns=protocol["columns"])
    description, tracks = extract_tracks(table, record["scenario_id"], protocol)
    flow, pairs = analyze_pairs(record["scenario_id"], tracks, protocol)
    return {"scenario_id": record["scenario_id"], "track_file_sha256": digest(data), "status": "ok",
            **description, "pair_flow": flow}, pairs


def analyze(manifest, catalog, protocol, cache):
    entries = check_source_sets(manifest, catalog, protocol)
    sources, pairs = [], []
    for record in entries:
        try:
            source, current = analyze_source(record, protocol, cache)
            sources.append(source)
            pairs.extend(current)
        except (OSError, ValueError, KeyError, pyarrow.ArrowException) as exc:
            sources.append({"scenario_id": record["scenario_id"],
                            "track_file_sha256_expected": record.get("files", {}).get("tracks", {}).get("sha256"),
                            "status": "failed", "error_type": type(exc).__name__, "error": str(exc)})
    completed = [x for x in sources if x["status"] == "ok"]
    flow = {kind: {step: {"pairs": sum(x["pair_flow"][kind][step] for x in completed),
                          "sources": sum(x["pair_flow"][kind][step] > 0 for x in completed)}
                   for step in FLOW_STEPS} for kind in protocol["other_types"]}
    track_types, source_types, observed_all, observed, quality = Counter(), Counter(), Counter(), Counter(), Counter()
    for source in completed:
        track_types.update(source["usable_track_count_by_type"])
        source_types.update({k: 1 for k, v in source["usable_track_count_by_type"].items() if v})
        quality.update(source["quality"])
        observed_all.update(source["observed_all_rows"])
        for track in source["tracks"]:
            observed.update(track["observed_samples"])
    report = {"schema_version": "b100.development_behavior_report.v1", "scope": "development_only",
              "expected_sources": len(entries), "completed_sources": len(completed),
              "failed_sources": len(entries) - len(completed), "complete": len(completed) == len(entries),
              "source_statistical_unit": "source_scenario", "heldout_behavior_inspected": False,
              "usable_track_counts_by_type": dict(sorted(track_types.items())),
              "sources_with_usable_type": dict(sorted(source_types.items())),
              "observed_all_rows": dict(sorted(observed_all.items())), "observed_valid_samples": dict(sorted(observed.items())),
              "quality_totals": dict(sorted(quality.items())),
              "pair_flow": flow, "pair_output_count": len(pairs), "sources": sources,
              "physical_jobs": 0, "gpu_jobs": 0, "training_jobs": 0}
    return report, pairs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("manifest", "catalog", "protocol", "cache", "report", "pairs"):
        parser.add_argument("--" + option, type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parent
    if not args.report.resolve().is_relative_to(batch) or not args.pairs.resolve().is_relative_to(batch):
        raise ValueError("output paths must remain in the B100 batch directory")
    if args.report.exists() or args.pairs.exists() or args.report.resolve() == args.pairs.resolve():
        raise FileExistsError("output paths must be distinct and not already exist")
    protocol = read_pinned_json(args.protocol, PROTOCOL_SHA256)
    manifest = read_pinned_json(args.manifest, protocol["manifest_sha256"])
    catalog = read_pinned_json(args.catalog, protocol["heldout_catalog_sha256"])
    report, pairs = analyze(manifest, catalog, protocol, args.cache)
    report.update({"protocol_sha256": PROTOCOL_SHA256, "manifest_sha256": protocol["manifest_sha256"],
                   "heldout_catalog_sha256": protocol["heldout_catalog_sha256"],
                   "producer_sha256": digest(Path(__file__).read_bytes()),
                   "dependencies": {"python": platform.python_version(), "numpy": np.__version__, "pyarrow": pyarrow.__version__}})
    pair_output = {"schema_version": "b100.development_behavior_pairs.v1", "scope": "development_only",
                   "protocol_sha256": PROTOCOL_SHA256, "manifest_sha256": protocol["manifest_sha256"],
                   "producer_sha256": report["producer_sha256"], "pairs": pairs}
    for path, result in ((args.report, report), (args.pairs, pair_output)):
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(result, stream, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            stream.write("\n")
    print(json.dumps({"completed_sources": report["completed_sources"], "failed_sources": report["failed_sources"],
                      "pairs": len(pairs), "heldout_behavior_inspected": False}))
    return 0 if report["complete"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
