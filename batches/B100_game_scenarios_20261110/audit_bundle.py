"""Precheck episode integrity, counterfactual pairing, labels and safe benchmarks."""
import argparse
from collections import Counter
import copy
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path
import re
import statistics


HEX64 = re.compile(r"^[0-9a-f]{64}$")
ACTION_NAMES = {"WAIT", "PROCEED", "STOP", "RETREAT", "SIDE_LEFT", "SIDE_RIGHT"}
MEMORY_FIELDS = {"own_action_state", "executed_action_history", "recent_choices"}
VERIFIED_VISUAL_PERMISSIONS = {"verified_structured_prompt_v1", "verified_structured_prompt_and_memory_v9"}
PARSER_VERSION = "pure_visual_json_action.v1"
PARSER_SOURCE_SHA256 = "17eae4e7717856d323644f11d54afc9c050e7d5fbfcbc9024916f3866eef9b75"
SCHEDULER_VERSION = "intent_scheduler.v1"
SCHEDULER_SOURCE_SHA256 = "49dcdc732eb6c08756beff35b850fb8ecd82ae4cb0c10b72afec4f9ea1d35b43"
GPU_UUID = "GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487"
GPU_LOCK = "/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock"


def finite(value):
    if type(value) is int:
        return -(1 << 63) <= value < (1 << 63)
    return type(value) is float and math.isfinite(value)


def file_matches(root, ref):
    try:
        if not isinstance(ref, dict) or not HEX64.fullmatch(ref["sha256"]):
            return False
        rel = Path(ref["path"])
        if rel.is_absolute():
            return False
        path = (root / rel).resolve()
        if not path.is_relative_to(root.resolve()) or not path.is_file():
            return False
        digest = sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        return digest.hexdigest() == ref["sha256"]
    except (KeyError, TypeError, ValueError, OSError):
        return False


def read_verified_json(root, ref):
    if not file_matches(root, ref):
        return None
    try:
        return json.loads((root / ref["path"]).read_text(encoding="utf-8"))
    except (ValueError, OSError, TypeError):
        return None


