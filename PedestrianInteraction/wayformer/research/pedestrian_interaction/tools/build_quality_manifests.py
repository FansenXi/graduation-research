"""Build target-quality manifests without changing source NPZ or validity masks."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import time
import traceback

import numpy as np

from inventory_receipts import save_json

REASONS = {"nonfinite_state": 1, "box_geometry": 2, "group_target": 4,
           "position_discontinuity": 8, "velocity_disagreement": 16}
STATE = {}


def state_flags(times_us, state, recipe):
    """Point flags and continuity flags on the edge ending at each observation."""
    count = len(times_us)
    points = np.zeros(count, dtype=np.uint16)
    edges = np.zeros(count, dtype=np.uint16)
    finite = np.isfinite(state[:, :7]).all(axis=1)
    points[~finite] |= REASONS["nonfinite_state"]
    size = state[:, 4:7]
    bad_size = (size <= 0).any(axis=1) | (size[:, :2] > recipe["max_horizontal_extent_m"]).any(axis=1)
    points[bad_size] |= REASONS["box_geometry"]
    if recipe["exclude_group_targets"]:
        points[state[:, 7] != 0] |= REASONS["group_target"]
    if count > 1:
        dt = np.diff(times_us) / 1e6
        if np.any(dt <= 0):
            raise ValueError("Target timestamps must increase")
        delta = np.diff(state[:, :2], axis=0)
        distance = np.linalg.norm(delta, axis=1)
        r = recipe["position_discontinuity"]
        edges[1:][distance > r["noise_allowance_m"] + r["speed_allowance_mps"] * dt] |= REASONS["position_discontinuity"]
        residual = np.linalg.norm(delta - (state[1:, 2:4] + state[:-1, 2:4]) * 0.5 * dt[:, None], axis=1)
        r = recipe["velocity_disagreement"]
        edges[1:][residual > r["noise_allowance_m"] + r["velocity_allowance_mps"] * dt] |= REASONS["velocity_disagreement"]
    return points, edges


def observation_indices(times_s, queries_s, tolerance_s, cutoff_s=None):
    # Reproduce the generator's float-second operations, including tolerance boundaries.
    ix = np.searchsorted(times_s, queries_s)
    lo, hi = np.clip(ix - 1, 0, len(times_s) - 1), np.clip(ix, 0, len(times_s) - 1)
    lo_ok, hi_ok = ix > 0, ix < len(times_s)
    if cutoff_s is not None:
        lo_ok &= times_s[lo] <= cutoff_s + 1e-7
        hi_ok &= times_s[hi] <= cutoff_s + 1e-7
    dl = np.where(lo_ok, np.abs(times_s[lo] - queries_s), np.inf)
    dh = np.where(hi_ok, np.abs(times_s[hi] - queries_s), np.inf)
    return np.where(dl <= dh, lo, hi), np.minimum(dl, dh) <= tolerance_s


def window_flags(times_us, point_flags, edge_flags, anchors_us, config, horizons_s):
    """Use exact model query masks, and check boundaries between selected observations."""
    h, f = int(config["history_segments"]), int(config["future_steps"])
    anchors = np.asarray(anchors_us, dtype=float) / 1e6
    times_s = np.asarray(times_us, dtype=float) / 1e6
    past = anchors[:, None] - np.arange(h, -1, -1)[None, :] * config["dt"]
    future = anchors[:, None] + np.arange(1, f + 1)[None, :] * config["dt"]
    pi, pm = observation_indices(times_s, past, config["time_tolerance_s"], anchors[:, None])
    fi, fm = observation_indices(times_s, future, config["time_tolerance_s"])
    hm = pm[:, :-1] & pm[:, 1:]
    history_flags = np.bitwise_or.reduce(np.where(pm, point_flags[pi], 0), axis=1)
    min_past = np.min(np.where(pm, pi, len(times_us)), axis=1)
    max_past = np.max(np.where(pm, pi, -1), axis=1)
    prefix = {bit: np.r_[0, np.cumsum((edge_flags & bit) != 0)] for bit in REASONS.values()}
    def between(first, last):
        result = np.zeros(len(first), dtype=np.uint16)
        ok = (first >= 0) & (last >= first) & (first < len(times_us))
        for bit, cumulative in prefix.items():
            bad = np.zeros(len(first), dtype=bool)
            bad[ok] = (cumulative[last[ok] + 1] - cumulative[first[ok] + 1]) > 0
            result[bad] |= bit
        return result
    history_flags |= between(min_past, max_past)
    flags = {}
    for horizon in horizons_s:
        steps = int(round(horizon / config["dt"]))
        if steps > f:
            raise ValueError("Quality horizon exceeds model labels")
        mask = fm[:, :steps]
        indices = fi[:, :steps]
        future_flags = np.bitwise_or.reduce(np.where(mask, point_flags[indices], 0), axis=1)
        last = np.maximum(max_past, np.max(np.where(mask, indices, -1), axis=1))
        flags[horizon] = history_flags | future_flags | between(min_past, last)
    future_prefix = np.where(fm.all(axis=1), f, np.argmax(~fm, axis=1))
    return {"flags": flags, "history_flags": history_flags, "history_valid": hm.sum(axis=1),
            "future_valid": fm.sum(axis=1), "future_prefix": future_prefix, "full_history": hm.all(axis=1)}


def init_worker(recipe, config, output):
    STATE.update(recipe=recipe, config=config, output=Path(output))


def apply_clip(entry):
    try:
        return apply_clip_impl(entry)
    except Exception:
        return {"clip": entry["clip"], "status": "AUDIT_FAILED", "error": traceback.format_exc()}


def apply_clip_impl(entry):
    if entry["status"] != "MATCHED":
        return {"clip": entry["clip"], "status": entry["status"]}
    raw = Path(entry["receipt_path"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != entry["receipt_sha256"]:
        raise ValueError("Receipt changed since quality profile")
    receipt = json.loads(raw)
    cache = Path(entry["cache_path"])
    if hashlib.sha256(cache.read_bytes()).hexdigest() != entry["cache_sha256"]:
        raise ValueError("Quality cache changed")
    with np.load(cache, allow_pickle=False) as z:
        ids, times, state = z["track_id"], z["timestamp_us"], z["state"]
        if str(z["receipt_sha256"]) != entry["receipt_sha256"]:
            raise ValueError("Quality cache belongs to another receipt")
    recipe, config = STATE["recipe"], STATE["config"]
    horizons = recipe["evaluation_horizons_s"]
    full_horizon = config["future_steps"] * config["dt"]
    all_horizons = sorted(set(horizons + [full_horizon]))
    train_flags = np.zeros(receipt["written"], dtype=np.uint16)
    anchor_speeds = np.zeros(receipt["written"])
    eval_flags = {h: np.zeros_like(train_flags) for h in horizons}
    eval_eligible = {h: np.zeros(receipt["written"], dtype=bool) for h in horizons}
    grouped = defaultdict(list)
    for i, row in enumerate(receipt["samples"]):
        grouped[int(row["track_id"])].append(i)
    observation_counts = Counter()
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.empty(0, dtype=int)
    ranges = {int(ids[start]): slice(int(start), int(end)) for start, end in zip(starts, np.r_[starts[1:], len(ids)])}
    for tid, indexes in grouped.items():
        selected = ranges[tid]
        t, s = times[selected], state[selected]
        points, edges = state_flags(t, s, recipe)
        for key, bit in REASONS.items():
            observation_counts["point_" + key] += int(((points & bit) != 0).sum())
            observation_counts["edge_" + key] += int(((edges & bit) != 0).sum())
        rows = [receipt["samples"][i] for i in indexes]
        anchors = np.asarray([r["timestamp_us"] for r in rows], dtype=np.int64)
        current = np.searchsorted(t, anchors)
        if np.any(current >= len(t)) or not np.array_equal(t[current], anchors):
            raise ValueError("An emitted anchor is absent from its cached target")
        anchor_speeds[indexes] = np.linalg.norm(s[current, 2:4], axis=1)
        result = window_flags(t, points, edges, anchors, config, all_horizons)
        if not np.array_equal(result["history_valid"], [r["history_valid"] for r in rows]):
            raise ValueError("History mask count mismatch")
        if not np.array_equal(result["future_valid"], [r["future_valid"] for r in rows]):
            raise ValueError("Future mask count mismatch")
        train_flags[indexes] = result["flags"][full_horizon]
        for h in horizons:
            eval_flags[h][indexes] = result["flags"][h]
            eval_eligible[h][indexes] = result["full_history"] & (result["future_prefix"] >= round(h / config["dt"]))
    excluded = sum(REASONS[key] for key in recipe["exclude_reasons"])
    safe = (train_flags & excluded) == 0
    group = "/".join(entry["clip"].split("/")[:2])
    score = int(hashlib.sha256((config["split_seed"] + ":" + group).encode()).hexdigest()[:16], 16) / 2**64
    split = "val" if score < config["validation_fraction"] else "train"
    tag = entry["clip"].replace("/", "__")
    sidecar = STATE["output"] / "sidecars" / (tag + ".npz")
    np.savez_compressed(sidecar, reason=train_flags, **{f"eval_{h:g}s_reason": eval_flags[h] for h in horizons},
                        **{f"eval_{h:g}s_coverage": eval_eligible[h] for h in horizons}, receipt_sha256=np.asarray(entry["receipt_sha256"]))
    shards, shard_counts, counts = {}, {}, Counter(total=receipt["written"], retained=int(safe.sum()), review=int((~safe).sum()))
    def shard(name, selected):
        path = STATE["output"] / "shards" / (tag + "." + name + ".txt.gz")
        with gzip.open(path, "wt", encoding="utf-8") as f:
            for i in np.flatnonzero(selected):
                f.write(receipt["samples"][i]["path"] + "\n")
        shards[name] = str(path)
        shard_counts[name] = int(selected.sum())
    shard("target_clean_" + split, safe)
    shard("target_review_" + split, ~safe)
    for h in horizons:
        eligible = eval_eligible[h] & ((eval_flags[h] & excluded) == 0)
        counts[f"eval_{h:g}s_covered"] = int(eval_eligible[h].sum())
        counts[f"eval_{h:g}s_retained"] = int(eligible.sum())
        if split == "val":
            shard(f"eval_{h:g}s_val", eligible)
    for key, bit in REASONS.items():
        counts["windows_" + key] = int(((train_flags & bit) != 0).sum())
    retention = {}
    for label, values in [("history_valid", np.asarray([r["history_valid"] for r in receipt["samples"]], dtype=int)),
                           ("future_valid", np.asarray([r["future_valid"] for r in receipt["samples"]], dtype=int)),
                           ("anchor_speed_bin", np.searchsorted(recipe["anchor_speed_bins_mps"], anchor_speeds, side="right"))]:
        retention[label + "_all"] = dict(Counter(map(int, values)))
        retention[label + "_retained"] = dict(Counter(map(int, values[safe])))
    return {"clip": entry["clip"], "status": "MATCHED", "split": split, "group": group, "counts": dict(counts),
            "observation_flags": dict(observation_counts), "sidecar_path": str(sidecar),
            "sidecar_sha256": hashlib.sha256(sidecar.read_bytes()).hexdigest(), "shards": shards,
            "shard_counts": shard_counts,
            "retention_profiles": retention,
            "receipt_sha256": entry["receipt_sha256"], "cache_sha256": entry["cache_sha256"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ["profile", "recipe", "output"]:
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--coordination-status", type=Path)
    args = parser.parse_args()
    if json.loads((args.profile / "status.json").read_text())["status"] != "COMPLETE":
        raise ValueError("Quality profile must complete successfully before selection")
    args.output.mkdir(parents=True, exist_ok=False)
    for key in ["shards", "sidecars"]:
        (args.output / key).mkdir()
    recipe = json.loads(args.recipe.read_text())
    config = json.loads((args.profile / "protocol.json").read_text())["source_config"]
    entries = [json.loads(line) for line in (args.profile / "clips.jsonl").read_text().splitlines()]
    save_json(args.output / "protocol.json", {"recipe": recipe, "source_config": config,
              "reasons": REASONS, "reason_counts_overlap": True,
              "profile_index_sha256": hashlib.sha256((args.profile / "clips.jsonl").read_bytes()).hexdigest(),
              "manifest_path_base": "/desay2PB/ct/archive/wayformer_label_dataset/pedestrian_v1_20261029",
              "scope": "Target history, target future and source continuity; context-agent and image quality are separate checks. Source masks and NPZs remain unchanged."})
    counts, observation_counts, statuses, split_counts = Counter(), Counter(), Counter(), Counter()
    retention = defaultdict(Counter)
    counts_by_split = defaultdict(Counter)
    manifest_counts = Counter()
    groups = {"train": set(), "val": set()}
    start = time.time()
    def progress(status, completed):
        value = {"status": status, "stage": "quality_manifest", "clips_completed": completed, "snapshot_receipts": len(entries),
                 "counts": dict(statuses), "key_numbers": dict(counts), "elapsed_s": time.time() - start,
                 "output": str(args.output), "training_started": False}
        save_json(args.output / "status.json", value)
        if args.coordination_status:
            save_json(args.coordination_status, value)
    progress("RUNNING", 0)
    writers = {}
    try:
        with (args.output / "clips.jsonl").open("x") as log, ProcessPoolExecutor(max_workers=args.workers, initializer=init_worker,
                initargs=(recipe, config, str(args.output))) as pool:
            for i, row in enumerate(pool.map(apply_clip, entries, chunksize=1), 1):
                log.write(json.dumps(row) + "\n")
                log.flush()
                statuses[row["status"]] += 1
                counts.update(row.get("counts", {}))
                observation_counts.update(row.get("observation_flags", {}))
                for key, value in row.get("retention_profiles", {}).items():
                    retention[key].update(value)
                if row["status"] == "MATCHED":
                    groups[row["split"]].add(row["group"])
                    split_counts[row["split"]] += row["counts"]["retained"]
                    counts_by_split[row["split"]].update(row["counts"])
                    manifest_counts.update(row["shard_counts"])
                for key, path in row.get("shards", {}).items():
                    if key not in writers:
                        writers[key] = (args.output / (key + ".txt.partial")).open("x")
                    with gzip.open(path, "rt", encoding="utf-8") as f:
                        shutil.copyfileobj(f, writers[key])
                if i % 20 == 0:
                    progress("RUNNING", i)
    finally:
        for f in writers.values():
            f.close()
    complete = not statuses["AUDIT_FAILED"] and not (groups["train"] & groups["val"])
    source_summary = json.loads((args.profile / "summary.json").read_text())
    complete &= counts["total"] == source_summary["expected_anchors"]
    manifests = {}
    for key in writers:
        path = args.output / (key + ".txt.partial")
        if complete:
            target = args.output / (key + ".txt")
            path.replace(target)
            path = target
        digest = hashlib.sha256()
        with path.open("rb") as f:
            for block in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(block)
        manifests[key] = {"path": str(path), "sha256": digest.hexdigest(), "released": bool(complete), "samples": manifest_counts[key]}
    save_json(args.output / "summary.json", {"counts": dict(counts), "observation_flags": dict(observation_counts),
              "statuses": dict(statuses), "retained_by_split": dict(split_counts),
              "overlapping_source_groups": sorted(groups["train"] & groups["val"]),
              "sample_accounting_matches": counts["total"] == source_summary["expected_anchors"], "manifests": manifests,
              "retention_profiles": {key: dict(value) for key, value in retention.items()},
              "counts_by_split": {key: dict(value) for key, value in counts_by_split.items()},
              "recipe": recipe, "reason_counts_overlap": True})
    progress("COMPLETE" if complete else "COMPLETE_WITH_ISSUES", len(entries))


if __name__ == "__main__":
    main()
