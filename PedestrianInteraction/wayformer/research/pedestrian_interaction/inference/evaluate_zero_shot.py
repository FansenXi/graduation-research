"""Evaluate native checkpoints and random initialization on pedestrian trajectories."""
import argparse
from collections import defaultdict
import hashlib
import heapq
import json
from pathlib import Path
import sys
import time
import traceback

import numpy as np
import torch
from torch.utils.data import DataLoader
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "training"))
from data_and_metrics import PedestrianDataset, index_manifest, save_json


def digest_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def state_digest(model):
    digest = hashlib.sha256()
    for key, value in sorted(model.state_dict().items()):
        digest.update(key.encode())
        digest.update(value.detach().cpu().contiguous().numpy().tobytes())
    return digest.hexdigest()


def adapt_history(batch, history):
    result = list(batch[:8])
    for index in [0, 1, 2, 3, 6, 7]:
        result[index] = result[index][:, -history:]
    return result


def history_cv(history, mask, future_steps, dt):
    recent, valid = history[:, -10:, 0], mask[:, -10:, 0]
    if not valid.bool().all():
        raise ValueError("The continuous-history evaluation set contains missing recent history")
    positions = torch.cat([recent[:, :1, :2], recent[:, :, 2:4]], dim=1)
    times = torch.arange(-10, 1, device=history.device, dtype=history.dtype) * dt
    centered = times - times.mean()
    velocity = (positions * centered[None, :, None]).sum(dim=1) / centered.square().sum()
    future_times = torch.arange(1, future_steps + 1, device=history.device, dtype=history.dtype) * dt
    return velocity[:, None, None, :] * future_times[None, None, :, None]


def individual_metrics(logits, trajectories, gt, horizons, dt):
    if not torch.isfinite(logits).all() or not torch.isfinite(trajectories).all():
        raise FloatingPointError("Nonfinite model prediction")
    top = logits.argmax(dim=1)
    rows = torch.arange(len(top), device=gt.device)
    output = []
    for horizon in horizons:
        steps = int(round(horizon / dt))
        error = torch.linalg.vector_norm(trajectories[:, :, :steps] - gt[:, None, :steps], dim=-1)
        ade, fde = error.mean(dim=-1), error[:, :, -1]
        output.append(torch.stack([ade[rows, top], fde[rows, top], ade.min(dim=1).values, fde.min(dim=1).values], dim=1))
    return torch.stack(output, dim=1)


