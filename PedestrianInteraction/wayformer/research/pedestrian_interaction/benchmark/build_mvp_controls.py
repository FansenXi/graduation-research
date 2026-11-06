"""Freeze eight continued-motion controls from the clips already used for case development."""
import argparse
import json
from pathlib import Path

import numpy as np

from pilot_case_pack import INPUT_KEYS, causal_context, digest, save


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def verified(path, sha256):
    path = Path(path)
    if digest(path) != sha256:
        raise ValueError(f"Frozen input changed: {path}")
    return path


def classify_window(times, xy, bad, center, rules):
    """Check all half-second displacements over one second of history and three of future."""
    offsets = np.arange(-10, 31) * 100_000
    window_times = times[center - 10:center + 31]
    if np.any(np.abs(window_times - times[center] - offsets) > 25_000) or bad[center - 10:center + 31].any():
        return None
    points = xy[center - 10:center + 31]
    displacement = points[5:] - points[:-5]
    elapsed = (window_times[5:] - window_times[:-5]) / 1e6
    speeds = np.linalg.norm(displacement, axis=1) / elapsed
    history_speed = np.linalg.norm(points[10] - points[0]) / ((times[center] - window_times[0]) / 1e6)
    if speeds.max() <= rules["low_motion_speed_upper_mps"]:
        return "continue_waiting", history_speed
    if speeds.min() < rules["moving_speed_lower_mps"]:
        return None
    direction = displacement / np.linalg.norm(displacement, axis=1)[:, None]
    if np.min(direction @ direction.T) >= np.cos(np.deg2rad(rules["turn_angle_lower_deg"])):
        return "continue_walking", history_speed
    return None


