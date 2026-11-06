"""Audit pedestrian input-state consistency using hash-matched original data."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import time
import traceback

import numpy as np

from audit_time_coverage import WORKER, initialize
from inventory_receipts import save_json

QUALITY = {}


def pair_metrics(dt, displacement, velocity_start, velocity_end, ego_displacement,
                 heading_end, raw_velocity_start, raw_velocity_end, nominal_dt):
    dt = np.asarray(dt, dtype=float)
    fd = np.asarray(displacement, dtype=float) / dt[:, None]
    nominal_fd = np.asarray(displacement, dtype=float) / nominal_dt
    ego = np.asarray(ego_displacement, dtype=float) / dt[:, None]
    midpoint_velocity = (velocity_start + velocity_end) * 0.5
    raw_midpoint = (raw_velocity_start + raw_velocity_end) * 0.5
    speed = np.linalg.norm(fd, axis=1)
    denominator = speed * np.linalg.norm(heading_end, axis=1)
    direction = np.full(len(dt), np.nan)
    ok = np.isfinite(denominator) & (denominator > np.finfo(float).eps)
    cosine = np.zeros(len(dt))
    np.divide((fd * heading_end).sum(axis=1), denominator, out=cosine, where=ok)
    direction[ok] = np.degrees(np.arccos(np.clip(cosine[ok], -1, 1)))
    return {
        "position_speed_actual_mps": speed,
        "position_speed_nominal_mps": np.linalg.norm(nominal_fd, axis=1),
        "reported_speed_mps": np.linalg.norm(velocity_end, axis=1),
        "ego_speed_mps": np.linalg.norm(ego, axis=1),
        "absolute_velocity_error_mps": np.linalg.norm(fd - midpoint_velocity, axis=1),
        "current_velocity_error_mps": np.linalg.norm(fd - velocity_end, axis=1),
        "nominal_step_velocity_error_mps": np.linalg.norm(nominal_fd - midpoint_velocity, axis=1),
        "nominal_step_current_velocity_error_mps": np.linalg.norm(nominal_fd - velocity_end, axis=1),
        "relative_velocity_hypothesis_error_mps": np.linalg.norm(fd - midpoint_velocity - ego, axis=1),
        "raw_world_velocity_hypothesis_error_mps": np.linalg.norm(fd - raw_midpoint, axis=1),
        "box_heading_error_deg": direction,
        "time_step_ms": dt * 1000,
        "reported_speed_change_mps2": (np.linalg.norm(velocity_end, axis=1) - np.linalg.norm(velocity_start, axis=1)) / dt,
    }


def metric_family(name):
    if name.endswith("error_mps"):
        return "velocity_error_mps"
    if name.endswith("_deg"):
        return "angle_deg"
    if name.endswith("_ms"):
        return "time_step_ms"
    if name.endswith("mps2"):
        return "speed_change_mps2"
    if name.endswith("_m"):
        return "size_m"
    return "speed_mps"


def describe(values, edges):
    values = np.asarray(values).reshape(-1)
    finite = values[np.isfinite(values)]
    return {"count": int(values.size), "finite_count": int(finite.size),
            "sum": float(finite.sum()), "sum_sq": float(np.square(finite).sum()),
            "min": float(finite.min()) if finite.size else None,
            "max": float(finite.max()) if finite.size else None,
            "histogram": np.bincount(np.searchsorted(edges, finite, side="right"), minlength=len(edges) + 1).tolist()}


def init_worker(project, config, quality):
    initialize(project, config)
    QUALITY.update(quality)


def audit_clip(entry):
    try:
        return audit_clip_impl(entry)
    except Exception:
        return {"clip": entry["clip"], "status": "AUDIT_FAILED", "error": traceback.format_exc()}


def audit_clip_impl(entry):
    if entry["status"] != "COMPLETE":
        return {"clip": entry["clip"], "status": "GENERATION_" + entry["status"]}
    receipt_bytes = Path(entry["path"]).read_bytes()
    if hashlib.sha256(receipt_bytes).hexdigest() != entry["sha256"]:
        raise ValueError("Receipt changed")
    receipt = json.loads(receipt_bytes)
    paths = WORKER["upstream"].build_clip_paths_from_entry(Path(receipt["input"]), Path("/unused_readonly_audit"))
    sources = {}
    for name, path in [("labels", paths.labels_path), ("sync", paths.sync_path)]:
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != receipt["input_hashes"][name]:
            raise ValueError("Source changed: " + str(path))
        sources[name] = json.loads(data)
    anchors = defaultdict(set)
    for row in receipt["samples"]:
        anchors[int(row["track_id"])].add(int(row["timestamp_us"]))
    tracks = {key: [] for key in anchors}
    counts = Counter()
    for frame_group in sources["sync"]:
        for frame in frame_group:
            stamp_ms = int(frame["LIDAR_TOP"]["timestamp"])
            labels = sources["labels"].get(str(stamp_ms))
            if not labels:
                continue
            flags = labels.get("valid") or []
            selected = [(i, int(tid)) for i, tid in enumerate(labels.get("tracking_id", []))
                        if int(tid) in tracks and (not flags or flags[i])]
            if not selected:
                continue
            indexes = np.asarray([i for i, _ in selected])
            boxes = np.asarray(labels.get("adj_bboxes") or labels.get("bboxes"), dtype=float)[indexes]
            raw_velocity = np.asarray(labels["velocity"], dtype=float)[indexes, :2]
            pose = np.asarray(frame["RTK"]["transform_matrix"], dtype=float)
            positions = boxes[:, :3] @ pose[:2, :3].T + pose[:2, 3]
            world_velocity = raw_velocity @ pose[:2, :2].T
            headings = np.column_stack((np.cos(boxes[:, 6]), np.sin(boxes[:, 6]))) @ pose[:2, :2].T
            group_flags = labels.get("is_group") or []
            for j, (index, tid) in enumerate(selected):
                emitted = stamp_ms * 1000 in anchors[tid]
                group = float(bool(group_flags[index])) if group_flags else np.nan
                tracks[tid].append([stamp_ms / 1000, *positions[j], *world_velocity[j],
                                    *raw_velocity[j], *pose[:2, 3], *headings[j],
                                    *boxes[j, 3:6], group, float(emitted)])
    profiles = {}
    heading_by_speed = Counter()
    velocity_by_speed = defaultdict(Counter)
    examples = []
    config = WORKER["config"]
    nominal_dt = float(config["dt"])
    tolerance = float(config["time_tolerance_s"])
    for tid, rows in tracks.items():
        if not rows:
            continue
        a = np.asarray(rows, dtype=float)
        times = a[:, 0]
        if np.any(np.diff(times) <= 0):
            raise ValueError("Non-increasing track timestamps")
        current = np.flatnonzero(a[:, 15] > 0)
        counts["source_target_observations"] += len(a)
        counts["emitted_anchors_found"] += len(current)
        counts["emitted_group_flag_true"] += int((a[current, 14] == 1).sum())
        counts["emitted_group_flag_unknown"] += int((~np.isfinite(a[current, 14])).sum())
        counts["emitted_nonpositive_length_or_width"] += int((a[current, 11:13] <= 0).any(axis=1).sum())
        counts["emitted_nonfinite_source_state"] += int((~np.isfinite(a[current, 1:14])).any(axis=1).sum())
        wanted = times[current] - nominal_dt
        ix = np.searchsorted(times, wanted)
        lo, hi = np.clip(ix - 1, 0, len(times) - 1), np.clip(ix, 0, len(times) - 1)
        d_lo = np.where((ix > 0) & (times[lo] <= times[current] + 1e-7), abs(times[lo] - wanted), np.inf)
        d_hi = np.where((ix < len(times)) & (times[hi] <= times[current] + 1e-7), abs(times[hi] - wanted), np.inf)
        previous = np.where(d_lo <= d_hi, lo, hi)
        ok = (np.minimum(d_lo, d_hi) <= tolerance) & (times[previous] < times[current])
        counts["emitted_without_model_history_pair"] += int((~ok).sum())
        current, previous = current[ok], previous[ok]
        counts["paired_emitted_anchors"] += len(current)
        if not len(current):
            continue
        m = pair_metrics(times[current] - times[previous], a[current, 1:3] - a[previous, 1:3],
                         a[previous, 3:5], a[current, 3:5], a[current, 7:9] - a[previous, 7:9],
                         a[current, 9:11], a[previous, 5:7], a[current, 5:7], nominal_dt)
        for column, name in [(11, "box_length_m"), (12, "box_width_m"), (13, "box_height_m")]:
            m[name] = a[current, column]
        for name, values in m.items():
            record = describe(values, QUALITY["metric_bins"][metric_family(name)])
            merge_profile(profiles, name, record)
        good = np.isfinite(m["position_speed_actual_mps"]) & np.isfinite(m["box_heading_error_deg"])
        sb = np.searchsorted(QUALITY["metric_bins"]["speed_mps"], m["position_speed_actual_mps"][good], side="right")
        ab = np.searchsorted(QUALITY["metric_bins"]["angle_deg"], m["box_heading_error_deg"][good], side="right")
        heading_by_speed.update(str(int(s)) + ":" + str(int(v)) for s, v in zip(sb, ab))
        comparison_names = ["absolute_velocity_error_mps", "relative_velocity_hypothesis_error_mps", "raw_world_velocity_hypothesis_error_mps"]
        eligible = np.isfinite(m["position_speed_actual_mps"]) & np.isfinite(m["ego_speed_mps"])
        for name in comparison_names:
            eligible &= np.isfinite(m[name])
        speed_edges = QUALITY["metric_bins"]["speed_mps"]
        bins = len(speed_edges) + 1
        pb = np.searchsorted(speed_edges, m["position_speed_actual_mps"][eligible], side="right")
        eb = np.searchsorted(speed_edges, m["ego_speed_mps"][eligible], side="right")
        combined = pb * bins + eb
        bin_counts = np.bincount(combined, minlength=bins * bins)
        sums = {name: np.bincount(combined, weights=m[name][eligible], minlength=bins * bins) for name in comparison_names}
        for key in np.flatnonzero(bin_counts):
            target = velocity_by_speed[str(int(key // bins)) + ":" + str(int(key % bins))]
            target["count"] += int(bin_counts[key])
            for name in comparison_names:
                target["sum_" + name] += float(sums[name][key])
        error = m["absolute_velocity_error_mps"]
        ranked = np.argsort(np.nan_to_num(error, nan=-np.inf))[-QUALITY["top_examples_per_clip"]:]
        for k in ranked:
            if not np.isfinite(error[k]):
                continue
            examples.append({"track_id": tid, "timestamp_us": int(round(times[current[k]] * 1e6)),
                             "previous_timestamp_us": int(round(times[previous[k]] * 1e6)),
                             "absolute_velocity_error_mps": float(error[k]),
                             "reported_velocity_world_mps": a[current[k], 3:5].tolist(),
                             "position_step_speed_mps": float(m["position_speed_actual_mps"][k])})
    examples = sorted(examples, key=lambda r: r["absolute_velocity_error_mps"], reverse=True)[:QUALITY["top_examples_per_clip"]]
    matching = counts["emitted_anchors_found"] == receipt["written"] and counts["emitted_without_model_history_pair"] == 0
    return {"clip": entry["clip"], "status": "MATCHED" if matching else "ANCHOR_MISMATCH",
            "counts": dict(counts), "expected_anchors": receipt["written"], "metrics": profiles,
            "heading_error_by_position_speed_bins": dict(heading_by_speed),
            "velocity_hypotheses_by_position_and_ego_speed_bins": {key: dict(value) for key, value in velocity_by_speed.items()},
            "top_velocity_errors": examples}


def merge_profile(profiles, name, value):
    if name not in profiles:
        profiles[name] = dict(value, histogram=list(value["histogram"]))
        return
    target = profiles[name]
    for key in ["count", "finite_count", "sum", "sum_sq"]:
        target[key] += value[key]
    for key, fun in [("min", min), ("max", max)]:
        if value[key] is not None:
            target[key] = value[key] if target[key] is None else fun(target[key], value[key])
    target["histogram"] = [a + b for a, b in zip(target["histogram"], value["histogram"])]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt-index", type=Path, required=True)
    parser.add_argument("--provenance", type=Path, required=True)
    parser.add_argument("--generator-project", required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--coordination-status", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    config = json.loads(args.provenance.read_text())["config"]
    quality = json.loads(args.config.read_text())
    entries = [json.loads(line) for line in args.receipt_index.read_text().splitlines()]
    states, counts, heading = Counter(), Counter(), Counter()
    metrics = {}
    velocity = defaultdict(Counter)
    start = time.time()
    save_json(args.output / "protocol.json", {"config": quality, "source_config": config,
              "receipt_index_sha256": hashlib.sha256(args.receipt_index.read_bytes()).hexdigest(),
              "world_transform": "Same RTK transform and native/ego vector rotation as current data generator",
              "scope": "All emitted target anchors and the previous observations used by their last history segment; no data rewriting or model training."})
    def progress(status, number):
        value = {"status": status, "stage": "kinematic_consistency_audit", "clips_completed": number,
                 "snapshot_receipts": len(entries), "counts": dict(states), "key_numbers": dict(counts),
                 "elapsed_s": time.time() - start, "output": str(args.output), "training_started": False}
        save_json(args.output / "status.json", value)
        if args.coordination_status:
            save_json(args.coordination_status, value)
    progress("RUNNING", 0)
    with (args.output / "clips.jsonl").open("x") as log, ProcessPoolExecutor(max_workers=args.workers, initializer=init_worker, initargs=(args.generator_project, config, quality)) as pool:
        for index, row in enumerate(pool.map(audit_clip, entries, chunksize=1), 1):
            log.write(json.dumps(row, ensure_ascii=False) + "\n")
            log.flush()
            states[row["status"]] += 1
            counts.update(row.get("counts", {}))
            heading.update(row.get("heading_error_by_position_speed_bins", {}))
            for key, value in row.get("velocity_hypotheses_by_position_and_ego_speed_bins", {}).items():
                velocity[key].update(value)
            for name, value in row.get("metrics", {}).items():
                merge_profile(metrics, name, value)
            if index % 10 == 0:
                progress("RUNNING", index)
    for value in metrics.values():
        value["mean"] = value["sum"] / value["finite_count"] if value["finite_count"] else None
    expected = sum(row.get("samples", 0) for row in entries if row["status"] == "COMPLETE")
    save_json(args.output / "summary.json", {"counts": dict(states), "key_numbers": dict(counts),
              "expected_anchors": expected, "metrics": metrics,
              "heading_error_by_position_speed_bins": dict(heading), "config": quality,
              "velocity_hypotheses_by_position_and_ego_speed_bins": {key: dict(value) for key, value in velocity.items()},
              "anchor_accounting_matches": counts["emitted_anchors_found"] == expected})
    progress("COMPLETE" if not states["AUDIT_FAILED"] and not states["ANCHOR_MISMATCH"] and counts["emitted_anchors_found"] == expected else "COMPLETE_WITH_ISSUES", len(entries))


if __name__ == "__main__":
    main()
