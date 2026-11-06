"""Attach causal two-body response sequences to unchanged Wayformer NPZ anchors."""
from collections import OrderedDict
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import sys

import numpy as np


HISTORY_POINTS = 21
STEP_US = 100_000
MAX_GAP_US = 110_000
TOLERANCE_US = 5_000


def digest(path):
    return sha256(Path(path).read_bytes()).hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def load_native_api(research_root, expected_hash):
    path = Path(research_root) / "training/data_and_metrics.py"
    if digest(path) != expected_hash:
        raise ValueError("The reused native data module differs from the declared version")
    spec = importlib.util.spec_from_file_location("response_reused_native_data", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def nullable(values, valid, width):
    result = np.zeros((len(values), width), dtype=np.float64)
    for index, (value, present) in enumerate(zip(values, valid, strict=True)):
        if present:
            result[index] = value
    if not np.isfinite(result).all():
        raise ValueError("A supported coordinate is nonfinite")
    return result


def build_episode(record):
    """Keep history and future in separate arrays, in the already fixed anchor frame."""
    history, reference = record["history"], record["reference"]
    source = record["source"]
    target_time = np.asarray(history["source_timestamps_us"], dtype=np.int64)
    target_valid = np.asarray(history["valid"], dtype=bool)
    if len(target_time) != HISTORY_POINTS or not target_valid.all() or np.any(np.diff(target_time) <= 0):
        raise ValueError("Invalid released target history")
    if target_time[-1] != source["t0_us"]:
        raise ValueError("History endpoint and anchor identity differ")
    route = reference["route_reference"]
    route_time = np.asarray(route["timestamp_us"], dtype=np.int64)
    route_xy = np.asarray(route["xy_m"], dtype=np.float64)
    route_yaw = np.asarray(route["yaw_rad"], dtype=np.float64)
    if np.any(np.diff(route_time) <= 0):
        raise ValueError("Ego measurement times are not ordered")
    # A preceding ego measurement may be used only within the declared pairing tolerance.
    indices = np.searchsorted(route_time, target_time, side="right") - 1
    supported = indices >= 0
    indices = indices.clip(0)
    ego_time = route_time[indices]
    supported &= (target_time - ego_time <= TOLERANCE_US)
    supported &= np.isfinite(route_xy[indices]).all(-1) & np.isfinite(route_yaw[indices])
    if not supported.all():
        raise ValueError("Paired causal ego history is not supported")
    target_future_valid = np.asarray(reference["target_valid"], dtype=bool)
    ego_future_valid = np.asarray(reference["ego_valid"], dtype=bool)
    target_future_time = np.array([value if valid else -1 for value, valid in
                                  zip(reference["target_source_timestamps_us"], target_future_valid, strict=True)],
                                 dtype=np.int64)
    ego_future_time = np.array([value if valid else -1 for value, valid in
                               zip(reference["ego_source_timestamps_us"], ego_future_valid, strict=True)],
                              dtype=np.int64)
    joint = target_future_valid & ego_future_valid
    if not np.array_equal(target_future_time[joint], ego_future_time[joint]):
        raise ValueError("This release requires paired actual target/ego clocks")
    future_yaw = np.array([value if valid else 0.0 for value, valid in
                          zip(reference["ego_yaw_rad"], ego_future_valid, strict=True)], dtype=np.float64)
    episode = dict(
        history_nominal_offset_us=np.asarray(history["timestamp_offset_us"], dtype=np.int64),
        history_target_timestamp_us=target_time,
        history_target_xy_m=nullable(history["xy_m"], target_valid, 2),
        history_target_mask=target_valid,
        history_ego_timestamp_us=ego_time,
        history_ego_xy_m=route_xy[indices].copy(),
        history_ego_yaw_rad=route_yaw[indices].copy(),
        history_ego_mask=supported,
        future_nominal_offset_us=np.arange(len(target_future_valid), dtype=np.int64) * STEP_US,
        future_target_timestamp_us=target_future_time,
        future_target_xy_m=nullable(reference["target_xy_m"], target_future_valid, 2),
        future_target_mask=target_future_valid,
        future_ego_timestamp_us=ego_future_time,
        future_ego_xy_m=nullable(reference["ego_xy_m"], ego_future_valid, 2),
        future_ego_yaw_rad=future_yaw,
        future_ego_mask=ego_future_valid,
        frame_ego_world_xy_m=np.asarray(record["frame"]["ego_world_xy_m"], dtype=np.float64),
        frame_ego_yaw_world_rad=np.asarray(record["frame"]["ego_yaw_world_rad"], dtype=np.float64),
        frame_target_world_xy_m=np.asarray(record["frame"]["target_world_xy_m"], dtype=np.float64),
        frame_target_world_yaw_rad=np.asarray(record["frame"]["target_world_yaw_rad"], dtype=np.float64),
    )
    for actor in ("target", "ego"):
        if episode[f"history_{actor}_timestamp_us"][-1] != episode[f"future_{actor}_timestamp_us"][0]:
            raise ValueError("History and future endpoints differ")
        if not np.allclose(episode[f"history_{actor}_xy_m"][-1], episode[f"future_{actor}_xy_m"][0],
                           atol=1e-9, rtol=0):
            raise ValueError("History and future positions differ at the anchor")
    return episode


def sequence_arrays(episode):
    result = {}
    for actor in ("target", "ego"):
        for field in ("timestamp_us", "xy_m", "mask"):
            result[f"{actor}_{field}"] = np.concatenate((episode[f"history_{actor}_{field}"],
                                                         episode[f"future_{actor}_{field}"][1:]), axis=0)
    result["ego_yaw_rad"] = np.concatenate((episode["history_ego_yaw_rad"], episode["future_ego_yaw_rad"][1:]))
    result["nominal_offset_us"] = np.concatenate((episode["history_nominal_offset_us"],
                                                  episode["future_nominal_offset_us"][1:]))
    return result


def backward_kinematics(xy, timestamps, mask):
    """Observed interval velocity and midpoint-difference acceleration."""
    velocity = np.zeros_like(xy)
    acceleration = np.zeros_like(xy)
    velocity_mask = np.zeros(len(mask), dtype=bool)
    acceleration_mask = np.zeros(len(mask), dtype=bool)
    delta = np.diff(timestamps)
    pairs = mask[1:] & mask[:-1] & (delta > 0) & (delta <= MAX_GAP_US)
    indices = np.flatnonzero(pairs) + 1
    velocity[indices] = (xy[indices] - xy[indices - 1]) / (delta[indices - 1, None] / 1e6)
    velocity_mask[indices] = True
    centers = (timestamps[1:].astype(np.float64) + timestamps[:-1]) / 2
    delta_center = np.diff(centers) / 1e6
    triples = pairs[1:] & pairs[:-1] & (delta_center > 0)
    indices = np.flatnonzero(triples) + 2
    acceleration[indices] = (velocity[indices] - velocity[indices - 1]) / delta_center[indices - 2, None]
    acceleration_mask[indices] = True
    return velocity, velocity_mask, acceleration, acceleration_mask


def observed_context(episode, step):
    sequence = sequence_arrays(episode)
    current = HISTORY_POINTS - 1 + step
    if step < 0 or current >= len(sequence["target_mask"]) or not sequence["target_mask"][current]:
        raise IndexError("Unsupported response step")
    cutoff = int(sequence["target_timestamp_us"][current])
    window = slice(current - HISTORY_POINTS + 1, current + 1)
    result = dict(actual_cutoff_us=np.int64(cutoff),
                  nominal_query_us=np.int64(episode["history_target_timestamp_us"][-1]
                                           + sequence["nominal_offset_us"][current]),
                  nominal_offset_us=sequence["nominal_offset_us"][window].copy())
    for actor in ("target", "ego"):
        times = sequence[f"{actor}_timestamp_us"][window].copy()
        valid = sequence[f"{actor}_mask"][window].copy() & (times <= cutoff)
        if not valid[-1]:
            raise ValueError("Current paired observation is unavailable")
        positions = sequence[f"{actor}_xy_m"][window].copy()
        positions[~valid] = 0.
        velocity, velocity_mask, acceleration, acceleration_mask = backward_kinematics(positions, times, valid)
        result[f"{actor}_timestamp_us"] = times
        result[f"{actor}_history_xy_m"] = positions.astype(np.float32)
        result[f"{actor}_history_mask"] = valid
        result[f"{actor}_velocity_xy_mps"] = velocity.astype(np.float32)
        result[f"{actor}_velocity_mask"] = velocity_mask
        result[f"{actor}_acceleration_xy_mps2"] = acceleration.astype(np.float32)
        result[f"{actor}_acceleration_mask"] = acceleration_mask
    result["ego_history_yaw_rad"] = sequence["ego_yaw_rad"][window].astype(np.float32)
    return result


def transition_steps(episode):
    sequence = sequence_arrays(episode)
    supported = sequence["target_mask"] & sequence["ego_mask"]
    delta = np.diff(sequence["target_timestamp_us"])
    pairs = supported[:-1] & supported[1:] & (delta > 0) & (delta <= MAX_GAP_US)
    return [int(index - HISTORY_POINTS + 1) for index in np.flatnonzero(pairs)
            if index >= HISTORY_POINTS - 1]


class ResponseTransitionDataset:
    """Map-style sidecar loader; ordinary Wayformer anchors retain their native API."""

    def __init__(self, product_root, usage_role="development_validation", cache_episodes=2):
        self.root = Path(product_root)
        self.release = read_json(self.root / "release.json")
        if self.release["usage_role"] != usage_role:
            raise ValueError("Requested role differs from this data release")
        for name in ("episode_index.jsonl", "transition_index.jsonl"):
            if digest(self.root / name) != self.release["files"][name]:
                raise ValueError("Response index checksum differs")
        self.episodes = [json.loads(line) for line in (self.root / "episode_index.jsonl").read_text(encoding="utf-8").splitlines()]
        self.transitions = [json.loads(line) for line in (self.root / "transition_index.jsonl").read_text(encoding="utf-8").splitlines()]
        if any(row["usage_role"] != usage_role for row in self.episodes):
            raise ValueError("Mixed data usage roles")
        if cache_episodes < 1:
            raise ValueError("At least one episode cache entry is required")
        self.cache_episodes = cache_episodes
        self._cache = OrderedDict()

    def __len__(self):
        return len(self.transitions)

    def episode_at(self, index):
        if index not in self._cache:
            row = self.episodes[index]
            path = self.root / row["sidecar_path"]
            if digest(path) != row["sidecar_sha256"]:
                raise ValueError("Response sidecar checksum differs")
            with np.load(path, allow_pickle=False) as source:
                self._cache[index] = {key: source[key] for key in source.files}
            while len(self._cache) > self.cache_episodes:
                self._cache.popitem(last=False)
        self._cache.move_to_end(index)
        return self._cache[index]

    def native_anchors(self, data_root, research_root):
        for name in ("native_anchor_manifest.txt", "native_index/index.json", "native_index/offsets.npy"):
            if digest(self.root / name) != self.release["files"][name]:
                raise ValueError("Native anchor index checksum differs")
        api = load_native_api(research_root, self.release["native_data_module_sha256"])
        metadata = read_json(self.root / "native_index/index.json")
        metadata.update(manifest=str(self.root / "native_anchor_manifest.txt"),
                        offsets=str(self.root / "native_index/offsets.npy"))
        return api.PedestrianDataset(data_root, metadata)

    def __getitem__(self, index):
        row = self.transitions[index]
        episode = self.episode_at(row["episode_index"])
        metadata = self.episodes[row["episode_index"]]
        step = row["step"]
        observation = observed_context(episode, step)
        sequence = sequence_arrays(episode)
        current = HISTORY_POINTS - 1 + step
        following = current + 1
        if step not in transition_steps(episode):
            raise ValueError("Response index names an unsupported transition")
        cutoff = int(observation["actual_cutoff_us"])
        next_time = int(sequence["target_timestamp_us"][following])
        if (cutoff, next_time) != (row["actual_cutoff_us"], row["next_actual_timestamp_us"]):
            raise ValueError("Response index and actual timestamps differ")
        return dict(
            observation=observation,
            labels=dict(target_next_xy_m=sequence["target_xy_m"][following].astype(np.float32),
                        target_next_timestamp_us=np.int64(next_time),
                        target_next_mask=np.bool_(sequence["target_mask"][following]),
                        factual_ego_next_xy_m=sequence["ego_xy_m"][following].astype(np.float32),
                        factual_ego_next_timestamp_us=np.int64(sequence["ego_timestamp_us"][following]),
                        factual_ego_next_mask=np.bool_(sequence["ego_mask"][following]),
                        actual_dt_s=np.float64((next_time - cutoff) / 1e6)),
            identity=dict(case_id=metadata["case_id"], clip=metadata["source"]["clip"],
                          target_id=metadata["source"]["track_id"],
                          source_group=metadata["source"]["source_group"],
                          source_role=metadata["source"]["role"], usage_role=metadata["usage_role"],
                          learning_role=metadata["learning_role"], step=step,
                          nominal_query_t0_us=metadata["source"]["t0_us"]),
            frame_transform={key: episode[key].copy() for key in episode if key.startswith("frame_")},
        )

    def __getstate__(self):
        state = dict(self.__dict__)
        state["_cache"] = OrderedDict()
        return state