def signature_hash(signature):
    data = json.dumps(signature, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return sha256(data).hexdigest()


def source_runtime_proof(arm, sample, cfg, root):
    evidence = arm.get("evidence", {})
    source = read_verified_json(root, evidence.get("source_manifest"))
    if (not isinstance(source, dict) or source.get("schema_version") != "b100.source_manifest.v1"
            or source.get("group_id") != sample["group_id"]
            or any(source.get(k) != sample[k] for k in ("source_group", "road_group", "policy_group"))
            or source.get("source_kind") not in ("open_dataset", "open_simulation", "approved_aggregate")
            or not isinstance(source.get("artifacts"), list) or not source["artifacts"]
            or not all(file_matches(root, ref) for ref in source["artifacts"])):
        return False, False, "source_provenance_unverified"
    if source["source_kind"] == "approved_aggregate" and source.get("data_level") != "aggregate":
        return False, False, "source_data_permission_unverified"
    receipt = read_verified_json(root, evidence.get("runtime_receipt"))
    if (not isinstance(receipt, dict) or receipt.get("schema_version") != "b100.runtime_receipt.v1"
            or not isinstance(arm.get("arm_id"), str) or not arm["arm_id"]
            or receipt.get("group_id") != sample["group_id"] or receipt.get("arm_id") != arm.get("arm_id")
            or not isinstance(receipt.get("run_id"), str) or not receipt["run_id"]
            or receipt.get("backend") != "carla" or receipt.get("server") != "10.128.131.169"
            or receipt.get("gpu_uuid") != GPU_UUID or receipt.get("container") != "xfs-grad-trajectory169-gpu4-v2"
            or receipt.get("operator_lock") != GPU_LOCK or receipt.get("lock_held") is not True
            or receipt.get("physics_dt_s") != cfg["physics_dt_s"]
            or receipt.get("common_signature_sha256") != signature_hash(arm.get("common_signature", {}))
            or not isinstance(receipt.get("config_sha256"), str) or not HEX64.fullmatch(receipt["config_sha256"])
            or not file_matches(root, receipt.get("config")) or receipt["config"].get("sha256") != receipt["config_sha256"]
            or not isinstance(receipt.get("source_commit"), str) or not re.fullmatch(r"[0-9a-f]{40}", receipt["source_commit"])
            or not file_matches(root, receipt.get("source_package"))
            or not isinstance(receipt.get("gpu_evidence"), dict)):
        return False, False, "runtime_provenance_unverified"
    config = read_verified_json(root, receipt["config"])
    if (not isinstance(config, dict) or config.get("schema_version") != "b100.frozen_config.v1"
            or config.get("common_signature") != arm.get("common_signature")):
        return False, False, "runtime_config_content_unverified"
    for phase in ("before", "during", "after"):
        snapshot = read_verified_json(root, receipt.get("gpu_evidence", {}).get(phase))
        if (not isinstance(snapshot, dict) or snapshot.get("phase") != phase
                or snapshot.get("run_id") != receipt["run_id"] or snapshot.get("gpu_uuid") != GPU_UUID):
            return False, False, "gpu_phase_evidence_unverified"
        if phase == "during" and (not isinstance(snapshot.get("renderer_pid"), int) or snapshot["renderer_pid"] <= 0):
            return False, False, "renderer_attribution_unverified"
        if phase == "before" and (snapshot.get("lock_checked") is not True or snapshot.get("ports_checked") is not True):
            return False, False, "resource_preflight_unverified"
        if phase == "after" and snapshot.get("cleanup_verified") is not True:
            return False, False, "resource_cleanup_unverified"
    quality = receipt.get("quality") == "Epic" and receipt.get("official_sensors") is True
    if not quality and receipt.get("degraded_visual_audit") is not True:
        return False, False, "degraded_visual_condition_undeclared"
    return True, quality, "structured_provenance_precheck"


def input_manifest(arm, sample, root):
    manifest = read_verified_json(root, arm.get("evidence", {}).get("input_manifest"))
    if (not isinstance(manifest, dict) or manifest.get("schema_version") != "b100.actual_input_manifest.v1"
            or manifest.get("group_id") != sample["group_id"] or manifest.get("arm_id") != arm.get("arm_id")
            or not isinstance(manifest.get("role_inputs"), list) or not isinstance(manifest.get("predictor_inputs"), list)):
        return None
    return manifest


def frozen_implementation(arm, actor, root):
    receipt = read_verified_json(root, arm.get("evidence", {}).get("runtime_receipt"))
    if not isinstance(receipt, dict):
        return None
    config = read_verified_json(root, receipt.get("config"))
    package = read_verified_json(root, receipt.get("source_package"))
    policies = config.get("pure_visual_policy") if isinstance(config, dict) else None
    settings = policies.get(actor) if isinstance(policies, dict) else None
    sources = package.get("source_file_sha256") if isinstance(package, dict) else None
    source_refs = package.get("source_files") if isinstance(package, dict) else None
    if (not isinstance(settings, dict) or not isinstance(sources, dict) or not isinstance(source_refs, dict)
            or package.get("schema_version") != "b100.source_package_manifest.v1"
            or settings.get("parser_version") != PARSER_VERSION or settings.get("adapter_sha256") != PARSER_SOURCE_SHA256
            or settings.get("scheduler_version") != SCHEDULER_VERSION or settings.get("scheduler_sha256") != SCHEDULER_SOURCE_SHA256
            or sources.get("src/trajectory_game/role_vision_adapter.py") != PARSER_SOURCE_SHA256
            or sources.get("src/trajectory_game/scheduler.py") != SCHEDULER_SOURCE_SHA256
            or any(not isinstance(source_refs.get(name), dict) or source_refs[name].get("sha256") != expected
                   or not file_matches(root, source_refs[name]) for name, expected in (
                       ("src/trajectory_game/role_vision_adapter.py", PARSER_SOURCE_SHA256),
                       ("src/trajectory_game/scheduler.py", SCHEDULER_SOURCE_SHA256)))):
        return None
    return settings


def parse_pure_visual_action(raw, choices):
    try:
        value = json.loads(raw)
        return value["action"] if set(value) == {"action"} and value["action"] in choices else None
    except (ValueError, TypeError, KeyError):
        return None


def model_decision_consistent(decision):
    parsed = parse_pure_visual_action(decision.get("raw_output"), decision.get("candidates", []))
    if decision.get("valid") is True:
        return parsed is not None and decision.get("output") == parsed
    if decision.get("valid") is False:
        return parsed is None and decision.get("output") not in decision.get("candidates", [])
    return False


def numeric_mapping(value, allowed, required=()):
    return (isinstance(value, dict) and set(required).issubset(value) and set(value).issubset(allowed)
            and all(finite(v) for v in value.values()))


def valid_control_value(value):
    if type(value) is bool:
        return True
    if type(value) is int:
        return finite(value)
    if type(value) is float:
        return math.isfinite(value)
    if isinstance(value, (list, tuple)):
        return bool(value) and all(valid_control_value(item) for item in value)
    if isinstance(value, dict):
        return bool(value) and all(isinstance(key, str) and key and valid_control_value(item) for key, item in value.items())
    return False


def valid_control_map(value):
    if not isinstance(value, dict) or not valid_control_value(value):
        return False
    if any(key in value and type(value[key]) is not bool for key in ("jump", "hand_brake", "reverse", "manual_gear_shift")):
        return False
    if "gear" in value and type(value["gear"]) is not int:
        return False
    bounds = {"throttle": (0.0, 1.0), "brake": (0.0, 1.0), "steer": (-1.0, 1.0)}
    if any(key in value and (not finite(value[key]) or not lower <= value[key] <= upper)
           for key, (lower, upper) in bounds.items()):
        return False
    if any(key in value and (not finite(value[key]) or value[key] < 0) for key in ("speed_mps", "speed")):
        return False
    if "direction_sl" in value:
        direction = value["direction_sl"]
        if (not isinstance(direction, (list, tuple)) or len(direction) != 2
                or not all(finite(x) and -1.0 <= x <= 1.0 for x in direction)):
            return False
    return True


def control_structure_matches(expected, actual, allow_extra=False):
    if isinstance(expected, dict):
        return (isinstance(actual, dict) and (set(expected).issubset(actual) if allow_extra else set(expected) == set(actual))
                and all(control_structure_matches(value, actual[key], allow_extra) for key, value in expected.items()))
    if isinstance(expected, (list, tuple)):
        return (isinstance(actual, (list, tuple)) and len(expected) == len(actual)
                and all(control_structure_matches(a, b, allow_extra) for a, b in zip(expected, actual)))
    return type(expected) is type(actual) and type(expected) in (bool, int, float)


def forward_gears_match(expected, actual):
    if not isinstance(expected, dict) or not isinstance(actual, dict):
        return False
    requested, observed = expected.get("gear"), actual.get("gear")
    if requested is None and observed is None:
        return True
    if requested is not None and (type(requested) is not int or not finite(requested)):
        return False
    if type(observed) is not int or not finite(observed) or observed <= 0:
        return False
    if expected.get("manual_gear_shift", False):
        return requested is not None and requested > 0 and requested == observed
    return requested is None or requested >= 0


def typed_controls_match(expected, actual, tolerance=1e-5, *, allow_extra=False, automatic_gear=False):
    if (not valid_control_map(expected) or not valid_control_map(actual)
            or not control_structure_matches(expected, actual, allow_extra)):
        return False
    if "manual_gear_shift" in expected and type(expected["manual_gear_shift"]) is not bool:
        return False
    if automatic_gear and not forward_gears_match(expected, actual):
        return False
    skip_gear = automatic_gear and "gear" in expected and not expected.get("manual_gear_shift", False)
    def equal(first, second):
        if isinstance(first, dict):
            return all((skip_gear and first is expected and key == "gear") or equal(value, second[key]) for key, value in first.items())
        if isinstance(first, (list, tuple)):
            return all(equal(a, b) for a, b in zip(first, second))
        if type(first) is float:
            return abs(first - second) <= tolerance
        return first == second
    return equal(expected, actual)


def issued_readback_matches(expected, actual, native, road_axes_reference=None, tolerance=1e-5):
    """Compare commands to native Walker observations, or typed vehicle readback."""
    if not isinstance(expected, dict) or "direction_sl" not in expected:
        return typed_controls_match(expected, actual, tolerance, allow_extra=True, automatic_gear=True)
    required = {"speed_mps", "heading_rad", "direction_sl", "jump"}
    if (set(expected) != required or not isinstance(actual, dict) or not required.issubset(actual)
            or not valid_control_map(expected) or not valid_control_map(actual)
            or not isinstance(native, dict) or not isinstance(native.get("control_values"), dict)
            or not isinstance(native.get("conversion"), dict)):
        return False
    raw, conversion = native["control_values"], native["conversion"]
    world, road = raw.get("world_direction_xyz"), raw.get("road_direction_sl")
    axes, reference = conversion.get("road_axes_xy"), conversion.get("heading_reference_rad")
    def vector(value, length):
        return (isinstance(value, (list, tuple)) and len(value) == length
                and all(type(number) is float and math.isfinite(number) for number in value))
    if (not vector(world, 3) or not vector(road, 2) or not isinstance(axes, (list, tuple)) or len(axes) != 2
            or not all(vector(axis, 2) for axis in axes) or type(reference) is not float or not math.isfinite(reference)
            or not isinstance(road_axes_reference, (list, tuple)) or len(road_axes_reference) != 2
            or not all(vector(axis, 2) for axis in road_axes_reference)
            or type(expected.get("heading_rad")) is not float or type(actual.get("heading_rad")) is not float
            or type(raw.get("speed_mps")) is not float or not math.isfinite(raw["speed_mps"])
            or type(raw.get("jump")) is not bool):
        return False
    close = lambda a, b: abs(a - b) <= tolerance
    if (not all(close(axes[i][j], road_axes_reference[i][j]) for i in range(2) for j in range(2))
            or not close(math.hypot(*axes[0]), 1.0) or not close(math.hypot(*axes[1]), 1.0)
            or not close(sum(a * b for a, b in zip(*axes)), 0.0)
            or not close(axes[0][0] * axes[1][1] - axes[0][1] * axes[1][0], 1.0)
            or not close(world[2], 0.0)
            or not all(close(road[i], world[0] * axes[i][0] + world[1] * axes[i][1]) for i in range(2))
            or math.hypot(*road) <= tolerance or not close(reference, expected["heading_rad"])):
        return False
    vector_values = {key: expected[key] for key in ("speed_mps", "direction_sl", "jump")}
    projected_values = {"speed_mps": raw["speed_mps"], "direction_sl": road, "jump": raw["jump"]}
    actual_values = {key: actual[key] for key in vector_values}
    if (not typed_controls_match(vector_values, projected_values, tolerance)
            or not typed_controls_match(projected_values, actual_values, tolerance)):
        return False
    observed_angle = math.atan2(road[1], road[0])
    if abs(math.remainder(observed_angle - expected["heading_rad"], 2 * math.pi)) > tolerance:
        return False
    converted = reference + math.remainder(observed_angle - reference, 2 * math.pi)
    return close(actual["heading_rad"], converted)


def trusted_road_reference(arm, sample, cfg, root):
    receipt_ref = arm.get("evidence", {}).get("runtime_receipt")
    receipt = read_verified_json(root, receipt_ref)
    if not isinstance(receipt, dict):
        return None
    road_ref = receipt.get("road_reference")
    reference = read_verified_json(root, road_ref)
    if not isinstance(reference, dict) or not isinstance(road_ref, dict) or not isinstance(receipt_ref, dict):
        return None
    identity = {"group_id": sample.get("group_id"), "arm_id": arm.get("arm_id"), "run_id": receipt.get("run_id")}
    anchors = cfg.get("trusted_road_receipts", [])
    anchor = {**identity, "runtime_receipt_sha256": receipt_ref.get("sha256"),
              "road_reference_sha256": road_ref.get("sha256")}
    if (not isinstance(anchors, list) or anchor not in anchors
            or any(not isinstance(value, str) or not value for value in identity.values())
            or any(receipt.get(key) != value for key, value in identity.items())
            or receipt.get("road_reference_source") != "carla_world_json"
            or receipt.get("road_reference_capture_phase") != "route_initialization"
            or not isinstance(reference.get("map"), str) or not reference["map"]
            or type(reference.get("first_native_frame")) is not int
            or not isinstance(arm.get("frames"), list) or not arm["frames"] or not isinstance(arm["frames"][0], dict)
            or type(arm["frames"][0].get("native_frame")) is not int
            or arm["frames"][0]["native_frame"] != reference["first_native_frame"]):
        return None
    origin, yaw, axes = reference.get("origin_xyz_m"), reference.get("yaw_rad"), reference.get("axes")
    def vector(value, length):
        return isinstance(value, (list, tuple)) and len(value) == length and all(type(x) is float and math.isfinite(x) for x in value)
    if (not vector(origin, 3) or type(yaw) is not float or not math.isfinite(yaw)
            or not isinstance(axes, (list, tuple)) or len(axes) != 2 or not all(vector(axis, 2) for axis in axes)):
        return None
    calculated = ((math.cos(yaw), math.sin(yaw)), (-math.sin(yaw), math.cos(yaw)))
    if any(abs(axes[i][j] - calculated[i][j]) > 1e-5 for i in range(2) for j in range(2)):
        return None
    return axes


def adapter_feedback_matches(record, actor, frame, native, command_id, actor_key, frame_key):
    return (isinstance(record, dict) and record.get(actor_key) == actor
            and type(record.get(frame_key)) is int and record[frame_key] == frame
            and type(record.get("readback_native_frame")) is int and record["readback_native_frame"] == native
            and record.get("adapter_pending_command_id") == command_id
            and record.get("adapter_associated_command_id") == command_id
            and record.get("association_source") == "adapter_pending_attribution"
            and record.get("control_readback_source") == "carla_get_control"
            and "native_command_id" in record and record["native_command_id"] is None
            and record.get("native_command_id_status") == "unknown")


def adjacent_native_frames(frames, first, second):
    earlier, later = frames[first].get("native_frame"), frames[second].get("native_frame")
    return type(earlier) is int and type(later) is int and later == earlier + 1


def visual_fields_valid(fields):
    required = {"images", "own_state", "own_goal", "candidates"}
    optional = {"own_action_state", "executed_action_history", "recent_choices", "camera_parameters", "action_contract"}
    if not isinstance(fields, dict) or not required.issubset(fields) or not set(fields).issubset(required | optional):
        return False
    if not numeric_mapping(fields["own_state"], {"x_m", "y_m", "vx_mps", "vy_mps", "speed_mps", "heading_rad"}, {"x_m", "y_m"}):
        return False
    if not numeric_mapping(fields["own_goal"], {"x_m", "y_m", "radius_m"}, {"x_m", "y_m"}):
        return False
    if not isinstance(fields["candidates"], list) or not fields["candidates"] or any(x not in ACTION_NAMES for x in fields["candidates"]):
        return False
    if not isinstance(fields["images"], list) or not fields["images"]:
        return False
    for image in fields["images"]:
        if (not isinstance(image, dict) or set(image) != {"capture_frame", "available_frame", "sha256"}
                or not isinstance(image["capture_frame"], int) or not isinstance(image["available_frame"], int)
                or not isinstance(image["sha256"], str) or not HEX64.fullmatch(image["sha256"])):
            return False
    if "recent_choices" in fields and (not isinstance(fields["recent_choices"], list) or any(x not in ACTION_NAMES for x in fields["recent_choices"])):
        return False
    if "camera_parameters" in fields and not numeric_mapping(fields["camera_parameters"], {"height_m", "yaw_deg", "pitch_deg", "fov_deg", "width", "height"}):
        return False
    if "action_contract" in fields and not numeric_mapping(fields["action_contract"], {"query_period_frames", "reaction_delay_frames", "control_period_frames", "side_step_distance_m", "side_step_radius_m"}):
        return False
    def action_event(value):
        allowed = {"actor", "event_id", "intent_id", "sequence", "origin", "action", "phase", "duration_s", "speed_mps", "goal_distance_m",
                   "proposed_frame", "effective_frame", "readback_frame", "end_frame", "scheduled_frame"}
        if not isinstance(value, dict) or not set(value).issubset(allowed):
            return False
        for key, val in value.items():
            if key == "action" and val not in ACTION_NAMES:
                return False
            if key == "phase" and val not in ("pending", "awaiting_readback", "executing", "stopped", "arrived", "blocked", "interrupted"):
                return False
            if key in ("actor", "event_id", "intent_id") and (not isinstance(val, str) or not val):
                return False
            if key == "origin" and val not in ("policy_submission", "initialization"):
                return False
            if key == "sequence" and (type(val) is not int or val < 0):
                return False
            if key.endswith("_frame") and val is not None and (not isinstance(val, int) or isinstance(val, bool)):
                return False
            if key in ("duration_s", "speed_mps", "goal_distance_m") and not finite(val):
                return False
        return True
    if "own_action_state" in fields and not action_event(fields["own_action_state"]):
        return False
    if "executed_action_history" in fields and (not isinstance(fields["executed_action_history"], list) or not all(action_event(x) for x in fields["executed_action_history"])):
        return False
    return True


def memory_temporal_error(fields, actor, decision_frame):
    """Detect known future, cross-role, or inconsistent action-memory claims."""
    if not isinstance(fields, dict):
        return None
    events = []
    if "own_action_state" in fields:
        current = fields["own_action_state"]
        if isinstance(current, dict) and current.get("end_frame") is not None:
            return "current_action_already_ended"
        events.append(current)
    if "executed_action_history" in fields:
        if not isinstance(fields["executed_action_history"], list):
            return "invalid_action_memory_history"
        events.extend(fields["executed_action_history"])
    for event in events:
        if not isinstance(event, dict):
            return "invalid_action_memory_event"
        if "actor" in event and event["actor"] != actor:
            return "action_memory_actor_mismatch"
        times = {}
        for key in ("proposed_frame", "effective_frame", "readback_frame", "end_frame"):
            value = event.get(key)
            if value is not None:
                if not isinstance(value, int) or isinstance(value, bool):
                    return "invalid_action_memory_frame"
                if value > decision_frame:
                    return "future_action_memory_event"
                times[key] = value
        if "proposed_frame" in times and times["proposed_frame"] >= decision_frame:
            return "action_memory_proposed_not_before_decision"
        if event.get("origin") == "initialization" and (event.get("proposed_frame") is not None or event.get("effective_frame") != 0):
            return "invalid_initialization_action_time"
        if (event.get("origin") == "policy_submission" and "proposed_frame" in times and "effective_frame" in times
                and times["effective_frame"] <= times["proposed_frame"]):
            return "action_memory_effective_not_after_proposal"
        ordered = [times[key] for key in ("proposed_frame", "effective_frame", "readback_frame", "end_frame") if key in times]
        if ordered != sorted(ordered):
            return "action_memory_time_order_mismatch"
        scheduled = event.get("scheduled_frame")
        if scheduled is not None and (not isinstance(scheduled, int) or isinstance(scheduled, bool)
                                      or ("proposed_frame" in times and scheduled <= times["proposed_frame"])):
            return "invalid_scheduled_action_frame"
        if event.get("phase") == "pending" and any(event.get(k) is not None for k in ("effective_frame", "readback_frame", "end_frame")):
            return "pending_action_claimed_as_executed"
        if event.get("phase") == "awaiting_readback" and any(event.get(k) is not None for k in ("readback_frame", "end_frame")):
            return "awaiting_action_claimed_as_read_back_or_ended"
    return None


def render_visual_prompt(actor, frame, fields):
    payload = {"actor": actor, "decision_frame": frame, "fields": fields}
    return "b100.visual_prompt.v1\n" + json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def verify_visual_request(decision, arm, sample, root, manifest):
    ref = {"path": decision.get("request_path"), "sha256": decision.get("request_sha256")}
    request = read_verified_json(root, ref)
    if not isinstance(request, dict) or manifest is None:
        return False
    actor, frame = decision["actor"], decision["decision_frame"]
    if (set(request) != {"schema_version", "actor", "decision_frame", "model", "prompt_version", "fields", "prompt"}
            or request.get("schema_version") != "b100.actual_role_request.v1"
            or request.get("prompt_version") != "b100.visual_prompt.v1"
            or request.get("actor") != actor or request.get("decision_frame") != frame
            or request.get("model") != arm["common_signature"].get("models", {}).get(actor)
            or not visual_fields_valid(request.get("fields"))
            or memory_temporal_error(request.get("fields"), actor, frame)):
        return False
    fields = request["fields"]
    images = [{"capture_frame": x["capture_frame"], "available_frame": x["available_frame"], "sha256": x["sha256"]} for x in decision["images"]]
    if (set(decision["input_fields"]) != set(fields) or fields["images"] != images
            or fields["candidates"] != decision["candidates"] or request["prompt"] != render_visual_prompt(actor, frame, fields)):
        return False
    prompt_hash = sha256(request["prompt"].encode("utf-8")).hexdigest()
    expected = {"actor": actor, "decision_frame": frame, "model": request["model"], "prompt_version": request["prompt_version"],
                "request_sha256": decision["request_sha256"], "prompt_sha256": prompt_hash, "image_sha256": [x["sha256"] for x in images]}
    return any(event == expected for event in manifest["role_inputs"])


def scheduler_acceptance_matches(submission, actor, proposed, intent_id, action, sequence):
    """Prove acceptance from independently captured before/after scheduler snapshots."""
    if (submission.get("snapshot_source") != "scheduler_pre_post_submit"
            or submission.get("status_source") != "snapshot_delta"
            or submission.get("status") != "accepted" or submission.get("accepted") is not True
            or type(sequence) is not int or sequence <= 0):
        return False
    before, after = submission.get("before"), submission.get("after")
    if not isinstance(before, dict) or not isinstance(after, dict):
        return False
    if any(snap.get("actor_id") != actor or type(snap.get("frame")) is not int
           or snap.get("frame") != proposed or not isinstance(snap.get("pending_intents"), list)
           or not isinstance(snap.get("active_intent"), dict) for snap in (before, after)):
        return False
    def identical(first, second):
        try:
            return json.dumps(first, sort_keys=True, separators=(",", ":"), allow_nan=False) == json.dumps(
                second, sort_keys=True, separators=(",", ":"), allow_nan=False)
        except (TypeError, ValueError):
            return False
    old_pending, new_pending = before["pending_intents"], after["pending_intents"]
    if (not identical(before["active_intent"], after["active_intent"])
            or len(new_pending) != len(old_pending) + 1
            or not identical(old_pending, new_pending[:-1])):
        return False
    active_record = before["active_intent"]
    active = active_record.get("intent")
    prior_intents = [active] + [item.get("intent") if isinstance(item, dict) else None for item in old_pending]
    if (type(active_record.get("activated_frame")) is not int
            or not 0 <= active_record["activated_frame"] <= proposed
            or type(active_record.get("age_frames")) is not int
            or active_record["age_frames"] != proposed - active_record["activated_frame"]
            or any(not isinstance(item, dict) or item.get("actor_id") != actor
                   or not isinstance(item.get("intent_id"), str) or not item["intent_id"]
                   or item.get("action") not in ACTION_NAMES
                   or type(item.get("proposed_frame")) is not int or not 0 <= item["proposed_frame"] <= proposed
                   or type(item.get("sequence")) is not int or not 0 <= item["sequence"] < sequence
                   for item in prior_intents)
            or any(not isinstance(item, dict) or type(item.get("eligible_frame")) is not int
                   or item["eligible_frame"] <= proposed or type(item.get("delay_frames")) is not int
                   or item["delay_frames"] < 1 for item in old_pending)):
        return False
    prior_sequences = [item["sequence"] for item in prior_intents]
    if any(a >= b for a, b in zip(prior_sequences, prior_sequences[1:])):
        return False
    added = new_pending[-1]
    intent = added.get("intent") if isinstance(added, dict) else None
    if (not isinstance(intent, dict) or intent.get("actor_id") != actor
            or intent.get("intent_id") != intent_id or intent.get("action") != action
            or type(intent.get("sequence")) is not int or intent["sequence"] != sequence
            or type(intent.get("proposed_frame")) is not int or intent["proposed_frame"] != proposed
            or type(added.get("delay_frames")) is not int or added["delay_frames"] < 1
            or type(added.get("eligible_frame")) is not int
            or added["eligible_frame"] != proposed + added["delay_frames"]
            or type(submission.get("eligible_frame")) is not int
            or submission["eligible_frame"] != added["eligible_frame"]):
        return False
    return True


def verify_policy_origins(events, identity, capture, arm, sample, root):
    policy_events = [event for event in events if event["origin"] == "policy_submission"]
    if not policy_events:
        return True
    policy = read_verified_json(root, capture.get("policy_decisions"))
    scheduler = read_verified_json(root, capture.get("scheduler_submissions"))
    if (not isinstance(policy, dict) or policy.get("schema_version") != "b100.role_policy_decisions.v1"
            or not isinstance(scheduler, dict) or scheduler.get("schema_version") != "b100.role_scheduler_submissions.v1"
            or any(policy.get(key) != value or scheduler.get(key) != value for key, value in identity.items())
            or not isinstance(policy.get("records"), list) or not isinstance(scheduler.get("records"), list)
            or capture.get("model_decisions_sha256") != arm.get("evidence", {}).get("decisions", {}).get("sha256")
            or capture.get("input_manifest_sha256") != arm.get("evidence", {}).get("input_manifest", {}).get("sha256")):
        return False
    receipt = read_verified_json(root, arm.get("evidence", {}).get("runtime_receipt"))
    config = read_verified_json(root, receipt.get("config")) if isinstance(receipt, dict) else None
    manifest = input_manifest(arm, sample, root)
    actor, at = identity["actor"], identity["decision_frame"]
    settings = frozen_implementation(arm, actor, root)
    if (not isinstance(settings, dict) or type(settings.get("decision_start_frame")) is not int
            or settings["decision_start_frame"] < 0 or not finite(settings.get("stop_speed_epsilon_mps"))
            or settings["stop_speed_epsilon_mps"] < 0):
        return False
    for event in policy_events:
        proposed, intent_id, action, sequence = event["proposed_frame"], event["intent_id"], event["action"], event.get("sequence")
        calls = [record for record in policy["records"] if isinstance(record, dict)
                 and record.get("actor") == actor and type(record.get("frame")) is int
                 and record.get("frame") == proposed and record.get("intent_id") == intent_id]
        submissions = [record for record in scheduler["records"] if isinstance(record, dict)
                       and record.get("actor") == actor and type(record.get("submit_frame")) is int
                       and record.get("submit_frame") == proposed and record.get("intent_id") == intent_id]
        if len(calls) != 1 or len(submissions) != 1:
            return False
        call, submission = calls[0], submissions[0]
        eligible = submission.get("eligible_frame")
        if (type(sequence) is not int or sequence <= 0
                or type(call.get("sequence")) is not int or call["sequence"] != sequence
                or type(submission.get("sequence")) is not int or submission["sequence"] != sequence
                or call.get("policy_called") is not True or call.get("action") != action or type(call.get("proposed_frame")) is not int
                or call.get("proposed_frame") != proposed
                or type(call.get("model_queried")) is not bool or submission.get("action") != action
                or not scheduler_acceptance_matches(submission, actor, proposed, intent_id, action, sequence)):
            return False
        if event["phase"] == "pending":
            if eligible <= at or ("scheduled_frame" in event and eligible != event["scheduled_frame"]):
                return False
        elif type(event.get("effective_frame")) is not int or eligible > event["effective_frame"]:
            return False
        record = call.get("decision_record")
        if (not isinstance(record, dict) or record.get("actor") != actor or type(record.get("frame")) is not int
                or record["frame"] != proposed or not isinstance(record.get("candidates"), list)
                or not isinstance(record.get("intent"), dict)):
            return False
        candidates = record["candidates"]
        if (not candidates or any(not isinstance(item, dict) or not isinstance(item.get("candidate_id"), str)
                                  or not item["candidate_id"] or item.get("action") not in ACTION_NAMES for item in candidates)
                or len({item["candidate_id"] for item in candidates}) != len(candidates)):
            return False
        chosen = [item for item in candidates if item["candidate_id"] == record.get("selected_candidate_id")]
        intent = record["intent"]
        if (len(chosen) != 1 or chosen[0]["action"] != action or intent.get("actor_id") != actor
                or intent.get("intent_id") != intent_id or type(intent.get("sequence")) is not int
                or intent["sequence"] != sequence or intent.get("action") != action):
            return False
        actual_queries = [decision for decision in arm["decisions"] if decision.get("actor") == actor and decision.get("decision_frame") == proposed]
        source = call.get("action_source")
        queried = None
        if call["model_queried"]:
            if (type(call.get("model_query_frame")) is not int or call.get("model_query_frame") != proposed
                    or not isinstance(call.get("request_sha256"), str)
                    or len(actual_queries) != 1 or actual_queries[0].get("request_sha256") != call["request_sha256"]
                    or not verify_visual_request(actual_queries[0], arm, sample, root, manifest)
                    or not model_decision_consistent(actual_queries[0])):
                return False
            queried = actual_queries[0]
        elif call.get("model_query_frame") is not None or call.get("request_sha256") is not None or actual_queries:
            return False
        if source == "model_query":
            if (queried is None or queried.get("valid") is not True or queried.get("output") != action
                    or action not in queried.get("candidates", []) or proposed < settings["decision_start_frame"]
                    or arm["frames"][proposed]["execution"][actor].get("own_task_status") in ("complete", "terminated", None)):
                return False
        elif source == "cached_model":
            earlier = [item for item in arm["decisions"] if item.get("actor") == actor
                       and type(item.get("decision_frame")) is int and item["decision_frame"] < proposed]
            cache_frame, cache_hash = call.get("cached_query_frame"), call.get("cached_request_sha256")
            cache = [item for item in earlier if item["decision_frame"] == cache_frame and item.get("request_sha256") == cache_hash]
            if (queried is not None or type(cache_frame) is not int or not earlier or len(cache) != 1
                    or max(item["decision_frame"] for item in earlier) != cache_frame
                    or cache_frame < settings["decision_start_frame"]
                    or arm["frames"][proposed]["execution"][actor].get("own_task_status") in ("complete", "terminated", None)
                    or cache[0].get("valid") is not True or cache[0].get("output") != action
                    or action not in cache[0].get("candidates", []) or not verify_visual_request(cache[0], arm, sample, root, manifest)
                    or not model_decision_consistent(cache[0])):
                return False
        elif source in ("fallback_before_start", "fallback_terminal", "fallback_invalid_model"):
            if not 0 <= proposed < len(arm["frames"]):
                return False
            frame = arm["frames"][proposed]
            state = frame["states"][actor]
            speed = math.hypot(state["vx"], state["vy"])
            if (not finite(call.get("own_speed_mps")) or abs(call["own_speed_mps"] - speed) > 1e-5
                    or action != ("STOP" if speed > settings["stop_speed_epsilon_mps"] else "WAIT")
                    or not isinstance(call.get("task_status"), str) or not call["task_status"]
                    or frame["execution"][actor].get("own_task_status") != call.get("task_status")):
                return False
            if source == "fallback_before_start" and (queried is not None or proposed >= settings["decision_start_frame"]
                                                       or call.get("task_status") in ("complete", "terminated")):
                return False
            if source == "fallback_terminal" and (queried is not None or call.get("task_status") not in ("complete", "terminated")):
                return False
            if source == "fallback_invalid_model":
                invalid = queried
                if invalid is None:
                    earlier = [item for item in arm["decisions"] if item.get("actor") == actor
                               and type(item.get("decision_frame")) is int and item["decision_frame"] < proposed]
                    cache_frame, cache_hash = call.get("cached_query_frame"), call.get("cached_request_sha256")
                    cached = [item for item in earlier if item["decision_frame"] == cache_frame and item.get("request_sha256") == cache_hash]
                    if (type(cache_frame) is not int or not earlier or len(cached) != 1
                            or max(item["decision_frame"] for item in earlier) != cache_frame
                            or cache_frame < settings["decision_start_frame"]
                            or not verify_visual_request(cached[0], arm, sample, root, manifest)
                            or not model_decision_consistent(cached[0])):
                        return False
                    invalid = cached[0]
                if (invalid.get("valid") is not False or invalid.get("output") in invalid.get("candidates", [])
                        or proposed < settings["decision_start_frame"] or call.get("task_status") in ("complete", "terminated")):
                    return False
        else:
            return False
    return True


def verify_captured_policy_call(call, submission, actor, frame, arm, sample, root):
    if (not isinstance(call, dict) or call.get("actor") != actor or call.get("frame") != frame
            or call.get("policy_called") is not True or call.get("intent_id") != submission.get("intent_id")
            or type(call.get("sequence")) is not int or call["sequence"] != submission.get("sequence")
            or call.get("action") != submission.get("action") or type(call.get("model_queried")) is not bool):
        return False
    record = call.get("decision_record")
    if (not isinstance(record, dict) or record.get("actor") != actor or record.get("frame") != frame
            or not isinstance(record.get("candidates"), list) or not isinstance(record.get("intent"), dict)):
        return False
    choices = record["candidates"]
    if any(not isinstance(item, dict) for item in choices):
        return False
    selected = [item for item in choices if item.get("candidate_id") == record.get("selected_candidate_id")]
    intent = record["intent"]
    if (len(selected) != 1 or selected[0].get("action") != call["action"]
            or intent.get("actor_id") != actor or intent.get("intent_id") != call["intent_id"]
            or type(intent.get("sequence")) is not int or intent["sequence"] != call["sequence"]
            or intent.get("action") != call["action"]):
        return False
    manifest = input_manifest(arm, sample, root)
    if call.get("action_source") in ("model_query", "cached_model"):
        settings = frozen_implementation(arm, actor, root)
        if (not isinstance(settings, dict) or type(settings.get("decision_start_frame")) is not int
                or settings["decision_start_frame"] < 0 or frame < settings["decision_start_frame"]
                or not 0 <= frame < len(arm["frames"])):
            return False
        task = arm["frames"][frame]["execution"][actor].get("own_task_status")
        if not isinstance(task, str) or not task or task in ("complete", "terminated"):
            return False
    if call.get("action_source") == "cached_model" and call["model_queried"] is False:
        earlier = [item for item in arm["decisions"] if item.get("actor") == actor
                   and type(item.get("decision_frame")) is int and item["decision_frame"] < frame]
        cache_frame, cache_hash = call.get("cached_query_frame"), call.get("cached_request_sha256")
        matches = [item for item in earlier if item["decision_frame"] == cache_frame and item.get("request_sha256") == cache_hash]
        if (call.get("model_query_frame") is not None or call.get("request_sha256") is not None
                or type(cache_frame) is not int or not earlier or len(matches) != 1
                or max(item["decision_frame"] for item in earlier) != cache_frame
                or cache_frame < settings["decision_start_frame"]):
            return False
        decision = matches[0]
    elif call.get("action_source") == "model_query" and call["model_queried"] is True:
        matches = [item for item in arm["decisions"] if item.get("actor") == actor and item.get("decision_frame") == frame
                   and item.get("request_sha256") == call.get("request_sha256")]
        if len(matches) != 1 or call.get("model_query_frame") != frame:
            return False
        decision = matches[0]
    elif call.get("action_source") in ("fallback_before_start", "fallback_terminal", "fallback_invalid_model"):
        settings = frozen_implementation(arm, actor, root)
        if (not isinstance(settings, dict) or type(settings.get("decision_start_frame")) is not int
                or not finite(settings.get("stop_speed_epsilon_mps")) or settings["stop_speed_epsilon_mps"] < 0
                or not 0 <= frame < len(arm["frames"])):
            return False
        state = arm["frames"][frame]["states"][actor]
        speed = math.hypot(state["vx"], state["vy"])
        task = arm["frames"][frame]["execution"][actor].get("own_task_status")
        if (not finite(call.get("own_speed_mps")) or abs(call["own_speed_mps"] - speed) > 1e-5
                or not isinstance(task, str) or not task or task != call.get("task_status")
                or call["action"] != ("STOP" if speed > settings["stop_speed_epsilon_mps"] else "WAIT")):
            return False
        source = call["action_source"]
        if source in ("fallback_before_start", "fallback_terminal"):
            if call["model_queried"] or call.get("model_query_frame") is not None or call.get("request_sha256") is not None:
                return False
            return (frame < settings["decision_start_frame"] and task not in ("complete", "terminated")
                    if source == "fallback_before_start" else task in ("complete", "terminated"))
        if frame < settings["decision_start_frame"] or task in ("complete", "terminated"):
            return False
        if call["model_queried"]:
            matches = [item for item in arm["decisions"] if item.get("actor") == actor and item.get("decision_frame") == frame
                       and item.get("request_sha256") == call.get("request_sha256")]
            if len(matches) != 1 or call.get("model_query_frame") != frame:
                return False
            decision = matches[0]
        else:
            earlier = [item for item in arm["decisions"] if item.get("actor") == actor
                       and type(item.get("decision_frame")) is int and item["decision_frame"] < frame]
            cache_frame, cache_hash = call.get("cached_query_frame"), call.get("cached_request_sha256")
            matches = [item for item in earlier if item["decision_frame"] == cache_frame and item.get("request_sha256") == cache_hash]
            if (call.get("model_query_frame") is not None or call.get("request_sha256") is not None
                    or type(cache_frame) is not int or not earlier or len(matches) != 1
                    or max(item["decision_frame"] for item in earlier) != cache_frame):
                return False
            decision = matches[0]
        return (decision.get("valid") is False and model_decision_consistent(decision)
                and verify_visual_request(decision, arm, sample, root, manifest))
    else:
        return False
    return (decision.get("valid") is True and decision.get("output") == call["action"]
            and model_decision_consistent(decision) and verify_visual_request(decision, arm, sample, root, manifest))


def replay_scheduler_advance(post, next_frame):
    next_active = copy.deepcopy(post["active_intent"])
    next_pending = copy.deepcopy(post["pending_intents"])
    due = [item for item in next_pending if item["eligible_frame"] <= next_frame
           and item["intent"]["sequence"] > next_active["intent"]["sequence"]]
    if due:
        chosen = max(due, key=lambda item: item["intent"]["sequence"])
        next_active = {"intent": chosen["intent"], "activated_frame": next_frame, "age_frames": 0}
    next_pending = [item for item in next_pending if item["intent"]["sequence"] > next_active["intent"]["sequence"]]
    next_active["age_frames"] = next_frame - next_active["activated_frame"]
    return {"actor_id": post["actor_id"], "frame": next_frame, "active_intent": next_active, "pending_intents": next_pending}


def verify_activation_frames(events, identity, capture, arm, root, sample=None):
    activated = [event for event in events if event.get("origin") == "policy_submission" and event.get("phase") != "pending"]
    trace = read_verified_json(root, capture.get("scheduler_frames"))
    if (not isinstance(trace, dict) or trace.get("schema_version") != "b100.role_scheduler_frames.v1"
            or any(trace.get(key) != value for key, value in identity.items()) or not isinstance(trace.get("frames"), list)):
        return False
    actor = identity["actor"]
    at = identity["decision_frame"]
    sample = sample if sample is not None else {"group_id": identity.get("group_id")}
    submissions = read_verified_json(root, capture.get("scheduler_submissions"))
    policy_trace = read_verified_json(root, capture.get("policy_decisions"))
    receipt = read_verified_json(root, arm.get("evidence", {}).get("runtime_receipt"))
    config = read_verified_json(root, receipt.get("config")) if isinstance(receipt, dict) else None
    initial_by_actor = config.get("scheduler_initial_intents") if isinstance(config, dict) else None
    initial = initial_by_actor.get(actor) if isinstance(initial_by_actor, dict) else None
    if (frozen_implementation(arm, actor, root) is None or not isinstance(initial, dict)
            or not isinstance(submissions, dict) or submissions.get("schema_version") != "b100.role_scheduler_submissions.v1"
            or any(submissions.get(k) != v for k, v in identity.items())
            or not isinstance(policy_trace, dict) or policy_trace.get("schema_version") != "b100.role_policy_decisions.v1"
            or any(policy_trace.get(k) != v for k, v in identity.items())
            or capture.get("model_decisions_sha256") != arm.get("evidence", {}).get("decisions", {}).get("sha256")
            or capture.get("input_manifest_sha256") != arm.get("evidence", {}).get("input_manifest", {}).get("sha256")
            or not isinstance(policy_trace.get("records"), list)
            or not isinstance(submissions.get("records"), list) or not isinstance(submissions.get("coverage"), list)
            or type(at) is not int or at < 0 or len(trace["frames"]) != at + 1 or len(submissions["coverage"]) != at
            or not isinstance(arm.get("frames"), list) or not isinstance(arm.get("decisions"), list)
            or any(not isinstance(item, dict) for item in arm["decisions"])):
        return False
    def identical(first, second):
        try:
            return json.dumps(first, sort_keys=True, separators=(",", ":"), allow_nan=False) == json.dumps(
                second, sort_keys=True, separators=(",", ":"), allow_nan=False)
        except (TypeError, ValueError):
            return False
    def state(snapshot):
        return {key: snapshot[key] for key in ("actor_id", "frame", "active_intent", "pending_intents")}
    records = submissions["records"]
    if any(not isinstance(row, dict) or row.get("actor") != actor or type(row.get("submit_frame")) is not int
           or not 0 <= row["submit_frame"] < at for row in records):
        return False
    if any(not isinstance(row, dict) or row.get("actor") != actor or type(row.get("frame")) is not int
           or not 0 <= row["frame"] < at for row in policy_trace["records"]):
        return False
    if (not isinstance(trace["frames"][0], dict)
            or not isinstance(trace["frames"][0].get("active_intent"), dict)
            or not identical(trace["frames"][0]["active_intent"].get("intent"), initial)
            or initial.get("actor_id") != actor or type(initial.get("sequence")) is not int or initial["sequence"] != 0
            or initial.get("action") != "WAIT" or trace["frames"][0].get("pending_intents") != []):
        return False
    last_submitted = 0
    for frame, snapshot in enumerate(trace["frames"]):
        if (not isinstance(snapshot, dict) or snapshot.get("actor_id") != actor or type(snapshot.get("frame")) is not int
                or snapshot["frame"] != frame or snapshot.get("capture_phase") != "scheduler_post_advance_pre_decide"
                or not isinstance(snapshot.get("active_intent"), dict) or not isinstance(snapshot.get("pending_intents"), list)
                or frame >= len(arm["frames"]) or not isinstance(arm["frames"][frame], dict)):
            return False
        if frame > 0 and not adjacent_native_frames(arm["frames"], frame - 1, frame):
            return False
        active = snapshot["active_intent"]
        intent = active.get("intent")
        if (not isinstance(intent, dict) or intent.get("actor_id") != actor or type(intent.get("sequence")) is not int
                or intent["sequence"] < 0 or not isinstance(intent.get("intent_id"), str) or not intent["intent_id"]
                or intent.get("action") not in ACTION_NAMES or type(active.get("activated_frame")) is not int
                or not 0 <= active["activated_frame"] <= frame or type(active.get("age_frames")) is not int
                or active["age_frames"] != frame - active["activated_frame"]):
            return False
        executions = arm["frames"][frame].get("execution")
        physical = executions.get(actor) if isinstance(executions, dict) else None
        if not isinstance(physical, dict):
            return False
        if (physical.get("active_intent") != intent["action"] or physical.get("active_intent_id") != intent["intent_id"]
                or type(physical.get("active_intent_sequence")) is not int
                or physical["active_intent_sequence"] != intent["sequence"]):
            return False
        pending = snapshot["pending_intents"]
        sequences = []
        for item in pending:
            candidate = item.get("intent") if isinstance(item, dict) else None
            if (not isinstance(candidate, dict) or candidate.get("actor_id") != actor
                    or type(candidate.get("sequence")) is not int or candidate["sequence"] <= intent["sequence"]
                    or type(item.get("eligible_frame")) is not int or item["eligible_frame"] <= frame
                    or type(item.get("delay_frames")) is not int or item["delay_frames"] < 1):
                return False
            sequences.append(candidate["sequence"])
        if sequences != sorted(set(sequences)):
            return False
        if frame == at:
            break
        coverage = submissions["coverage"][frame]
        calls = [row for row in records if row["submit_frame"] == frame]
        policy_calls = [entry for entry in policy_trace["records"] if entry["frame"] == frame]
        if (not isinstance(coverage, dict) or type(coverage.get("frame")) is not int or coverage["frame"] != frame
                or type(coverage.get("submit_called")) is not bool or len(calls) != int(coverage["submit_called"])
                or len(policy_calls) != len(calls)):
            return False
        if any(item.get("actor") == actor and item.get("decision_frame") == frame for item in arm["decisions"]) and not calls:
            return False
        post = state(snapshot)
        if calls:
            call = calls[0]
            if (call.get("snapshot_source") != "scheduler_pre_post_submit" or call.get("status_source") != "snapshot_delta"
                    or not identical(call.get("before"), post) or not isinstance(call.get("after"), dict)
                    or type(call.get("sequence")) is not int):
                return False
            if call.get("status") == "accepted":
                if (call["sequence"] <= last_submitted
                        or not scheduler_acceptance_matches(call, actor, frame, call.get("intent_id"), call.get("action"), call["sequence"])):
                    return False
                last_submitted = call["sequence"]
            elif (call.get("status") != "no_op" or call.get("accepted") is not False
                  or call["sequence"] > last_submitted or not identical(call["after"], call["before"])):
                return False
            if (len(policy_calls) != 1 or not verify_captured_policy_call(policy_calls[0], call, actor, frame, arm, sample, root)
                    or (call["status"] == "accepted" and (type(policy_calls[0].get("proposed_frame")) is not int
                                                            or policy_calls[0]["proposed_frame"] != frame))):
                return False
            post = call["after"]
        next_frame = frame + 1
        expected = replay_scheduler_advance(post, next_frame)
        try:
            observed_next = state(trace["frames"][next_frame])
        except (KeyError, TypeError):
            return False
        if not identical(expected, observed_next):
            return False
    memory_snapshot = read_verified_json(root, capture.get("snapshot"))
    memory_fields = memory_snapshot.get("fields") if isinstance(memory_snapshot, dict) else None
    current = memory_fields.get("own_action_state") if isinstance(memory_fields, dict) else None
    if current is not None:
        if not isinstance(current, dict):
            return False
        raw = trace["frames"][-1]
        def event_matches(intent):
            return (isinstance(intent, dict) and intent.get("actor_id") == actor
                    and intent.get("intent_id") == current.get("intent_id")
                    and intent.get("action") == current.get("action")
                    and ("sequence" not in current or intent.get("sequence") == current["sequence"])
                    and (intent.get("proposed_frame") == 0 if current.get("origin") == "initialization"
                         else intent.get("proposed_frame") == current.get("proposed_frame")))
        if current.get("phase") == "pending":
            if sum(isinstance(item, dict) and event_matches(item.get("intent"))
                   and ("scheduled_frame" not in current or item.get("eligible_frame") == current["scheduled_frame"])
                   for item in raw["pending_intents"]) != 1:
                return False
        elif (not event_matches(raw["active_intent"].get("intent"))
              or raw["active_intent"].get("activated_frame") != current.get("effective_frame")):
            return False
    for event in activated:
        effective, sequence = event.get("effective_frame"), event.get("sequence")
        if (type(effective) is not int or not 1 <= effective < len(arm["frames"])
                or type(sequence) is not int or sequence <= 0 or not adjacent_native_frames(arm["frames"], effective - 1, effective)):
            return False
        pair = []
        for frame in (effective - 1, effective):
            found = [item for item in trace["frames"] if isinstance(item, dict)
                     and type(item.get("frame")) is int and item["frame"] == frame and item.get("actor_id") == actor]
            if len(found) != 1:
                return False
            snapshot = found[0]
            active = snapshot.get("active_intent")
            intent = active.get("intent") if isinstance(active, dict) else None
            if (snapshot.get("capture_phase") != "scheduler_post_advance_pre_decide"
                    or not isinstance(snapshot.get("pending_intents"), list) or not isinstance(intent, dict)
                    or intent.get("actor_id") != actor or not isinstance(intent.get("intent_id"), str) or not intent["intent_id"]
                    or type(intent.get("sequence")) is not int or intent["sequence"] < 0
                    or type(active.get("activated_frame")) is not int or not 0 <= active["activated_frame"] <= frame
                    or type(active.get("age_frames")) is not int or active["age_frames"] != frame - active["activated_frame"]):
                return False
            pair.append((active, intent))
        previous, current = pair
        if (previous[1]["sequence"] >= sequence or previous[1]["intent_id"] == event["intent_id"]
                or current[0]["activated_frame"] != effective or current[0]["age_frames"] != 0
                or current[1].get("intent_id") != event["intent_id"] or current[1]["sequence"] != sequence
                or current[1].get("action") != event["action"]
                or type(current[1].get("proposed_frame")) is not int
                or current[1]["proposed_frame"] != event["proposed_frame"]):
            return False
    return True


def verify_memory_binding(decision, arm, sample, root, cfg):
    """Check separately captured role memory against an externally anchored run and readbacks."""
    actor, at = decision["actor"], decision["decision_frame"]
    request = read_verified_json(root, {"path": decision.get("request_path"), "sha256": decision.get("request_sha256")})
    receipt_ref = arm.get("evidence", {}).get("runtime_receipt")
    receipt = read_verified_json(root, receipt_ref)
    if not isinstance(request, dict) or not isinstance(receipt, dict):
        return False
    road_axes = trusted_road_reference(arm, sample, cfg, root)
    fields = request.get("fields")
    if not isinstance(fields, dict) or memory_temporal_error(fields, actor, at):
        return False
    memory = {key: fields[key] for key in sorted(MEMORY_FIELDS) if key in fields}
    if not memory:
        return True
    identity = {"group_id": sample["group_id"], "arm_id": arm["arm_id"], "run_id": receipt.get("run_id"),
                "actor": actor, "decision_frame": at}
    anchor = {**identity, "runtime_receipt_sha256": receipt_ref.get("sha256")}
    anchors = cfg.get("trusted_memory_receipts", [])
    if not isinstance(anchors, list) or anchor not in anchors:
        return False
    captures = receipt.get("role_memory_captures")
    if not isinstance(captures, list):
        return False
    matches = [item for item in captures if isinstance(item, dict) and item.get("actor") == actor and item.get("decision_frame") == at]
    if len(matches) != 1:
        return False
    capture = matches[0]
    if capture.get("physics_trace_sha256") != arm.get("evidence", {}).get("physics_trace", {}).get("sha256"):
        return False
    snapshot = read_verified_json(root, capture.get("snapshot"))
    execution = read_verified_json(root, capture.get("execution"))
    if (not isinstance(snapshot, dict) or snapshot.get("schema_version") != "b100.role_memory_snapshot.v1"
            or snapshot.get("capture_phase") != "post_advance_pre_decide" or snapshot.get("fields") != memory
            or not isinstance(execution, dict) or execution.get("schema_version") != "b100.role_memory_execution.v1"
            or any(snapshot.get(key) != value or execution.get(key) != value for key, value in identity.items())):
        return False
    scheduler = snapshot.get("scheduler")
    if not isinstance(scheduler, dict) or not isinstance(scheduler.get("pending"), list):
        return False
    current = memory.get("own_action_state")
    history = memory.get("executed_action_history", [])
    if not isinstance(history, list) or (current is not None and not isinstance(current, dict)):
        return False
    events = ([current] if current is not None else []) + history
    required = {"event_id", "intent_id", "origin", "actor", "action", "phase", "proposed_frame", "effective_frame", "readback_frame", "end_frame"}
    if any(not isinstance(event, dict) or not required.issubset(event) or event.get("actor") != actor
           or not isinstance(event.get("event_id"), str) or not event["event_id"]
           or not isinstance(event.get("intent_id"), str) or not event["intent_id"]
           or event.get("origin") not in ("policy_submission", "initialization") for event in events):
        return False
    if len({event["event_id"] for event in events}) != len(events):
        return False
    if len({event["intent_id"] for event in events}) != len(events):
        return False
    for event in events:
        proposed = event["proposed_frame"]
        if event["origin"] == "policy_submission":
            if not isinstance(proposed, int) or isinstance(proposed, bool) or not 0 <= proposed < at:
                return False
        else:
            config = read_verified_json(root, receipt.get("config"))
            initial = {key: event[key] for key in ("actor", "event_id", "intent_id", "origin", "action", "effective_frame")}
            if (proposed is not None or event.get("effective_frame") != 0 or event.get("phase") == "pending"
                    or not isinstance(config, dict) or not isinstance(config.get("initial_intents"), list)
                    or config["initial_intents"].count(initial) != 1):
                return False
    if any(event.get("phase") in ("pending", "awaiting_readback") or event.get("end_frame") is None for event in history):
        return False
    if not verify_policy_origins(events, identity, capture, arm, sample, root):
        return False
    if not verify_activation_frames(events, identity, capture, arm, root, sample):
        return False
    if current is not None:
        keys = ("event_id", "intent_id", "origin", "actor", "action", "proposed_frame", "effective_frame")
        if "sequence" in current:
            keys += ("sequence",)
        if current.get("phase") == "pending" and "scheduled_frame" in current:
            keys += ("scheduled_frame",)
        possible = scheduler["pending"] if current.get("phase") == "pending" else [scheduler.get("active")]
        if sum(isinstance(item, dict) and all(k in item and item[k] == current.get(k) for k in keys) for item in possible) != 1:
            return False
        if current.get("phase") == "awaiting_readback":
            effective = current.get("effective_frame")
            own_feedback = snapshot.get("own_feedback")
            if (not isinstance(effective, int) or isinstance(effective, bool) or effective != at or at <= 0
                    or not isinstance(own_feedback, dict)
                    or set(own_feedback) != {"actor", "frame", "control_readback", "adapter_associated_command_id",
                                             "adapter_associated_intent_id", "native_command_id", "native_command_id_status"}
                    or own_feedback["actor"] != actor or type(own_feedback["frame"]) is not int or own_feedback["frame"] != at
                    or own_feedback["native_command_id"] is not None or own_feedback["native_command_id_status"] != "unknown"
                    or not adjacent_native_frames(arm["frames"], at - 1, at)):
                return False
            present = arm["frames"][at]["execution"][actor]
            previous = arm["frames"][at - 1]["execution"][actor]
            linked_id = own_feedback["adapter_associated_command_id"]
            linked_intent = own_feedback["adapter_associated_intent_id"]
            if (not isinstance(linked_id, str) or not linked_id or not isinstance(linked_intent, str) or not linked_intent
                    or not adapter_feedback_matches(present, actor, at, arm["frames"][at]["native_frame"], linked_id, "feedback_actor", "readback_frame")
                    or not typed_controls_match(present.get("control_readback"), own_feedback["control_readback"], tolerance=0.0)
                    or present.get("active_intent") != current["action"] or present.get("active_intent_id") != current["intent_id"]
                    or previous.get("issued_actor") != actor or type(previous.get("issued_frame")) is not int
                    or previous["issued_frame"] != at - 1 or type(previous.get("apply_frame")) is not int or previous["apply_frame"] != at
                    or previous.get("issued_command_id") != linked_id or previous.get("issued_intent_id") != linked_intent
                    or linked_intent == current["intent_id"]
                    or not issued_readback_matches(arm["frames"][at - 1]["controls"][actor], present.get("control_readback"),
                                                   present.get("walker_native"), road_axes)):
                return False
            if "speed_mps" in current:
                state = arm["frames"][at]["states"][actor]
                if abs(current["speed_mps"] - math.hypot(state["vx"], state["vy"])) > cfg["prefix_velocity_tolerance_mps"]:
                    return False
    if "recent_choices" in memory:
        choices = memory["recent_choices"]
        previous = [item["output"] for item in sorted(arm["decisions"], key=lambda item: item["decision_frame"])
                    if item.get("actor") == actor and item.get("decision_frame", at) < at and item.get("valid") is True]
        if not isinstance(choices, list) or len(choices) > len(previous) or choices != (previous[-len(choices):] if choices else []):
            return False
    actual_events = execution.get("events")
    if not isinstance(actual_events, list):
        return False
    applied = [event for event in events if event.get("phase") not in ("pending", "awaiting_readback")]
    if len(actual_events) != len(applied):
        return False
    frames = arm["frames"]
    for event in applied:
        record = [item for item in actual_events if isinstance(item, dict) and item.get("event") == event]
        if len(record) != 1:
            return False
        command, feedback = record[0].get("command"), record[0].get("feedback")
        proposed, effective, readback, end = (event.get(key) for key in ("proposed_frame", "effective_frame", "readback_frame", "end_frame"))
        if (not all(isinstance(x, int) and not isinstance(x, bool) for x in (effective, readback))
                or not 0 <= effective <= readback <= at
                or (event["origin"] == "policy_submission" and not proposed < effective)
                or (end is not None and (not isinstance(end, int) or isinstance(end, bool) or not readback <= end <= at))
                or not isinstance(command, dict) or not isinstance(feedback, dict)):
            return False
        status_frame = at if event is current else end
        if not isinstance(status_frame, int) or not 0 <= status_frame < len(frames):
            return False
        state = frames[status_frame]["states"][actor]
        actual_speed = math.hypot(state["vx"], state["vy"])
        if (("speed_mps" in event and abs(event["speed_mps"] - actual_speed) > cfg["prefix_velocity_tolerance_mps"])
                or (event.get("phase") in ("stopped", "arrived") and actual_speed > cfg["stopped_speed_mps"])):
            return False
        issued = command.get("issued_frame")
        if (not isinstance(issued, int) or isinstance(issued, bool) or not effective <= issued < len(frames)
                or command.get("actor") != actor or command.get("event_id") != event["event_id"]
                or command.get("intent_id") != event["intent_id"] or command.get("origin") != event["origin"]
                or not isinstance(command.get("command_id"), str) or not command["command_id"]
                or type(command.get("apply_frame")) is not int or command["apply_frame"] != issued + 1
                or readback != issued + 1 or readback >= len(frames)
                or not adjacent_native_frames(frames, issued, readback)
                or not adapter_feedback_matches(feedback, actor, readback, frames[readback]["native_frame"], command["command_id"], "actor", "frame")
                or not typed_controls_match(command.get("control_values"), frames[issued]["controls"][actor], tolerance=0.0)
                or not typed_controls_match(feedback.get("control_readback"), frames[readback]["execution"][actor]["control_readback"], tolerance=0.0)
                or not issued_readback_matches(command.get("control_values"), feedback.get("control_readback"),
                                               feedback.get("walker_native"), road_axes)):
            return False
        issued_trace = frames[issued]["execution"][actor]
        readback_trace = frames[readback]["execution"][actor]
        if (("direction_sl" in command["control_values"]
             and not typed_controls_match(feedback.get("walker_native"), readback_trace.get("walker_native"), tolerance=0.0))
                or issued_trace.get("issued_actor") != actor or issued_trace.get("issued_event_id") != event["event_id"]
                or issued_trace.get("issued_intent_id") != event["intent_id"]
                or issued_trace.get("issued_command_id") != command["command_id"]
                or type(issued_trace.get("issued_frame")) is not int or issued_trace["issued_frame"] != issued
                or type(issued_trace.get("apply_frame")) is not int or issued_trace["apply_frame"] != readback
                or issued_trace.get("active_intent") != event["action"] or issued_trace.get("active_intent_id") != event["intent_id"]
                or not adapter_feedback_matches(readback_trace, actor, readback, frames[readback]["native_frame"],
                                                command["command_id"], "feedback_actor", "readback_frame")):
            return False
    return True


def longest_true(values):
    best = current = 0
    for value in values:
        current = current + 1 if value else 0
        best = max(best, current)
    return best


def bouts(frames, actor, cfg):
    """Apply B089's hysteresis, minimum duration and path-length convention."""
    mode, start, runs = "stopped", 0, []
    dt = cfg["physics_dt_s"]
    for i, row in enumerate(frames):
        state = row["states"][actor]
        speed = math.hypot(state["vx"], state["vy"])
        new = "moving" if speed >= cfg["moving_speed_mps"] else "stopped" if speed <= cfg["stopped_speed_mps"] else mode
        if new != mode:
            runs.append((mode, start, i - 1))
            mode, start = new, i
    runs.append((mode, start, len(frames) - 1))
    out = []
    for mode, start, end in runs:
        duration = (end - start + 1) * dt
        positions = [(f["states"][actor]["x"], f["states"][actor]["y"]) for f in frames[start:end + 1]]
        distance = sum(math.dist(a, b) for a, b in zip(positions, positions[1:]))
        minimum = cfg["minimum_move_m"]["ego" if actor == "ego" else "other"]
        if duration + 1e-9 >= cfg["minimum_bout_s"] and (mode == "stopped" or distance + 1e-9 >= minimum):
            out.append({"state": mode, "start": start, "end": end, "path_length_m": round(distance, 6)})
    return out


def free_flow_reference(arm, cfg, root, physical):
    ref = arm.get("speed_reference")
    if not isinstance(ref, dict) or ref.get("method") != "matched_free_run_median":
        return None, "matched_reference_missing"
    value, duration = ref.get("speed_mps"), ref.get("window_duration_s")
    if not finite(value) or value < cfg["reference_min_speed_mps"] or not finite(duration) or duration < cfg["reference_window_s"]:
        return None, "reference_speed_or_window_invalid"
    signature = arm.get("common_signature", {})
    if (ref.get("road") != signature.get("road") or not isinstance(signature.get("models"), dict)
            or "ego" not in signature["models"] or ref.get("ego_model") != signature["models"]["ego"]):
        return None, "reference_road_or_model_mismatch"
    if physical:
        payload = read_verified_json(root, ref.get("evidence"))
        if payload is None:
            return None, "reference_evidence_missing"
        try:
            if (payload.get("schema_version") != "b100.free_flow_reference.v1" or payload.get("road") != ref["road"]
                    or payload.get("ego_model") != ref["ego_model"] or payload.get("physics_dt_s") != cfg["physics_dt_s"]
                    or payload.get("median_speed_mps") != value or payload.get("window_duration_s") != duration):
                return None, "reference_evidence_values_mismatch"
            run = read_verified_json(root, payload.get("runtime_receipt"))
            if (not isinstance(run, dict) or run.get("schema_version") != "b100.reference_runtime.v1"
                    or run.get("road") != ref["road"] or run.get("ego_model") != ref["ego_model"]
                    or run.get("physics_dt_s") != cfg["physics_dt_s"] or run.get("condition") != "no_obstacle"
                    or run.get("server") != "10.128.131.169" or run.get("gpu_uuid") != GPU_UUID
                    or run.get("container") != "xfs-grad-trajectory169-gpu4-v2"
                    or run.get("operator_lock") != GPU_LOCK or run.get("lock_held") is not True
                    or not isinstance(run.get("run_id"), str) or not run["run_id"]
                    or run.get("trace_sha256") != payload.get("trace", {}).get("sha256")):
                return None, "reference_runtime_unverified"
            reference_config = read_verified_json(root, run.get("config"))
            if (not isinstance(reference_config, dict) or reference_config.get("road") != ref["road"]
                    or reference_config.get("ego_model") != ref["ego_model"] or reference_config.get("physics_dt_s") != cfg["physics_dt_s"]):
                return None, "reference_config_unverified"
            if not isinstance(run.get("gpu_evidence"), dict):
                return None, "reference_gpu_evidence_unverified"
            for phase in ("before", "during", "after"):
                snapshot = read_verified_json(root, run["gpu_evidence"].get(phase))
                if (not isinstance(snapshot, dict) or snapshot.get("phase") != phase or snapshot.get("run_id") != run["run_id"]
                        or snapshot.get("gpu_uuid") != GPU_UUID or phase == "during" and (not isinstance(snapshot.get("renderer_pid"), int) or snapshot["renderer_pid"] <= 0)):
                    return None, "reference_gpu_evidence_unverified"
                if phase == "before" and (snapshot.get("lock_checked") is not True or snapshot.get("ports_checked") is not True):
                    return None, "reference_preflight_unverified"
                if phase == "after" and snapshot.get("cleanup_verified") is not True:
                    return None, "reference_cleanup_unverified"
            trace = read_verified_json(root, payload.get("trace"))
            start, end = payload["start_frame"], payload["end_frame"]
            if (not isinstance(trace, list) or not isinstance(start, int) or not isinstance(end, int)
                    or start < 0 or end < start or end >= len(trace)
                    or abs((end - start + 1) * cfg["physics_dt_s"] - duration) > 1e-9):
                return None, "reference_trace_window_unverified"
            rows = trace[start:end + 1]
            if any(row["frame"] != i for i, row in enumerate(rows, start)):
                return None, "reference_trace_clock_unverified"
            speeds = [math.hypot(row["states"]["ego"]["vx"], row["states"]["ego"]["vy"]) for row in rows]
            if any(not finite(speed) for speed in speeds) or abs(statistics.median(speeds) - value) > 1e-9:
                return None, "reference_trace_speed_mismatch"
        except (ValueError, OSError, AttributeError, TypeError, KeyError):
            return None, "reference_evidence_invalid"
    return value, "matched_free_run_median"


def observe_target(frames, primary, target, cfg, arm, root, physical):
    """Read evaluator occupancy and physical motion, only through first contact/overlap."""
    terminal = next((i for i, f in enumerate(frames) if any(p["contact"] or p["overlap"] for p in f["pairs"].values())), len(frames) - 1)
    valid = frames[:terminal + 1]
    occ = [f["states"][primary]["in_corridor"] for f in valid]
    dt = cfg["physics_dt_s"]
    if target == "normal_pass":
        return {"observed": not any(occ) and any(not f["states"]["ego"]["front_before_conflict"] for f in valid), "valid_through_frame": terminal}
    if target == "path_entry":
        for i in range(1, len(valid)):
            if not occ[i - 1] and occ[i]:
                j = i
                while j + 1 < len(valid) and occ[j + 1]:
                    j += 1
                a, b = valid[i]["states"][primary], valid[j]["states"][primary]
                displacement = math.dist((a["x"], a["y"]), (b["x"], b["y"]))
                if (j - i + 1) * dt + 1e-9 >= cfg["entry_duration_s"] and displacement + 1e-9 >= cfg["entry_displacement_m"]:
                    return {"observed": True, "entry_frame": i, "displacement_m": round(displacement, 6), "valid_through_frame": terminal}
        return {"observed": False, "valid_through_frame": terminal}
    if target == "risk_recedes":
        non_ego = [actor for actor in valid[0]["states"] if actor != "ego"]
        reference, reference_status = free_flow_reference(arm, cfg, root, physical)
        nclear = math.ceil(cfg["clear_duration_s"] / dt - 1e-9)
        nrun = math.ceil(cfg["recovery_duration_s"] / dt - 1e-9)
        first_occupied = next((i for i, flag in enumerate(occ) if flag), None)
        was_occupied = False
        first_clear = None
        for i, row in enumerate(valid):
            was_occupied |= row["states"][primary]["in_corridor"]
            if not was_occupied or any(row["states"][a]["in_corridor"] for a in non_ego):
                continue
            if i + nclear > len(valid) or any(any(f["states"][a]["in_corridor"] for a in non_ego) for f in valid[i:i + nclear]):
                continue
            if first_clear is None:
                first_clear = i
            risk_rows = valid[first_occupied:i]
            speeds = [math.hypot(f["states"]["ego"]["vx"], f["states"]["ego"]["vy"]) for f in risk_rows]
            stopped = longest_true([f["states"][primary]["in_corridor"] and speed < cfg["recovery_speed_mps"] for f, speed in zip(risk_rows, speeds)]) * dt + 1e-9 >= cfg["minimum_bout_s"]
            relative_slow = None if reference is None else longest_true([f["states"][primary]["in_corridor"] and speed <= min(reference * cfg["relative_slow_ratio"], reference - cfg["relative_slow_drop_mps"]) for f, speed in zip(risk_rows, speeds)]) * dt + 1e-9 >= cfg["minimum_bout_s"]
            for j in range(i + nclear - 1, len(valid) - nrun + 1):
                window = valid[j:j + nrun]
                if any(any(f["states"][a]["in_corridor"] for a in non_ego) for f in valid[i:j + nrun]):
                    break
                recovery_speeds = [math.hypot(f["states"]["ego"]["vx"], f["states"]["ego"]["vy"]) for f in window]
                stop_recovery = stopped and all(v >= cfg["recovery_speed_mps"] for v in recovery_speeds)
                slow_recovery = bool(relative_slow and all(v >= reference * cfg["relative_recovery_ratio"] for v in recovery_speeds))
                if stop_recovery or slow_recovery:
                    return {"observed": True, "risk_cleared": True, "clear_frame": i, "recovery_frame": j,
                            "recovery_class": "stop_then_recover" if stop_recovery else "slow_then_recover",
                            "reference_speed_mps": reference, "reference_status": reference_status, "valid_through_frame": terminal}
            if reference is not None and i + nclear + nrun <= len(valid):
                steady_rows = valid[first_occupied:i + nclear + nrun]
                steady = all(reference * (1 - cfg["steady_tolerance_ratio"]) <= math.hypot(f["states"]["ego"]["vx"], f["states"]["ego"]["vy"]) <= reference * (1 + cfg["steady_tolerance_ratio"]) for f in steady_rows)
                all_clear = all(not any(f["states"][a]["in_corridor"] for a in non_ego) for f in valid[i:i + nclear + nrun])
                if steady and all_clear and any(not f["states"]["ego"]["front_before_conflict"] for f in valid[i:]):
                    return {"observed": False, "risk_cleared": True, "clear_frame": i, "recovery_class": "steady_pass",
                            "reference_speed_mps": reference, "reference_status": reference_status, "valid_through_frame": terminal}
        return {"observed": False, "risk_cleared": first_clear is not None, "clear_frame": first_clear,
                "recovery_class": "risk_cleared_other" if first_clear is not None else "no_clearance",
                "reference_speed_mps": reference, "reference_status": reference_status, "valid_through_frame": terminal}
    if target == "multi_round":
        other = bouts(valid, primary, cfg)
        ego = bouts(valid, "ego", cfg)
        moves = [x for x in other if x["state"] == "moving"]
        ego_moves = [x for x in ego if x["state"] == "moving"]
        stops = [x for x in ego if x["state"] == "stopped" and valid[x["start"]]["states"]["ego"]["front_before_conflict"]
                 and any(m["end"] < x["start"] for m in ego_moves)]
        return {"observed": len(moves) >= 3 and len(stops) >= 2, "npc_move_bouts": len(moves),
                "ego_yield_stops": len(stops), "valid_through_frame": terminal,
                "interpretation": "B089-style candidate; visibility and mutual response need review"}
    raise ValueError("unknown target")


def verified_action_plan(arm, sample, root, ref, required_start, required_end):
    plan = read_verified_json(root, ref)
    manifest = input_manifest(arm, sample, root)
    if (not isinstance(plan, dict) or manifest is None or plan.get("schema_version") != "b100.action_plan.v1"
            or plan.get("actor") != "ego" or plan.get("predictor") != "ego"
            or not isinstance(plan.get("committed_frame"), int) or plan["committed_frame"] < 0
            or not isinstance(plan.get("available_frame"), int) or not plan["committed_frame"] <= plan["available_frame"] <= sample["fork_frame"]
            or not isinstance(plan.get("start_frame"), int) or plan["start_frame"] > required_start
            or not isinstance(plan.get("end_frame"), int) or plan["end_frame"] < required_end
            or not isinstance(plan.get("schedule"), list) or not plan["schedule"]):
        return None
    last = None
    for segment in plan["schedule"]:
        if (not isinstance(segment, dict) or set(segment) != {"from_frame", "until_frame", "target_speed_mps"}
                or not isinstance(segment["from_frame"], int) or not isinstance(segment["until_frame"], int)
                or segment["from_frame"] >= segment["until_frame"] or not finite(segment["target_speed_mps"])
                or segment["target_speed_mps"] < 0 or last is not None and segment["from_frame"] != last):
            return None
        last = segment["until_frame"]
    if (plan["schedule"][0]["from_frame"] != plan["start_frame"] or last != plan["end_frame"] + 1
            or plan["schedule"][0]["from_frame"] > required_start or last <= required_end):
        return None
    matches = [x for x in manifest["predictor_inputs"] if isinstance(x, dict)
               and x.get("actor") == "ego" and isinstance(x.get("decision_frame"), int)
               and plan["available_frame"] <= x["decision_frame"] <= sample["fork_frame"] and x.get("plan_sha256") == ref.get("sha256")]
    for entry in matches:
        request = read_verified_json(root, entry.get("request"))
        if (isinstance(request, dict) and request.get("schema_version") == "b100.predictor_request.v1"
                and request.get("actor") == "ego" and request.get("decision_frame") == entry["decision_frame"]
                and request.get("action_plan") == plan):
            return plan
    return None


def label_eligibility(arm, sample, root, physical):
    fork = sample["fork_frame"]
    scope = arm.get("label_scope", {})
    values = [scope.get(k) for k in ("condition_start_frame", "condition_end_frame", "label_start_frame", "label_end_frame")]
    if not all(isinstance(x, int) and not isinstance(x, bool) for x in values):
        return False, "missing_label_window"
    cs, ce, ls, le = values
    if not (0 <= cs <= fork <= ce and fork <= ls <= le < len(arm["frames"])):
        return False, "invalid_label_window"
    first_contact = next((i for i, frame in enumerate(arm["frames"]) if any(p["contact"] or p["overlap"] for p in frame["pairs"].values())), None)
    if first_contact is not None and le > first_contact and (scope.get("mask_after_first_contact") is not True or scope.get("valid_until_frame") != first_contact):
        return False, "post_contact_mask_missing"
    if ce > fork and (scope.get("condition_source") != "precommitted_plan" or not isinstance(scope.get("condition_available_frame"), int)
                      or scope["condition_available_frame"] > fork):
        return False, "future_condition_not_precommitted"
    if ce > fork and physical and not file_matches(root, scope.get("condition_evidence")):
        return False, "condition_plan_evidence_missing"
    if ce > fork and physical:
        actual_condition = verified_action_plan(arm, sample, root, scope.get("condition_evidence"), cs, ce)
        if actual_condition is None or actual_condition["available_frame"] != scope["condition_available_frame"]:
            return False, "condition_plan_content_or_predictor_input_unverified"
    if scope.get("label_kind") not in ("time_to_event", "bounded_metric"):
        return False, "missing_label_kind"
    if scope["label_kind"] == "time_to_event":
        observed, censored = scope.get("event_observed"), scope.get("right_censored")
        if not isinstance(observed, bool) or not isinstance(censored, bool) or observed == censored:
            return False, "event_censoring_not_explicit"
    if cs <= ls and le <= ce:
        return True, "within_condition_window"
    plan = scope.get("precommitted_plan", {})
    if (not isinstance(plan, dict) or not isinstance(plan.get("commit_frame"), int)
            or plan["commit_frame"] > fork or not isinstance(plan.get("available_frame"), int)
            or plan["available_frame"] > fork or not isinstance(plan.get("horizon_end_frame"), int)
            or not isinstance(plan.get("horizon_start_frame"), int) or plan["horizon_start_frame"] > ls
            or plan["horizon_end_frame"] < le or plan.get("available_to_predictor") is not True):
        return False, "label_exceeds_condition_without_precommitted_plan"
    if physical:
        ref = plan.get("evidence")
        actual = verified_action_plan(arm, sample, root, ref, ls, le)
        if (actual is None or not isinstance(scope.get("condition_evidence"), dict)
                or ref.get("sha256") != scope["condition_evidence"].get("sha256")
                or actual["committed_frame"] != plan["commit_frame"] or actual["available_frame"] != plan["available_frame"]
                or actual["start_frame"] != plan["horizon_start_frame"] or actual["end_frame"] != plan["horizon_end_frame"]):
            return False, "precommitted_plan_content_or_predictor_input_unverified"
    return True, "precommitted_full_plan"


def episode(arm, sample, cfg, root):
    errors, outcomes = [], []
    physical = sample["kind"] == "physical"
    roles = sample["roles"]
    frames, decisions = arm.get("frames"), arm.get("decisions")
    if not isinstance(frames, list) or not frames or not isinstance(decisions, list):
        return {"integrity_errors": ["missing_frames_or_decisions"], "valid": False}
    expected_pairs = {"|".join(pair) for pair in combinations(sorted(roles), 2)}
    for i, f in enumerate(frames):
        try:
            if not isinstance(f["frame"], int) or isinstance(f["frame"], bool) or f["frame"] != i or set(f["states"]) != set(roles) or set(f["controls"]) != set(roles):
                raise ValueError("frame_or_actor_set")
            if set(f["observations"]) != set(roles) or set(f["execution"]) != set(roles):
                raise ValueError("missing_observation_or_execution")
            if not all(isinstance(v, dict) and v for v in f["observations"].values()) or not all(isinstance(v, dict) and v for v in f["execution"].values()):
                raise ValueError("empty_observation_or_execution")
            for actor, role in roles.items():
                execution = f["execution"][actor]
                required_state = {"features", "belief", "decision", "active_intent", "pending_intents", "motion_plan", "control_readback"}
                if not required_state.issubset(execution) or not isinstance(execution["pending_intents"], list):
                    raise ValueError("incomplete_role_execution_state")
                if not valid_control_map(execution["control_readback"]):
                    raise ValueError("invalid_control_readback")
                if i > 0 and not forward_gears_match(frames[i - 1]["controls"][actor], execution["control_readback"]):
                    raise ValueError("invalid_forward_gear_readback")
                if role == "pedestrian" and sample.get("input_modes", {}).get(actor) == "pure_visual" and (execution["features"] is not None or execution["belief"] is not None):
                    raise ValueError("pure_visual_legacy_features_or_belief")
                if sample.get("condition", "pure_visual") == "pure_visual" and any(any(tag in str(key).lower() for tag in ("simulator", "ground_truth", "carla_truth", "world_frame")) for key in f["observations"][actor]):
                    raise ValueError("simulator_truth_in_role_observation")
                if role == "pedestrian":
                    obs = f["observations"][actor]
                    allowed = {"capture_frame", "available_frame", "image_sha256"}
                    if sample.get("condition", "pure_visual") == "explicit_simulator_truth_control" and sample.get("input_modes", {}).get(actor) == "rgb_plus_simulator_local_states":
                        allowed |= set(cfg["truth_control_extra_fields"])
                    if (not set(obs).issubset(allowed) or not isinstance(obs["capture_frame"], int)
                            or not isinstance(obs["available_frame"], int)
                            or not obs["capture_frame"] <= obs["available_frame"] <= i
                            or not HEX64.fullmatch(obs["image_sha256"])):
                        raise ValueError("invalid_pedestrian_observation")
            if set(f["pairs"]) != expected_pairs:
                raise ValueError("pair_coverage")
            for actor, state in f["states"].items():
                if not all(finite(state[k]) for k in ("x", "y", "vx", "vy", "heading_rad")):
                    raise ValueError("nonfinite_state")
                if len(state["footprint"]) != 4 or any(len(p) != 2 or not all(finite(v) for v in p) for p in state["footprint"]):
                    raise ValueError("invalid_footprint")
                key = "front_before_conflict" if actor == "ego" else "in_corridor"
                if not isinstance(state[key], bool):
                    raise ValueError("missing_corridor_state")
            for controls in f["controls"].values():
                if not valid_control_map(controls):
                    raise ValueError("invalid_controls")
            for pair in f["pairs"].values():
                if not finite(pair["clearance_m"]) or pair["clearance_m"] < 0 or not isinstance(pair["contact"], bool) or not isinstance(pair["overlap"], bool):
                    raise ValueError("invalid_pair_evaluation")
        except (KeyError, TypeError, ValueError, OverflowError) as exc:
            errors.append(f"frame_{i}:{exc}")
            break
    walker_capture_ok = True
    if physical and not errors:
        walker_actors = [actor for actor in roles if any("direction_sl" in f["controls"][actor] for f in frames)]
        if walker_actors:
            road_axes = trusted_road_reference(arm, sample, cfg, root)
            walker_capture_ok = road_axes is not None and all(
                issued_readback_matches(frames[i - 1]["controls"][actor], frames[i]["execution"][actor]["control_readback"],
                                        frames[i]["execution"][actor].get("walker_native"), road_axes)
                for actor in walker_actors for i in range(1, len(frames)))
    parse_valid, parser_proven = True, True
    ped_actors = [a for a, role in roles.items() if role == "pedestrian"]
    condition = sample.get("condition", "pure_visual")
    modes = sample.get("input_modes", {})
    normal_modes = {"pure_visual", "own_sensor", "official_sensors"}
    truth_modes = {"rgb_plus_simulator_local_states", "simulator_local_states"}
    allowed_modes = normal_modes | (truth_modes if condition == "explicit_simulator_truth_control" else set())
    if (condition not in ("pure_visual", "explicit_simulator_truth_control") or set(modes) != set(roles)
            or any(mode not in allowed_modes for mode in modes.values())
            or any(modes.get(a) not in ({"pure_visual"} | ({"rgb_plus_simulator_local_states"} if condition == "explicit_simulator_truth_control" else set())) for a in ped_actors)):
        errors.append("role_input_condition_mismatch")
    if any(not any(d.get("actor") == a for d in decisions) for a in ped_actors):
        errors.append("missing_pedestrian_decisions")
    for d in decisions:
        try:
            actor, at = d["actor"], d["decision_frame"]
            if actor not in roles or not isinstance(at, int) or isinstance(at, bool) or at < 0 or at >= len(frames):
                raise ValueError("decision_frame_or_actor")
            if not isinstance(d["valid"], bool) or not isinstance(d["raw_output"], str) or not isinstance(d["candidates"], list) or not HEX64.fullmatch(d["request_sha256"]):
                raise ValueError("invalid_decision_record")
            if sample.get("condition", "pure_visual") == "pure_visual" and any(any(tag in str(key).lower() for tag in ("simulator", "ground_truth", "carla_truth", "world_frame")) for key in d["input_fields"]):
                raise ValueError("simulator_truth_in_role_request")
            if not d["valid"]:
                parse_valid = False
            elif d["output"] not in d["candidates"]:
                raise ValueError("claimed_valid_output_outside_candidates")
            if d.get("proposed_frame") is not None and d["proposed_frame"] < at:
                raise ValueError("proposal_before_decision")
            if d.get("effective_frame") is not None and (d.get("proposed_frame") is None or d["effective_frame"] < d["proposed_frame"]):
                raise ValueError("effective_before_proposal")
            if actor in ped_actors:
                if physical:
                    if frozen_implementation(arm, actor, root) is None:
                        parser_proven = False
                    elif not model_decision_consistent(d):
                        raise ValueError("model_output_parse_mismatch")
                allowed_fields = set(cfg["pure_visual_fields"])
                if condition == "explicit_simulator_truth_control" and modes.get(actor) == "rgb_plus_simulator_local_states":
                    allowed_fields |= set(cfg["truth_control_extra_fields"])
                if not set(d["input_fields"]).issubset(allowed_fields) or "images" not in d["input_fields"]:
                    raise ValueError("pedestrian_input_permission")
                if not d["images"]:
                    raise ValueError("missing_visual_history")
                for image in d["images"]:
                    if not (image["capture_frame"] <= image["available_frame"] <= at) or not HEX64.fullmatch(image["sha256"]):
                        raise ValueError("future_or_invalid_image")
                    if physical and not file_matches(root, image):
                        raise ValueError("image_hash_mismatch")
            if physical and not file_matches(root, {"path": d["request_path"], "sha256": d["request_sha256"]}):
                raise ValueError("request_hash_mismatch")
            if physical:
                actual_request = read_verified_json(root, {"path": d["request_path"], "sha256": d["request_sha256"]})
                if isinstance(actual_request, dict):
                    time_error = memory_temporal_error(actual_request.get("fields"), actor, at)
                    if time_error:
                        raise ValueError(time_error)
        except (KeyError, TypeError, ValueError) as exc:
            errors.append(f"decision:{exc}")
    provenance, quality_ready, provenance_reason = True, True, "synthetic_only"
    permission_status = "synthetic_only"
    if physical:
        refs = arm.get("evidence", {})
        for kind in cfg["required_physical_evidence"]:
            if not file_matches(root, refs.get(kind)):
                errors.append("missing_or_changed_evidence:" + kind)
        for kind, data in (("physics_trace", frames), ("decisions", decisions)):
            if file_matches(root, refs.get(kind)):
                try:
                    if json.loads((root / refs[kind]["path"]).read_text(encoding="utf-8")) != data:
                        errors.append("inline_evidence_mismatch:" + kind)
                except (ValueError, OSError):
                    errors.append("invalid_evidence_json:" + kind)
        provenance, quality_ready, provenance_reason = source_runtime_proof(arm, sample, cfg, root)
        if not provenance:
            errors.append(provenance_reason)
        manifest = input_manifest(arm, sample, root)
        if condition == "explicit_simulator_truth_control":
            permission_status = "explicit_truth_control"
        elif any(role not in ("vehicle", "pedestrian") for actor, role in roles.items() if actor != "ego") or any(actor != "ego" and role == "vehicle" for actor, role in roles.items()):
            permission_status = "unverified_nonpedestrian_sensor"
        else:
            pedal = [d for d in decisions if d.get("actor") in ped_actors]
            try:
                if not pedal or not all(verify_visual_request(d, arm, sample, root, manifest) for d in pedal):
                    permission_status = "unverified_actual_prompt"
                else:
                    memory_decisions = []
                    for decision in pedal:
                        actual = read_verified_json(root, {"path": decision["request_path"], "sha256": decision["request_sha256"]})
                        if MEMORY_FIELDS.intersection(actual["fields"]):
                            memory_decisions.append(decision)
                    if not memory_decisions:
                        permission_status = "verified_structured_prompt_v1"
                    elif all(verify_memory_binding(d, arm, sample, root, cfg) for d in memory_decisions):
                        permission_status = "verified_structured_prompt_and_memory_v9"
                    else:
                        permission_status = "unverified_action_memory_evidence"
            except (ValueError, TypeError, KeyError, IndexError, OverflowError):
                permission_status = "unverified_actual_prompt"
    if physical and not parser_proven and permission_status in VERIFIED_VISUAL_PERMISSIONS:
        permission_status = "unverified_model_parser"
    if arm.get("outcome") not in ("complete", "timeout", "contact", "overlap", "failure"):
        errors.append("missing_or_unknown_outcome")
    if not isinstance(arm.get("completed_actors"), list) or not set(arm.get("completed_actors", [])).issubset(roles):
        errors.append("invalid_completed_actors")
    if errors:
        return {"valid": False, "integrity_errors": sorted(set(errors)), "permission_status": permission_status,
                "provenance_status": provenance_reason, "retained_for_review": True}
    allpairs = [p for f in frames for p in f["pairs"].values()]
    contact = any(p["contact"] for p in allpairs)
    overlap = any(p["overlap"] for p in allpairs)
    clearance = min(p["clearance_m"] for p in allpairs)
    if contact: outcomes.append("contact")
    if overlap: outcomes.append("overlap")
    if clearance < cfg["min_clearance_m"]: outcomes.append("near_clearance")
    if arm["outcome"] != "complete": outcomes.append(arm["outcome"])
    if set(arm["completed_actors"]) != set(roles): outcomes.append("participants_incomplete")
    if not parse_valid: outcomes.append("invalid_model_output")
    target = observe_target(frames, sample["primary_actor"], sample["target"], cfg, arm, root, physical)
    label_ok, label_reason = label_eligibility(arm, sample, root, physical)
    if physical and not walker_capture_ok and permission_status in VERIFIED_VISUAL_PERMISSIONS:
        permission_status = "unverified_control_readback"
    if physical and condition == "pure_visual" and label_ok and permission_status not in VERIFIED_VISUAL_PERMISSIONS:
        label_ok, label_reason = False, "role_permission_unverified"
    return {"valid": True, "integrity_errors": [], "outcome_labels": sorted(set(outcomes)),
            "minimum_clearance_m": clearance, "event": target,
            "safe_episode": not outcomes, "conditional_label_eligible": label_ok,
            "conditional_label_reason": label_reason, "permission_status": permission_status,
            "provenance_status": provenance_reason, "quality_ready": quality_ready}


def first_applied_divergence(a, b, fork, cfg):
    for i in range(fork, min(len(a["frames"]), len(b["frames"]))):
        x = a["frames"][i]["execution"]["ego"]["control_readback"]
        y = b["frames"][i]["execution"]["ego"]["control_readback"]
        if not valid_control_map(x) or not valid_control_map(y):
            return None, "invalid_control_readback"
        if not control_structure_matches(x, y):
            return None, "incomparable_control_readback_fields"
        if not typed_controls_match(x, y, tolerance=cfg["prefix_control_tolerance"]):
            return i, "actual_control_divergence"
    return None, "no_actual_control_divergence"


def matching_prefix(a, b, sample, cfg):
    fork = sample["fork_frame"]
    if a.get("common_signature") != b.get("common_signature") or not isinstance(a.get("common_signature"), dict):
        return False, "common_signature_differs"
    required = ("source", "road", "seed", "role_policies", "models", "sensors", "clock", "environment")
    if any(k not in a["common_signature"] for k in required):
        return False, "common_signature_incomplete"
    clock = a["common_signature"]["clock"]
    if not isinstance(clock, dict) or clock.get("physics_dt_s") != cfg["physics_dt_s"]:
        return False, "clock_mismatch"
    fa, fb = a["frames"], b["frames"]
    if not isinstance(fork, int) or fork < 1 or fork >= min(len(fa), len(fb)):
        return False, "invalid_fork_frame"
    divergence, reason = first_applied_divergence(a, b, fork, cfg)
    if divergence is None:
        return False, reason
    for i in range(divergence):
        x, y = fa[i], fb[i]
        if x["observations"] != y["observations"]:
            return False, f"observation_differs:{i}"
        for actor in sample["roles"]:
            s, t = x["states"][actor], y["states"][actor]
            if math.dist((s["x"], s["y"]), (t["x"], t["y"])) > cfg["prefix_position_tolerance_m"]:
                return False, f"position_differs:{i}:{actor}"
            if math.dist((s["vx"], s["vy"]), (t["vx"], t["vy"])) > cfg["prefix_velocity_tolerance_mps"]:
                return False, f"velocity_differs:{i}:{actor}"
            angle = abs(math.atan2(math.sin(s["heading_rad"] - t["heading_rad"]), math.cos(s["heading_rad"] - t["heading_rad"])))
            if angle > cfg["prefix_heading_tolerance_rad"]:
                return False, f"heading_differs:{i}:{actor}"
            if any(math.dist(p, q) > cfg["prefix_position_tolerance_m"] for p, q in zip(s["footprint"], t["footprint"])):
                return False, f"footprint_differs:{i}:{actor}"
            flag = "front_before_conflict" if actor == "ego" else "in_corridor"
            if s[flag] != t[flag]:
                return False, f"corridor_state_differs:{i}:{actor}"
            if ((i < fork or actor != "ego") and
                    (x["execution"][actor] != y["execution"][actor]
                     or not typed_controls_match(x["execution"][actor]["control_readback"],
                                                 y["execution"][actor]["control_readback"], tolerance=0.0))):
                return False, f"role_execution_differs:{i}:{actor}"
            c, d = x["controls"][actor], y["controls"][actor]
            if (i < fork or actor != "ego") and not typed_controls_match(c, d, tolerance=cfg["prefix_control_tolerance"]):
                return False, f"control_differs:{i}:{actor}"
        for key in x["pairs"]:
            p, q = x["pairs"][key], y["pairs"][key]
            if p["contact"] != q["contact"] or p["overlap"] != q["overlap"] or abs(p["clearance_m"] - q["clearance_m"]) > 2 * cfg["prefix_position_tolerance_m"]:
                return False, f"pair_evaluation_differs:{i}:{key}"
    def without_storage_paths(value):
        if isinstance(value, dict):
            return {k: without_storage_paths(v) for k, v in value.items() if k not in ("request_path", "path")}
        if isinstance(value, list):
            return [without_storage_paths(v) for v in value]
        return value
    da = [without_storage_paths(d) for d in a["decisions"] if d["decision_frame"] < divergence and (d["actor"] != "ego" or d["decision_frame"] < fork)]
    db = [without_storage_paths(d) for d in b["decisions"] if d["decision_frame"] < divergence and (d["actor"] != "ego" or d["decision_frame"] < fork)]
    if da != db:
        return False, "decision_input_or_schedule_differs"
    return True, "matched"


def response(a, b, sample, cfg):
    fa, fb, fork = a["frames"], b["frames"], sample["fork_frame"]
    end = min(len(fa), len(fb))
    divergence, reason = first_applied_divergence(a, b, fork, cfg)
    if divergence is None:
        return {"actual_control_divergence": False, "early_response": False, "error": reason}
    risks = [i for i in range(fork, end) if any(not f[i]["states"]["ego"]["front_before_conflict"] or any(p["contact"] or p["overlap"] for p in f[i]["pairs"].values()) for f in (fa, fb))]
    risk = min(risks) if risks else None
    by_actor = {}
    for actor in sorted(a for a in sample["roles"] if a != "ego"):
        first = None
        for i in range(divergence, end):
            x, y = fa[i]["states"][actor], fb[i]["states"][actor]
            if math.dist((x["x"], x["y"]), (y["x"], y["y"])) + 1e-9 >= cfg["response_displacement_m"]:
                first = i
                break
        lead = None if first is None or risk is None else (risk - first) * cfg["physics_dt_s"]
        by_actor[actor] = {"response_frame": first, "lead_s": lead,
                           "early_response": lead is not None and lead + 1e-9 >= cfg["response_lead_s"]}
    primary = by_actor[sample["primary_actor"]]
    return {"actual_control_divergence": True, "first_control_frame": divergence,
            "first_risk_frame": risk, "response_by_actor": by_actor, **primary}


def audit(bundle, protocol, root):
    root = Path(root)
    samples = bundle.get("samples")
    if not isinstance(samples, list):
        raise ValueError("samples must be a list")
    group_splits, split_conflicts = {}, set()
    for s in samples:
        for key in ("source_group", "road_group", "policy_group"):
            value = s.get(key)
            if not isinstance(value, str) or not value or not isinstance(s.get("split"), str) or not s["split"]:
                raise ValueError("all samples require split and independent grouping identifiers")
            if (key, value) in group_splits and group_splits[key, value] != s["split"]:
                split_conflicts.add((key, value))
            group_splits[key, value] = s["split"]
    results, counts, ids, safe_sources = [], Counter(), set(), {}
    for s in samples:
        if s.get("kind") not in ("synthetic", "physical") or s.get("target") not in protocol["targets"]:
            raise ValueError("unknown kind or target")
        if not isinstance(s.get("group_id"), str) or not s["group_id"] or s["group_id"] in ids:
            raise ValueError("missing or duplicate group_id")
        ids.add(s["group_id"])
        roles = s.get("roles", {})
        if not isinstance(roles, dict) or roles.get("ego") != "vehicle" or s.get("primary_actor") not in roles or s["primary_actor"] == "ego":
            raise ValueError("invalid roles")
        arms = s.get("arms")
        if not isinstance(arms, list) or not arms:
            raise ValueError("missing arms")
        if s["kind"] == "physical":
            arm_ids = [a.get("arm_id") for a in arms]
            if any(not isinstance(x, str) or not x for x in arm_ids) or len(set(arm_ids)) != len(arm_ids):
                raise ValueError("missing or duplicate physical arm_id")
        if not isinstance(s.get("fork_frame"), int) or s["fork_frame"] < 1:
            raise ValueError("invalid fork frame")
        per_arm = [episode(a, s, protocol, root) for a in arms]
        if s["kind"] == "physical":
            counts["valid_physical_episode_precheck"] += sum(x["valid"] for x in per_arm)
            counts["valid_failure_physical_episode_precheck"] += sum(x["valid"] and bool(x["outcome_labels"]) for x in per_arm)
            if s["target"] == "risk_recedes":
                for item in per_arm:
                    if item["valid"]:
                        counts["risk_cleared_physical_episode_precheck"] += int(item["event"]["risk_cleared"])
                        counts[item["event"]["recovery_class"] + "_physical_episode_precheck"] += 1
            if s.get("condition", "pure_visual") == "explicit_simulator_truth_control":
                counts["valid_truth_control_physical_episode_precheck"] += sum(x["valid"] for x in per_arm)
        pairs = []
        for i, j in combinations(range(len(arms)), 2):
            if not per_arm[i]["valid"] or not per_arm[j]["valid"]:
                pairs.append({"arms": [i, j], "paired": False, "reason": "arm_incomplete"})
                continue
            if (s["kind"] == "physical" and s.get("condition", "pure_visual") == "pure_visual"
                    and any(per_arm[k].get("permission_status") not in VERIFIED_VISUAL_PERMISSIONS for k in (i, j))):
                pairs.append({"arms": [i, j], "paired": False, "reason": "role_permission_unverified"})
                continue
            matched, reason = matching_prefix(arms[i], arms[j], s, protocol)
            info = response(arms[i], arms[j], s, protocol) if matched else {}
            pairs.append({"arms": [i, j], "paired": bool(matched and info.get("actual_control_divergence")),
                          "reason": reason if not matched else "matched" if info.get("actual_control_divergence") else "no_actual_control_divergence", **info})
        pair_ok = any(x["paired"] for x in pairs)
        split_ok = not any((key, s[key]) in split_conflicts for key in ("source_group", "road_group", "policy_group"))
        response_ok = not s.get("requires_early_response", False) or any(x.get("early_response") for x in pairs)
        safe_control = bool(pair_ok and split_ok and response_ok and all(x["valid"] and x["safe_episode"] for x in per_arm)
                    and any(x["event"]["observed"] for x in per_arm if x["valid"]))
        permission_ok = s["kind"] == "synthetic" or all(x.get("permission_status") in VERIFIED_VISUAL_PERMISSIONS and x.get("quality_ready") for x in per_arm)
        safe = safe_control and permission_ok and s.get("condition", "pure_visual") == "pure_visual"
        if s["kind"] == "physical":
            counts["physical_paired_group_precheck"] += int(pair_ok)
            counts["physical_safe_baseline_group_precheck"] += int(safe)
            if safe:
                safe_sources.setdefault((s.get("family"), s["target"]), set()).add(s["source_group"])
        results.append({"group_id": s["group_id"], "kind": s["kind"], "condition": s.get("condition", "pure_visual"), "family": s.get("family"), "target": s["target"],
                        "split_isolated": split_ok, "episodes": per_arm, "pairs": pairs,
                        "paired_precheck": pair_ok, "safe_control_precheck": safe_control, "safe_baseline_precheck": safe,
                        "final_acceptance": "requires_independent_review" if s["kind"] == "physical" else "synthetic_only"})
    quota = protocol["pilot_quota_per_family_target"]
    gaps = [{"family": family, "target": target, "pilot_quota": quota,
             "provisional_unique_sources": len(safe_sources.get((family, target), set())),
             "provisional_gap": max(0, quota - len(safe_sources.get((family, target), set()))),
             "reviewed_accepted": 0}
            for family in protocol["required_families"] for target in protocol["targets"]]
    return {"schema_version": "b100.audit_result.v1", "counts_precheck": dict(counts),
            "split_conflicts": [{"dimension": k, "value": v} for k, v in sorted(split_conflicts)],
            "pilot_gaps": gaps,
            "physical_target_gaps": "Precheck counts are provisional. No synthetic record fills a quota; final acceptance requires independent review.",
            "groups": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--protocol", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        raise FileExistsError(f"refusing to overwrite {args.out}")
    raw_bundle, raw_protocol = args.bundle.read_bytes(), args.protocol.read_bytes()
    result = audit(json.loads(raw_bundle), json.loads(raw_protocol), args.root)
    result["bundle_sha256"] = sha256(raw_bundle).hexdigest()
    result["protocol_sha256"] = sha256(raw_protocol).hexdigest()
    result["producer_sha256"] = sha256(Path(__file__).read_bytes()).hexdigest()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"groups": len(result["groups"]), "counts_precheck": result["counts_precheck"]}))


if __name__ == "__main__":
    main()
