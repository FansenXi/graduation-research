"""Verify released full-data manifests and prepare one immutable training configuration."""
import argparse
import hashlib
import json
from pathlib import Path

import yaml

from data_and_metrics import index_manifest, save_json


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    quality = Path(config["quality_output"])
    if json.loads((quality / "status.json").read_text())["status"] != "COMPLETE":
        raise ValueError("Quality manifests are not complete")
    summary = json.loads((quality / "summary.json").read_text())
    if not summary["sample_accounting_matches"] or summary["overlapping_source_groups"]:
        raise ValueError("Data accounting or train/validation split check failed")
    digest = hashlib.sha256()
    with open(config["warm_start"]["path"], "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != config["warm_start"]["sha256"]:
        raise ValueError("Warm-start checkpoint changed since its audit")
    args.output.mkdir(parents=True, exist_ok=False)
    with open(config["model_config_source"]) as f:
        config["model"] = yaml.safe_load(f)
    config["model"]["position_embedding"]["max_agent_hist_num"] = config["input"]["T"]
    config["model"]["trajectory_decoder"].update(pre_time=config["model_overrides"]["future_seconds"], pre_traj_num=config["model_overrides"]["modes"])
    config["indexes"] = {}
    keys = ["target_clean_train"] + [f"eval_{h}s_val" for h in config["evaluation_horizons_s"]]
    for key in keys:
        save_json(args.output / "status.json", {"status": "RUNNING", "stage": "manifest_indexing", "manifest": key})
        entry = summary["manifests"][key]
        config["indexes"][key] = index_manifest(entry["path"], args.output / key, entry)
    config["quality_summary_sha256"] = hashlib.sha256((quality / "summary.json").read_bytes()).hexdigest()
    config["quality_counts"] = summary["counts"]
    config["quality_recipe"] = summary["recipe"]
    config["source_group_overlap"] = summary["overlapping_source_groups"]
    save_json(args.output / "resolved_config.json", config)
    save_json(args.output / "status.json", {"status": "COMPLETE", "stage": "training_prepared",
              "train_samples": config["indexes"]["target_clean_train"]["samples"],
              "validation_samples": {k: v["samples"] for k, v in config["indexes"].items() if k != "target_clean_train"}})


if __name__ == "__main__":
    main()
