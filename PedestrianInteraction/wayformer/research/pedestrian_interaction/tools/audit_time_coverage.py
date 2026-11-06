"""Reconstruct time masks for every sample in a fixed receipt snapshot."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import sys
import time
import traceback

import numpy as np

from inventory_receipts import save_json

WORKER = {}


def observed_distance(times, queries, cutoff=None):
    times = np.asarray(times, dtype=float)
    queries = np.asarray(queries, dtype=float)
    if not len(times):
        return np.full(queries.shape, np.inf)
    index = np.searchsorted(times, queries)
    lower = np.clip(index - 1, 0, len(times) - 1)
    upper = np.clip(index, 0, len(times) - 1)
    lo_ok, hi_ok = index > 0, index < len(times)
    if cutoff is not None:
        lo_ok &= times[lower] <= cutoff + 1e-7
        hi_ok &= times[upper] <= cutoff + 1e-7
    lo = np.where(lo_ok, np.abs(times[lower] - queries), np.inf)
    hi = np.where(hi_ok, np.abs(times[upper] - queries), np.inf)
    return np.minimum(lo, hi)


def observed_mask(times, queries, tolerance, cutoff=None):
    return observed_distance(times, queries, cutoff=cutoff) <= tolerance


def prefix_lengths(mask):
    return np.where(mask.all(axis=1), mask.shape[1], np.argmax(~mask, axis=1))


def initialize(project, config, diagnostics=None):
    sys.path.insert(0, project)
    from wayformer_data_process.vendor import desay_wayformer_json_generator as upstream
    WORKER.update(upstream=upstream, config=config, diagnostics=diagnostics)


def audit_clip(entry):
    try:
        return audit_clip_impl(entry)
    except Exception:
        return {"clip": entry["clip"], "status": "AUDIT_FAILED", "error": traceback.format_exc()}


def audit_clip_impl(entry):
    if entry["status"] != "COMPLETE":
        return {"clip": entry["clip"], "status": "GENERATION_" + entry["status"], "samples": 0}
    raw = Path(entry["path"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
        raise ValueError("Receipt changed since snapshot")
    receipt = json.loads(raw)
    config = WORKER["config"]
    upstream = WORKER["upstream"]
    paths = upstream.build_clip_paths_from_entry(Path(receipt["input"]), Path("/unused_readonly_audit"))
    sources = {}
    for name, path in [("labels", paths.labels_path), ("sync", paths.sync_path)]:
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != receipt["input_hashes"][name]:
            raise ValueError("Source changed since generation: " + str(path))
        sources[name] = json.loads(data)
    grouped = defaultdict(list)
    for row in receipt["samples"]:
        grouped[int(row["track_id"])].append(row)
    tracks = {key: [] for key in grouped}
    frame_times = []
    nonped_observations = 0
    clip_end = None
    for frame_group in sources["sync"]:
        for frame in frame_group:
            stamp_ms = int(frame["LIDAR_TOP"]["timestamp"])
            stamp = stamp_ms / 1000.0
            clip_end = stamp
            frame_times.append(stamp)
            labels = sources["labels"].get(str(stamp_ms))
            if not labels:
                continue
            valid = labels.get("valid") or []
            classes = labels.get("labels") or []
            for i, tid in enumerate(labels.get("tracking_id", [])):
                tid = int(tid)
                if tid not in tracks or valid and not valid[i]:
                    continue
                tracks[tid].append(stamp)
                nonped_observations += upstream.label_to_type(classes[i]) != upstream.TYPE_PEDESTRIAN
    h = int(config["history_segments"])
    f = int(config["future_steps"])
    dt = float(config["dt"])
    tolerance = float(config["time_tolerance_s"])
    counts, future_prefix, history_suffix = Counter(), Counter(), Counter()
    mismatches = []
    mismatch_count = 0
    diagnostic_config = WORKER.get("diagnostics")
    diagnostics = {name: Counter() for name in ["counts", "source_interval_hist_ms", "target_interval_hist_ms", "missing_target_distance_hist_ms"]}
    def histogram(name, values, edges):
        diagnostics[name].update(map(int, np.searchsorted(edges, np.asarray(values), side="right")))
    if diagnostic_config:
        histogram("source_interval_hist_ms", np.diff(frame_times) * 1000, diagnostic_config["interval_bin_edges_ms"])
    for tid, rows in grouped.items():
        times = np.asarray(tracks[tid])
        if len(times) == 0 or np.any(np.diff(times) <= 0):
            raise ValueError("Missing or non-increasing source track: " + str(tid))
        anchors = np.asarray([row["timestamp_us"] for row in rows], dtype=float) / 1e6
        past_queries = anchors[:, None] - np.arange(h, -1, -1)[None, :] * dt
        past_points = observed_mask(times, past_queries, tolerance, cutoff=anchors[:, None])
        hm = past_points[:, :-1] & past_points[:, 1:]
        future_queries = anchors[:, None] + np.arange(1, f + 1)[None, :] * dt
        target_distance = observed_distance(times, future_queries)
        fm = target_distance <= tolerance
        if diagnostic_config:
            frame_distance = observed_distance(frame_times, future_queries)
            interior = (future_queries >= times[0] - tolerance) & (future_queries <= times[-1] + tolerance) & (future_queries <= clip_end + tolerance)
            missing = interior & ~fm
            frame_available = frame_distance <= tolerance
            diagnostics["counts"]["interior_query_points"] += int(interior.sum())
            diagnostics["counts"]["missing_target_query_points"] += int(missing.sum())
            diagnostics["counts"]["missing_with_source_frame_available"] += int((missing & frame_available).sum())
            diagnostics["counts"]["missing_without_source_frame_available"] += int((missing & ~frame_available).sum())
            diagnostics["counts"]["windows_with_frame_grid_misses"] += int((missing & ~frame_available).any(axis=1).sum())
            diagnostics["counts"]["windows_with_target_misses_at_available_frames"] += int((missing & frame_available).any(axis=1).sum())
            histogram("target_interval_hist_ms", np.diff(times) * 1000, diagnostic_config["interval_bin_edges_ms"])
            histogram("missing_target_distance_hist_ms", target_distance[missing] * 1000, diagnostic_config["nearest_distance_bin_edges_ms"])
        mismatch = (hm.sum(axis=1) != [row["history_valid"] for row in rows]) | (fm.sum(axis=1) != [row["future_valid"] for row in rows])
        mismatch_count += int(mismatch.sum())
        for i in np.flatnonzero(mismatch)[:max(0, 5 - len(mismatches))]:
            mismatches.append({"track_id": tid, "timestamp_us": rows[i]["timestamp_us"],
                               "history_recorded": rows[i]["history_valid"], "history_rebuilt": int(hm[i].sum()),
                               "future_recorded": rows[i]["future_valid"], "future_rebuilt": int(fm[i].sum())})
        fp = prefix_lengths(fm)
        hs = prefix_lengths(hm[:, ::-1])
        future_prefix.update(map(int, fp))
        history_suffix.update(map(int, hs))
        counts["samples"] += len(rows)
        counts["future_valid_after_first_gap"] += int((fm.sum(axis=1) > fp).sum())
        counts["clip_ends_before_full_horizon"] += int((future_queries[:, -1] > clip_end + tolerance).sum())
        counts["track_ends_before_observable_horizon"] += int((times[-1] + tolerance < np.minimum(future_queries[:, -1], clip_end)).sum())
        counts["missing_inside_track_time_range"] += int(((~fm) & (future_queries <= times[-1] + tolerance)).any(axis=1).sum())
        for seconds in [1, 3, 6, 6.5, 8]:
            steps = int(round(seconds / dt))
            if steps > f:
                continue
            tag = str(seconds) + "s"
            complete = fm[:, :steps].all(axis=1)
            counts["future_complete_" + tag] += int(complete.sum())
            counts["future_endpoint_observed_" + tag] += int(fm[:, steps - 1].sum())
            counts["valid_future_points_" + tag] += int(fm[:, :steps].sum())
            counts["history_full_and_future_complete_" + tag] += int((complete & hm.all(axis=1)).sum())
        for seconds in [1, 2]:
            steps = int(round(seconds / dt))
            if steps <= h:
                counts["history_recent_complete_" + str(seconds) + "s"] += int(hm[:, -steps:].all(axis=1).sum())
    result = {"clip": entry["clip"], "status": "MATCHED" if mismatch_count == 0 else "MASK_COUNT_MISMATCH",
            "counts": dict(counts), "future_prefix_steps": dict(future_prefix),
            "history_suffix_steps": dict(history_suffix), "mask_count_mismatch_samples": mismatch_count,
            "mismatch_examples": mismatches, "nonped_observations_on_target_ids": int(nonped_observations)}
    if diagnostic_config:
        result["sampling_diagnostics"] = {key: dict(value) for key, value in diagnostics.items()}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt-index", type=Path, required=True)
    parser.add_argument("--provenance", type=Path, required=True)
    parser.add_argument("--generator-project", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--coordination-status", type=Path)
    parser.add_argument("--sampling-diagnostics-config", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    config = json.loads(args.provenance.read_text())["config"]
    diagnostic_config = json.loads(args.sampling_diagnostics_config.read_text()) if args.sampling_diagnostics_config else None
    entries = [json.loads(line) for line in args.receipt_index.read_text().splitlines()]
    counters, states, fp, hs = (Counter() for _ in range(4))
    mismatch_count = nonped_count = 0
    diagnostics = defaultdict(Counter)
    start = time.time()
    save_json(args.output / "protocol.json", {"receipt_index": str(args.receipt_index),
              "receipt_index_sha256": hashlib.sha256(args.receipt_index.read_bytes()).hexdigest(),
              "config": config, "scope": "Reconstruct masks from hash-matched original track timelines and compare every receipt count. Numeric NPZ contents are not reread.",
              "missing_reason_counts": "Overlapping timeline diagnostics; they do not identify physical causes such as occlusion.",
              "sampling_diagnostic_config": diagnostic_config})
    def progress(state, number):
        data = {"status": state, "stage": "sampling_grid_diagnostics" if diagnostic_config else "source_time_coverage_audit", "clips_completed": number,
                "snapshot_receipts": len(entries), "counts": dict(states), "key_numbers": dict(counters),
                "mask_count_mismatch_samples": mismatch_count, "elapsed_s": time.time() - start,
                "output": str(args.output), "training_started": False}
        save_json(args.output / "status.json", data)
        if args.coordination_status:
            save_json(args.coordination_status, data)
    progress("RUNNING", 0)
    with (args.output / "clips.jsonl").open("x") as log, ProcessPoolExecutor(max_workers=args.workers, initializer=initialize, initargs=(args.generator_project, config, diagnostic_config)) as pool:
        for index, row in enumerate(pool.map(audit_clip, entries, chunksize=1), 1):
            log.write(json.dumps(row, ensure_ascii=False) + "\n")
            log.flush()
            states[row["status"]] += 1
            counters.update(row.get("counts", {}))
            fp.update(row.get("future_prefix_steps", {}))
            hs.update(row.get("history_suffix_steps", {}))
            mismatch_count += row.get("mask_count_mismatch_samples", 0)
            nonped_count += row.get("nonped_observations_on_target_ids", 0)
            for name, values in row.get("sampling_diagnostics", {}).items():
                diagnostics[name].update(values)
            if index % 10 == 0:
                progress("RUNNING", index)
    expected_samples = sum(row.get("samples", 0) for row in entries if row["status"] == "COMPLETE")
    save_json(args.output / "summary.json", {"counts": dict(states), "key_numbers": dict(counters),
              "future_prefix_steps": dict(fp), "history_suffix_steps": dict(hs),
              "mask_count_mismatch_samples": mismatch_count, "expected_samples": expected_samples,
              "nonped_observations_on_target_ids": nonped_count,
              "sampling_diagnostics": {name: dict(values) for name, values in diagnostics.items()},
              "sample_accounting_matches": counters["samples"] == expected_samples})
    state = "COMPLETE" if not states["AUDIT_FAILED"] and not mismatch_count and counters["samples"] == expected_samples else "COMPLETE_WITH_ISSUES"
    progress(state, len(entries))


if __name__ == "__main__":
    main()
