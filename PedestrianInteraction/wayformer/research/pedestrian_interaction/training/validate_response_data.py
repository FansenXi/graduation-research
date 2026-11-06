"""Exercise normal native loading and causal response loading on the frozen development product."""
import argparse
from collections import Counter
import copy
import importlib.util
import json
from pathlib import Path
import sys

import numpy as np

from response_sidecar import (ResponseTransitionDataset, build_episode, digest, observed_context,
                              read_json, sequence_arrays, transition_steps)


def same_context(left, right):
    return set(left) == set(right) and all(np.array_equal(left[key], right[key]) for key in left)


def validate(product_root, research_root, data_root, handoff_path, output):
    import torch
    from torch.utils.data import DataLoader
    torch.set_num_threads(1)
    dataset = ResponseTransitionDataset(product_root)
    original = {row["id"]: row for row in read_json(handoff_path)["forecasts"]}
    # Reuse the benchmark coordinate adapter instead of implementing its transform again.
    benchmark = research_root / "benchmark"
    sys.path.insert(0, str(benchmark))
    from pedestrian_forecast import TargetFrame
    anchors = dataset.native_anchors(data_root, research_root)
    checks = Counter()
    maximum_history_error = maximum_future_error = 0.
    per_episode = []
    for index, metadata in enumerate(dataset.episodes):
        episode = dataset.episode_at(index)
        source = metadata["source"]
        if digest(anchors.path_at(index)) != metadata["native_sha256"]:
            raise AssertionError("Native input checksum differs")
        native = anchors[index]
        assert len(native) == 10
        checks["native_anchor_load"] += 1
        heading = float(episode["frame_target_world_yaw_rad"] - episode["frame_ego_yaw_world_rad"])
        frame = TargetFrame(episode["history_target_xy_m"][-1], heading)
        expected_history = np.concatenate((native[0][:1, 0, :2].numpy(), native[0][:, 0, 2:4].numpy()))
        actual_history = frame.to_local(episode["history_target_xy_m"])
        history_error = float(np.max(np.abs(expected_history - actual_history)))
        if history_error > 1e-5:
            raise AssertionError(f"History coordinate mismatch: {metadata['case_id']} {history_error}")
        future = frame.to_local(episode["future_target_xy_m"][1:])
        valid = episode["future_target_mask"][1:]
        native_future = native[8].numpy().reshape(-1, 2)[:len(valid)]
        native_mask = native[9].numpy().reshape(-1)[:len(valid)].astype(bool)
        assert np.all(native_mask[valid])
        future_error = float(np.max(np.abs(native_future[valid] - future[valid])))
        if future_error > 1e-5:
            raise AssertionError(f"Future coordinate mismatch: {metadata['case_id']} {future_error}")
        maximum_history_error = max(maximum_history_error, history_error)
        maximum_future_error = max(maximum_future_error, future_error)
        checks["native_coordinate_and_valid_future"] += 1
        steps = transition_steps(episode)
        sequence = sequence_arrays(episode)
        for step in steps:
            observation = observed_context(episode, step)
            cutoff = observation["actual_cutoff_us"]
            for actor in ("target", "ego"):
                mask = observation[f"{actor}_history_mask"]
                assert np.all(observation[f"{actor}_timestamp_us"][mask] <= cutoff)
            checks["actual_clock_cutoff"] += 1
            mutated = {key: value.copy() for key, value in episode.items()}
            future_indices = np.arange(len(episode["future_target_mask"])) > step
            for actor in ("target", "ego"):
                mutated[f"future_{actor}_xy_m"][future_indices] += np.array([1000., -700.])
                mutated[f"future_{actor}_timestamp_us"][future_indices] += 731000
                mutated[f"future_{actor}_mask"][future_indices] = False
            mutated["future_ego_yaw_rad"][future_indices] += 2.
            assert same_context(observation, observed_context(mutated, step))
            checks["future_suffix_input_invariance"] += 1
            if step + 1 in steps:
                following = observed_context(episode, step + 1)
                for actor in ("target", "ego"):
                    for field in ("timestamp_us", "history_xy_m", "history_mask"):
                        assert np.array_equal(observation[f"{actor}_{field}"][1:], following[f"{actor}_{field}"][:-1])
                    for field in ("velocity", "acceleration"):
                        overlap = observation[f"{actor}_{field}_mask"][1:] & following[f"{actor}_{field}_mask"][:-1]
                        quantity = "xy_mps" if field == "velocity" else "xy_mps2"
                        assert np.array_equal(observation[f"{actor}_{field}_{quantity}"][1:][overlap],
                                              following[f"{actor}_{field}_{quantity}"][:-1][overlap])
                assert np.array_equal(observation["ego_history_yaw_rad"][1:], following["ego_history_yaw_rad"][:-1])
                checks["adjacent_step_shared_prefix"] += 1
        # Also mutate the upstream route reference after the actual anchor time.
        upstream = copy.deepcopy(original[metadata["case_id"]])
        route = upstream["reference"]["route_reference"]
        for point, timestamp in enumerate(route["timestamp_us"]):
            if timestamp > source["t0_us"]:
                route["xy_m"][point] = [10000., -8000.]
                route["yaw_rad"][point] = 2.
        assert same_context(observed_context(episode, 0), observed_context(build_episode(upstream), 0))
        checks["upstream_route_future_invariance"] += 1
        per_episode.append(dict(case_id=metadata["case_id"], valid_transitions=len(steps),
                                valid_future_points=int(episode["future_target_mask"].sum()),
                                history_coordinate_error_m=history_error, future_coordinate_error_m=future_error))
    native_batches = list(DataLoader(anchors, batch_size=4, num_workers=0))
    assert sum(len(batch[0]) for batch in native_batches) == 23
    checks["native_torch_dataloader_batches"] = len(native_batches)
    response_count = 0
    for batch in DataLoader(dataset, batch_size=32, num_workers=0, shuffle=False):
        assert batch["observation"]["target_history_xy_m"].shape[1:] == (21, 2)
        assert batch["observation"]["ego_history_xy_m"].shape[1:] == (21, 2)
        assert torch.all(batch["labels"]["target_next_timestamp_us"] > batch["observation"]["actual_cutoff_us"])
        assert torch.all((batch["labels"]["actual_dt_s"] > 0) & (batch["labels"]["actual_dt_s"] <= .11))
        response_count += len(batch["labels"]["target_next_mask"])
        checks["response_torch_dataloader_batches"] += 1
    assert response_count == 1139 == len(dataset)
    assert len(dataset.episodes) == 23
    assert next(row for row in per_episode if row["case_id"] == "CP08")["valid_transitions"] == 39
    for role in ("response_fit", "training", "confirmation"):
        try:
            ResponseTransitionDataset(product_root, usage_role=role)
        except ValueError:
            checks["wrong_role_refused"] += 1
        else:
            raise AssertionError("Development product accepted a forbidden role")
    report = dict(status="PASS", product_release_sha256=digest(product_root / "release.json"),
                  checks=dict(checks), episodes=23, transitions=response_count,
                  history_coordinate_max_abs_m=maximum_history_error,
                  future_coordinate_max_abs_m=maximum_future_error, per_episode=per_episode,
                  resources=dict(device="cpu", torch_threads=torch.get_num_threads(), optimizer_steps=0),
                  validation_code_sha256=digest(__file__))
    output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "per_episode"}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for argument in ("product-root", "research-root", "data-root", "handoff-path", "output"):
        parser.add_argument("--" + argument, type=Path, required=True)
    validate(**vars(parser.parse_args()))
