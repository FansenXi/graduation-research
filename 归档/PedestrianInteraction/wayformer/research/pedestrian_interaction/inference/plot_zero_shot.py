"""Render source-indexed zero-shot trajectory witnesses and aggregate metrics."""
import argparse
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evaluation", type=Path, required=True)
    parser.add_argument("--plot-dir", type=Path)
    args = parser.parse_args()
    data = json.loads((args.evaluation / "cases.json").read_text())
    summary = json.loads((args.evaluation / "summary.json").read_text())
    plots = args.plot_dir if args.plot_dir else args.evaluation / "plots"
    plots.mkdir(exist_ok=False)
    names = data["model_order"]
    titles = {"v3_gain_over_history_cv": "V3 improvement over CV", "v3_regret_over_history_cv": "V3 error over CV",
              "bicycle_gain_over_history_cv": "Bicycle improvement over CV", "walking_motion": "6 m motion example",
              "low_motion": "Low-displacement example", "fixed_manifest_midpoint": "Manifest midpoint"}
    count = len(data["cases"])
    fig, axes = plt.subplots(max(1, (count + 2) // 3), 3, figsize=(16, 5.3 * max(1, (count + 2) // 3)), squeeze=False)
    for ax, case in zip(axes.flat, data["cases"]):
        history = np.asarray(case["history"])[:, 2:4];gt = np.asarray(case["gt"])
        pred = case["predictions"]
        modes = np.asarray(pred["vehicle_v3_2s_6p5s"])
        for line in modes:
            ax.plot(line[:, 0], line[:, 1], color="#d95f5f", alpha=.25, linewidth=.8)
        ax.plot(history[:, 0], history[:, 1], color="#555555", label="Observed history", linewidth=1.6)
        ax.plot(gt[:, 0], gt[:, 1], color="#16824a", label="Recorded future", linewidth=2.3)
        for name, label, color, style in [("vehicle_v3_2s_6p5s", "Vehicle V3 top1", "#c82d38", "-"),
                                           ("bicycle_1s_epoch54", "Bicycle top1", "#a47115", "-"),
                                           ("history_fit_cv_1s", "History-fit CV", "#2467a6", "--")]:
            index = int(np.argmax(case["logits"][name]));line = np.asarray(pred[name])[index]
            ax.plot(line[:, 0], line[:, 1], color=color, linestyle=style, linewidth=1.5, label=label)
        ax.scatter([0], [0], color="#222222", marker="x", s=30, zorder=8)
        v3 = np.asarray(case["metrics"])[names.index("vehicle_v3_2s_6p5s"), -1, :2]
        ax.set_title(titles[case["criterion"]] + f"\nV3 6 s ADE {v3[0]:.2f} m, FDE {v3[1]:.2f} m", fontsize=10)
        ax.set_xlabel("Local x (m)");ax.set_ylabel("Local y (m)");ax.grid(alpha=.2);ax.set_aspect("equal", adjustable="datalim")
        ax.text(.02, -.2, case["path"].replace("raw/", "").replace(".npz", ""), transform=ax.transAxes, fontsize=6.5)
    for ax in list(axes.flat)[count:]:ax.set_visible(False)
    if count:
        handles, labels = axes.flat[0].get_legend_handles_labels()
        fig.legend(handles, labels, loc="upper center", bbox_to_anchor=(.5, .965), ncol=5, frameon=False)
    fig.suptitle("Pedestrian trajectories before pedestrian training", y=.995, fontsize=15)
    fig.tight_layout(rect=[0, 0, 1, .91]);fig.savefig(plots / "trajectory_overview.png", dpi=160, bbox_inches="tight");plt.close(fig)
    values = np.asarray(summary["metrics"])
    display = ["Vehicle V3", "Bicycle", "Vehicle old", "Random", "Velocity CV", "History CV", "Stationary"]
    fig, axes = plt.subplots(1, 3, figsize=(16, 5))
    for h, ax in enumerate(axes):
        x = np.arange(len(names));width=.38
        ax.bar(x - width / 2, values[:, h, 0], width, label="Top1 ADE", color="#3e6d9c")
        ax.bar(x + width / 2, values[:, h, 1], width, label="Top1 FDE", color="#c47c46")
        ax.set_xticks(x, display, rotation=45, ha="right");ax.set_ylabel("Error (m)");ax.set_title(f"{summary['horizons_s'][h]} s");ax.grid(axis="y", alpha=.2)
    axes[0].legend(frameon=False)
    fig.suptitle(f"{summary['windows']:,} windows on the common continuous-six-second manifest")
    fig.tight_layout();fig.savefig(plots / "metric_comparison.png", dpi=160);plt.close(fig)
    examples = [case for criterion in ["walking_motion", "fixed_manifest_midpoint"] for case in data["cases"] if case["criterion"] == criterion]
    fig, axes = plt.subplots(1, 2, figsize=(11, 5.8), squeeze=False)
    for ax, case in zip(axes.flat, examples):
        history = np.asarray(case["history"])[:, 2:4];gt = np.asarray(case["gt"])
        ax.plot(history[:, 0], history[:, 1], color="#555555", label="Observed history", linewidth=1.5)
        ax.plot(gt[:, 0], gt[:, 1], color="#16824a", label="Recorded future", linewidth=2.3)
        for name, label, color, style in [("vehicle_v3_2s_6p5s", "Vehicle V3", "#c82d38", "-"),
                                           ("bicycle_1s_epoch54", "Bicycle", "#a47115", "-"),
                                           ("history_fit_cv_1s", "History CV", "#2467a6", "--")]:
            index = int(np.argmax(case["logits"][name]));line = np.asarray(case["predictions"][name])[index]
            ax.plot(line[:, 0], line[:, 1], color=color, linestyle=style, linewidth=1.7, label=label)
        ax.scatter([0], [0], color="#222222", marker="x", s=30, zorder=8)
        ax.set_title(titles[case["criterion"]], fontsize=11)
        ax.set_xlabel("Local x (m)");ax.set_ylabel("Local y (m)");ax.grid(alpha=.2);ax.set_aspect("equal", adjustable="datalim")
        ax.text(.02, -.18, case["path"].replace("raw/", "").replace(".npz", ""), transform=ax.transAxes, fontsize=6.5)
    handles, labels = axes.flat[0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper center", bbox_to_anchor=(.5,.945), ncol=5, frameon=False)
    fig.suptitle("Six-second top1 forecasts", y=.995, fontsize=14)
    fig.tight_layout(rect=[0,.02,1,.87]);fig.savefig(plots / "trajectory_examples.png", dpi=160);plt.close(fig)
    print(str(plots))


if __name__ == "__main__":
    main()
