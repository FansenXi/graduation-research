"""Serial development-branch runner derived from the completed 2026-10-10 pilot.

Each invocation reruns G0 for its own seed and retains all checkpoints.
This runner does not implement probes, candidate acceptance, or batch scheduling.

Requires the independently produced parent-history receipt and full export. Uses
existing pilot CLIs unchanged. No downloads, package installation, deletion,
reserved-confirmation evaluation, release decision, or shutdown is implemented.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import fcntl
import faulthandler
import hashlib
import json
import math
import os
import resource
from pathlib import Path
import runpy
import shutil
import signal
import subprocess
import sys
import time
import traceback
import uuid

DEFAULT_ROOT = "/root/autodl-tmp/graduation-research"
GIB = 1024 ** 3
REPEAT_STOP = 1e-4
ATOL_FLOOR = 1e-6
ATOL_MULTIPLIER = 10


def now():
    return datetime.now(timezone.utc).isoformat()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def sha(path):
    result = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def atomic_json(path, data):
    path = Path(path)
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    with temporary.open("x", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def rows(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]


def worker_entry():
    """Compatibility launcher only; preserves the target script and its flags."""
    faulthandler.enable(all_threads=True)
    faulthandler.register(signal.SIGUSR1, all_threads=True, chain=False)
    entry = Path(sys.argv[2]).resolve()
    if not entry.is_file():
        raise FileNotFoundError(entry)
    import numpy as np
    import torch
    # Match the already-reviewed parent launcher for PyTorch 2.8 legacy NumPy data.
    torch.serialization.add_safe_globals([
        np.core.multiarray._reconstruct, np.ndarray, np.dtype,
        np.dtypes.Float64DType, np.dtypes.Float32DType,
    ])
    sys.path.insert(0, str(entry.parent))
    sys.argv = [str(entry), *sys.argv[3:]]
    runpy.run_path(str(entry), run_name="__main__")


class Experiment:
    def __init__(self, args):
        self.args = args
        self.root = Path(args.root).resolve()
        self.pilot = self.root / "src/实验验证/vla_update_pilot"
        self.repo = self.root / "openvla-oft"
        self.python = Path(args.python).resolve() if args.python else self.root / "venv/bin/python"
        self.parent = self.root / "models/parent-runtime"
        self.history = self.root / "runs/parent-history"
        self.manifest = self.root / "data/export-full/manifest.json"
        self.output = Path(args.output).resolve() if args.output else self.root / "runs" / args.branch_id
        self.checkpoints = self.output / "checkpoints"
        self.logs = self.output / "logs"
        self.predictions = self.output / "predictions"
        self.analysis = self.output / "analysis"
        self.evaluations = self.output / "evaluations"
        self.receipts = self.output / "receipts"
        self.script = Path(__file__).resolve()
        self.progress = self.output / "progress.json"
        self.active = None
        self.lock = None
        self.fixed_sources = {}
        self.parent_identity = None
        self.expected_tasks = None
        self.validated_checkpoints = {}
        self.save_bytes = None
        self.state = {
            "schema_version": 1, "started_at_utc": now(), "completed": False,
            "stage": "initializing", "root": str(self.root), "output": str(self.output),
            "runner_sha256": sha(self.script), "stages": [],
            "branch_id": args.branch_id, "split": "development",
            "manifest": str(self.manifest), "history": str(self.history),
            "reserved_confirmation_accessed": False, "shutdown_performed": False,
            "scientific_scope": "One real parent update branch; exploratory fixed-pool measurements, no release acceptance",
            "pre_registered_noise_rule": {
                "repeat_stop_if_max_abs_gt": REPEAT_STOP,
                "atol_rule": "max(1e-6, 10 * max(raw_action_repeat, control_command_repeat))",
                "max_per_trace": args.max_per_trace,
                "chosen_before_zero_prediction": True,
            },
            "training": {"optimizer_updates": 500, "save_steps": [1, 100, 500],
                         "batch_size": 1, "gradient_accumulation": 8,
                         "learning_rate": args.learning_rate, "replay_fraction": args.replay_fraction, "seed": args.seed},
        }

    def publish(self):
        self.state["updated_at_utc"] = now()
        atomic_json(self.progress, self.state)

    def stage(self, name, action):
        self.state["stage"] = name
        record = {"name": name, "started_at_utc": now(), "status": "running"}
        self.state["stages"].append(record)
        target = self.receipts / (f"{len(self.state['stages']):02d}-{name}.json")
        self.publish()
        atomic_json(target, record)
        print("STAGE", name, flush=True)
        started = time.monotonic()
        try:
            result = action()
            record.update(status="passed", result=result, finished_at_utc=now(),
                          wall_seconds=time.monotonic() - started)
            atomic_json(target, record)
            self.publish()
            return result
        except BaseException as exc:
            record.update(status="failed", error=f"{type(exc).__name__}: {exc}",
                          finished_at_utc=now(), wall_seconds=time.monotonic() - started)
            atomic_json(target, record)
            self.publish()
            raise

    def stop_child(self):
        if self.active is not None and self.active.poll() is None:
            os.killpg(self.active.pid, signal.SIGTERM)
            try:
                self.active.wait(timeout=20)
            except subprocess.TimeoutExpired:
                os.killpg(self.active.pid, signal.SIGKILL)
                self.active.wait()

    def assert_sources_unchanged(self):
        for path, expected in self.fixed_sources.items():
            if sha(path) != expected:
                raise RuntimeError(f"Pilot source changed during experiment: {path}")

    def disk_check(self, remaining_saves, label):
        usage = shutil.disk_usage(self.root)
        required = int((self.save_bytes or 0) * remaining_saves + self.args.reserve_gib * GIB)
        report = {"label": label, "total_bytes": usage.total, "used_bytes": usage.used,
                  "free_bytes": usage.free, "remaining_full_saves": remaining_saves,
                  "estimated_bytes_per_full_save": self.save_bytes,
                  "required_bytes": required, "reserve_bytes": int(self.args.reserve_gib * GIB)}
        atomic_json(self.receipts / "disk-current.json", report)
        if usage.free < required:
            raise RuntimeError(f"Insufficient actual disk space: {usage.free} free < {required} required; artifacts preserved")
        return report

    def env(self):
        environment = os.environ.copy()
        environment.update(USE_TF="0", USE_TORCH="1", WANDB_MODE="disabled",
                           MUJOCO_GL="egl", CUDA_VISIBLE_DEVICES="0",
                           LIBERO_CONFIG_PATH=str(self.root / "cache/libero_config"),
                           TOKENIZERS_PARALLELISM="false", OMP_NUM_THREADS="4")
        environment["PYTHONPATH"] = os.pathsep.join([
            str(self.pilot), str(self.repo), environment.get("PYTHONPATH", "")])
        return environment

    def command(self, name, command, checkpoint_watch=None):
        self.assert_sources_unchanged()
        logfile = self.logs / (name + ".log")
        command_receipt = {"command": command, "cwd": str(self.repo), "log": str(logfile),
                           "started_at_utc": now(), "runner_sha256": self.state["runner_sha256"]}
        receipt_path = self.receipts / (name + "-command.json")
        atomic_json(receipt_path, command_receipt)
        started = time.monotonic()
        try:
            with logfile.open("x", encoding="utf-8") as stream:
                self.active = subprocess.Popen(command, cwd=self.repo, env=self.env(),
                                               stdout=stream, stderr=subprocess.STDOUT,
                                               start_new_session=True)
                command_receipt["pid"] = self.active.pid
                atomic_json(receipt_path, command_receipt)
                while self.active.poll() is None:
                    time.sleep(self.args.poll_seconds)
                    self.assert_sources_unchanged()
                    if checkpoint_watch:
                        for step, directory in checkpoint_watch.items():
                            if step in self.validated_checkpoints:
                                continue
                            path = directory / "pilot_receipt.json"
                            if not path.exists():
                                continue
                            try:
                                read_json(path)
                            except json.JSONDecodeError:
                                continue  # Existing writer creates this receipt after all checkpoint saves.
                            self.validated_checkpoints[step] = self.inspect_checkpoint(directory, step)
                            atomic_json(self.receipts / f"checkpoint-{step}-validation.json", self.validated_checkpoints[step])
                            self.publish()
                    self.disk_check(0, name)
                returncode = self.active.returncode
            command_receipt.update(returncode=returncode, finished_at_utc=now(),
                                   wall_seconds=time.monotonic() - started)
            atomic_json(receipt_path, command_receipt)
            self.active = None
            if returncode != 0:
                raise RuntimeError(f"{name} exited {returncode}; see {logfile}")
            self.assert_sources_unchanged()
            return command_receipt
        except BaseException as exc:
            self.stop_child()
            command_receipt.update(error=f"{type(exc).__name__}: {exc}",
                                   returncode=self.active.returncode if self.active else None,
                                   finished_at_utc=now(), wall_seconds=time.monotonic() - started)
            atomic_json(receipt_path, command_receipt)
            self.active = None
            raise

    def entry_command(self, filename, flags):
        return [str(self.python), str(self.script), "--worker-entry", str(self.pilot / filename), *flags]

    def prediction(self, name, checkpoint, expert=False):
        target = self.predictions / (name + ".npz")
        flags = ["--repo", str(self.repo), "--checkpoint", str(checkpoint),
                 "--manifest" if expert else "--bank", str(self.manifest if expert else self.history / "bank.json"),
                 "--max-per-trace", str(self.args.max_per_trace), "--output", str(target)]
        self.command(name, self.entry_command("predict_bank.py", flags))
        from compare_predictions import load
        data, meta = load(target)
        if set(data["tasks"].tolist()) != self.expected_tasks:
            raise RuntimeError(f"Fixed input task coverage mismatch: {name}")
        counts = Counter(data["tasks"].tolist())
        if min(counts.values()) < 2:
            raise RuntimeError(f"Fewer than two fixed inputs for a task: {name}")
        if expert and (meta["input_kind"] != "expert_validation" or len(data["expert"]) != len(data["ids"])):
            raise RuntimeError("Expert validation labels missing or misaligned")
        return {"path": str(target), "sha256": sha(target), "sidecar_sha256": sha(target.with_suffix('.json')),
                "input_counts": dict(counts), "metadata": meta}

    def compare(self, name, parent, child, extra=None):
        target = self.analysis / (name + ".json")
        flags = ["--parent", str(parent), "--child", str(child), "--output", str(target), *(extra or [])]
        self.command(name, self.entry_command("compare_predictions.py", flags))
        return read_json(target)

    def training_command(self, run_id, prepare_only, gate=None):
        flags = [
            "--vla_path", str(self.parent), "--dataset_name", "libero_goal_no_noops",
            "--pilot_manifest", str(self.manifest), "--run_root_dir", str(self.checkpoints),
            "--run_id_override", run_id, "--pilot_prepare_only", str(prepare_only),
            "--pilot_component_step", "50000", "--pilot_seed", str(self.args.seed),
            "--use_l1_regression", "True", "--use_diffusion", "False", "--use_film", "False",
            "--num_images_in_input", "2", "--use_proprio", "True", "--use_lora", "True",
            "--lora_rank", "32", "--lora_dropout", "0", "--image_aug", "False", "--use_val_set", "False",
            "--batch_size", "1", "--grad_accumulation_steps", "8", "--learning_rate", str(self.args.learning_rate),
            "--max_steps", "500", "--pilot_save_steps", "1,100,500", "--pilot_replay_fraction", str(self.args.replay_fraction),
            "--save_latest_checkpoint_only", "False", "--merge_lora_during_training", "True",
        ]
        if gate is not None:
            flags += ["--pilot_gate_report", str(gate)]
        return [str(self.python), "-m", "torch.distributed.run", "--standalone", "--nnodes", "1",
                "--nproc-per-node", "1", str(self.script), "--worker-entry",
                str(self.pilot / "finetune_pilot.py"), *flags]

    def wait_inputs(self):
        deadline = time.monotonic() + self.args.wait_timeout_seconds
        paths = {"environment": self.root / "results/environment-smoke.json",
                 "data": self.root / "results/data-bootstrap.json",
                 "parent": self.root / "results/parent-readiness.json"}
        while True:
            documents = {}
            for name, path in paths.items():
                try:
                    documents[name] = read_json(path)
                except (FileNotFoundError, json.JSONDecodeError):
                    pass
            if documents.get("environment", {}).get("passed") is False:
                raise RuntimeError("Environment smoke failed")
            if documents.get("data", {}).get("status") == "ERROR":
                raise RuntimeError("Data bootstrap failed: " + str(documents['data'].get('error')))
            parent = documents.get("parent", {})
            if parent.get("stage") == "failed":
                raise RuntimeError("Independent parent runner failed: " + str(parent.get('error')))
            ready = (documents.get("environment", {}).get("passed") is True
                     and documents.get("data", {}).get("status") == "READY"
                     and parent.get("completed") is True and parent.get("stage") == "history_complete")
            if ready:
                self.prerequisites = documents
                result = {name: {"path": str(path), "sha256": sha(path)} for name, path in paths.items()}
                if (self.root / "plan.json").exists():
                    result["plan"] = {"path": str(self.root / "plan.json"), "sha256": sha(self.root / "plan.json")}
                return result
            if parent.get("completed") is True and parent.get("stage") != "history_complete":
                raise RuntimeError("Parent runner finished without the required history bank")
            if time.monotonic() > deadline:
                raise TimeoutError("Waiting for environment/data/independent parent history timed out")
            self.state["waiting_prerequisites"] = {name: value.get('status', value.get('stage', value.get('passed')))
                                                   for name, value in documents.items()}
            self.publish()
            time.sleep(self.args.poll_seconds)

    def acquire_gpu(self):
        self.lock = (self.root / "cache/parent-gpu.lock").open("a+")
        deadline = time.monotonic() + self.args.wait_timeout_seconds
        while True:
            try:
                fcntl.flock(self.lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() > deadline:
                    raise TimeoutError("Waiting for shared parent GPU lock timed out")
                time.sleep(self.args.poll_seconds)
        while True:
            query = subprocess.run(["nvidia-smi", "--query-compute-apps=pid", "--format=csv,noheader,nounits"],
                                   text=True, capture_output=True, check=True)
            busy = [line.strip() for line in query.stdout.splitlines() if line.strip().isdigit()]
            if not busy:
                return {"lock": str(self.root / "cache/parent-gpu.lock"), "cuda_visible_devices": "0"}
            if time.monotonic() > deadline:
                raise TimeoutError("GPU still used by processes: " + repr(busy))
            time.sleep(self.args.poll_seconds)

    def validate_inputs(self):
        sys.path.insert(0, str(self.pilot))
        from pilot_core import load_manifest, file_hash
        from runtime import checkpoint_identity
        self.fixed_sources = {path: sha(path) for path in self.pilot.glob("*.py")}
        self.fixed_sources.update({self.pilot / name: sha(self.pilot / name)
                                   for name in ["pilot.json", "source_lock.json"]})
        pilot = read_json(self.pilot / "pilot.json")
        self.expected_tasks = {pilot['target_task'], *pilot['old_tasks']}
        if pilot['initial_state_partition']['history'] != [0, 10] or pilot['initial_state_partition']['exploratory_evaluation'] != [10, 30]:
            raise RuntimeError("Pre-registered initial-state partitions differ")
        data = self.prerequisites['data']
        full = data.get('full_export', {})
        if (Path(full.get('manifest', '')).resolve() != self.manifest
                or full.get('manifest_sha256') != sha(self.manifest)
                or data.get('raw_content_matches_pinned_revision') is not True
                or full.get('all_exported_file_hashes_validated') is not True):
            raise RuntimeError("Full export lacks binding raw/file validation; never substitute the 8-episode subset")
        manifest = load_manifest(self.manifest, verify_files=True)
        if manifest.get('profile') == 'g0-bounded-eight-episodes' or len(manifest['episodes']) <= 8:
            raise RuntimeError("G0 and training require the complete four-task export, not bounded data")
        counts = Counter((entry['task'], entry['split']) for entry in manifest['episodes'])
        if {entry['task'] for entry in manifest['episodes']} != self.expected_tasks:
            raise RuntimeError("Full manifest task set mismatch")
        if any(counts[(task, split)] == 0 for task in self.expected_tasks for split in ('train', 'validation')):
            raise RuntimeError("Missing train/validation task data")
        self.parent_identity = checkpoint_identity(self.parent)
        if self.parent_identity['sha256'] != self.args.expected_parent_sha256:
            raise RuntimeError("Parent identity differs from frozen development design")
        if sha(self.manifest) != self.args.expected_manifest_sha256:
            raise RuntimeError("Manifest differs from frozen development design")
        if Path(self.prerequisites['parent'].get('working_checkpoint', '')).resolve() != self.parent:
            raise RuntimeError("Independent parent runner used a different checkpoint")
        self.validate_rollouts(self.history, 'history', 40)
        bank = read_json(self.history / "bank.json")
        if bank['partition'] != 'history' or bank['policy_sha256'] != self.parent_identity['sha256']:
            raise RuntimeError("History bank is not from this parent")
        for trace in bank['banks']:
            if trace['source_status'] == 'error' or file_hash(self.history / trace['path']) != trace['sha256']:
                raise RuntimeError("Invalid history bank trace")
        actual_parent_bytes = sum(path.stat().st_size for path in self.parent.iterdir() if path.is_file())
        self.save_bytes = actual_parent_bytes + GIB  # Conservative extra allowance for each LoRA adapter/metadata.
        self.state.update(parent_identity=self.parent_identity, manifest_sha256=sha(self.manifest),
                          pilot_sources={str(path): value for path, value in self.fixed_sources.items()},
                          manifest_episode_counts=[{"task": task, "split": split, "episodes": number}
                                                   for (task, split), number in sorted(counts.items())])
        return {"full_manifest_sha256": sha(self.manifest), "episodes": len(manifest['episodes']),
                "parent_identity": self.parent_identity, "disk": self.disk_check(4, "preflight_four_saves")}

    def validate_rollouts(self, directory, partition, expected_count):
        from runtime import checkpoint_identity
        run = read_json(directory / 'run.json')
        data = rows(directory / 'episodes.jsonl')
        lo, hi = read_json(self.pilot / 'pilot.json')['initial_state_partition'][partition]
        expected = {(task, index) for task in self.expected_tasks for index in range(lo, hi)}
        observed = {(row['task'], row['initial_state_id']) for row in data}
        if len(data) != expected_count or len(observed) != len(data) or observed != expected or run.get('completed') is not True:
            raise RuntimeError(f"Incomplete or duplicate {partition} rollout set: {directory}")
        if run['execution']['partition'] != partition or run['execution']['indices'] != list(range(lo, hi)):
            raise RuntimeError("Run receipt partition mismatch")
        if any(row['status'] == 'error' for row in data):
            raise RuntimeError(f"Technical errors in {directory}; preserve and stop, never silently retry")
        for row in data:
            if row['status'] not in ('success', 'failure') or row['success'] is not (row['status'] == 'success'):
                raise RuntimeError("Rollout outcome/status mismatch")
            if row['policy_sha256'] != run['identity']['sha256'] or row['execution_config_sha256'] != run['execution_sha256']:
                raise RuntimeError("Rollout does not match run identity")
        if checkpoint_identity(run['checkpoint'])['sha256'] != run['identity']['sha256']:
            raise RuntimeError("Checkpoint content changed since evaluation")
        return {"episodes": len(data), "technical_errors": 0, "run_receipt_sha256": sha(directory / 'run.json'),
                "episodes_sha256": sha(directory / 'episodes.jsonl'), "wall_seconds": run.get('wall_seconds')}

    def inspect_checkpoint(self, checkpoint, step):
        import torch
        torch.set_num_threads(4)
        from safetensors import safe_open
        from pilot_data import training_helpers_hash
        from runtime import checkpoint_identity
        receipt = read_json(checkpoint / "pilot_receipt.json")
        expected = {"optimizer_updates": step, "parent_sha256": self.parent_identity['sha256'],
                    "manifest_sha256": sha(self.manifest),
                    "training_source_sha256": sha(self.pilot / 'finetune_pilot.py'),
                    "training_helpers_sha256": training_helpers_hash(),
                    "batch_size": 1, "gradient_accumulation": 8, "learning_rate": self.args.learning_rate,
                    "requested_replay_fraction": self.args.replay_fraction}
        if any(receipt.get(key) != value for key, value in expected.items()):
            raise RuntimeError(f"Checkpoint receipt mismatch at step {step}")
        required_init = {"pilot_seed": self.args.seed, "pilot_component_step": 50000, "lora_rank": 32,
                         "lora_dropout": 0.0, "use_l1_regression": True, "use_diffusion": False,
                         "use_film": False, "use_proprio": True, "num_images_in_input": 2}
        if receipt.get('initialization') != required_init:
            raise RuntimeError("Initialization changed since G0")
        if sum(receipt.get('task_sample_counts', {}).values()) != step * 8 or sum(receipt.get('episode_sample_counts', {}).values()) != step * 8:
            raise RuntimeError("Actual sample exposure does not equal optimizer_updates * effective_batch")
        adapter = checkpoint / 'lora_adapter/adapter_model.safetensors'
        if not adapter.is_file():
            raise RuntimeError("Missing LoRA adapter safetensors")
        matrices, nonzero, zero = [], [], []
        with safe_open(str(adapter), framework="pt", device="cpu") as tensors:
            for key in tensors.keys():
                value = tensors.get_tensor(key)
                if not torch.isfinite(value).all().item():
                    raise RuntimeError(f"Nonfinite adapter tensor: {key}")
                if 'lora_B' in key:
                    matrices.append(key)
                    (nonzero if torch.count_nonzero(value).item() else zero).append(key)
        if not matrices or (step == 0 and nonzero) or (step > 0 and not nonzero):
            raise RuntimeError(f"LoRA B update invalid at step {step}")
        component_checks = {}
        for component in ('action_head', 'proprio_projector'):
            component_path = checkpoint / f'{component}--{step}_checkpoint.pt'
            if not component_path.is_file():
                raise RuntimeError(f"Missing {component} at step {step}")
            weights = torch.load(component_path, map_location='cpu', weights_only=True)
            if not isinstance(weights, dict) or not weights:
                raise RuntimeError(f"Invalid component state dict: {component} at step {step}")
            for key, value in weights.items():
                if not isinstance(value, torch.Tensor) or not torch.isfinite(value).all().item():
                    raise RuntimeError(f"Nonfinite or invalid component tensor: {component}.{key} at step {step}")
            component_checks[component] = {
                'sha256': sha(component_path), 'tensor_count': len(weights),
                'all_tensors_finite': True, 'load_mode': 'cpu_weights_only',
            }
            del weights
        index = read_json(checkpoint / 'model.safetensors.index.json')
        if not index.get('weight_map') or any(not (checkpoint / name).is_file() for name in set(index['weight_map'].values())):
            raise RuntimeError("Merged model shards incomplete")
        return {"step": step, "checkpoint": str(checkpoint), "identity": checkpoint_identity(checkpoint),
                "receipt_sha256": sha(checkpoint / 'pilot_receipt.json'), "sample_exposure": step * 8,
                "lora_B_matrices": len(matrices), "nonzero_lora_B": len(nonzero), "zero_lora_B_names": zero,
                "adapter_sha256": sha(adapter), "all_adapter_tensors_finite": True,
                "component_checks": component_checks}

    def evaluate(self, name, checkpoint):
        target = self.evaluations / name
        self.command(name, self.entry_command('evaluate.py', [
            '--repo', str(self.repo), '--checkpoint', str(checkpoint),
            '--partition', 'exploratory_evaluation', '--output', str(target)]))
        return self.validate_rollouts(target, 'exploratory_evaluation', 80)

    def summary(self, step):
        target = self.analysis / f'child{step}-summary.json'
        self.command(f'child{step}-summary', self.entry_command('summarize.py', [
            '--parent', str(self.evaluations / 'parent-explore/episodes.jsonl'),
            '--child', str(self.evaluations / f'child{step}-explore/episodes.jsonl'), '--output', str(target)]))
        result = read_json(target)
        if set(result['tasks']) != self.expected_tasks or any(not group['complete'] for group in result['tasks'].values()):
            raise RuntimeError("Paired summary incomplete")
        return result

    def run(self):
        self.output.mkdir(parents=True, exist_ok=False)
        for directory in (self.checkpoints, self.logs, self.predictions, self.analysis, self.evaluations, self.receipts):
            directory.mkdir()
        self.publish()
        try:
            self.stage('prerequisites', self.wait_inputs)
            self.stage('gpu_lock', self.acquire_gpu)
            self.stage('validate_full_inputs_and_space', self.validate_inputs)
            self.stage('parent_fixed_inputs', lambda: self.prediction('parent-history', self.parent))
            self.stage('parent_repeat', lambda: self.prediction('parent-repeat', self.parent))
            noise = self.stage('parent_noise', lambda: self.compare(
                'parent-noise', self.predictions / 'parent-history.npz', self.predictions / 'parent-repeat.npz'))
            repeat_max = max(noise['raw_action_max_abs'], noise['control_command_max_abs'])
            if not math.isfinite(repeat_max) or repeat_max > REPEAT_STOP:
                raise RuntimeError(f"Parent repeat maximum {repeat_max} exceeds pre-registered {REPEAT_STOP}")
            atol = max(ATOL_FLOOR, ATOL_MULTIPLIER * repeat_max)
            preregistered = {**self.state['pre_registered_noise_rule'], 'repeat_max_abs': repeat_max,
                             'selected_atol': atol, 'selected_at_utc': now(),
                             'noise_sha256': sha(self.analysis / 'parent-noise.json'),
                             'zero_checkpoint_does_not_exist_yet': not (self.checkpoints / 'zero-init--0_chkpt').exists()}
            atomic_json(self.receipts / 'zero-tolerance-preregistration.json', preregistered)
            self.state['zero_tolerance'] = preregistered
            self.publish()
            zero = self.checkpoints / 'zero-init--0_chkpt'
            self.stage('zero_save', lambda: self.command('zero-save', self.training_command('zero-init', True)))
            self.stage('zero_checkpoint_validation', lambda: self.inspect_checkpoint(zero, 0))
            self.stage('zero_reload_fixed_inputs', lambda: self.prediction('zero-history', zero))
            gate = self.stage('zero_gate', lambda: self.compare(
                'zero-gate', self.predictions / 'parent-history.npz', self.predictions / 'zero-history.npz',
                ['--parent-repeat', str(self.predictions / 'parent-repeat.npz'), '--zero-gate', '--atol', repr(atol)]))
            if gate.get('passed') is not True:
                raise RuntimeError('Zero gate did not pass')
            self.stage('space_before_training', lambda: self.disk_check(3, 'three_real_saves'))
            child = {step: self.checkpoints / f'{self.args.branch_id}--{step}_chkpt' for step in (1, 100, 500)}
            self.stage('train_500', lambda: self.command(
                'train-500', self.training_command(self.args.branch_id, False, self.analysis / 'zero-gate.json'), child))
            for step in (1, 100, 500):
                self.stage(f'checkpoint_{step}_final_validation', lambda step=step: self.inspect_checkpoint(child[step], step))
            self.stage('parent_exploratory_80', lambda: self.evaluate('parent-explore', self.parent))
            for step in (100, 500):
                self.stage(f'child{step}_exploratory_80', lambda step=step: self.evaluate(f'child{step}-explore', child[step]))
                self.stage(f'child{step}_paired_summary', lambda step=step: self.summary(step))
                self.stage(f'child{step}_history_predictions', lambda step=step: self.prediction(f'child{step}-history', child[step]))
                self.stage(f'child{step}_history_drift', lambda step=step: self.compare(
                    f'child{step}-history-drift', self.predictions / 'parent-history.npz', self.predictions / f'child{step}-history.npz'))
            self.stage('parent_validation_predictions', lambda: self.prediction('parent-validation', self.parent, expert=True))
            for step in (100, 500):
                self.stage(f'child{step}_validation_predictions', lambda step=step: self.prediction(f'child{step}-validation', child[step], expert=True))
                self.stage(f'child{step}_expert_error_change', lambda step=step: self.compare(
                    f'child{step}-expert-error', self.predictions / 'parent-validation.npz', self.predictions / f'child{step}-validation.npz'))
            self.state.update(completed=True, stage='complete', finished_at_utc=now(),
                              exploratory_rollouts=240, checkpoints=[str(zero), *map(str, child.values())],
                              decision='UNDECIDED', shutdown_performed=False)
            self.publish()
            print('EXPERIMENT_COMPLETE', self.progress, flush=True)
        except BaseException as exc:
            self.stop_child()
            self.state.update(stage='failed', error=f'{type(exc).__name__}: {exc}',
                              traceback=traceback.format_exc(), finished_at_utc=now(), completed=False)
            self.publish()
            raise
        finally:
            if self.lock is not None:
                fcntl.flock(self.lock.fileno(), fcntl.LOCK_UN)
                self.lock.close()


def arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default=DEFAULT_ROOT)
    parser.add_argument('--python', help='Default ROOT/venv/bin/python')
    parser.add_argument('--output', help='New directory, default ROOT/runs/BRANCH_ID; no resume or overwrite')
    parser.add_argument('--poll-seconds', type=float, default=10)
    parser.add_argument('--wait-timeout-seconds', type=float, default=43200)
    parser.add_argument('--reserve-gib', type=float, default=8)
    parser.add_argument('--max-per-trace', type=int, default=2, help='Pre-register same sampling for G0, drift and expert inputs; 0=all')
    parser.add_argument('--print-plan', action='store_true', help='Print the fixed CLI plan only; no file writes, GPU or subprocess execution')
    parser.add_argument('--expected-parent-sha256', required=True)
    parser.add_argument('--expected-manifest-sha256', required=True)
    parser.add_argument('--branch-id', required=True, help='Unique new development branch name')
    parser.add_argument('--seed', type=int, default=1701)
    parser.add_argument('--learning-rate', type=float, default=5e-5)
    parser.add_argument('--replay-fraction', type=float, default=0.25)
    args = parser.parse_args(argv)
    import re
    if any(not re.fullmatch(r'[0-9a-f]{64}', value) for value in (args.expected_parent_sha256, args.expected_manifest_sha256)):
        parser.error('Expected identity hashes must be lowercase SHA256')
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}', args.branch_id):
        parser.error('branch-id must be a simple unique directory name')
    if not 0 <= args.seed < 2**32:
        parser.error('seed must be a uint32 integer')
    if not math.isfinite(args.learning_rate) or args.learning_rate <= 0:
        parser.error('learning-rate must be finite and positive')
    if not math.isfinite(args.replay_fraction) or not 0 <= args.replay_fraction < 1:
        parser.error('replay-fraction must be in [0, 1)')
    if any(not math.isfinite(v) or v <= 0 for v in (args.poll_seconds, args.wait_timeout_seconds, args.reserve_gib)) or args.max_per_trace < 0:
        parser.error('Positive timing/headroom and nonnegative sample count required')
    return args



def configure_nofile():
    before = resource.getrlimit(resource.RLIMIT_NOFILE)
    ceiling = 65535 if before[1] == resource.RLIM_INFINITY else min(65535, before[1])
    resource.setrlimit(resource.RLIMIT_NOFILE, (max(before[0], ceiling), before[1]))
    return {"before": list(before), "after": list(resource.getrlimit(resource.RLIMIT_NOFILE))}

def main():
    args = arguments()
    experiment = Experiment(args)
    if args.print_plan:
        print(json.dumps({'root': str(experiment.root), 'output': str(experiment.output),
                          'full_manifest': str(experiment.manifest), 'history_bank': str(experiment.history / 'bank.json'),
                          'zero_save_command': experiment.training_command('zero-init', True),
                          'training_command': experiment.training_command(args.branch_id, False, experiment.analysis / 'zero-gate.json'),
                          'noise_rule': experiment.state['pre_registered_noise_rule'],
                          'shutdown_performed': False, 'execution_performed': False}, indent=2))
        return
    experiment.state["nofile_limits"] = configure_nofile()
    def interrupted(signum, frame):
        raise InterruptedError(f'Runner received signal {signum}; child group will be stopped and artifacts retained')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    experiment.run()


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[1] == '--worker-entry':
        worker_entry()
    else:
        main()