def load_models(config, evidence, core, device):
    sys.path.insert(0, str(core))
    from model import Wayformer
    with open(core / "configs/model.yaml") as f:
        template = yaml.safe_load(f)
    candidates = {row["name"]: row for row in evidence["candidates"]}
    models, metadata = {}, {}
    for name in config["models"]:
        native = candidates.get(name)
        torch.manual_seed(config["seed"])
        if native:
            if digest_file(native["path"]) != native["sha256"]:
                raise ValueError("Checkpoint changed: " + name)
            checkpoint = torch.load(native["path"], map_location="cpu", weights_only=False)
            state = {key.removeprefix("module."): value for key, value in checkpoint["state_dict"].items()}
            history = state["position_embedding.agent_history_pos_embedding"].shape[0]
            steps = state["trajectory_decoder.regression_layer.bias"].shape[0] // 5
        else:
            history, steps, state = 20, 80, None
        architecture = json.loads(json.dumps(template))
        architecture["position_embedding"]["max_agent_hist_num"] = history
        architecture["trajectory_decoder"]["pre_time"] = steps / 10
        architecture["trajectory_decoder"]["pre_hz"] = 10
        inputs = {"T": history, "Si": 64, "Sr": 600, "Stls": 16, "agent_history_in_features": 12,
                  "agent_interactions_in_features": 12, "roadgraph_in_features": 8, "traffic_light_state_in_features": 3}
        model = Wayformer(inputs, architecture["roadgraph_query"], architecture["projection"],
                          architecture["position_embedding"], architecture["scene_encoder"], architecture["trajectory_decoder"])
        if state is not None:
            model.load_state_dict(state, strict=True)
        model.requires_grad_(False)
        model.eval().to(device)
        models[name] = (model, history)
        metadata[name] = {"history_segments": history, "native_future_steps": steps, "dt_s": .1,
                          "strict_loaded_tensors": len(state) if state is not None else 0,
                          "randomly_initialized": state is None, "checkpoint": native["path"] if native else None,
                          "checkpoint_sha256": native["sha256"] if native else None, "state_sha256_before": state_digest(model)}
    return models, metadata


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["config", "evidence", "core", "output", "coordination-status"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--limit", type=int, default=0, help="Software preflight only; zero evaluates the entire manifest")
    parser.add_argument("--rank", type=int, default=0)
    parser.add_argument("--world-size", type=int, default=1)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    evidence = json.loads(args.evidence.read_text())
    args.output.mkdir(parents=True, exist_ok=False)
    (args.output / "chunks").mkdir()
    quality = Path(config["quality_output"])
    if json.loads((quality / "status.json").read_text())["status"] != "COMPLETE":
        raise ValueError("Quality dataset is not released")
    entry = json.loads((quality / "summary.json").read_text())["manifests"][config["evaluation_manifest"]]
    index = index_manifest(entry["path"], args.output / "manifest_index", entry)
    dataset = PedestrianDataset(config["data_root"], index)
    global_total = min(len(dataset), args.limit) if args.limit else len(dataset)
    indices = np.arange(args.rank, global_total, args.world_size, dtype=np.int64)
    total = len(indices)
    # A sequential index range gives exact sample accounting and reproducible plots.
    loader = DataLoader(torch.utils.data.Subset(dataset, indices), batch_size=config["batch_size"], shuffle=False,
                        num_workers=config["data_workers"], pin_memory=True, persistent_workers=config["data_workers"] > 0)
    torch.set_num_threads(2)
    torch.cuda.set_device(0)
    torch.cuda.set_per_process_memory_fraction(config["gpu_memory_fraction"], 0)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    device = torch.device("cuda:0")
    models, metadata = load_models(config, evidence, args.core, device)
    names = config["models"] + config["baselines"]
    horizons, dt = config["horizons_s"], config["dt_s"]
    sums = np.zeros((len(names), len(horizons), 4), dtype=np.float64)
    stratified = defaultdict(lambda: {"count": 0, "sums": np.zeros_like(sums)})
    macro = defaultdict(lambda: {"count": 0, "sums": np.zeros_like(sums)})
    heaps = {key: [] for key in config["visualization_criteria"]}
    count, start = 0, time.time()
    buffers, chunk_number = [], 0
    def flush_chunk():
        nonlocal chunk_number
        if not buffers:
            return
        np.savez_compressed(args.output / "chunks" / f"chunk_{chunk_number:04d}.npz",
                            **{key: np.concatenate([part[key] for part in buffers]) for key in buffers[0]})
        buffers.clear();chunk_number += 1
    save_json(args.output / "protocol.json", {"config": config, "models": metadata, "manifest": index,
              "evaluation_windows": total, "full_manifest": not bool(args.limit), "optimizer_steps": 0,
              "torch_version": torch.__version__, "physical_gpu": config["physical_gpus"][args.rank],
              "rank": args.rank, "world_size": args.world_size, "global_windows": global_total,
              "core_decoder_supports_fractional_second_horizons": True,
              "pretraining_scene_overlap": "not yet established", "metric_order": ["top1_ADE", "top1_FDE", "min6_ADE", "min6_FDE"]})
    def progress(state, **extra):
        value = {"status": state, "stage": "zero_shot_evaluation", "windows_completed": count, "windows_total": total,
                 "elapsed_s": time.time() - start, "windows_per_s": count / max(time.time() - start, 1e-6),
                 "training_started": False, "optimizer_steps": 0, "output": str(args.output), **extra}
        save_json(args.output / "status.json", value)
        save_json(args.coordination_status, value)
    progress("RUNNING")
    try:
        with torch.inference_mode():
            for batch_number, batch in enumerate(loader):
                batch = [value.to(device, non_blocking=True) for value in batch]
                if not batch[9][:, :round(max(horizons) / dt)].bool().all():
                    raise ValueError("Incomplete future in continuous-horizon manifest")
                if not batch[1].bool().all():
                    raise ValueError("Incomplete two-second history in evaluation manifest")
                predictions, logits_all, per_model = {}, {}, []
                for name, (model, history) in models.items():
                    logits, xy, theta = model(*adapt_history(batch, history))
                    if not torch.isfinite(theta).all():
                        raise FloatingPointError("Nonfinite uncertainty: " + name)
                    logits_all[name] = logits
                    predictions[name] = xy
                future_steps = 80
                future_times = torch.arange(1, future_steps + 1, device=device) * dt
                predictions["recorded_velocity_cv"] = batch[0][:, -1, 0, None, None, 4:6] * future_times[None, None, :, None]
                predictions["history_fit_cv_1s"] = history_cv(batch[0], batch[1], future_steps, dt)
                predictions["stationary"] = torch.zeros((len(batch[0]), 1, future_steps, 2), device=device)
                for name in names:
                    if name not in logits_all:
                        logits_all[name] = torch.zeros((len(batch[0]), 1), device=device)
                    per_model.append(individual_metrics(logits_all[name], predictions[name], batch[8], horizons, dt))
                metric = torch.stack(per_model, dim=1).cpu().numpy()
                sums += metric.sum(axis=0, dtype=np.float64)
                speed = torch.linalg.vector_norm(batch[0][:, -1, 0, 4:6], dim=1).cpu().numpy()
                displacement = torch.linalg.vector_norm(batch[8][:, round(max(horizons) / dt) - 1], dim=1).cpu().numpy()
                speed_bin = np.searchsorted(config["reported_speed_bins_mps"], speed, side="right")
                displacement_bin = np.searchsorted(config["future_displacement_bins_m"], displacement, side="right")
                batch_indices = indices[count:count + len(metric)]
                paths = [str(dataset.path_at(int(i)).relative_to(config["data_root"])) for i in batch_indices]
                for label, bins in [("reported_speed", speed_bin), ("future_displacement", displacement_bin)]:
                    for group in np.unique(bins):
                        selected = bins == group
                        target = stratified[f"{label}:{group}"]
                        target["count"] += int(selected.sum()); target["sums"] += metric[selected].sum(axis=0, dtype=np.float64)
                for row, path in enumerate(paths):
                    group = "/".join(path.split("/")[1:3])
                    macro[group]["count"] += 1; macro[group]["sums"] += metric[row]
                buffers.append(dict(metrics=metric, indices=batch_indices,
                                    reported_speed=speed, future_displacement=displacement))
                if sum(len(part["indices"]) for part in buffers) >= 4096:
                    flush_chunk()
                v3 = names.index("vehicle_v3_2s_6p5s"); bike = names.index("bicycle_1s_epoch54"); cv = names.index("history_fit_cv_1s")
                criteria = {"v3_gain_over_history_cv": metric[:, cv, -1, 0] - metric[:, v3, -1, 0],
                            "v3_regret_over_history_cv": metric[:, v3, -1, 0] - metric[:, cv, -1, 0],
                            "bicycle_gain_over_history_cv": metric[:, cv, -1, 0] - metric[:, bike, -1, 0],
                            "walking_motion": -abs(displacement - 6), "low_motion": -displacement,
                            "fixed_manifest_midpoint": -abs(batch_indices - global_total // 2)}
                for criterion, scores in criteria.items():
                    heap = heaps[criterion]
                    for row in range(len(metric)):
                        item = (float(scores[row]), int(batch_indices[row]))
                        if len(heap) >= config["case_candidates_per_criterion"] and item <= heap[0]:
                            continue
                        if len(heap) < config["case_candidates_per_criterion"]:
                            heapq.heappush(heap, item)
                        else:
                            heapq.heapreplace(heap, item)
                count += len(metric)
                if batch_number % 20 == 0:
                    progress("RUNNING", current_metrics=(sums / count).tolist(), model_order=names)
        flush_chunk()
        cases, seen = [], set()
        with torch.inference_mode():
            for criterion, heap in heaps.items():
                for score, index in sorted(heap, reverse=True):
                    path = str(dataset.path_at(index).relative_to(config["data_root"]))
                    key = str(Path(path).parent) + ":" + Path(path).stem.split("_")[-1]
                    if key in seen:
                        continue
                    batch = [value.unsqueeze(0).to(device) for value in dataset[index]]
                    predictions, logits_all = {}, {}
                    for name, (model, history) in models.items():
                        logits_all[name], predictions[name], _ = model(*adapt_history(batch, history))
                    times = torch.arange(1, 81, device=device) * dt
                    predictions["recorded_velocity_cv"] = batch[0][:, -1, 0, None, None, 4:6] * times[None, None, :, None]
                    predictions["history_fit_cv_1s"] = history_cv(batch[0], batch[1], 80, dt)
                    predictions["stationary"] = torch.zeros((1, 1, 80, 2), device=device)
                    for name in config["baselines"]:
                        logits_all[name] = torch.zeros((1, 1), device=device)
                    case = {"manifest_index": index, "path": path, "criterion": criterion, "selection_score": score,
                            "metrics": [individual_metrics(logits_all[name], predictions[name], batch[8], horizons, dt)[0].cpu().tolist() for name in names],
                            "history": batch[0][0, :, 0].cpu().tolist(), "gt": batch[8][0, :60].cpu().tolist(),
                            "predictions": {name: xy[0, :, :60].cpu().tolist() for name, xy in predictions.items()},
                            "logits": {name: logits_all[name][0].cpu().tolist() for name in names}}
                    cases.append(case);seen.add(key);break
        unchanged = {name: state_digest(model) == metadata[name]["state_sha256_before"] for name, (model, _) in models.items()}
        if not all(unchanged.values()) or count != total:
            raise ValueError("Weight integrity or sample accounting failed")
        summarize = lambda groups: {key: {"count": value["count"], "metrics": (value["sums"] / value["count"]).tolist()} for key, value in groups.items()}
        save_json(args.output / "summary.json", {"windows": count, "model_order": names, "horizons_s": horizons,
                  "metric_order": ["top1_ADE", "top1_FDE", "min6_ADE", "min6_FDE"], "metrics": (sums / count).tolist(),
                  "stratified": summarize(stratified), "vehicle_date_groups": summarize(macro), "weights_unchanged": unchanged,
                  "training_started": False, "optimizer_steps": 0, "full_manifest": not bool(args.limit),
                  "rank": args.rank, "world_size": args.world_size, "expected_global_windows": global_total,
                  "elapsed_s": time.time() - start})
        save_json(args.output / "cases.json", {"model_order": names, "horizons_s": horizons, "cases": cases})
        progress("COMPLETE", summary=str(args.output / "summary.json"))
    except Exception:
        progress("FAILED", error=traceback.format_exc())
        raise


if __name__ == "__main__":
    main()
