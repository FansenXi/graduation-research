"""Seven-GPU pedestrian baseline using Peanut's unchanged Wayformer and GMM loss."""
import argparse
from datetime import timedelta
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time

import torch
import torch.distributed as dist
from torch.nn.parallel import DistributedDataParallel
from torch.utils.data import DataLoader, DistributedSampler

from data_and_metrics import (PedestrianDataset, ExactEvalSampler, initialize_from_checkpoint,
                              metric_sums, save_json)


def checkpoint(path, model, optimizer, epoch, step, config, warm_start, metrics=None):
    temporary = path.with_suffix(path.suffix + ".tmp")
    torch.save({"state_dict": model.state_dict(), "optimizer": optimizer.state_dict(), "epoch": epoch,
                "global_step": step, "config": config, "warm_start": warm_start, "metrics": metrics,
                "cpu_rng_state": torch.get_rng_state()}, temporary)
    temporary.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--preflight-steps", type=int, default=0)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    rank, local, world = (int(os.environ[key]) for key in ["RANK", "LOCAL_RANK", "WORLD_SIZE"])
    torch.set_num_threads(2)
    torch.cuda.set_device(local)
    dist.init_process_group("nccl", timeout=timedelta(minutes=15))
    run = args.run_dir
    if rank == 0:
        run.mkdir(parents=True, exist_ok=False)
        (run / "weights").mkdir()
        save_json(run / "config.json", config)
    dist.barrier()
    sys.path.insert(0, config["core_root"])
    from model import Wayformer
    from loss import wayformer_loss
    from torch.utils.tensorboard import SummaryWriter
    torch.manual_seed(config["seed"])
    m = config["model"]
    model = Wayformer(config["input"], m["roadgraph_query"], m["projection"], m["position_embedding"],
                      m["scene_encoder"], m["trajectory_decoder"])
    source = torch.load(config["warm_start"]["path"], map_location="cpu", weights_only=False)
    warm_start = initialize_from_checkpoint(model, source)
    del source
    model.cuda(local)
    model = DistributedDataParallel(model, device_ids=[local], broadcast_buffers=False)
    torch.manual_seed(config["seed"] + rank)
    head = [p for key, p in model.module.named_parameters() if key.startswith("trajectory_decoder.regression_layer.")]
    backbone = [p for key, p in model.module.named_parameters() if not key.startswith("trajectory_decoder.regression_layer.")]
    t = config["train"]
    optimizer = torch.optim.AdamW([{"params": backbone, "lr": t["backbone_lr"], "base_lr": t["backbone_lr"]},
                                   {"params": head, "lr": t["head_lr"], "base_lr": t["head_lr"]}],
                                  weight_decay=t["weight_decay"])
    dataset = PedestrianDataset(config["data_root"], config["indexes"]["target_clean_train"])
    sampler = DistributedSampler(dataset, num_replicas=world, rank=rank, shuffle=True, seed=config["seed"], drop_last=False)
    loader = DataLoader(dataset, batch_size=t["batch_per_gpu"], sampler=sampler, num_workers=t["workers_per_gpu"],
                        pin_memory=True, persistent_workers=t["workers_per_gpu"] > 0,
                        **({"prefetch_factor": 2} if t["workers_per_gpu"] else {}))
    total_steps = len(loader) * t["epochs"]
    use_bf16 = t["precision"] == "bf16"
    writer = SummaryWriter(str(run / "tensorboard")) if rank == 0 else None
    logs = (run / "metrics.jsonl").open("x") if rank == 0 else None
    def record(value):
        if rank == 0:
            value["time_unix"] = time.time()
            logs.write(json.dumps(value) + "\n"); logs.flush()
            print(json.dumps(value), flush=True)
    if rank == 0:
        save_json(run / "warm_start.json", warm_start)
        save_json(run / "status.json", {"status": "RUNNING", "stage": "training", "world_size": world,
                  "train_samples": len(dataset), "steps_per_epoch": len(loader), "global_batch": world * t["batch_per_gpu"],
                  "preflight_steps": args.preflight_steps, "reserved_physical_gpus": config.get("reserved_physical_gpus", [])})
    props = torch.cuda.get_device_properties(local)
    save_json(run / f"rank_{rank}_device.json", {"rank": rank, "local_rank": local, "device": props.name,
              "uuid": str(getattr(props, "uuid", "unknown")), "visible_devices": os.environ.get("CUDA_VISIBLE_DEVICES")})
    step, start, best = 0, time.time(), float("inf")
    try:
        for epoch in range(t["epochs"]):
            sampler.set_epoch(epoch)
            model.train()
            for batch_index, batch in enumerate(loader):
                batch = [v.cuda(local, non_blocking=True) for v in batch]
                factor = min(1.0, (step + 1) / t["warmup_steps"])
                if step >= t["warmup_steps"]:
                    progress = (step - t["warmup_steps"]) / max(1, total_steps - t["warmup_steps"])
                    factor = t["min_lr_factor"] + (1 - t["min_lr_factor"]) * (1 + math.cos(math.pi * progress)) * .5
                for group in optimizer.param_groups:
                    group["lr"] = group["base_lr"] * factor
                optimizer.zero_grad(set_to_none=True)
                with torch.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                    logits, xy, theta = model(*batch[:8])
                output = wayformer_loss(epoch, step, batch[8], logits.float(), xy.float(), theta.float(), batch[9],
                                         use_gmm_loss=True, loss_config=config["loss"])
                loss, cls, reg = output[:3]
                if not torch.isfinite(loss):
                    raise FloatingPointError(f"Nonfinite loss at step {step} on rank {rank}")
                loss.backward()
                norm = torch.nn.utils.clip_grad_norm_(model.parameters(), t["max_grad_norm"], error_if_nonfinite=True)
                optimizer.step()
                step += 1
                if step <= 5 or step % t["log_every_steps"] == 0:
                    stats = torch.stack([loss.detach(), cls.detach(), reg.detach(), norm.detach()]).double()
                    dist.all_reduce(stats);stats /= world
                    record({"stage": "train", "epoch": epoch, "step": step, "batch_in_epoch": batch_index + 1,
                            "loss": stats[0].item(), "classification": stats[1].item(), "regression": stats[2].item(),
                            "grad_norm": stats[3].item(), "backbone_lr": optimizer.param_groups[0]["lr"],
                            "elapsed_s": time.time() - start, "samples_per_s": step * world * t["batch_per_gpu"] / (time.time() - start),
                            "peak_gpu_memory_gb": torch.cuda.max_memory_allocated(local) / 1e9})
                    if rank == 0:
                        writer.add_scalar("train/loss", stats[0].item(), step)
                        save_json(run / "status.json", {"status": "RUNNING", "stage": "training", "epoch": epoch,
                                  "step": step, "steps_per_epoch": len(loader), "train_samples": len(dataset),
                                  "global_batch": world * t["batch_per_gpu"], "world_size": world, "elapsed_s": time.time() - start})
                if args.preflight_steps and step >= args.preflight_steps:
                    dist.barrier()
                    if rank == 0:
                        save_json(run / "status.json", {"status": "COMPLETE", "stage": "distributed_preflight",
                                  "steps": step, "world_size": world, "warm_start": warm_start,
                                  "elapsed_s": time.time() - start, "peak_gpu_memory_gb": torch.cuda.max_memory_allocated(local) / 1e9})
                    return
                if rank == 0 and step % t["save_every_steps"] == 0:
                    checkpoint(run / "weights" / f"step_{step:09d}.pt", model.module, optimizer, epoch, step, config, warm_start)
            metrics = {}
            model.module.eval()
            with torch.inference_mode():
                for horizon in config["evaluation_horizons_s"]:
                    key = f"eval_{horizon}s_val"
                    validation = PedestrianDataset(config["data_root"], config["indexes"][key])
                    val_loader = DataLoader(validation, batch_size=t["batch_per_gpu"], sampler=ExactEvalSampler(validation, rank, world),
                                            num_workers=t["workers_per_gpu"], pin_memory=True)
                    sums = torch.zeros(10, dtype=torch.float64, device=local)
                    for batch in val_loader:
                        batch = [v.cuda(local, non_blocking=True) for v in batch]
                        with torch.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                            logits, xy, _ = model.module(*batch[:8])
                        n = round(horizon / config["dt_s"])
                        sums[:5] += metric_sums(logits.float(), xy.float(), batch[8], batch[9], n)
                        velocity = batch[0][:, -1, 0, 4:6]
                        times = torch.arange(1, xy.shape[2] + 1, device=local) * config["dt_s"]
                        cv = velocity[:, None, None, :] * times[None, None, :, None]
                        sums[5:] += metric_sums(torch.zeros((len(cv), 1), device=local), cv, batch[8], batch[9], n)
                    dist.all_reduce(sums)
                    if int(sums[4]) != len(validation):
                        raise ValueError("Distributed evaluation sample accounting differs from its manifest")
                    names = ["top1_ade", "top1_fde", "min6_ade", "min6_fde"]
                    metrics[str(horizon)] = {name: sums[i].item() / sums[4].item() for i, name in enumerate(names)}
                    metrics[str(horizon)].update(samples=int(sums[4]), cv_ade=sums[5].item() / sums[9].item(), cv_fde=sums[6].item() / sums[9].item())
                    record({"stage": "evaluation", "epoch": epoch, "step": step, "horizon_s": horizon, **metrics[str(horizon)]})
            dist.barrier()
            if rank == 0:
                path = run / "weights" / f"epoch_{epoch:03d}_step_{step:09d}.pt"
                checkpoint(path, model.module, optimizer, epoch, step, config, warm_start, metrics)
                if metrics["3"]["top1_ade"] < best:
                    best = metrics["3"]["top1_ade"]
                    save_json(run / "best_checkpoint.json", {"path": str(path), "epoch": epoch, "step": step, "metrics": metrics})
                save_json(run / f"evaluation_epoch_{epoch:03d}.json", metrics)
            dist.barrier()
        if rank == 0:
            save_json(run / "status.json", {"status": "COMPLETE", "stage": "training", "steps": step,
                      "epochs": t["epochs"], "elapsed_s": time.time() - start})
    except Exception as error:
        save_json(run / f"rank_{rank}_failure.json", {"step": step, "type": type(error).__name__, "message": str(error)})
        raise
    finally:
        if writer:
            writer.close()
            logs.close()
        dist.destroy_process_group()


if __name__ == "__main__":
    main()
