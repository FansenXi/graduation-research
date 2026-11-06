"""Compact factual response sequences, composed with the original Wayformer loader."""
from collections import OrderedDict
import hashlib
import json
from pathlib import Path
import sys

import numpy as np


TRANSITION_DTYPE = np.dtype([("current", "<u4"), ("next", "<u4"), ("anchor", "<u4"), ("receipt_row", "<u4")])
SOURCE_SHA = {
    "training/response_sidecar.py": "f13945faf0b3cdd33f84a9d122bac77ef64b0a06025ca786efe5af890f804bb1",
    "training/data_and_metrics.py": "d6ad07e0a1ba800248ea9634e5eb8c4030b3e559d57619076edb82792bab6760",
}


def digest(path):
    checksum = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save_json(path, value):
    path = Path(path)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def reuse(research_root):
    research_root = Path(research_root)
    for relative, expected in SOURCE_SHA.items():
        if digest(research_root / relative) != expected:
            raise ValueError("Reused source differs: " + relative)
    sys.path.insert(0, str(research_root / "training"))
    sys.path.insert(0, str(research_root / "benchmark"))
    import response_sidecar
    from data_and_metrics import PedestrianDataset, index_manifest
    from calibrate_causal_baselines import valid_position_histories
    from motion_events import match_queries
    from pedestrian_forecast import TargetFrame
    return dict(response=response_sidecar, native=PedestrianDataset, index=index_manifest,
                histories=valid_position_histories, match=match_queries, frame=TargetFrame)


def load_arrays(path):
    with np.load(path, allow_pickle=False) as source:
        return {key: source[key] for key in source.files}


def context_episode(state, transition):
    """Create a small view for the unchanged causal response observation routine."""
    current, following = int(transition["current"]), int(transition["next"])
    window = np.arange(current - 20, current + 1)
    if window[0] < 0 or not np.all(state["track_id"][window] == state["track_id"][current]):
        raise ValueError("History crossed a target identity")
    ego_history = state["ego_index"][window]
    ego_future = state["ego_index"][[current, following]]
    if np.any(ego_history < 0) or np.any(ego_future < 0):
        raise ValueError("Unpaired supported observation")
    episode = dict(
        history_nominal_offset_us=np.arange(-20, 1, dtype=np.int64) * 100000,
        future_nominal_offset_us=np.array([0, 100000], dtype=np.int64),
        history_target_timestamp_us=state["target_time_us"][window],
        history_target_xy_m=state["target_xy_m"][window], history_target_mask=np.ones(21, dtype=bool),
        history_ego_timestamp_us=state["ego_time_us"][ego_history],
        history_ego_xy_m=state["ego_xy_m"][ego_history],
        history_ego_yaw_rad=state["ego_yaw_rad"][ego_history], history_ego_mask=np.ones(21, dtype=bool),
        future_target_timestamp_us=state["target_time_us"][[current, following]],
        future_target_xy_m=state["target_xy_m"][[current, following]], future_target_mask=np.ones(2, dtype=bool),
        future_ego_timestamp_us=state["ego_time_us"][ego_future],
        future_ego_xy_m=state["ego_xy_m"][ego_future],
        future_ego_yaw_rad=state["ego_yaw_rad"][ego_future], future_ego_mask=np.ones(2, dtype=bool),
    )
    return episode


