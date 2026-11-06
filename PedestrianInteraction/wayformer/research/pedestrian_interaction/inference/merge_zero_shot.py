"""Verify exact four-shard coverage and merge zero-shot accuracy and witnesses."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "training"))
from data_and_metrics import save_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--world-size", type=int, default=4)
    args = parser.parse_args()
    summaries, protocols, all_cases = [], [], []
    seen = None
    for rank in range(args.world_size):
        path = args.root / f"rank_{rank}"
        if json.loads((path / "status.json").read_text())["status"] != "COMPLETE":
            raise ValueError("An evaluation shard did not complete")
        summary = json.loads((path / "summary.json").read_text())
        protocol = json.loads((path / "protocol.json").read_text())
        summaries.append(summary);protocols.append(protocol)
        all_cases.extend(json.loads((path / "cases.json").read_text())["cases"])
        if seen is None:
            seen = np.zeros(summary["expected_global_windows"], dtype=np.uint8)
        if len(seen) != summary["expected_global_windows"] or not all(summary["weights_unchanged"].values()):
            raise ValueError("Shard scope or model state mismatch")
        for chunk in sorted((path / "chunks").glob("*.npz")):
            with np.load(chunk, allow_pickle=False) as z:
                indices = z["indices"]
                if np.any(indices < 0) or np.any(indices >= len(seen)):
                    raise ValueError("Out-of-range evaluation index")
                np.add.at(seen, indices, 1)
    if not np.all(seen == 1) or sum(s["windows"] for s in summaries) != len(seen):
        raise ValueError("Full evaluation must cover every source index exactly once")
    names, horizons = summaries[0]["model_order"], summaries[0]["horizons_s"]
    for summary, protocol in zip(summaries, protocols):
        if summary["model_order"] != names or summary["horizons_s"] != horizons:
            raise ValueError("Different models or horizons across shards")
        for name, model in protocol["models"].items():
            if model["state_sha256_before"] != protocols[0]["models"][name]["state_sha256_before"]:
                raise ValueError("Different initial weights across shards")
    values = sum(np.asarray(s["metrics"]) * s["windows"] for s in summaries) / len(seen)
    def combine(key):
        groups = defaultdict(lambda: {"count": 0, "sum": np.zeros_like(values)})
        for summary in summaries:
            for label, group in summary[key].items():
                groups[label]["count"] += group["count"]
                groups[label]["sum"] += np.asarray(group["metrics"]) * group["count"]
        return {label: {"count": group["count"], "metrics": (group["sum"] / group["count"]).tolist()} for label, group in groups.items()}
    cases, used = [], set()
    for criterion in protocols[0]["config"]["visualization_criteria"]:
        candidates = sorted([case for case in all_cases if case["criterion"] == criterion], key=lambda c: c["selection_score"], reverse=True)
        for case in candidates:
            key = str(Path(case["path"]).parent) + ":" + Path(case["path"]).stem.split("_")[-1]
            if key not in used:
                cases.append(case);used.add(key);break
    save_json(args.root / "summary.json", {"windows": len(seen), "model_order": names, "horizons_s": horizons,
              "metric_order": summaries[0]["metric_order"], "metrics": values.tolist(),
              "stratified": combine("stratified"), "vehicle_date_groups": combine("vehicle_date_groups"),
              "weights_unchanged": {name: True for name in protocols[0]["models"]}, "index_coverage_exactly_once": True,
              "full_manifest": all(s["full_manifest"] for s in summaries), "training_started": False, "optimizer_steps": 0,
              "physical_gpus": protocols[0]["config"]["physical_gpus"], "models": protocols[0]["models"]})
    save_json(args.root / "cases.json", {"model_order": names, "horizons_s": horizons, "cases": cases})
    save_json(args.root / "status.json", {"status": "COMPLETE", "stage": "zero_shot_evaluation", "windows": len(seen),
              "training_started": False, "optimizer_steps": 0})


if __name__ == "__main__":
    main()
