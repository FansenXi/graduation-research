"""Visible loop observations encoded by the original Wayformer generator."""
from copy import deepcopy
import ast
import hashlib
import importlib
import json
import math
import os
from pathlib import Path
import sys
import time
from types import SimpleNamespace

import numpy as np

FIELDS = ("agent_history", "agent_history_mask", "agent_interactions", "agent_interactions_mask",
          "road_graph", "road_graph_mask", "traffic_light", "traffic_light_mask")
REQUEST_FIELDS = {"schema_version", "scene", "track_id", "cutoff_us", "observation_ref", "frames", "public_map"}
ACTOR_FIELDS = {"track_id", "xy_m", "yaw_rad", "yaw_source", "velocity_xy_mps",
                "length_m", "width_m", "type_id", "measurement_valid", "visible_to_ego"}
MODEL_HASHES = {
    "vehicle_v3_2s_6p5s": "fdd6bd9649d115a56f0ace9cc67dd4918b6c9f64a4c254ffb9c5d94dbdfa4137",
    "bicycle_1s_epoch54": "f0e4bec0ffa155d70eebdfc93c14a96add9a46b27aef54e682b8e1ae5617bb7f",
}
GENERATOR_HASHES = {
    "pedestrian_generate.py": "ff7515a69fe7b425ddb05c117d06dc98dbe463c94163d941b7531f4df540babb",
    "vendor/desay_wayformer_json_generator.py": "5db43821f38b3a112e1946d98e999b1c20dc06047fd0d891e564cc130284d9fd",
}


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def json_digest(value):
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def exact_keys(value, allowed, reason):
    if not isinstance(value, dict) or set(value) != allowed:
        raise ValueError(reason)


def vector2(value, reason):
    result = np.asarray(value, dtype=float)
    if result.shape != (2,) or not np.isfinite(result).all():
        raise ValueError(reason)
    return result