def candidates(shard, rules, excluded):
    paths = {name: verified(shard[name + "_path"], shard[name + "_sha256"])
             for name in ("receipt", "motion_sidecar", "geometry_context")}
    receipt = read(paths["receipt"])
    if receipt["clip"] != shard["clip"]:
        raise ValueError("Receipt identity changed")
    with np.load(paths["motion_sidecar"], allow_pickle=False) as motion:
        samples = receipt["samples"]
        if len(samples) != len(motion["track_id"]) or str(motion["receipt_sha256"]) != shard["receipt_sha256"]:
            raise ValueError("Receipt and motion sidecar do not match")
        keep = (motion["trajectory_eligible"][:, 1] & motion["event_context_coverage"][:, 1]
                & (motion["event_labels"][:, :, 1, :] == 0).all(axis=(1, 2)))
        rows = [(samples[i], int(motion["track_id"][i]), int(motion["timestamp_us"][i]))
                for i in np.flatnonzero(keep)]
    with np.load(paths["geometry_context"], allow_pickle=False) as source:
        context = {name: source[name] for name in source.files}
    tracks = {}
    for track in {track for _, track, _ in rows}:
        sel = context["track_id"] == track
        times = context["timestamp_us"][sel]
        if np.any(np.diff(times) <= 0):
            raise ValueError("Track timestamps are not strictly increasing")
        tracks[track] = (times, context["world_xy"][sel],
                         (context["point_flags"][sel] != 0) | (context["edge_flags"][sel] != 0))
    for sample, track, at in rows:
        if (sample["track_id"], sample["timestamp_us"]) != (track, at):
            raise ValueError("Motion label does not identify receipt row")
        if sample["history_valid"] != 20 or sample["future_valid"] < 50 or (shard["clip"], track) in excluded:
            continue
        times, xy, bad = tracks[track]
        center = np.searchsorted(times, at)
        if center < 10 or center + 30 >= len(times) or times[center] != at:
            continue
        result = classify_window(times, xy, bad, center, rules)
        if result is not None:
            kind, speed = result
            yield dict(clip=shard["clip"], source_group=shard["source_group"], track_id=track,
                       anchor_timestamp_us=at, event_type=kind, history_speed_mps=float(speed),
                       source_npz=dict(path=str(paths["receipt"].parent.parent / sample["path"]),
                                       sha256=sample["sha256"]), source_shard=shard)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("release", "positive-pack", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    args = parser.parse_args()
    release = read(args.release)
    if release["status"] != "FROZEN_FOR_BENCHMARK":
        raise ValueError("Expected frozen benchmark")
    ref = release["files"]["source_shards"]
    shards = read(verified(ref["path"], ref["sha256"]))["shards"]
    ref = release["components"]["motion_rules"]
    rules = read(verified(ref["path"], ref["sha256"]))
    pack = read(args.positive_pack / "manifest.json")
    positives = [json.loads(line) for line in verified(args.positive_pack / "queries.jsonl",
                                                       pack["query_manifest_sha256"]).read_text().splitlines()]
    clips = {row["event"]["clip"] for row in positives}
    excluded = {(row["event"]["clip"], row["event"]["track_id"]) for row in positives}
    pool = [row for shard in shards if shard["clip"] in clips for row in candidates(shard, rules, excluded)]
    rows = []
    for kind, prefer, boundary in (("continue_waiting", "start", rules["low_motion_speed_upper_mps"]),
                                   ("continue_walking", "stop", rules["moving_speed_lower_mps"])):
        preferred = {row["event"]["clip"] for row in positives if row["event"]["event_type"] == prefer}
        ordered = sorted((row for row in pool if row["event_type"] == kind),
                         key=lambda row: (row["clip"] not in preferred, abs(row["history_speed_mps"] - boundary),
                                          row["clip"], row["track_id"], row["anchor_timestamp_us"]))
        groups = set()
        for row in ordered:
            if row["source_group"] not in groups:
                rows.append(row)
                groups.add(row["source_group"])
            if len(groups) == 4:
                break
        if len(groups) != 4:
            raise ValueError(f"Only {len(groups)} independent source groups for {kind}")

    args.output.mkdir(parents=True, exist_ok=False)
    for index, row in enumerate(rows, 1):
        qid = f"N{index:03d}"
        at = row["anchor_timestamp_us"]
        shard = row.pop("source_shard")
        ref = row["source_npz"]
        query = args.output / "cases" / qid
        query.mkdir(parents=True)
        with np.load(verified(ref["path"], ref["sha256"]), allow_pickle=False) as source:
            inputs = {key: source[key] for key in INPUT_KEYS}
            reference = {key: source[key] for key in ("agent_future", "agent_future_mask")}
        if not inputs["agent_history_mask"].all() or not reference["agent_future_mask"][:50].all():
            raise ValueError("Source masks disagree with control eligibility")
        with np.load(shard["geometry_context_path"], allow_pickle=False) as source:
            context = {key: source[key] for key in source.files}
        aux = causal_context(context, row["track_id"], at)
        for filename, arrays in (("input.npz", inputs), ("context_input.npz", aux), ("reference.npz", reference)):
            np.savez_compressed(query / filename, **arrays)
        row.update(query_id=qid, case_id=qid, requested_lead_s=None,
                   event={name: row[name] for name in ("event_type", "clip", "track_id")},
                   source_motion_sidecar_sha256=shard["motion_sidecar_sha256"],
                   source_geometry_sha256=shard["geometry_context_sha256"],
                   source_receipt_sha256=shard["receipt_sha256"],
                   files=[dict(path=f"cases/{qid}/{name}", sha256=digest(query / name))
                          for name in ("input.npz", "context_input.npz", "reference.npz")])
    queries = args.output / "queries.jsonl"
    queries.write_text("".join(json.dumps(row, allow_nan=False) + "\n" for row in rows), encoding="utf-8")
    save(args.output / "manifest.json",
         dict(version=1, case_count=len(rows), query_count=len(rows), query_manifest_sha256=digest(queries),
              source_release_sha256=digest(args.release), source_positive_manifest_sha256=digest(args.positive_pack / "manifest.json"),
              inspected_clips=len(clips), eligible_queries={kind: sum(row["event_type"] == kind for row in pool)
              for kind in ("continue_waiting", "continue_walking")}))
    print(f"Saved {len(rows)} controls from {len(clips)} previously inspected clips")


if __name__ == "__main__":
    main()
