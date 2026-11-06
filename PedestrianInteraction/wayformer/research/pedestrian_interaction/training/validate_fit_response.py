"""Independent compact index/hash audit plus real native/response DataLoader checks."""
import argparse
from collections import Counter
import json
import pickle
from pathlib import Path
import resource

import numpy as np

from compact_response import CompactResponseDataset, context_episode, digest, read_json, save_json


def validate(product_root, research_root, data_root, output, exhaustive=False, usage_role="response_fit_candidate"):
    import torch
    from torch.utils.data import DataLoader, Subset
    torch.set_num_threads(1)
    data = CompactResponseDataset(product_root, research_root, data_root, cache_clips=2, usage_role=usage_role)
    checks = Counter()
    counts = Counter()
    clip_numbers = list(range(len(data.clips))) if exhaustive else sorted({0, min(1, len(data.clips) - 1), len(data.clips) - 1})
    assert len(data.clips) >= 2 and len(data) > 0
    behavior = {kind: {field: np.zeros_like(np.asarray(value, dtype=np.int64)) for field, value in fields.items()}
                for kind, fields in data.release["accepted_behavior_counts"].items()}
    for clip_number in clip_numbers:
        row = data.clips[clip_number]
        folder = product_root / row["folder"]
        assert digest(folder / "meta.json") == row["meta_sha256"]
        meta = read_json(folder / "meta.json")
        assert meta["usage_role"] == usage_role
        for name, expected in meta["files"].items():
            assert digest(folder / name) == expected, str(folder / name)
        transitions = np.load(folder / "transitions.npy", mmap_mode="r", allow_pickle=False)
        assert len(transitions) == int(data.offsets[clip_number + 1] - data.offsets[clip_number]) == row["transitions"]
        assert len(np.unique(transitions["current"])) == len(transitions)
        assert np.all(transitions["next"] == transitions["current"] + 1)
        with np.load(folder / "state.npz", allow_pickle=False) as source:
            state = {key: source[key] for key in source.files}
            current, following = transitions["current"], transitions["next"]
            assert np.all(state["track_id"][current] == state["track_id"][following])
            actual_time = state["target_time_us"]
            dt = actual_time[following] - actual_time[current]
            assert np.all((dt > 0) & (dt <= 110000))
            paired = state["ego_index"]
            assert np.all(paired[current] >= 0) and np.all(paired[following] >= 0)
            assert np.all(state["ego_time_us"][paired[current]] <= actual_time[current])
            assert np.all(state["ego_time_us"][paired[following]] <= actual_time[following])
            # Vectorized all-transition history checks, without materializing N x 21 arrays.
            for offset in range(21):
                past = current - offset
                assert np.all(past >= 0) and np.all(state["track_id"][past] == state["track_id"][current])
                assert np.all(paired[past] >= 0)
                assert np.all(state["ego_time_us"][paired[past]] <= actual_time[past])
                assert np.all(np.abs(actual_time[past] - (actual_time[current] - offset * 100000)) <= 5000)
        assert data.locate(int(data.offsets[clip_number])) == (clip_number, 0)
        assert data.locate(int(data.offsets[clip_number + 1]) - 1) == (clip_number, len(transitions) - 1)
        checks["clip_hashes_index_and_all_transition_clock"] += 1
        checks["transition_identity_time_and_history"] += len(transitions)
        counts.update(meta["counts"])
        for kind in behavior:
            for label in behavior[kind]:
                behavior[kind][label] += np.asarray(meta["accepted_behavior_counts"][kind][label])
    if exhaustive:
        assert digest(product_root / "empty_clips.json") == data.release["empty_index_sha256"]
        for empty in read_json(product_root / "empty_clips.json"):
            assert digest(product_root / empty["folder"] / "meta.json") == empty["meta_sha256"]
            counts.update(empty["counts"])
            checks["empty_clip_metadata"] += 1
        assert dict(counts) == data.release["counts"]
        for kind in behavior:
            for label in behavior[kind]:
                assert np.array_equal(behavior[kind][label], data.release["accepted_behavior_counts"][kind][label])
    # Native reads are deliberately few, spread across source clips and global index boundaries.
    selected_clips = sorted({0, 1, len(data.clips) // 2, len(data.clips) - 1})
    selected_rows = []
    native_shapes = []
    coordinate_errors = []
    for clip_number in selected_clips:
        for local in sorted({0, data.clips[clip_number]["transitions"] - 1}):
            global_row = int(data.offsets[clip_number]) + local
            selected_rows.append(global_row)
            native = data.native_at(global_row)
            native_shapes.append([list(value.shape) for value in native])
            cached = data.clip_at(clip_number)
            transition = cached["transitions"][local]
            state, labels, meta = cached["state"], cached["labels"], cached["meta"]
            receipt_path = Path(meta["sources"]["receipt_path"])
            assert digest(receipt_path) == meta["sources"]["receipt_sha256"]
            receipt = read_json(receipt_path)["samples"][int(transition["receipt_row"])]
            expected_sha = bytes(labels["native_sha256"][local]).hex()
            assert receipt["sha256"] == expected_sha
            assert str(cached["native"].path_at(local).relative_to(data_root)) == receipt["path"]
            checks["native_npz_and_receipt_sha_match"] += 1
            current, following = int(transition["current"]), int(transition["next"])
            fixed = data.api["frame"](state["frame_origin_world_xy_m"], float(state["frame_yaw_world_rad"]) + np.pi / 2.)
            target_origin = fixed.to_scene(state["target_xy_m"][current])
            target_frame = data.api["frame"](target_origin, float(state["target_yaw_world_rad"][current]))
            relative_history = target_frame.to_local(fixed.to_scene(state["target_xy_m"][current - 20:current + 1]))
            native_history = np.concatenate((native[0][:1, 0, :2].numpy(), native[0][:, 0, 2:4].numpy()))
            history_error = float(np.abs(relative_history - native_history).max())
            next_local = target_frame.to_local(fixed.to_scene(state["target_xy_m"][[following]]))[0]
            future_error = float(np.abs(next_local - native[8][0].numpy()).max())
            assert history_error < 1e-4 and future_error < 1e-4, (history_error, future_error)
            assert native[9][0] > 0
            coordinate_errors.append(dict(history_m=history_error, next_label_m=future_error))
            episode = context_episode(state, transition)
            before = data.api["response"].observed_context(episode, 0)
            episode = {key: value.copy() for key, value in episode.items()}
            for actor in ("target", "ego"):
                episode[f"future_{actor}_xy_m"][1:] += 1000.
                episode[f"future_{actor}_timestamp_us"][1:] += 900000
                episode[f"future_{actor}_mask"][1:] = False
            after = data.api["response"].observed_context(episode, 0)
            assert all(np.array_equal(before[key], after[key]) for key in before)
            checks["future_ego_and_target_invariance"] += 1
    batches = list(DataLoader(Subset(data, selected_rows), batch_size=4, num_workers=0))
    assert sum(len(batch["identity"]["target_id"]) for batch in batches) == len(selected_rows)
    assert any(len(set(batch["identity"]["clip"])) > 1 for batch in batches)
    for batch in batches:
        assert torch.all(batch["labels"]["target_next_timestamp_us"] > batch["observation"]["actual_cutoff_us"])
        assert all(value == "unknown" for value in batch["observation"]["pedestrian_visibility_to_ego_vehicle"])
        assert not batch["observation"]["stable_neighbor_identity_mask"].any()
        assert not batch["observation"]["traffic_signal_observation_mask"].any()
    checks["cross_clip_torch_dataloader"] = len(batches)
    pickle_bytes = len(pickle.dumps(data))
    spawn_rows = selected_rows[:4]
    spawn_batches = list(DataLoader(Subset(data, spawn_rows), batch_size=2, num_workers=1,
                                   multiprocessing_context="spawn", prefetch_factor=1))
    assert sum(len(batch["identity"]["target_id"]) for batch in spawn_batches) == len(spawn_rows)
    checks["spawn_worker_torch_dataloader"] = len(spawn_batches)
    for rejected_role in ("response_fit_candidate", "development_calibration", "development_diagnostic", "fixed_regression", "sealed_confirmation"):
        if rejected_role == usage_role:
            continue
        try:
            CompactResponseDataset(product_root, research_root, data_root, usage_role=rejected_role)
        except ValueError:
            checks["wrong_usage_role_refused"] += 1
        else:
            raise AssertionError("Role guard accepted a different role")
    if usage_role == "development_calibration":
        try:
            CompactResponseDataset(product_root, research_root, data_root)
        except ValueError:
            checks["calibration_refused_by_fit_default"] += 1
        else:
            raise AssertionError("Default fit reader accepted calibration data")
    report = dict(status="PASS", exhaustive=exhaustive, usage_role=usage_role, product_release_sha256=digest(product_root / "release.json"),
                  counts=dict(counts), checks=dict(checks), native_probe_rows=selected_rows, native_shapes=native_shapes,
                  coordinate_errors=coordinate_errors, global_index_ram_bytes=int(data.offsets.nbytes),
                  pickle_metadata_bytes=pickle_bytes,
                  transition_index_bytes=sum((product_root / row['folder'] / 'transitions.npy').stat().st_size for row in data.clips),
                  peak_rss_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss, physical_gpus=[], optimizer_steps=0)
    save_json(output, report)
    print(json.dumps({k: v for k, v in report.items() if k not in ("native_shapes", "coordinate_errors")}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in ("product-root", "research-root", "data-root", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--exhaustive", action="store_true")
    parser.add_argument("--usage-role", choices=("response_fit_candidate", "development_calibration"), default="response_fit_candidate")
    validate(**vars(parser.parse_args()))