class GeneratorInputAdapter:
    """Use the unchanged history, neighbor, map and signal feature builders."""

    def __init__(self, generator_project):
        project = Path(generator_project).resolve()
        package = project / "wayformer_data_process"
        for relative, checksum in GENERATOR_HASHES.items():
            if digest(package / relative) != checksum:
                raise ValueError(f"Frozen generator differs: {relative}")
        # The package entry imports CLI configuration through optional OmegaConf.
        # Load the original feature module and the unchanged causal class bodies.
        vendor_path = package/"vendor/desay_wayformer_json_generator.py"
        spec = importlib.util.spec_from_file_location("_loop_wayformer_generator", vendor_path)
        upstream = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = upstream
        spec.loader.exec_module(upstream)
        class_path = package/"pedestrian_generate.py"
        tree = ast.parse(class_path.read_text(encoding="utf-8"), filename=str(class_path))
        selected = [node for node in tree.body if isinstance(node, ast.ClassDef)
                    and node.name in {"ObservedTracks", "PedestrianGenerator"}]
        if {node.name for node in selected} != {"ObservedTracks", "PedestrianGenerator"}:
            raise ValueError("Original causal feature classes are absent")
        namespace = {"upstream": upstream, "np": np, "Path": Path, "__name__": "_loop_causal_feature_classes"}
        exec(compile(ast.Module(body=selected, type_ignores=[]), str(class_path), "exec"), namespace)
        source = SimpleNamespace(ObservedTracks=namespace["ObservedTracks"],
                                 PedestrianGenerator=namespace["PedestrianGenerator"], upstream=upstream)
        self.source, self.upstream = source, upstream
        self.upstream.HIST_LENGTH = 20
        self.upstream.FUT_LENGTH = 80
        self.upstream.DT = 0.1
        # Its normal constructor creates a dataset output and cleans temp files.
        # These feature methods need only cfg and the observed signal frames.
        self.generator = object.__new__(source.PedestrianGenerator)
        self.generator.cfg = self.upstream.GeneratorConfig(
            input_dir=project, output_dir=project, choose_types=(3,), filter_no_map_context=False)
        self.generator.traffic_light_frames = []
        self.generator.traffic_light_timestamps = []
        self.sources = {relative: digest(package/relative) for relative in GENERATOR_HASHES}
        self.sources["load_mode"] = "unchanged_class_body_source_isolation_after_normal_import_failure"
        self.sources["class_lines"] = {node.name: [node.lineno, node.end_lineno] for node in selected}
        self.sources["source_paths"] = {"upstream": str(vendor_path), "causal_classes": str(class_path)}
        methods = ("_build_history", "_build_interactions", "_build_one_interaction", "_build_road_graph",
                   "_resample_polyline", "build_traffic_light", "_nearest_traffic_light_frame")
        self.sources["method_lines"] = {name: getattr(self.generator, name).__code__.co_firstlineno for name in methods}
        self.sources["method_lines"]["ObservedTracks.get"] = source.ObservedTracks.get.__code__.co_firstlineno

    def frames(self, request):
        exact_keys(request, REQUEST_FIELDS, "invalid_request_fields")
        if request["schema_version"] != "closed_loop_observation_v1":
            raise ValueError("invalid_request_version")
        cutoff, target_id = request["cutoff_us"], request["track_id"]
        if type(cutoff) is not int or type(target_id) is not int or target_id == -1:
            raise ValueError("invalid_request_identity_or_clock")
        raw = request["frames"]
        if not isinstance(raw, list) or not 1 <= len(raw) <= 21:
            raise ValueError("invalid_frame_count")
        output, previous, stamps, velocity_sources, yaw_sources = [], {}, [], {}, {}
        signal_frames = []
        for index, frame in enumerate(raw):
            exact_keys(frame, {"time_us", "actors", "signals"}, "invalid_observed_frame_fields")
            stamp = frame["time_us"]
            if (type(stamp) is not int or not cutoff-2_005_000 <= stamp <= cutoff
                    or stamps and stamp <= stamps[-1]):
                raise ValueError("future_or_invalid_observation_clock")
            stamps.append(stamp)
            feats = {}
            seen = set()
            for actor in frame["actors"]:
                exact_keys(actor, ACTOR_FIELDS, "invalid_or_private_actor_fields")
                identity = actor["track_id"]
                if type(identity) is not int or identity in seen:
                    raise ValueError("invalid_or_duplicate_actor_id")
                seen.add(identity)
                if type(actor["visible_to_ego"]) is not bool or type(actor["measurement_valid"]) is not bool:
                    raise ValueError("invalid_visibility_or_measurement_mask")
                if not actor["visible_to_ego"]:
                    if any(actor[k] is not None for k in ("xy_m", "yaw_rad", "velocity_xy_mps")):
                        raise ValueError("invisible_actor_contains_private_state")
                    continue
                if not actor["measurement_valid"]:
                    continue
                position = vector2(actor["xy_m"], "invalid_measured_position")
                dimensions = np.asarray([actor["length_m"], actor["width_m"]], dtype=float)
                if not np.isfinite(dimensions).all() or (dimensions <= 0).any() or actor["type_id"] not in (0, 3, 4, 5):
                    raise ValueError("invalid_actor_dimensions_or_type")
                if actor["yaw_source"] not in {"body_pose", "executed_displacement"}:
                    raise ValueError("unobserved_heading_source")
                prior = previous.get(identity)
                displacement = position-prior[1] if prior is not None else None
                velocity = actor["velocity_xy_mps"]
                if velocity is None:
                    velocity = displacement / ((stamp-prior[0])/1e6) if prior is not None else np.zeros(2)
                    velocity_sources[str(identity)] = "backward_observed_position_difference"
                else:
                    velocity = vector2(velocity, "invalid_measured_velocity")
                    velocity_sources[str(identity)] = "measured_velocity"
                yaw = actor["yaw_rad"]
                if actor["yaw_source"] == "executed_displacement":
                    if displacement is not None and np.linalg.norm(displacement) > 1e-8:
                        measured_yaw = math.atan2(displacement[1], displacement[0])
                        if yaw is not None and abs(math.atan2(math.sin(yaw-measured_yaw), math.cos(yaw-measured_yaw))) > 1e-5:
                            raise ValueError("displacement_heading_does_not_match_observed_motion")
                        yaw = measured_yaw
                    elif prior is not None:
                        yaw = prior[2]
                    else:
                        yaw = None
                if yaw is None or not np.isfinite(yaw):
                    raise ValueError("unobserved_actor_heading")
                previous[identity] = (stamp, position.copy(), float(yaw))
                yaw_sources[str(identity)] = actor["yaw_source"]
                feats[identity] = self.upstream.Feat(
                    timestamp=stamp/1e6, id=identity, type=actor["type_id"],
                    width=float(dimensions[1]), length=float(dimensions[0]),
                    x=float(position[0]), y=float(position[1]), theta=float(yaw),
                    vx=float(velocity[0]), vy=float(velocity[1]), is_valid=True)
            signals = []
            for signal in frame["signals"]:
                exact_keys(signal, {"xy_m", "color_id"}, "invalid_signal_fields")
                point = vector2(signal["xy_m"], "invalid_signal_position")
                if signal["color_id"] not in (0, 1, 2, 3, 4):
                    raise ValueError("invalid_signal_state")
                signals.append(self.upstream.TrafficLight(stamp/1e6, *point, signal["color_id"]))
            signal_frames.append(self.upstream.TrafficLightFrame(stamp/1e6, signals))
            output.append(self.upstream.Frame(index, round(stamp/1000), stamp/1e6, np.eye(4), feats))
        if stamps[-1] != cutoff:
            raise ValueError("missing_current_observation_frame")
        return output, signal_frames, dict(actual_measurement_timestamps_us=stamps,
                                           velocity_sources=velocity_sources, yaw_sources=yaw_sources)

    def encode(self, request, field_budget="full_visible_context"):
        if field_budget not in {"full_visible_context", "history_only"}:
            raise ValueError("unknown_field_budget")
        frames, signals, evidence = self.frames(request)
        current = frames[-1].feats.get(request["track_id"])
        if current is None:
            raise ValueError("missing_current_target_observation")
        if current.type != self.upstream.TYPE_PEDESTRIAN:
            raise ValueError("target_is_not_pedestrian")
        tracks = self.source.ObservedTracks(frames, 0.005)
        tracks.cutoff = current.timestamp
        generator = self.generator
        generator.observation_cutoff = current.timestamp
        generator.traffic_light_frames = signals
        generator.traffic_light_timestamps = [f.timestamp for f in signals]
        lines = []
        line_ids = set()
        for line in request["public_map"]:
            exact_keys(line, {"id", "xy_m", "type_id"}, "invalid_or_private_map_fields")
            points = np.asarray(line["xy_m"], dtype=float)
            if (not isinstance(line["id"], str) or line["id"] in line_ids or points.ndim != 2
                    or points.shape[1] != 2 or not np.isfinite(points).all() or line["type_id"] not in range(10)):
                raise ValueError("invalid_public_map_polyline")
            line_ids.add(line["id"])
            lines.append((line["id"], points, float(line["type_id"])))
        history, hm = generator._build_history(current, tracks, current.id)
        neighbors, nm = generator._build_interactions(current, frames[-1], tracks)
        road, rm = generator._build_road_graph(current, lines)
        lights, lm = generator.build_traffic_light(current)
        arrays = dict(zip(FIELDS, (history, hm, neighbors, nm, road, rm, lights, lm), strict=True))
        arrays = {name: value.astype(np.float32) for name, value in arrays.items()}
        if field_budget == "history_only":
            for name in FIELDS[2:]:
                arrays[name].fill(0)
        if any(not np.isfinite(value).all() for value in arrays.values()):
            raise ValueError("nonfinite_encoded_observation")
        evidence.update(field_budget=field_budget, target_history_valid_segments=int(hm.sum()),
                        neighbor_valid_segments=int(arrays["agent_interactions_mask"].sum()),
                        road_valid_segments=int(arrays["road_graph_mask"].sum()),
                        signal_valid_observations=int(arrays["traffic_light_mask"].sum()),
                        generator_sources=self.sources, future_label_reads=0)
        return arrays, current, evidence


