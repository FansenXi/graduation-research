"""Run CPU contract probes on the existing loss without optimizing a model."""
import argparse
import ast
import copy
import hashlib
import json
from pathlib import Path

import torch
import torch.nn.functional as F
import yaml


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    torch.set_num_threads(1)
    text = args.source.read_text()
    tree = ast.parse(text)
    names = {"cumulative_longitudinal_drawdown_loss", "gt_forward_nonreversing_mask", "nll_loss_gmm_direct"}
    functions = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in names]
    if {node.name for node in functions} != names:
        raise ValueError("Required source functions are missing")
    namespace = {"torch": torch, "F": F}
    # Evaluate the unchanged numerical functions, avoiding optional logging imports.
    exec(compile(ast.Module(body=functions, type_ignores=[]), str(args.source), "exec"), namespace)
    criterion = namespace["nll_loss_gmm_direct"]
    config = yaml.safe_load(args.config.read_text())
    steps = 80
    t = torch.arange(1, steps + 1, dtype=torch.float32) * 0.1
    forward = torch.stack((torch.zeros_like(t), t), dim=-1)[None]
    scores = torch.tensor([[2.0, 1.0, 0.0, -1.0, -2.0, -3.0]])
    theta = torch.zeros((1, 6, steps, 3))
    def evaluate(gt, mask, cfg):
        prediction = gt[:, None].repeat(1, 6, 1, 1)
        return criterion(0, 0, scores, prediction, gt, mask, theta, loss_config=cfg)
    full = torch.ones((1, steps))
    forward_result = evaluate(forward, full, config)
    retreat_result = evaluate(-forward, full, config)
    without_mono = copy.deepcopy(config)
    without_mono["use_monotonicity_loss"] = False
    retreat_without_mono = evaluate(-forward, full, without_mono)
    partial = full.clone()
    partial[:, 30:] = 0
    prediction = forward[:, None].repeat(1, 6, 1, 1)
    altered_gt = forward.clone()
    altered_gt[:, 30:] = 10000
    original = criterion(0, 0, scores, prediction, forward, partial, theta, loss_config=config)
    altered = criterion(0, 0, scores, prediction, altered_gt, partial, theta, loss_config=config)
    delta = float(abs(original[0] - altered[0]))
    result = {
        "scope": "Synthetic CPU checks of current numerical loss functions. No optimizer or model training.",
        "source": str(args.source), "source_sha256": hashlib.sha256(text.encode()).hexdigest(),
        "config": str(args.config), "config_sha256": hashlib.sha256(args.config.read_bytes()).hexdigest(),
        "padding_probe": {"valid_future_steps": 30, "total_steps": steps,
                          "invalid_gt_replacement": 10000, "loss_difference": delta,
                          "unchanged": bool(torch.equal(original[0], altered[0]))},
        "exact_fit_probe": {
            "forward_total_loss": float(forward_result[0]),
            "retreat_total_loss": float(retreat_result[0]),
            "retreat_total_without_monotonicity": float(retreat_without_mono[0]),
            "extra_retreat_loss_from_monotonicity": float(retreat_result[0] - retreat_without_mono[0]),
            "configured_monotonicity_weight": config.get("monotonicity_loss_weight"),
            "configured_monotonicity_sample_gate": config.get("monotonicity_sample_gate"),
        },
        "training_started": False,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x") as handle:
        handle.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(result))
    if not result["padding_probe"]["unchanged"]:
        raise SystemExit("Invalid ground-truth padding changed loss")


if __name__ == "__main__":
    main()
