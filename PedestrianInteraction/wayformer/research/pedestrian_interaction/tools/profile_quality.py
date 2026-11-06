"""Profile multi-scale target motion and freeze compact quality-audit inputs."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import time
import traceback

import numpy as np

from audit_kinematics import describe, merge_profile
from audit_time_coverage import WORKER, initialize
from inventory_receipts import save_json

STATE = {}


def previous_indices(times_us, lag_s, tolerance_s):
    """Past-only nearest observation at a physical lag, with integer timestamps."""
    wanted = times_us - int(round(lag_s * 1e6))
    ix = np.searchsorted(times_us, wanted)
    lo = np.clip(ix - 1, 0, len(times_us) - 1)
    hi = np.clip(ix, 0, len(times_us) - 1)
    dl = np.where(ix > 0, np.abs(times_us[lo] - wanted), np.inf)
    dh = np.where((ix < len(times_us)) & (times_us[hi] < times_us), np.abs(times_us[hi] - wanted), np.inf)
    previous = np.where(dl <= dh, lo, hi)
    ok = (np.minimum(dl, dh) <= tolerance_s * 1e6 + 1e-3) & (times_us[previous] < times_us)
    return previous, ok


def init_worker(project, source_config, quality, output):
    initialize(project, source_config)
    STATE.update(quality=quality, output=Path(output))


def profile_clip(entry):
    try:
        return profile_clip_impl(entry)
    except Exception:
        return {"clip": entry["clip"], "status": "AUDIT_FAILED", "error": traceback.format_exc()}


def profile_clip_impl(entry):
    if entry["status"] != "COMPLETE":
        return {"clip": entry["clip"], "status": "GENERATION_" + entry["status"]}
    raw = Path(entry["path"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
        raise ValueError("Receipt changed")
    receipt = json.loads(raw)
    upstream = WORKER["upstream"]
    paths = upstream.build_clip_paths_from_entry(Path(receipt["input"]), Path("/unused_quality_audit"))
    sources = {}
    for key, path in [("labels", paths.labels_path), ("sync", paths.sync_path)]:
        value = path.read_bytes()
        if hashlib.sha256(value).hexdigest() != receipt["input_hashes"][key]:
            raise ValueError("Source changed: " + key)
        sources[key] = json.loads(value)
    anchors = {}
    for row in receipt["samples"]:
        anchors.setdefault(int(row["track_id"]), set()).add(int(row["timestamp_us"]))
    tracks = {tid: [] for tid in anchors}
    classes = Counter()
    for group in sources["sync"]:
        for frame in group:
            stamp_ms = int(frame["LIDAR_TOP"]["timestamp"])
            labels = sources["labels"].get(str(stamp_ms))
            if not labels:
                continue
            valid = labels.get("valid") or []
            indexes = [(i, int(tid)) for i, tid in enumerate(labels.get("tracking_id", []))
                       if int(tid) in tracks and (not valid or valid[i])]
            if not indexes:
                continue
            ii = [i for i, _ in indexes]
            boxes = np.asarray(labels.get("adj_bboxes") or labels["bboxes"], dtype=float)[ii]
            pose = np.asarray(frame["RTK"]["transform_matrix"], dtype=float)
            xy = boxes[:, :3] @ pose[:2, :3].T + pose[:2, 3]
            velocity = np.asarray(labels["velocity"], dtype=float)[ii, :2] @ pose[:2, :2].T
            group_flags = labels.get("is_group") or []
            for j, (i, tid) in enumerate(indexes):
                classes[str(labels["labels"][i])] += 1
                tracks[tid].append((stamp_ms * 1000, *xy[j], *velocity[j], *boxes[j, 3:6],
                                    int(bool(group_flags[i])) if group_flags else -1,
                                    int(stamp_ms * 1000 in anchors[tid])))
    ids, stamps, values = [], [], []
    counts, profiles = Counter(), {}
    bins = STATE["quality"]["histograms"]
    for tid, rows in tracks.items():
        a = np.asarray(rows, dtype=float).reshape(-1, 10)
        if not len(a):
            raise ValueError("No observations for emitted target " + str(tid))
        t = np.asarray([r[0] for r in rows], dtype=np.int64)
        if np.any(np.diff(t) <= 0):
            raise ValueError("Non-increasing target time")
        emitted = a[:, 9] > 0
        counts["target_observations"] += len(a)
        counts["emitted_anchors"] += int(emitted.sum())
        counts["clip_track_pairs"] += 1
        for column, key in [(5, "length_m"), (6, "width_m"), (7, "height_m")]:
            merge_profile(profiles, key, describe(a[emitted, column], bins["size_m"]))
        merge_profile(profiles, "observation_gap_s", describe(np.diff(t) / 1e6, bins["gap_s"]))
        for lag in STATE["quality"]["lags_s"]:
            previous, ok = previous_indices(t, lag, WORKER["config"]["time_tolerance_s"])
            current = np.flatnonzero(ok & emitted)
            p = previous[current]
            dt = (t[current] - t[p]) / 1e6
            delta = a[current, 1:3] - a[p, 1:3]
            residual = np.linalg.norm(delta - (a[current, 3:5] + a[p, 3:5]) * 0.5 * dt[:, None], axis=1)
            tag = str(lag) + "s"
            counts["paired_" + tag] += len(current)
            for key, val, edges in [("position_speed_" + tag, np.linalg.norm(delta, axis=1) / dt, bins["speed_mps"]),
                                    ("velocity_residual_distance_" + tag, residual, bins["distance_m"])]:
                merge_profile(profiles, key, describe(val, edges))
        ids.extend([tid] * len(a))
        stamps.extend(t)
        values.append(a[:, 1:])
    if counts["emitted_anchors"] != receipt["written"]:
        raise ValueError("Emitted anchor accounting mismatch")
    cache = STATE["output"] / "cache" / (entry["clip"].replace("/", "__") + ".npz")
    np.savez_compressed(cache, track_id=np.asarray(ids, dtype=np.int64), timestamp_us=np.asarray(stamps, dtype=np.int64),
                        state=np.concatenate(values) if values else np.empty((0, 9)),
                        receipt_sha256=np.asarray(entry["sha256"]))
    return {"clip": entry["clip"], "status": "MATCHED", "receipt_path": entry["path"], "receipt_sha256": entry["sha256"],
            "cache_path": str(cache), "cache_sha256": hashlib.sha256(cache.read_bytes()).hexdigest(),
            "source_hashes": receipt["input_hashes"], "counts": dict(counts), "raw_classes": dict(classes), "metrics": profiles}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ["receipt-index", "provenance", "config", "output"]:
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--generator-project", required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--coordination-status", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / "cache").mkdir()
    config = json.loads(args.config.read_text())
    source_config = json.loads(args.provenance.read_text())["config"]
    entries = [json.loads(line) for line in args.receipt_index.read_text().splitlines()]
    save_json(args.output / "protocol.json", {"config": config, "source_config": source_config,
              "receipt_index_sha256": hashlib.sha256(args.receipt_index.read_bytes()).hexdigest(),
              "cache_state_columns": ["world_x", "world_y", "world_vx", "world_vy", "length", "width", "height", "is_group", "emitted"]})
    states, counts, classes, metrics = Counter(), Counter(), Counter(), {}
    start = time.time()
    def progress(status, completed):
        value = {"status": status, "stage": "quality_profile", "clips_completed": completed, "snapshot_receipts": len(entries),
                 "counts": dict(states), "key_numbers": dict(counts), "elapsed_s": time.time() - start,
                 "output": str(args.output), "training_started": False}
        save_json(args.output / "status.json", value)
        if args.coordination_status:
            save_json(args.coordination_status, value)
    progress("RUNNING", 0)
    with (args.output / "clips.jsonl").open("x") as log, ProcessPoolExecutor(max_workers=args.workers, initializer=init_worker,
            initargs=(args.generator_project, source_config, config, str(args.output))) as pool:
        for i, row in enumerate(pool.map(profile_clip, entries, chunksize=1), 1):
            log.write(json.dumps(row, ensure_ascii=False) + "\n")
            log.flush()
            states[row["status"]] += 1
            counts.update(row.get("counts", {}))
            classes.update(row.get("raw_classes", {}))
            for key, value in row.get("metrics", {}).items():
                merge_profile(metrics, key, value)
            if i % 20 == 0:
                progress("RUNNING", i)
    expected = sum(e.get("samples", 0) for e in entries if e["status"] == "COMPLETE")
    for v in metrics.values():
        v["mean"] = v["sum"] / v["finite_count"] if v["finite_count"] else None
    save_json(args.output / "summary.json", {"counts": dict(states), "key_numbers": dict(counts), "metrics": metrics,
              "raw_classes": dict(classes), "config": config, "expected_anchors": expected,
              "anchor_accounting_matches": counts["emitted_anchors"] == expected})
    progress("COMPLETE" if not states["AUDIT_FAILED"] and counts["emitted_anchors"] == expected else "COMPLETE_WITH_ISSUES", len(entries))


if __name__ == "__main__":
    main()
