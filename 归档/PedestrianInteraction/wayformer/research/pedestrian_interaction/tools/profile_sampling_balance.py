"""Profile source-group concentration in a complete generated-receipt snapshot."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt-index", type=Path, required=True)
    parser.add_argument("--provenance", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    config = json.loads(args.provenance.read_text())["config"]
    vehicles = defaultdict(lambda: {"samples": 0, "clip_track_pairs": 0, "clips": 0})
    groups = defaultdict(lambda: {"samples": 0, "clip_track_pairs": 0, "clips": 0})
    clips = []
    for line in args.receipt_index.read_text().splitlines():
        row = json.loads(line)
        if row["status"] != "COMPLETE":
            continue
        vehicle, date, _ = row["clip"].split("/")
        group = vehicle + "/" + date
        score = int(hashlib.sha256((config["split_seed"] + ":" + group).encode()).hexdigest()[:16], 16) / 2**64
        split = "val" if score < config["validation_fraction"] else "train"
        for target in [vehicles[vehicle], groups[group]]:
            target["samples"] += row["samples"]
            target["clip_track_pairs"] += row["clip_track_pairs"]
            target["clips"] += 1
        groups[group]["split"] = split
        clips.append({"clip": row["clip"], "samples": row["samples"], "split": split})
    total = sum(row["samples"] for row in clips)
    ranked_groups = sorted([dict(group=key, **value) for key, value in groups.items()], key=lambda x: x["samples"], reverse=True)
    ranked_clips = sorted(clips, key=lambda x: x["samples"], reverse=True)
    result = {
        "receipt_index": str(args.receipt_index),
        "receipt_index_sha256": hashlib.sha256(args.receipt_index.read_bytes()).hexdigest(),
        "samples": total, "complete_clips": len(clips),
        "clips_with_samples": sum(row["samples"] > 0 for row in clips),
        "source_vehicle_count": len(vehicles), "vehicle_date_groups": len(groups),
        "positive_vehicle_date_groups": sum(row["samples"] > 0 for row in groups.values()),
        "largest_group_share": ranked_groups[0]["samples"] / total if total else None,
        "top5_group_share": sum(row["samples"] for row in ranked_groups[:5]) / total if total else None,
        "top20_clip_share": sum(row["samples"] for row in ranked_clips[:20]) / total if total else None,
        "vehicles": dict(vehicles), "groups": ranked_groups, "top_clips": ranked_clips[:20],
        "splits": {split: {"samples": sum(row["samples"] for row in ranked_groups if row["split"] == split),
                           "groups_with_samples": sum(row["samples"] > 0 and row["split"] == split for row in ranked_groups),
                           "vehicles_with_samples": sorted({row["group"].split("/")[0] for row in ranked_groups if row["split"] == split and row["samples"] > 0})}
                   for split in ["train", "val"]},
        "interpretation": "Counts reflect overlapping target-time windows. Clip-track pairs and vehicle-date groups describe source structure, not unique people or independent examples.",
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x") as handle:
        handle.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({k: result[k] for k in ["samples", "complete_clips", "clips_with_samples", "source_vehicle_count", "vehicle_date_groups", "positive_vehicle_date_groups", "largest_group_share", "top5_group_share", "top20_clip_share", "splits"]}))


if __name__ == "__main__":
    main()
