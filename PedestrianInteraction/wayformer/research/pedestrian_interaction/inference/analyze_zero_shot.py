"""Paired and motion-stratified statistics for the completed zero-shot evaluation."""
import argparse
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "training"))
from data_and_metrics import save_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evaluation", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    args = parser.parse_args()
    summary = json.loads((args.evaluation / "summary.json").read_text())
    if not summary["index_coverage_exactly_once"]:
        raise ValueError("Complete source coverage has not been verified")
    names, horizons = summary["model_order"], summary["horizons_s"]
    values = np.empty((summary["windows"], len(names), len(horizons), 4), dtype=np.float32)
    speeds, displacement = np.empty(len(values)), np.empty(len(values))
    for path in sorted(args.evaluation.glob("rank_*/chunks/*.npz")):
        with np.load(path, allow_pickle=False) as z:
            ix = z["indices"];values[ix] = z["metrics"];speeds[ix] = z["reported_speed"];displacement[ix] = z["future_displacement"]
    quantiles = {name: {str(h): {"median": np.median(values[:, m, k], axis=0).tolist(),
                                "p90": np.quantile(values[:, m, k], .9, axis=0).tolist(),
                                "p99": np.quantile(values[:, m, k], .99, axis=0).tolist()}
                        for k, h in enumerate(horizons)} for m, name in enumerate(names)}
    paired = {}
    for name in names[:4]:
        m = names.index(name);paired[name] = {}
        for baseline in ["recorded_velocity_cv", "history_fit_cv_1s", "stationary"]:
            b = names.index(baseline)
            paired[name][baseline] = {str(h): {"top1_ade_win_fraction": float((values[:, m, k, 0] < values[:, b, k, 0]).mean()),
                                               "top1_fde_win_fraction": float((values[:, m, k, 1] < values[:, b, k, 1]).mean()),
                                               "min6_ade_win_fraction": float((values[:, m, k, 2] < values[:, b, k, 0]).mean())}
                                     for k, h in enumerate(horizons)}
    # These bins already appear in the recorded-speed and displacement profiles.
    config = json.loads(args.config.read_text())
    low = config["low_current_speed_mps"];high = config["walking_speed_upper_mps"]
    quiet = config["low_future_displacement_m"];moves = config["moving_future_displacement_m"]
    groups = {f"speed_below_{low:g}": speeds < low, f"speed_{low:g}_to_{high:g}": (speeds >= low) & (speeds < high),
              f"speed_at_least_{high:g}": speeds >= high,
              f"slow_now_future_displacement_at_least_{moves:g}m": (speeds < low) & (displacement >= moves),
              f"future_displacement_below_{quiet:g}m": displacement < quiet,
              f"future_displacement_at_least_{moves:g}m": displacement >= moves}
    stratified = {name: {"windows": int(mask.sum()), "metrics": values[mask].mean(axis=0, dtype=np.float64).tolist() if mask.any() else None}
                  for name, mask in groups.items()}
    save_json(args.evaluation / "paired_analysis.json", {"model_order": names, "horizons_s": horizons,
              "metric_order": summary["metric_order"], "quantiles": quantiles, "paired": paired, "motion_groups": stratified,
              "group_config": config,
              "scope": "Descriptive bins reuse the quality profile; slow-now/moves-later is a measured-state group, not a manual intention label.",
              "optimizer_steps": 0, "training_started": False})


if __name__ == "__main__":
    main()
