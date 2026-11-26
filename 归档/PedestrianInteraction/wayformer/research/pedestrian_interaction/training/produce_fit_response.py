"""Produce resumable per-clip factual response data from frozen existing sidecars."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import gzip
import json
import os
from pathlib import Path
import resource
import time
import traceback

import numpy as np

from compact_response import TRANSITION_DTYPE, digest, load_arrays, read_json, reuse, save_json


def build_clip(entry, folder, api, input_sha, usage_role):
    if entry["learning_role"] != usage_role or usage_role not in ("response_fit_candidate", "development_calibration"):
        raise ValueError("Source role differs from explicitly requested product role")
    arrays = {}
    for prefix in ("geometry_context", "motion_sidecar", "region_sidecar", "quality_sidecar"):
        path = Path(entry[prefix + "_path"])
        if digest(path) != entry[prefix + "_sha256"]:
            raise ValueError("Frozen source differs: " + str(path))
        arrays[prefix] = load_arrays(path)
    g, m, r, q = (arrays[k] for k in ("geometry_context", "motion_sidecar", "region_sidecar", "quality_sidecar"))
    for source in (m, r, q):
        if str(source["receipt_sha256"]) != entry["receipt_sha256"]:
            raise ValueError("Sidecar receipt lineage mismatch")
    if str(r["geometry_context_sha256"]) != entry["geometry_context_sha256"]:
        raise ValueError("Region geometry lineage mismatch")
    if str(r["parent_anchor_sha256"]) != entry["motion_sidecar_sha256"]:
        raise ValueError("Region motion lineage mismatch")
    if not np.array_equal(m["track_id"], r["track_id"]) or not np.array_equal(m["timestamp_us"], r["timestamp_us"]):
        raise ValueError("Event anchor alignment mismatch")
    if len(q["reason"]) != len(m["track_id"]):
        raise ValueError("Quality/event receipt rows differ")
    natural = m["natural_receipt_rows"].astype(np.int64)
    if len(np.unique(natural)) != len(natural) or np.any(natural < 0) or np.any(natural >= len(q["reason"])):
        raise ValueError("Invalid natural receipt row index")
    if m["natural_npz_sha256"].shape != (len(natural), 32) or not np.all(m["trajectory_eligible"][natural, 0]):
        raise ValueError("Natural anchor contract mismatch")
    counts = Counter(ordinary_clean=int(np.count_nonzero(q["reason"] == 0)), natural=len(natural))
    anchor_index = np.flatnonzero(q["reason"][natural] == 0)
    receipt_rows = natural[anchor_index]
    counts["natural_clean"] = len(receipt_rows)
    # The geometry producer writes target-major ordered streams. Duplicates are not averaged.
    order = np.lexsort((g["timestamp_us"], g["track_id"]))
    ids, stamps = g["track_id"][order], g["timestamp_us"][order]
    if np.any((ids[1:] == ids[:-1]) & (stamps[1:] == stamps[:-1])):
        raise ValueError("Duplicate geometry target/time observations")
    for field in ("world_xy", "point_flags", "edge_flags", "target_world_yaw_rad"):
        g[field] = g[field][order]
    if len(g["ego_timestamp_us"]) < 2 or np.any(np.diff(g["ego_timestamp_us"]) <= 0):
        raise ValueError("Invalid ego actual-time stream")
    ego_times = g["ego_timestamp_us"]
    ego_index = np.searchsorted(ego_times, stamps, side="right") - 1
    paired = ego_index >= 0
    safe = ego_index.clip(0)
    paired &= (stamps - ego_times[safe] <= 5000) & np.isfinite(g["ego_xy"][safe]).all(-1) & np.isfinite(g["ego_yaw_rad"][safe])
    ego_index[~paired] = -1
    valid_history = np.zeros(len(ids), dtype=bool)
    valid_ego_history = np.zeros(len(ids), dtype=bool)
    candidate_points, candidate_anchors = [], []
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.empty(0, dtype=np.int64)
    for first, last in zip(starts, np.r_[starts[1:], len(ids)]):
        _, history_indices = api["histories"](stamps[first:last], g["world_xy"][first:last],
                                              g["point_flags"][first:last], g["edge_flags"][first:last])
        valid_history[first + history_indices] = True
        if last - first >= 21:
            ego_bad = np.r_[0, np.cumsum(~paired[first:last])]
            current = np.arange(first + 20, last)
            valid_ego_history[current] = (ego_bad[current - first + 1] - ego_bad[current - first - 20]) == 0
        selected = np.flatnonzero(m["track_id"][receipt_rows] == ids[first])
        if len(selected):
            matched, accepted = api["match"](stamps[first:last], m["timestamp_us"][receipt_rows[selected]], 5000)
            candidate_points.extend((first + matched[accepted]).tolist())
            candidate_anchors.extend(anchor_index[selected[accepted]].tolist())
    counts["geometry_matched_anchors"] = len(candidate_points)
    candidate_points, candidate_anchors = np.asarray(candidate_points, dtype=np.int64), np.asarray(candidate_anchors, dtype=np.int64)
    unique, first = np.unique(candidate_points, return_index=True)
    selected_anchor = candidate_anchors[first]
    counts["unique_target_actual_times"] = len(unique)
    counts["duplicate_actual_time_anchors"] = len(candidate_points) - len(unique)
    counts["complete_target_history"] = int(valid_history[unique].sum())
    history = valid_history[unique] & valid_ego_history[unique]
    counts["complete_target_and_ego_history"] = int(history.sum())
    next_index = unique + 1
    within = next_index < len(ids)
    clipped = next_index.clip(0, max(0, len(ids) - 1))
    consecutive = within & (ids[clipped] == ids[unique]) & (stamps[clipped] > stamps[unique]) & (stamps[clipped] - stamps[unique] <= 110000)
    counts["consecutive_target_next"] = int((history & consecutive).sum())
    next_valid = consecutive & paired[clipped] & (g["point_flags"][clipped] == 0) & (g["edge_flags"][clipped] == 0) & np.isfinite(g["world_xy"][clipped]).all(-1)
    eligible = history & next_valid
    current, following, selected_anchor = unique[eligible], next_index[eligible], selected_anchor[eligible]
    selected_rows = natural[selected_anchor]
    counts["transitions"] = len(current)
    counts["geometry_points"] = len(ids)
    counts["unique_targets"] = len(starts)
    counts["paired_geometry_points"] = int(paired.sum())
    if counts["ordinary_clean"] != entry["quality_counts"]["retained"]:
        raise ValueError("Frozen ordinary quality count differs")
    if not len(current):
        folder.mkdir(parents=True, exist_ok=False)
        result = dict(clip=entry["clip"], source_group=entry["source_group"], status="NO_ELIGIBLE_TRANSITIONS",
                      counts=dict(counts), input_sha256=input_sha, usage_role=usage_role, files={})
        save_json(folder / "meta.json", result)
        return result
    folder.mkdir(parents=True, exist_ok=False)
    origin, yaw = g["ego_xy"][0], float(g["ego_yaw_rad"][0])
    frame = api["frame"](origin, yaw + np.pi / 2.)
    np.savez_compressed(folder / "state.npz", track_id=ids, target_time_us=stamps,
                        target_xy_m=frame.to_local(g["world_xy"]), target_yaw_world_rad=g["target_world_yaw_rad"],
                        target_point_flags=g["point_flags"], target_edge_flags=g["edge_flags"], ego_index=ego_index.astype(np.int32),
                        ego_time_us=ego_times, ego_xy_m=frame.to_local(g["ego_xy"]), ego_yaw_rad=g["ego_yaw_rad"] - yaw,
                        frame_origin_world_xy_m=origin, frame_yaw_world_rad=np.array(yaw), frame_timestamp_us=ego_times[0])
    transitions = np.empty(len(current), dtype=TRANSITION_DTYPE)
    for key, values in (("current", current), ("next", following), ("anchor", selected_anchor), ("receipt_row", selected_rows)):
        transitions[key] = values
    np.save(folder / "transitions.npy", transitions, allow_pickle=False)
    np.savez_compressed(folder / "labels.npz", native_sha256=m["natural_npz_sha256"][selected_anchor],
                        source_t0_us=m["timestamp_us"][selected_rows], quality_reason=q["reason"][selected_rows],
                        eval_coverage=np.column_stack([q[f"eval_{h}s_coverage"][selected_rows] for h in (1, 3, 6)]),
                        eval_reason=np.column_stack([q[f"eval_{h}s_reason"][selected_rows] for h in (1, 3, 6)]),
                        motion_event_labels=m["event_labels"][selected_rows], motion_event_coverage=m["event_context_coverage"][selected_rows],
                        region_event_labels=r["region_event_labels"][selected_rows], region_event_coverage=r["region_context_coverage"][selected_rows],
                        motion_event_axes=m["event_label_axes"], region_event_axes=r["region_event_types"])
    # Keep all natural-clean source-anchor aliases as a small separate reference table.
    np.savez_compressed(folder / "anchor_references.npz", geometry_point=candidate_points.astype(np.uint32),
                        natural_anchor_index=candidate_anchors.astype(np.uint32),
                        receipt_row=natural[candidate_anchors].astype(np.uint32))
    manifest = folder / "native_manifest.txt"
    with manifest.open("w", encoding="utf-8") as stream:
        for row in selected_rows:
            stream.write(f"raw/{entry['clip']}/{int(m['timestamp_us'][row])}_{int(m['track_id'][row])}.npz\n")
    native_index = api["index"](manifest, folder / "native_index", dict(released=True, samples=len(current), sha256=digest(manifest)))
    native_index.update(manifest="native_manifest.txt", offsets="native_index/offsets.npy")
    save_json(folder / "native_index/index.json", native_index)
    files = {path.relative_to(folder).as_posix(): digest(path) for path in folder.rglob("*") if path.is_file()}
    behavior = {}
    for name, values, coverage in (("motion", m["event_labels"][selected_rows], m["event_context_coverage"][selected_rows]),
                                    ("region", r["region_event_labels"][selected_rows], r["region_context_coverage"][selected_rows])):
        if not np.isin(values, [-1, 0, 1]).all():
            raise ValueError("Unknown event label coding")
        behavior[name] = {label: (values == code).sum(axis=0).tolist() for label, code in (("positive", 1), ("negative", 0), ("unknown", -1))}
        behavior[name]["context_covered"] = coverage.sum(axis=0).tolist()
    meta = dict(status="COMPLETE", clip=entry["clip"], source_group=entry["source_group"], source_role=entry["role"],
                usage_role=usage_role, counts=dict(counts), input_sha256=input_sha,
                sources={key: value for key, value in entry.items() if key.endswith(("_path", "_sha256"))},
                receipt_binding="frozen motion/region/quality receipt SHA; production does not parse receipt JSON",
                pedestrian_visibility_to_ego_vehicle="unknown", stable_neighbor_identity=False,
                native_context="t0 snapshot reference only; not an updated rolling observation", files=files,
                accepted_behavior_counts=behavior)
    save_json(folder / "meta.json", meta)
    return meta


def main():
    parser = argparse.ArgumentParser()
    for name in ("input", "output", "research-root"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--input-sha256", required=True)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--usage-role", choices=("response_fit_candidate", "development_calibration"), default="response_fit_candidate")
    args = parser.parse_args()
    assert digest(args.input) == args.input_sha256
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    api = reuse(args.research_root)
    import torch
    torch.set_num_threads(1)
    args.output.mkdir(parents=True, exist_ok=True)
    started = time.time()
    identity = dict(schema="compact_factual_response_v1", input_path=str(args.input), input_sha256=args.input_sha256,
                    selection="natural_receipt_rows AND quality.reason==0 AND actual complete 21-point history AND causal ego pair AND valid next",
                    usage_role=args.usage_role, limit=args.limit)
    config_path = args.output / "production_identity.json"
    if config_path.exists() and read_json(config_path) != identity:
        raise ValueError("Cannot resume a different production identity")
    save_json(config_path, identity)
    totals, completed, failures, empty = Counter(), [], [], []
    groups = set()
    behavior = {name: {label: np.zeros((2, 3, 4), dtype=np.int64) for label in ("positive", "negative", "unknown")}
                for name in ("motion", "region")}
    behavior["motion"]["context_covered"] = np.zeros(3, dtype=np.int64)
    behavior["region"]["context_covered"] = np.zeros((3, 4), dtype=np.int64)
    with gzip.open(args.input, "rt", encoding="utf-8") as stream:
        for number, line in enumerate(stream):
            if args.limit is not None and number >= args.limit:
                break
            entry = json.loads(line)
            key = entry["clip"].replace("/", "__")
            relative = f"shards/part{number // 128:04d}/{key}"
            folder = args.output / relative
            try:
                if (folder / "meta.json").exists():
                    meta = read_json(folder / "meta.json")
                    assert meta["input_sha256"] == args.input_sha256
                    for name, expected in meta["files"].items():
                        assert digest(folder / name) == expected
                else:
                    staging = folder.with_name(folder.name + f".partial_{os.getpid()}")
                    meta = build_clip(entry, staging, api, args.input_sha256, args.usage_role)
                    staging.rename(folder)
                if meta["status"] == "COMPLETE":
                    completed.append(dict(clip=entry["clip"], source_group=entry["source_group"], folder=relative,
                                          transitions=meta["counts"]["transitions"], meta_sha256=digest(folder / "meta.json")))
                    groups.add(entry["source_group"])
                    for kind in behavior:
                        for label in behavior[kind]:
                            behavior[kind][label] += np.asarray(meta["accepted_behavior_counts"][kind][label], dtype=np.int64)
                else:
                    empty.append(dict(meta, folder=relative, meta_sha256=digest(folder / "meta.json")))
                totals.update(meta["counts"])
            except Exception:
                failure = dict(clip=entry["clip"], source_group=entry["source_group"], input_row=number,
                               status="SOURCE_OR_SCHEMA_FAILED", error=traceback.format_exc())
                failures.append(failure)
                with (args.output / "failures.jsonl").open("a", encoding="utf-8") as log:
                    log.write(json.dumps(failure) + "\n")
            if (number + 1) % 128 == 0 or number < 2:
                status = dict(status="RUNNING", input_clips=number + 1, produced_clips=len(completed),
                              empty_clips=len(empty), failed_clips=len(failures), source_groups=len(groups), counts=dict(totals),
                              elapsed_s=round(time.time() - started, 3), peak_rss_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                              pid=os.getpid(), physical_gpus=[], optimizer_steps=0)
                save_json(args.output / "status.json", status)
                with (args.output / "checkpoints.jsonl").open("a", encoding="utf-8") as log:
                    log.write(json.dumps(status) + "\n")
                print(json.dumps(status), flush=True)
    offsets = np.r_[np.uint64(0), np.cumsum([row["transitions"] for row in completed], dtype=np.uint64)]
    np.save(args.output / "clip_offsets.npy", offsets, allow_pickle=False)
    (args.output / "clip_index.jsonl").write_text("".join(json.dumps(row) + "\n" for row in completed), encoding="utf-8")
    save_json(args.output / "empty_clips.json", empty)
    release = dict(**identity, status="COMPLETE" if not failures else "COMPLETE_WITH_SOURCE_FAILURES", created_at=datetime.now(timezone.utc).isoformat(),
                   counts=dict(totals), input_clips=len(completed) + len(empty) + len(failures), produced_clips=len(completed), failed_clips=len(failures), empty_clips=len(empty), source_groups=len(groups),
                   index_sha256=digest(args.output / "clip_index.jsonl"), offsets_sha256=digest(args.output / "clip_offsets.npy"),
                   empty_index_sha256=digest(args.output / "empty_clips.json"),
                   pedestrian_visibility_to_ego_vehicle="unknown", future_ego="label only; visible after execution at next tick",
                   coordinate_frame="fixed clip ego frame from first ego measurement; x forward, y left",
                   native_context="per-anchor t0 snapshot reference; stable neighbor identities unavailable",
                   sampling="unique target actual times from strict natural subset; aliases preserved separately",
                   accepted_behavior_counts={kind: {label: value.tolist() for label, value in fields.items()} for kind, fields in behavior.items()},
                   behavior_axes=dict(quality_scope=["all_quality_strata", "multi_frame_supported"], horizon_s=[1, 3, 6],
                                      motion_types=["start", "stop", "turn", "reverse"],
                                      region_types=["crosswalk_entry", "road_area_entry", "ego_route_corridor_entry", "geometric_conflict_candidate"]),
                   behavior_unit="accepted unique transition anchors; distinct canonical covered events pending",
                   independent_unit="source_group", elapsed_s=round(time.time() - started, 3),
                   peak_rss_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                   source_code={p.name: digest(p) for p in Path(__file__).parent.glob("*.py")}, physical_gpus=[], optimizer_steps=0)
    save_json(args.output / "release.json", release)
    save_json(args.output / "status.json", release)
    print(json.dumps({k: v for k, v in release.items() if k not in ("source_code",)}), flush=True)


if __name__ == "__main__":
    main()