class CompactResponseDataset:
    """O(clips) Python metadata, mmap transition index, and at most two decoded clips."""

    def __init__(self, product_root, research_root, data_root, cache_clips=1, usage_role="response_fit_candidate"):
        self.root, self.data_root = Path(product_root), Path(data_root)
        self.release = read_json(self.root / "release.json")
        if self.release["usage_role"] != usage_role or usage_role not in ("response_fit_candidate", "development_calibration"):
            raise ValueError("Fitting product role mismatch")
        self.research_root = str(research_root)
        self._api = None
        if digest(self.root / "clip_index.jsonl") != self.release["index_sha256"]:
            raise ValueError("Clip index checksum differs")
        if digest(self.root / "clip_offsets.npy") != self.release["offsets_sha256"]:
            raise ValueError("Global offsets checksum differs")
        self.clips = [json.loads(line) for line in (self.root / "clip_index.jsonl").read_text(encoding="utf-8").splitlines()]
        self._offsets = None
        if len(self.offsets) != len(self.clips) + 1 or self.offsets[-1] != self.release["counts"]["transitions"]:
            raise ValueError("Invalid global response index")
        if cache_clips not in (1, 2):
            raise ValueError("Use one or two decoded clip caches")
        self.cache_clips, self._cache = cache_clips, OrderedDict()

    @property
    def api(self):
        if self._api is None:
            self._api = reuse(self.research_root)
        return self._api

    @property
    def offsets(self):
        if self._offsets is None:
            self._offsets = np.load(self.root / "clip_offsets.npy", mmap_mode="r", allow_pickle=False)
        return self._offsets

    def __len__(self):
        return int(self.offsets[-1])

    def locate(self, index):
        if index < 0 or index >= len(self):
            raise IndexError(index)
        clip = int(np.searchsorted(self.offsets, index, side="right") - 1)
        return clip, int(index - self.offsets[clip])

    def clip_at(self, index):
        if index not in self._cache:
            row = self.clips[index]
            folder = self.root / row["folder"]
            if digest(folder / "meta.json") != row["meta_sha256"]:
                raise ValueError("Clip metadata checksum differs")
            meta = read_json(folder / "meta.json")
            for relative, expected in meta["files"].items():
                if digest(folder / relative) != expected:
                    raise ValueError("Clip data checksum differs: " + relative)
            native_index = read_json(folder / "native_index/index.json")
            native_index.update(manifest=str(folder / "native_manifest.txt"), offsets=str(folder / "native_index/offsets.npy"))
            data = dict(meta=meta, state=load_arrays(folder / "state.npz"), labels=load_arrays(folder / "labels.npz"),
                        transitions=np.load(folder / "transitions.npy", mmap_mode="r", allow_pickle=False),
                        native=self.api["native"](self.data_root, native_index))
            self._cache[index] = data
            while len(self._cache) > self.cache_clips:
                self._cache.popitem(last=False)
        self._cache.move_to_end(index)
        return self._cache[index]

    def native_at(self, index):
        clip, local = self.locate(index)
        data = self.clip_at(clip)
        path = data["native"].path_at(local)
        expected = bytes(data["labels"]["native_sha256"][local]).hex()
        if digest(path) != expected:
            raise ValueError("Original NPZ differs from the frozen receipt: " + str(path))
        return data["native"][local]

    def __getitem__(self, index):
        clip, local = self.locate(index)
        data = self.clip_at(clip)
        row = data["transitions"][local]
        state, labels, meta = data["state"], data["labels"], data["meta"]
        current, following = int(row["current"]), int(row["next"])
        episode = context_episode(state, row)
        observation = self.api["response"].observed_context(episode, 0)
        observation["nominal_query_us"] = labels["source_t0_us"][local]
        observation.update(stable_neighbor_identity_mask=np.bool_(False), traffic_signal_observation_mask=np.bool_(False),
                           pedestrian_visibility_to_ego_vehicle="unknown")
        ego_next = int(state["ego_index"][following])
        return dict(observation=observation,
                    labels=dict(target_next_xy_m=state["target_xy_m"][following].astype(np.float32),
                                target_next_timestamp_us=state["target_time_us"][following], target_next_mask=np.bool_(True),
                                factual_ego_next_xy_m=state["ego_xy_m"][ego_next].astype(np.float32),
                                factual_ego_next_timestamp_us=state["ego_time_us"][ego_next], factual_ego_next_mask=np.bool_(True),
                                actual_dt_s=np.float64((state["target_time_us"][following] - state["target_time_us"][current]) / 1e6),
                                motion_event_labels=labels["motion_event_labels"][local],
                                motion_event_coverage=labels["motion_event_coverage"][local],
                                region_event_labels=labels["region_event_labels"][local],
                                region_event_coverage=labels["region_event_coverage"][local],
                                quality_reason=labels["quality_reason"][local], eval_coverage=labels["eval_coverage"][local]),
                    identity=dict(clip=meta["clip"], target_id=int(state["track_id"][current]), source_group=meta["source_group"],
                                  usage_role=meta["usage_role"], source_role=meta["source_role"], receipt_row=int(row["receipt_row"]),
                                  natural_anchor_index=int(row["anchor"]), nominal_query_t0_us=int(labels["source_t0_us"][local])),
                    frame_transform=dict(ego_world_xy_m=state["frame_origin_world_xy_m"],
                                         ego_world_yaw_rad=state["frame_yaw_world_rad"],
                                         reference_timestamp_us=state["frame_timestamp_us"]))

    def __getstate__(self):
        state = dict(self.__dict__)
        state["_cache"] = OrderedDict()
        state["_api"] = None
        state["_offsets"] = None
        return state