class ClosedLoopForecaster:
    """Return the existing Observation and Forecast for each current loop request."""

    def __init__(self, research_root, generator_project, calibration_path,
                 device="cpu", field_budget="full_visible_context"):
        self.research = Path(research_root).resolve()
        sys.path[:0] = [str(self.research/"benchmark"), str(self.research/"inference")]
        self.api = importlib.import_module("pedestrian_forecast")
        self.causal = importlib.import_module("causal_baselines")
        self.encoder = GeneratorInputAdapter(generator_project)
        self.field_budget, self.device = field_budget, device
        cfg = self.research/"configs"
        self.rule_config = json.loads((cfg/"behavior_baseline_methods_v1.json").read_bytes())
        self.calibration_path = Path(calibration_path)
        self.calibration = json.loads(self.calibration_path.read_bytes())
        if self.calibration["status"] != "FROZEN_FOR_BENCHMARK":
            raise ValueError("rule_calibration_not_frozen")
        self.bank = json.loads((cfg/"timed_transition_bank_v1.json").read_bytes())
        self.policy = json.loads((cfg/"pedestrian_interaction_mvp_v1.json").read_bytes())["rule"]
        self.models = {}

    def native_model(self, name):
        if name not in self.models:
            import torch
            from evaluate_zero_shot import load_models
            torch.set_num_threads(1)
            if self.device == "cuda:0":
                if (os.environ.get("CUDA_VISIBLE_DEVICES") != "GPU-46b400a6-22bd-41a0-ef9e-f06aea6b7694"
                        or not torch.cuda.is_available() or torch.cuda.device_count() != 1):
                    raise ValueError("inference_gpu_does_not_match_the_approved_binding")
                torch.cuda.set_device(0)
                torch.cuda.set_per_process_memory_fraction(.2, 0)
                torch.backends.cuda.matmul.allow_tf32 = False
                torch.backends.cudnn.allow_tf32 = False
            elif self.device != "cpu":
                raise ValueError("unsupported_inference_device")
            core = self.research.parents[1] / "code"
            path = self.research/"outputs/zero_shot_native_weights_20261030_v1"/(name+".pth.tar")
            evidence = {"candidates": [{"name": name, "path": str(path), "sha256": MODEL_HASHES[name]}]}
            loaded, metadata = load_models({"models": [name], "seed": 0}, evidence, core, torch.device(self.device))
            model, history = loaded[name]
            from model import WayformerInferenceWrapper
            self.models[name] = (model, WayformerInferenceWrapper(model).eval(), history, metadata[name])
        return self.models[name]

    def model_integrity(self):
        from evaluate_zero_shot import state_digest
        return {name: state_digest(values[0]) == values[3]["state_sha256_before"]
                for name, values in self.models.items()}

    def forecast(self, request, method, steps):
        start = time.perf_counter_ns()
        if type(steps) is not int or steps <= 0:
            raise ValueError("invalid_forecast_horizon")
        try:
            arrays, target, evidence = self.encoder.encode(request, self.field_budget)
            key = self.api.ObservationKey(request["scene"], request["track_id"], request["cutoff_us"])
            frame = self.api.TargetFrame(np.array([target.x, target.y]), target.theta)
            observation = self.api.recorded_observation(
                key, arrays["agent_history"][:, 0].astype(float), arrays["agent_history_mask"][:, 0], frame)
            observation.observed_suffix()
        except ValueError as error:
            raise self.api.ForecastUnavailable(str(error)) from error
        used = ["visible_target_position_history", "current_observed_target_heading_for_frame"]
        native_segments, checkpoint = 20, None
        if method in {"cv", "behavior_rule"}:
            forecast = self.api.predict(observation, steps, method, self.bank, self.policy)
            description = "existing_history_fit_cv" if method == "cv" else "existing_heuristic_behavior_priors"
        elif method == "damped_state":
            if not arrays["agent_history_mask"].all():
                forecast = self.api.predict(observation, steps, "cv", self.bank, self.policy)
                description = "damped_state_missing_history_fallback_to_observed_suffix_cv"
            else:
                paths = self.causal.damped_state_prediction(
                    arrays["agent_history"][:, 0][None].astype(float), steps, self.rule_config, self.calibration)[0]
                forecast = self.api.Forecast(key, 100000, paths, np.ones(1), ("damped_state",),
                                             (None,), "calibrated_damped_state")
                description = "existing_calibrated_damped_state"
        elif method in MODEL_HASHES:
            import torch
            from evaluate_zero_shot import adapt_history
            _, wrapper, native_segments, checkpoint = self.native_model(method)
            if steps > checkpoint["native_future_steps"]:
                raise self.api.ForecastUnavailable("requested_horizon_exceeds_native_head")
            batch = [torch.from_numpy(arrays[name][None]).to(self.device) for name in FIELDS]
            with torch.inference_mode():
                weights, paths, uncertainty = wrapper(*adapt_history(batch, native_segments))
            if not all(torch.isfinite(v).all().item() for v in (weights, paths, uncertainty)):
                raise self.api.ForecastUnavailable("native_wayformer_nonfinite_with_observed_masks")
            forecast = self.api.Forecast(key, 100000, paths[0, :, :steps].cpu().numpy().astype(float),
                                         weights[0].cpu().numpy().astype(float),
                                         tuple(f"native_{i}" for i in range(paths.shape[1])),
                                         (None,)*paths.shape[1], method)
            description = "unchanged_native_wayformer_forward_and_inference_wrapper"
            used = ["target_history_12_columns"]
            if self.field_budget == "full_visible_context":
                used += ["visible_neighbor_history_12_columns", "public_road_graph", "observed_traffic_signals"]
        else:
            raise ValueError(f"unknown_forecast_method: {method}")
        forecast.check(key, steps)
        evidence.update(method=method, method_entry=description, observation_ref=request["observation_ref"],
                        request_sha256=json_digest(request), cutoff_us=request["cutoff_us"],
                        native_history_segments=native_segments, allowed_history_segments=20,
                        actual_history_segments_used=(min(10, len(observation.observed_suffix())-1)
                            if method == "cv" else native_segments),
                        used_fields=used, allowed_fields="same visible request",
                        logical_device=self.device, cuda_visible_devices=os.environ.get("CUDA_VISIBLE_DEVICES", ""),
                        checkpoint=deepcopy(checkpoint),
                        source_sha256={"adapter": digest(__file__),
                                       "pedestrian_forecast": digest(self.research/"benchmark/pedestrian_forecast.py"),
                                       "causal_baselines": digest(self.research/"benchmark/causal_baselines.py"),
                                       "rule_calibration": digest(self.calibration_path)},
                        compute_elapsed_ns=time.perf_counter_ns()-start,
                        optimizer_steps=0, backward_calls=0)
        return observation, forecast, evidence
