"""Memory-mapped manifests and count-aware pedestrian trajectory metrics."""
from array import array
import hashlib
import json
import mmap
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import Dataset, Sampler


def save_json(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    temporary.replace(path)


def index_manifest(manifest, destination, expected):
    manifest, destination = Path(manifest), Path(destination)
    destination.mkdir(parents=True, exist_ok=False)
    digest = hashlib.sha256()
    offsets = array("Q", [0])
    before = manifest.stat()
    with manifest.open("rb") as f:
        for row in f:
            if not row.startswith(b"raw/") or not row.endswith(b"\n") or b"/../" in row:
                raise ValueError("Unexpected manifest path encoding")
            digest.update(row)
            offsets.append(offsets[-1] + len(row))
    after = manifest.stat()
    count = len(offsets) - 1
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise ValueError("Manifest changed during indexing")
    if count != expected["samples"] or digest.hexdigest() != expected["sha256"] or not expected["released"]:
        raise ValueError("Manifest differs from the released quality receipt")
    np.save(destination / "offsets.npy", np.frombuffer(offsets, dtype=np.uint64))
    metadata = {"manifest": str(manifest), "offsets": str(destination / "offsets.npy"),
                "samples": count, "sha256": digest.hexdigest(), "bytes": after.st_size}
    save_json(destination / "index.json", metadata)
    return metadata


class PedestrianDataset(Dataset):
    fields = ["agent_history", "agent_history_mask", "agent_interactions", "agent_interactions_mask",
              "road_graph", "road_graph_mask", "traffic_light", "traffic_light_mask", "agent_future", "agent_future_mask"]

    def __init__(self, data_root, index):
        self.root = Path(data_root)
        self.metadata = index
        self._file = self._mapping = self._offsets = None

    def __len__(self):
        return self.metadata["samples"]

    def _open(self):
        if self._mapping is None:
            self._file = open(self.metadata["manifest"], "rb")
            self._mapping = mmap.mmap(self._file.fileno(), 0, access=mmap.ACCESS_READ)
            self._offsets = np.load(self.metadata["offsets"], mmap_mode="r", allow_pickle=False)
            if self._offsets[-1] != self.metadata["bytes"] or len(self._offsets) != len(self) + 1:
                raise ValueError("Invalid manifest index")

    def path_at(self, index):
        self._open()
        start, end = int(self._offsets[index]), int(self._offsets[index + 1])
        return self.root / self._mapping[start:end].decode("utf-8").rstrip("\n")

    def __getitem__(self, index):
        with np.load(self.path_at(index), allow_pickle=False) as z:
            values = [np.array(z[key], dtype=np.float32, copy=True) for key in self.fields]
        if not all(np.isfinite(v).all() for v in values):
            raise ValueError("Nonfinite input: " + str(self.path_at(index)))
        if values[-1].sum() <= 0:
            raise ValueError("Training target has no observed future")
        return tuple(torch.from_numpy(v) for v in values)

    def __getstate__(self):
        state = dict(self.__dict__)
        state.update(_file=None, _mapping=None, _offsets=None)
        return state


class ExactEvalSampler(Sampler):
    def __init__(self, dataset, rank, world_size):
        self.length, self.rank, self.world = len(dataset), rank, world_size

    def __iter__(self):
        return iter(range(self.rank, self.length, self.world))

    def __len__(self):
        return len(range(self.rank, self.length, self.world))


def metric_sums(logits, trajectories, gt, avails, steps):
    """Return additive top1/min6 ADE/FDE sums on complete observed horizons."""
    eligible = avails[:, :steps].bool().all(dim=1)
    if not eligible.all():
        raise ValueError("An evaluation manifest contains incomplete target coverage")
    errors = torch.linalg.vector_norm(trajectories[:, :, :steps] - gt[:, None, :steps], dim=-1)
    ade, fde = errors.mean(dim=-1), errors[:, :, -1]
    top = logits.argmax(dim=-1)
    rows = torch.arange(len(top), device=gt.device)
    return torch.stack([ade[rows, top].double().sum(), fde[rows, top].double().sum(),
                        ade.min(dim=1).values.double().sum(), fde.min(dim=1).values.double().sum(),
                        torch.tensor(len(top), dtype=torch.float64, device=gt.device)])


def initialize_from_checkpoint(model, checkpoint):
    state = {key.removeprefix("module."): value for key, value in checkpoint["state_dict"].items()}
    target = model.state_dict()
    allowed = {"trajectory_decoder.regression_layer.weight", "trajectory_decoder.regression_layer.bias"}
    compatible, skipped = {}, {}
    for key, value in target.items():
        if key not in state or state[key].shape != value.shape:
            if key not in allowed:
                raise ValueError("Unexpected warm-start incompatibility: " + key)
            skipped[key] = {"source": list(state[key].shape) if key in state else None, "target": list(value.shape)}
        else:
            compatible[key] = state[key]
    unexpected = sorted(set(state) - set(target))
    if unexpected:
        raise ValueError("Unexpected checkpoint keys: " + repr(unexpected))
    result = model.load_state_dict(compatible, strict=False)
    if set(result.missing_keys) != set(skipped) or result.unexpected_keys:
        raise ValueError("Warm-start load report differs from the audited key set")
    return {"loaded_tensors": len(compatible), "target_tensors": len(target), "reinitialized": skipped,
            "source_epoch": checkpoint.get("epoch"), "optimizer_reset": True, "start_epoch": 0}
