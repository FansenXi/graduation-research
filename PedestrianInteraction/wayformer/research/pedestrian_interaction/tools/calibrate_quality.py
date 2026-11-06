"""Attach full-population distributions to the versioned quality recipe."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np

from inventory_receipts import save_json


def quantile_bracket(profile, edges, fraction):
    count = profile["finite_count"]
    if not count:
        return None
    index = int(np.searchsorted(np.cumsum(profile["histogram"]), count * fraction, side="left"))
    return {"lower": edges[index - 1] if index else None, "upper": edges[index] if index < len(edges) else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["profile", "recipe", "output"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--generator-project", required=True)
    args = parser.parse_args()
    status = json.loads((args.profile / "status.json").read_text())
    if status["status"] != "COMPLETE":
        raise ValueError("Full profile has not completed successfully")
    summary = json.loads((args.profile / "summary.json").read_text())
    if not summary["anchor_accounting_matches"]:
        raise ValueError("Anchor accounting failed")
    sys.path.insert(0, args.generator_project)
    from wayformer_data_process.vendor import desay_wayformer_json_generator as upstream
    nonped = {key: value for key, value in summary["raw_classes"].items() if upstream.label_to_type(key) != upstream.TYPE_PEDESTRIAN}
    if nonped:
        raise ValueError("Target IDs include non-pedestrian source classes: " + repr(nonped))
    bins = summary["config"]["histograms"]
    quantiles = {}
    for key, profile in summary["metrics"].items():
        family = "speed_mps" if key.startswith("position_speed") else "distance_m" if key.startswith("velocity_residual") else "gap_s" if key == "observation_gap_s" else "size_m"
        quantiles[key] = {str(q): quantile_bracket(profile, bins[family], q) for q in [.5, .9, .99, .999, .9999]}
    save_json(args.output, {"source_profile": str(args.profile), "profile_summary_sha256": hashlib.sha256((args.profile / "summary.json").read_bytes()).hexdigest(),
              "recipe_sha256": hashlib.sha256(args.recipe.read_bytes()).hexdigest(), "expected_anchors": summary["expected_anchors"],
              "source_classes": summary["raw_classes"], "nonped_source_classes": nonped,
              "quantile_brackets": quantiles, "recipe": json.loads(args.recipe.read_text()),
              "interpretation": "Empirical quantiles are histogram brackets. Rule thresholds are explicit in the recipe; actual selection uses each source interval and reports retained/review counts."})


if __name__ == "__main__":
    main()
