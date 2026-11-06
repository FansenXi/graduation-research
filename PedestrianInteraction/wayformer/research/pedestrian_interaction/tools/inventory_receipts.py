"""Count all existing clip receipts in a fixed snapshot of pedestrian generation."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import time


def save_json(path, value):
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    temp.replace(path)


def inspect_receipt(path):
    raw = Path(path).read_bytes()
    receipt = json.loads(raw)
    result = {"path": path, "sha256": hashlib.sha256(raw).hexdigest(),
              "clip": receipt["clip"], "status": receipt["status"]}
    if receipt["status"] != "COMPLETE":
        result["error"] = receipt.get("error", "")
        return result
    histories, futures, coverage = Counter(), Counter(), Counter()
    tracks = set()
    map_count = 0
    for row in receipt["samples"]:
        h, f = int(row["history_valid"]), int(row["future_valid"])
        histories[h] += 1
        futures[f] += 1
        coverage[(h, f)] += 1
        tracks.add(row["track_id"])
        map_count += bool(row["map_available"])
    if len(receipt["samples"]) != receipt["written"]:
        raise ValueError("Receipt sample count differs: " + path)
    result.update(samples=receipt["written"], clip_track_pairs=len(tracks),
                  history_counts=dict(histories), future_counts=dict(futures),
                  coverage_counts={str(h) + ":" + str(f): n for (h, f), n in coverage.items()},
                  map_available_samples=map_count,
                  rejected=receipt.get("rejected", {}))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--coordination-status", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    start = time.time()
    provenance = json.loads((args.dataset_root / "provenance.json").read_text())
    config = provenance["config"]
    paths = sorted(str(p) for p in (args.dataset_root / "clips").glob("*.json")
                   if not p.name.endswith(".failed_attempt.json"))
    save_json(args.output / "snapshot.json", {
        "created_unix": start, "generation_status_at_start": json.loads((args.dataset_root / "status.json").read_text()),
        "expected_source_clips": provenance["clip_count"], "receipt_paths": paths,
        "scope": "All receipts present at snapshot start. Generation can continue independently; numeric NPZ and images are not reread."
    })
    statuses, history, future, coverage, splits = (Counter() for _ in range(5))
    groups = {"train": set(), "val": set()}
    samples = tracks = map_samples = 0
    failures = []
    def progress(state, completed):
        value = {"status": state, "receipts_completed": completed,
                 "snapshot_receipts": len(paths), "expected_source_clips": provenance["clip_count"],
                 "samples": samples, "clip_track_pairs": tracks, "counts": dict(statuses),
                 "elapsed_s": time.time() - start, "training_started": False,
                 "output": str(args.output)}
        save_json(args.output / "status.json", value)
        if args.coordination_status:
            save_json(args.coordination_status, dict(value, task="wayformer_training_design_data_inventory"))
    progress("RUNNING", 0)
    with (args.output / "clips.jsonl").open("x") as log, ProcessPoolExecutor(max_workers=args.workers) as pool:
        for index, row in enumerate(pool.map(inspect_receipt, paths, chunksize=1), 1):
            log.write(json.dumps(row, ensure_ascii=False) + "\n")
            statuses[row["status"]] += 1
            if row["status"] == "COMPLETE":
                samples += row["samples"]
                tracks += row["clip_track_pairs"]
                map_samples += row["map_available_samples"]
                history.update(row["history_counts"])
                future.update(row["future_counts"])
                coverage.update(row["coverage_counts"])
                group = "/".join(row["clip"].split("/")[:2])
                score = int(hashlib.sha256((config["split_seed"] + ":" + group).encode()).hexdigest()[:16], 16) / 2**64
                split = "val" if score < config["validation_fraction"] else "train"
                groups[split].add(group)
                splits[split] += row["samples"]
            else:
                failures.append({"clip": row["clip"], "status": row["status"], "error": row.get("error")})
            if index % 25 == 0:
                progress("RUNNING", index)
    result = {"samples": samples, "clip_track_pairs": tracks,
              "counts": dict(statuses), "history_valid_counts": dict(history),
              "future_valid_counts": dict(future), "joint_coverage_counts": dict(coverage),
              "map_available_samples": map_samples, "split_samples": dict(splits),
              "source_groups": {k: len(v) for k, v in groups.items()},
              "overlapping_source_groups": sorted(groups["train"] & groups["val"]),
              "failed_receipts": failures, "generation_identity": provenance["identity"]}
    save_json(args.output / "summary.json", result)
    progress("COMPLETE", len(paths))


if __name__ == "__main__":
    main()
