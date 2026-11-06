"""Inspect existing Wayformer checkpoint compatibility on CPU, without training."""
import argparse
import hashlib
import json
import math
from pathlib import Path

import torch
from torch._subclasses.fake_tensor import FakeTensorMode


def load_metadata(path):
    before = path.stat()
    with FakeTensorMode():
        checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    state = checkpoint.get("state_dict", checkpoint)
    shapes = {}
    for key, value in state.items():
        if not torch.is_tensor(value):
            raise ValueError("Non-tensor state entry: " + key)
        key = key.removeprefix("module.")
        if key in shapes:
            raise ValueError("Duplicate normalized state key: " + key)
        shapes[key] = list(value.shape)
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    after = path.stat()
    if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
        raise RuntimeError("Checkpoint changed during inspection: " + str(path))
    digest = hasher.hexdigest()
    return {
        "path": str(path), "resolved_path": str(path.resolve()),
        "sha256": digest, "epoch": checkpoint.get("epoch"),
        "shapes": shapes,
    }


def target_shapes(reference, profile):
    # The proposed model retains this reference architecture. Substitute only
    # the planned history length and final prediction dimensions.
    shapes = dict(reference)
    h, d = profile["history_steps"], profile["embedding_width"]
    changes = {
        "position_embedding.agent_history_pos_embedding": [h, 1, d],
        "position_embedding.agent_interactions_pos_embedding": [h, profile["context_agents"], d],
        "position_embedding.roadgraph_pos_embedding": [1, profile["roadgraph_tokens"], d],
        "position_embedding.traffic_light_state_pos_embedding": [h, profile["traffic_lights"], d],
        "trajectory_decoder.learned_queries": [profile["modes"], d],
        "trajectory_decoder.regression_layer.weight": [profile["future_steps"] * profile["gmm_parameters_per_step"], d],
        "trajectory_decoder.regression_layer.bias": [profile["future_steps"] * profile["gmm_parameters_per_step"]],
    }
    for key, shape in changes.items():
        if key not in shapes:
            raise ValueError("Reference architecture is missing " + key)
        shapes[key] = shape
    return shapes


def compare(source, expected):
    matched, mismatched = [], []
    for key in sorted(expected):
        if key in source and source[key] == expected[key]:
            matched.append(key)
        else:
            mismatched.append({"key": key, "source": source.get(key), "target": expected[key]})
    return {
        "matching_tensors": len(matched), "target_tensors": len(expected),
        "matching_numel": sum(math.prod(expected[k]) for k in matched),
        "target_numel": sum(math.prod(s) for s in expected.values()),
        "adaptations": mismatched,
        "unexpected_keys": sorted(set(source) - set(expected)),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    torch.set_num_threads(1)
    plan = json.loads(args.plan.read_text())
    candidates = [dict(name=row["name"], **load_metadata(Path(row["path"]))) for row in plan["checkpoints"]]
    expected = target_shapes(candidates[0]["shapes"], plan["target_profile"])
    for row in candidates:
        row["comparison"] = compare(row["shapes"], expected)
    result = {
        "mode": "cpu_checkpoint_metadata_only", "training_started": False,
        "target_definition": "Reference checkpoint architecture with explicit history and prediction shape substitutions; shape compatibility is a preflight check.",
        "target_profile": plan["target_profile"], "candidates": candidates,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({r["name"]: r["comparison"] for r in candidates}))


if __name__ == "__main__":
    main()
