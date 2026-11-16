"""Check recorded preapproach calibration runs against the frozen B100 plan."""
from __future__ import annotations

import argparse
from datetime import datetime
from itertools import combinations, product
import hashlib
import json
import math
import os
from pathlib import Path
import posixpath
import re
import stat


MAX_JSON = 16 * 1024 * 1024
MAX_TRACE = 64 * 1024 * 1024
ROLES = ("ego", "ped_01")
CENTER = -5.410897453464537
CARLA_ROOT = "/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/resources/carla_0.9.15/runtime"


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _source_manifest_sha(files):
    return _sha(json.dumps(files, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8"))


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key: " + key)
        result[key] = value
    return result


def _parse(raw):
    def invalid(value):
        raise ValueError("nonfinite JSON value: " + value)
    def check(value):
        if isinstance(value, dict):
            for item in value.values():
                check(item)
        elif isinstance(value, list):
            for item in value:
                check(item)
        elif type(value) is float and not math.isfinite(value):
            raise ValueError("nonfinite JSON number")
    result = json.loads(raw.decode("utf-8"), object_pairs_hook=_object, parse_constant=invalid)
    check(result)
    return result


def _finite(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError("finite number required")
    return float(value)


def _vector(value, length):
    if not isinstance(value, list) or len(value) != length:
        raise ValueError("invalid vector length")
    return tuple(_finite(item) for item in value)


def _path_identity(value):
    return (value.st_dev, value.st_ino, value.st_mode, getattr(value, "st_file_attributes", 0))


class _Root:
    def __init__(self, path):
        self.path = Path(os.path.abspath(path))
        self.chain = []
        self.identity = None
        current = Path(self.path.anchor)
        for part in (None, *self.path.parts[1:]):
            if part is not None:
                current = current / part
            try:
                info = os.lstat(current)
            except FileNotFoundError:
                break
            if (not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode)
                    or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)):
                raise ValueError("symbolic link, reparse point or non-directory in input root")
            self.chain.append((current, _path_identity(info)))
        else:
            self.identity = self.chain[-1][1]

    def check(self):
        if self.identity is None:
            raise ValueError("input root is unavailable")
        _check_chain(self.chain)


def _checked_path(boundary, path):
    if not isinstance(boundary, _Root):
        boundary = _Root(boundary)
    boundary.check()
    path = Path(os.path.abspath(path))
    try:
        relative = path.relative_to(boundary.path)
    except ValueError as exc:
        raise ValueError("input path is outside the fixed root") from exc
    chain, current = list(boundary.chain), boundary.path
    for part in relative.parts:
        current = current / part
        info = os.lstat(current)
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400):
            raise ValueError("symbolic link or reparse point in input path")
        chain.append((current, _path_identity(info)))
    return path, chain


def _check_chain(chain):
    for path, identity in chain:
        info = os.lstat(path)
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
                or _path_identity(info) != identity):
            raise ValueError("input path identity changed during reading")


def _read(root, relative, hashes, limit=MAX_JSON, *, boundary=None):
    if not isinstance(relative, str) or not relative or Path(relative).is_absolute():
        raise ValueError("relative input path required")
    if ".." in Path(relative).parts:
        raise ValueError("parent traversal in input path")
    boundary = root if boundary is None else boundary
    path, chain = _checked_path(boundary, Path(root) / relative)
    before = os.lstat(path)
    if not stat.S_ISREG(before.st_mode) or before.st_size > limit:
        raise ValueError("input is not a bounded regular file")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        opened = os.fstat(descriptor)
        signature = lambda value: (_path_identity(value), value.st_size, value.st_mtime_ns)
        if signature(opened) != signature(before):
            raise ValueError("input file identity differs when opened")
        with os.fdopen(descriptor, "rb", closefd=False) as stream:
            raw = stream.read(limit + 1)
        if len(raw) != opened.st_size or signature(os.fstat(descriptor)) != signature(opened):
            raise ValueError("input file changed while reading")
        _check_chain(chain)
        if signature(os.lstat(path)) != signature(opened):
            raise ValueError("input path and opened file identity differ")
    finally:
        os.close(descriptor)
    hashes[relative] = _sha(raw)
    return raw


def _angle_delta(a, b):
    return abs(math.remainder(a - b, 2 * math.pi))


def _point_segment(point, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    length2 = dx * dx + dy * dy
    factor = max(0., min(1., ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length2)) if length2 else 0.
    return math.hypot(point[0] - a[0] - factor * dx, point[1] - a[1] - factor * dy)


def _hull(points):
    points = sorted(set(points))
    if len(points) < 3:
        raise ValueError("degenerate projected box")

    def half(sequence):
        result = []
        for point in sequence:
            while len(result) >= 2:
                a, b = result[-2:]
                if (b[0] - a[0]) * (point[1] - a[1]) > (b[1] - a[1]) * (point[0] - a[0]):
                    break
                result.pop()
            result.append(point)
        return result[:-1]
    return half(points) + half(reversed(points))


def _polygon_distance(a, b):
    def directed(points, polygon):
        return max(min(_point_segment(p, x, y) for x, y in zip(polygon, polygon[1:] + polygon[:1])) for p in points)
    return max(directed(a, b), directed(b, a))


def _polygon_area(points):
    return .5 * sum(a[0]*b[1] - b[0]*a[1] for a, b in zip(points, points[1:] + points[:1]))


def _polygon_center(points):
    area = _polygon_area(points)
    if abs(area) <= 1e-10:
        raise ValueError("degenerate actor polygon")
    cx = cy = 0.
    for a, b in zip(points, points[1:] + points[:1]):
        cross = a[0]*b[1] - b[0]*a[1]
        cx += (a[0] + b[0]) * cross
        cy += (a[1] + b[1]) * cross
    return (cx / (6 * area), cy / (6 * area))


def _rotate_carla(point, angles):
    """CARLA 0.9.15 Rotation::RotateVector, with recorded roll/pitch/yaw order."""
    roll, pitch, yaw = map(math.radians, angles)
    cr, sr, cp, sp, cy, sy = math.cos(roll), math.sin(roll), math.cos(pitch), math.sin(pitch), math.cos(yaw), math.sin(yaw)
    x, y, z = point
    return (x*cp*cy + y*(cy*sp*sr - sy*cr) + z*(-cy*sp*cr - sy*sr),
            x*cp*sy + y*(sy*sp*sr + cy*cr) + z*(-sy*sp*cr + cy*sr),
            x*sp - y*cp*sr + z*cp*cr)


def _match_vertices(expected, actual, tolerance):
    matched = {}
    def augment(index, seen):
        for j, point in enumerate(actual):
            if j in seen or math.dist(expected[index], point) > tolerance:
                continue
            seen.add(j)
            if j not in matched or augment(matched[j], seen):
                matched[j] = index
                return True
        return False
    return all(augment(i, set()) for i in range(len(expected)))


def _overlap_area(first, second):
    def cross(a, b, point):
        return (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])
    clip = second if _polygon_area(second) >= 0 else list(reversed(second))
    output = list(first)
    for a, b in zip(clip, clip[1:] + clip[:1]):
        source, output = output, []
        if not source:
            break
        previous = source[-1]
        previous_side = cross(a, b, previous)
        for current in source:
            side = cross(a, b, current)
            if (side >= -1e-10) != (previous_side >= -1e-10):
                denominator = previous_side - side
                if abs(denominator) > 1e-10:
                    factor = previous_side / denominator
                    output.append((previous[0] + factor * (current[0] - previous[0]),
                                   previous[1] + factor * (current[1] - previous[1])))
            if side >= -1e-10:
                output.append(current)
            previous, previous_side = current, side
    return abs(_polygon_area(output)) if len(output) >= 3 else 0.


def _same_control(expected, actual):
    if isinstance(expected, list):
        return isinstance(actual, list) and len(expected) == len(actual) and all(
            _same_control(a, b) for a, b in zip(expected, actual))
    if type(expected) is bool:
        return type(actual) is bool and actual == expected
    return abs(_finite(expected) - _finite(actual)) <= 1e-5


def _renderer_evidence(root, manifest, boundary):
    hashes = {}
    result = {"status": "failed", "input_sha256": hashes, "errors": [],
              "source": "launcher container process and NVML observation; independent binding required"}
    try:
        config = _parse(_read(root, "config.json", hashes, boundary=boundary))
        if (config.get("require_renderer_process_identity") is not True
                or config.get("gpu_index") != 4 or config.get("gpu_uuid") != manifest["gpu_uuid"]
                or config.get("rpc_port") != manifest["rpc_port"] or config.get("quality") != "Epic"
                or config.get("client_container") != "xfs-grad-trajectory169-gpu4-v2"):
            raise ValueError("launcher renderer configuration differs")
        if config.get("carla_root") != CARLA_ROOT:
            raise ValueError("launcher CARLA root differs")
        expected_executable = posixpath.join(config["carla_root"], "CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping")
        evidence = _parse(_read(root, "renderer_process_identity.json", hashes, boundary=boundary))
        timestamp = datetime.fromisoformat(evidence["captured_at"])
        records = evidence["records"]
        if (timestamp.tzinfo is None or type(evidence.get("rpc_port")) is not int
                or evidence["rpc_port"] != manifest["rpc_port"]
                or evidence.get("required_gpu_uuid") != manifest["gpu_uuid"]
                or not isinstance(records, list) or not records):
            raise ValueError("renderer identity timestamp, port, GPU or records differ")
        expected_port = "-carla-rpc-port=" + str(manifest["rpc_port"])
        seen = set()
        for record in records:
            pid, ppid = record["pid"], record["ppid"]
            executable, command = record["executable"], record["command"]
            identity = record["os_identity"]
            ports = [item for item in command.split()[1:] if item.startswith("-carla-rpc-port=")] if isinstance(command, str) else []
            if (type(pid) is not int or pid <= 0 or pid in seen or type(ppid) is not int or ppid < 0
                    or not isinstance(executable, str) or executable != posixpath.basename(expected_executable)
                    or not isinstance(command, str) or not command.split()
                    or command.split()[0] != expected_executable or ports != [expected_port]
                    or record.get("gpu_uuid") != manifest["gpu_uuid"]
                    or not isinstance(record.get("process_type"), str) or not record["process_type"]
                    or not isinstance(identity, dict) or identity.get("executable_path") != expected_executable
                    or type(identity.get("minimum_start_ticks")) is not int or identity["minimum_start_ticks"] < 0
                    or type(identity.get("process_start_ticks")) is not int
                    or identity["process_start_ticks"] < identity["minimum_start_ticks"]
                    or type(identity.get("executable_device")) is not int or identity["executable_device"] < 0
                    or type(identity.get("executable_inode")) is not int or identity["executable_inode"] <= 0
                    or not isinstance(identity.get("rpc_listening_socket_inodes"), list)
                    or not identity["rpc_listening_socket_inodes"]
                    or any(not isinstance(value, str) or not value.isascii() or not value.isdigit() or int(value) <= 0
                           for value in identity["rpc_listening_socket_inodes"])):
                raise ValueError("renderer process identity differs")
            seen.add(pid)
        cleanup = _parse(_read(root, "renderer_cleanup.json", hashes, boundary=boundary))
        terminal = _parse(_read(root, "status.json", hashes, boundary=boundary))
        targets = cleanup.get("targets")
        if (cleanup.get("success") is not True or not isinstance(targets, list) or not targets
                or terminal.get("stage") != "passed"
                or any(record.get(key) is not None for record in (cleanup, terminal)
                       for key in ("error", "cleanup_error"))):
            raise ValueError("renderer cleanup or launcher terminal status differs")
        cleaned = set()
        for target in targets:
            pid = target["pid"]
            if (type(pid) is not int or pid <= 0 or pid in cleaned
                    or target.get("status") not in ("exited", "already_exited")
                    or type(target.get("forced")) is not bool or target.get("error") is not None):
                raise ValueError("renderer cleanup target is not confirmed exited")
            cleaned.add(pid)
        if not seen.issubset(cleaned):
            raise ValueError("renderer identity is absent from cleanup targets")
        result.update(status="present", captured_at=evidence["captured_at"], records=records,
                      cleanup_targets=targets, launcher_terminal_stage=terminal["stage"])
    except (AttributeError, KeyError, IndexError, TypeError, ValueError, OSError, OverflowError, RecursionError) as exc:
        result["errors"].append({"type": type(exc).__name__, "message": str(exc)})
    return result


def _terminal(pilot, run_id):
    if not isinstance(pilot, dict) or pilot.get("status") not in ("passed", "failed"):
        raise ValueError("CLI terminal status invalid")
    if "fault" not in pilot or not isinstance(pilot.get("episodes"), list) or not isinstance(pilot.get("source_manifest"), dict):
        raise ValueError("CLI terminal record is incomplete")
    episodes = pilot["episodes"]
    if pilot["status"] == "passed":
        if (pilot["fault"] is not None or len(episodes) != 1 or not isinstance(episodes[0], dict)
                or episodes[0].get("episode_id") != run_id or "fault" not in episodes[0]
                or episodes[0]["fault"] is not None or not isinstance(episodes[0].get("task_outcome"), str)
                or not episodes[0]["task_outcome"] or type(episodes[0].get("frame_count")) is not int
                or episodes[0]["frame_count"] < 1):
            raise ValueError("CLI successful terminal record is incomplete or inconsistent")
    else:
        fault = pilot["fault"]
        if (not isinstance(fault, dict) or not isinstance(fault.get("type"), str) or not fault["type"]
                or not isinstance(fault.get("message"), str) or len(episodes) > 1):
            raise ValueError("CLI failed terminal record is incomplete or inconsistent")
        if episodes:
            episode = episodes[0]
            if (not isinstance(episode, dict) or episode.get("episode_id") != run_id
                    or episode.get("fault") != fault or type(episode.get("frame_count")) is not int
                    or episode["frame_count"] < 0 or not isinstance(episode.get("task_outcome"), str)
                    or not episode["task_outcome"]):
                raise ValueError("CLI failed episode and outer terminal differ")
    return {"status": pilot["status"], "fault": pilot["fault"], "episodes": episodes}


def _read_run(item, manifest, batch, root):
    run_id = item["run_id"]
    hashes = {}
    result = {"run_id": run_id, "initial_s_m": item["initial_s_m"], "repeat": item["repeat"],
              "status": "failed", "terminal_record_seen": False, "errors": [], "input_sha256": hashes,
              "eligible_branch_frames": []}
    try:
        run_root = root.path / run_id
        pilot = _parse(_read(run_root, "pilot_summary.json", hashes, boundary=root))
        result["runtime_terminal"] = _terminal(pilot, run_id)
        result["terminal_record_seen"] = True
        if pilot["status"] == "failed":
            raise ValueError("CLI execution failed")
        config_raw = _read(batch.path, item["config"], hashes, boundary=batch)
        if _sha(config_raw) != item["config_sha256"]:
            raise ValueError("frozen configuration digest differs")
        config = _parse(config_raw)
        if (config["episodes"] != [{"episode_id": run_id, "seed": item["seed"]}]
                or config["resources"].get("backend") != "carla"
                or config["resources"].get("capture_initial_actor_geometry") is not True
                or config["carla_quality"] != "Epic" or config["clock"]["physics_step_ns"] != 50_000_000
                or config["clock"]["control_period_frames"] != 1
                or config["clock"]["control_application_lag_frames"] != 1
                or config["scene"]["map"]["name"] != manifest["map"]
                or config["scene"]["map"]["route_index"] != manifest["route_index"]
                or config["scene"]["timeout_frames"] != 120 or config["scene"]["tail_frames"] != 0
                or config["scene"]["warmup_frames"] != 0):
            raise ValueError("configuration does not describe the frozen calibration")
        actors = {actor["actor_id"]: actor for actor in config["scene"]["actors"]}
        if (set(actors) != set(ROLES) or actors["ego"]["initial_state"]["position_sl_m"] != [item["initial_s_m"], 0.]
                or actors["ped_01"]["initial_state"]["position_sl_m"] != [18., 3.]
                or any(actors[role]["initial_state"]["velocity_sl_m"] != [0., 0.] for role in ROLES)
                or actors["ped_01"]["behavior"]["decision_start_frame"] != 119):
            raise ValueError("configuration participants or initial states differ")
        approved = manifest["runtime_source"]
        if (config["source_manifest"].get("runtime_source_commit") != approved["commit"]
                or config["source_manifest"].get("runtime_source_manifest_sha256") != approved["manifest_sha256"]):
            raise ValueError("configuration approved runtime source binding differs")
        if pilot["episodes"][0]["task_outcome"] != "timeout" or pilot["episodes"][0]["frame_count"] != 121:
            raise ValueError("CLI episode did not finish the calibration frame budget")
        captured_config = _read(run_root, "source/input_config.json", hashes, boundary=root)
        if _sha(captured_config) != item["config_sha256"]:
            raise ValueError("runtime input configuration digest differs")
        source = pilot["source_manifest"]
        if source.get("config_sha256") != item["config_sha256"]:
            raise ValueError("runtime source manifest configuration differs")
        source_hashes = source.get("runtime_source_sha256")
        if not isinstance(source_hashes, dict) or not source_hashes:
            raise ValueError("runtime source manifest is missing")
        if (source_hashes != approved["files"] or source.get("runtime_source_commit") != approved["commit"]
                or source.get("runtime_source_manifest_sha256") != approved["manifest_sha256"]):
            raise ValueError("runtime sources differ from approved frozen source")
        for basename, expected in source_hashes.items():
            if (not isinstance(basename, str) or not re.fullmatch(r"[A-Za-z0-9_]+\.py", basename)
                    or not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected)):
                raise ValueError("runtime source name or digest invalid")
            if _sha(_read(run_root, "source/trajectory_game/" + basename, hashes, boundary=root)) != expected:
                raise ValueError("runtime archived source digest differs: " + basename)
        source_dir, source_chain = _checked_path(root, run_root / "source/trajectory_game")
        if {path.name for path in source_dir.glob("*.py")} != set(source_hashes):
            raise ValueError("runtime archived source file set differs")
        _check_chain(source_chain)
        for name, expected in manifest["initial_actor_geometry"]["implementation_source_sha256"].items():
            basename = Path(name).name
            if source_hashes.get(basename) != expected:
                raise ValueError("runtime source manifest digest differs: " + basename)

        episode = run_root / run_id
        episode_source = _parse(_read(episode, "source_manifest.json", hashes, boundary=root))
        if episode_source != source:
            raise ValueError("episode and CLI source manifests differ")
        summary = _parse(_read(episode, "episode_summary.json", hashes, boundary=root))
        if (summary.get("episode_id") != run_id or summary.get("fault") is not None
                or summary.get("task_outcome") != "timeout" or summary.get("frame_count") != 121
                or summary["clock"]["physics_step_ns"] != 50_000_000
                or summary["artifact_manifest"].get("backend") != "carla"):
            raise ValueError("episode summary does not show a completed calibration")
        trace_raw = _read(episode, "steps.jsonl", hashes, MAX_TRACE, boundary=root)
        if (summary["artifact_manifest"].get("steps_sha256") != _sha(trace_raw)
                or summary["artifact_manifest"].get("steps_rows") != 121 or not trace_raw.endswith(b"\n")):
            raise ValueError("episode trace digest, length or final line differs")
        lines = trace_raw.splitlines()
        if len(lines) != 121:
            raise ValueError("episode trace does not contain 121 states")
        rows = [_parse(line) for line in lines]
        world_info = _parse(_read(episode, "carla_world.json", hashes, boundary=root))
        geometry = _parse(_read(episode, "carla_initial_actor_geometry.json", hashes, boundary=root))
        cleanup = _parse(_read(episode, "carla_cleanup.json", hashes, boundary=root))
        result["collision_callbacks"] = cleanup.get("collision_callbacks")
        _verify_geometry(config, manifest, world_info, geometry, rows[0])
        _verify_cleanup(world_info, cleanup, summary)
        _verify_trace(config, item, rows, world_info)
        eligible = []
        for frame in range(10, 120):
            window = [row["world_frame"]["actors"]["ego"] for row in rows[frame - 10:frame + 1]]
            if (all(abs(actor["velocity_sl_m"][0] - 4.2205) <= .2
                    and abs(actor["position_sl_m"][1]) <= .3
                    and _angle_delta(actor["body_heading_rad"], 0.) <= math.radians(5.) for actor in window)
                    and abs(window[-1]["position_sl_m"][0] - 1.5745) <= .5):
                eligible.append(frame)
        result.update(status="passed", eligible_branch_frames=eligible,
                      initial_box_height_m={key: 2 * geometry["actors"][key]["box_local_extent_xyz_m"][2]
                                            for key in ROLES},
                      control_id_origin="adapter_pending_attribution")
    except (AttributeError, KeyError, IndexError, TypeError, ValueError, OSError, OverflowError, RecursionError) as exc:
        result["errors"].append({"type": type(exc).__name__, "message": str(exc)})
    return result


def _verify_geometry(config, manifest, info, geometry, first):
    if info.get("map", "").split("/")[-1] != manifest["map"]:
        raise ValueError("actual map differs")
    origin = _vector(info["origin_xyz_m"], 3)
    expected = config["scene"]["map"]["expected_route_origin_xy_m"]
    yaw = _finite(info["yaw_rad"])
    if (math.dist(origin[:2], expected) > .05
            or _angle_delta(yaw, math.radians(config["scene"]["map"]["expected_route_yaw_deg"])) > math.radians(.2)):
        raise ValueError("actual route signature differs")
    axes = [_vector(row, 2) for row in info["axes"]]
    expected_axes = [(math.cos(yaw), math.sin(yaw)), (-math.sin(yaw), math.cos(yaw))]
    if len(axes) != 2 or any(math.dist(a, b) > 1e-8 for a, b in zip(axes, expected_axes)):
        raise ValueError("actual road axes differ from yaw")
    if (geometry.get("schema_version") != "carla_initial_actor_geometry.v1"
            or type(geometry.get("episode_frame")) is not int or geometry["episode_frame"] != 0
            or type(geometry.get("native_frame")) is not int or geometry["native_frame"] < 0
            or geometry["native_frame"] != info["first_native_frame"]
            or geometry["native_frame"] != first["world_frame"]["native_frame"]
            or set(geometry["actors"]) != set(ROLES)
            or set(info["actor_ids"]) != set(ROLES) or set(info["blueprints"]) != set(ROLES)):
        raise ValueError("initial actor geometry frame or role identity differs")
    native_ids = set()
    expected_blueprints = {"ego": manifest["expected_vehicle_blueprint"],
                           "ped_01": manifest["expected_pedestrian_blueprint_from_probe"]}
    for role in ROLES:
        actor = geometry["actors"][role]
        native_id = actor["actor_id"]
        if (type(native_id) is not int or native_id <= 0 or native_id in native_ids
                or native_id != info["actor_ids"][role] or actor["blueprint_id"] != info["blueprints"][role]
                or actor["blueprint_id"] != expected_blueprints[role]):
            raise ValueError("initial actor id or blueprint differs")
        native_ids.add(native_id)
        position = _vector(actor["world_position_xyz_m"], 3)
        rotation = _vector(actor["world_rotation_roll_pitch_yaw_deg"], 3)
        local_center = _vector(actor["box_local_center_xyz_m"], 3)
        extent = _vector(actor["box_local_extent_xyz_m"], 3)
        local_rotation = _vector(actor["box_local_rotation_roll_pitch_yaw_deg"], 3)
        if min(extent) <= 0:
            raise ValueError("initial actor box extent is not positive")
        vertices = [_vector(value, 3) for value in actor["box_world_vertices_xyz_m"]]
        if len(vertices) != 8:
            raise ValueError("initial actor box does not have eight vertices")
        actual_distances = sorted(math.dist(a, b) for a, b in combinations(vertices, 2))
        ideal = list(product(*[(-value, value) for value in extent]))
        ideal_distances = sorted(math.dist(a, b) for a, b in combinations(ideal, 2))
        if any(abs(a - b) > .002 for a, b in zip(actual_distances, ideal_distances)):
            raise ValueError("initial actor box vertices and extents differ")
        expected_vertices = []
        for corner in product(*[(-value, value) for value in extent]):
            local = _rotate_carla(corner, local_rotation)
            local = tuple(a + b for a, b in zip(local_center, local))
            world = _rotate_carla(local, rotation)
            expected_vertices.append(tuple(a + b for a, b in zip(position, world)))
        if not _match_vertices(expected_vertices, vertices, .005):
            raise ValueError("initial actor box transform and world vertices differ")
        def project(point):
            delta = (point[0] - origin[0], point[1] - origin[1])
            return tuple(delta[0] * axis[0] + delta[1] * axis[1] for axis in axes)
        state = first["world_frame"]["actors"][role]
        if (math.dist(project(position), _vector(state["position_sl_m"], 2)) > .001
                or _angle_delta(math.radians(rotation[2]) - yaw, _finite(state["body_heading_rad"])) > .001):
            raise ValueError("initial geometry and first actor pose differ")
        projected = _hull([project(point) for point in vertices])
        recorded = [_vector(point, 2) for point in state["box_vertices_sl_m"]]
        if len(recorded) < 3 or _polygon_distance(projected, recorded) > .001:
            raise ValueError("initial 3D geometry and 2D actor outline differ")


def _verify_cleanup(info, cleanup, summary):
    receipt = summary["artifact_manifest"]["cleanup"]
    owned, destroyed = receipt["owned_actor_ids"], receipt["destroyed_actor_ids"]
    native_owned = cleanup.get("owned_actor_ids")
    absence = cleanup.get("absence_rpc")
    if (not isinstance(owned, list) or not owned or len(set(owned)) != len(owned)
            or not isinstance(destroyed, list) or len(destroyed) != len(owned) or set(owned) != set(destroyed)
            or receipt.get("errors") != [] or cleanup.get("errors") != []
            or type(receipt.get("world_ticks_requested")) is not int or receipt["world_ticks_requested"] != 0
            or cleanup.get("status") != "passed" or cleanup.get("requested_world_tick") is not False
            or not isinstance(native_owned, list) or any(type(value) is not int or value <= 0 for value in native_owned)
            or owned != [str(value) for value in native_owned]
            or not isinstance(absence, dict) or set(absence) != set(owned)
            or any(value != "unable to destroy actor: not found" for value in absence.values())
            or cleanup.get("remaining_actor_ids") != [] or cleanup.get("collision_callbacks") != []
            or not {str(value) for value in info["actor_ids"].values()}.issubset(set(owned))):
        raise ValueError("contact, cleanup error or actor destruction not confirmed")


def _verify_trace(config, item, rows, info):
    first_native = info["first_native_frame"]
    if type(first_native) is not int or first_native < 0:
        raise ValueError("initial native frame invalid")
    actors = {actor["actor_id"]: actor for actor in config["scene"]["actors"]}
    if set(actors) != set(ROLES):
        raise ValueError("configured participant roles differ")
    ped_start, command_ids, initial_offsets, previous_states = None, set(), {}, {}
    for frame, row in enumerate(rows):
        world = row["world_frame"]
        if (world["episode_id"] != item["run_id"] or type(world["frame"]) is not int or world["frame"] != frame
                or type(world["native_frame"]) is not int or world["native_frame"] != first_native + frame
                or type(world["time_ns"]) is not int or world["time_ns"] != frame * 50_000_000
                or set(world["actors"]) != set(ROLES) or set(world["feedback"]) != set(ROLES)
                or world["contact_events"] != []):
            raise ValueError("frame identity, sequence, participants or contact differs")
        polygons = {}
        for role in ROLES:
            state = world["actors"][role]
            position = _vector(state["position_sl_m"], 2)
            velocity = _vector(state["velocity_sl_m"], 2)
            _finite(state["body_heading_rad"])
            polygon = [_vector(point, 2) for point in state["box_vertices_sl_m"]]
            if (state["actor_id"] != role or state["availability"] != "live" or len(polygon) < 3
                    or abs(_polygon_area(polygon)) <= 1e-10
                    or world["feedback"][role]["actor_id"] != role
                    or type(world["feedback"][role]["frame"]) is not int or world["feedback"][role]["frame"] != frame
                    or world["feedback"][role]["own_state"] != state):
                raise ValueError("actor state or feedback differs")
            convex = _hull(polygon)
            if _polygon_distance(polygon, convex) > .001 or abs(abs(_polygon_area(polygon)) - abs(_polygon_area(convex))) > 1e-6:
                raise ValueError("actor outline is not a valid convex polygon")
            polygons[role] = convex
            center = _polygon_center(convex)
            offset = (center[0] - position[0], center[1] - position[1])
            heading = state["body_heading_rad"]
            if frame == 0:
                initial_offsets[role] = (offset, heading)
            else:
                initial_offset, initial_heading = initial_offsets[role]
                delta = math.remainder(heading - initial_heading, 2 * math.pi)
                expected_offset = (initial_offset[0]*math.cos(delta) - initial_offset[1]*math.sin(delta),
                                   initial_offset[0]*math.sin(delta) + initial_offset[1]*math.cos(delta))
                if math.dist(offset, expected_offset) > .25:
                    raise ValueError("actor position and outline center differ")
                prior_position, prior_velocity = previous_states[role]
                displacement = (position[0] - prior_position[0], position[1] - prior_position[1])
                integrated = tuple(.025 * (a + b) for a, b in zip(prior_velocity, velocity))
                if math.dist(displacement, integrated) > .05:
                    raise ValueError("actor position and velocity are temporally inconsistent")
            previous_states[role] = (position, velocity)
            if frame == 0:
                if (math.dist(position, actors[role]["initial_state"]["position_sl_m"]) > .25
                        or math.hypot(*velocity) > .1
                        or (role == "ego" and _angle_delta(state["body_heading_rad"], 0.) > math.radians(5.))):
                    raise ValueError("initial actor position, velocity or heading differs")
                if role == "ped_01":
                    ped_start = position
                if world["feedback"][role]["applied_command_id"] is not None or world["feedback"][role]["control_readback"] != {}:
                    raise ValueError("initial frame unexpectedly has prior control")
            if role == "ped_01" and (math.dist(position, ped_start) > .05 or math.hypot(*velocity) > .1):
                raise ValueError("pedestrian did not remain stationary")
        if _overlap_area(polygons["ego"], polygons["ped_01"]) > 1e-10:
            raise ValueError("participant outlines overlap")
        if row["active_intents"]["ped_01"]["intent"]["action"] != "WAIT":
            raise ValueError("pedestrian active intent is not WAIT")
        if (type(row["task_result"]["frame"]) is not int or row["task_result"]["frame"] != frame
                or row["task_result"]["contact_events"] != world["contact_events"]
                or (frame < 120 and row["task_result"]["termination_reason"] is not None)):
            raise ValueError("task result frame, contact or termination differs")
        commands = row["issued_commands"]
        if frame == 120:
            if commands != [] or row["task_result"]["termination_reason"] != "timeout":
                raise ValueError("terminal frame or termination differs")
            continue
        if not isinstance(commands, list) or len(commands) != 2 or {x["actor_id"] for x in commands} != set(ROLES):
            raise ValueError("command batch roles differ")
        next_feedback = rows[frame + 1]["world_frame"]["feedback"]
        for command in commands:
            role = command["actor_id"]
            values = command["control_values"]
            actual = next_feedback[role]["control_readback"]
            command_id = command["command_id"]
            plan = row["plans"][role]
            required = ({"throttle", "brake", "steer", "hand_brake", "reverse"} if role == "ego"
                        else {"speed_mps", "heading_rad", "direction_sl", "jump"})
            if (not isinstance(command_id, str) or not command_id or command_id in command_ids
                    or command.get("control_type") != ("vehicle" if role == "ego" else "walker")
                    or type(command["issued_frame"]) is not int or command["issued_frame"] != frame
                    or type(command["apply_frame"]) is not int or command["apply_frame"] != frame + 1
                    or type(command["valid_through_frame"]) is not int or command["valid_through_frame"] != frame + 1
                    or plan["actor_id"] != role or plan["plan_id"] != command["plan_id"]
                    or plan["intent_id"] != command["intent_id"]
                    or type(plan["valid_from_frame"]) is not int or type(plan["valid_until_frame"]) is not int
                    or not plan["valid_from_frame"] <= frame + 1 <= plan["valid_until_frame"]
                    or sum(sample.get("frame") == frame + 1 for sample in plan["samples"]) != 1
                    or (role == "ped_01" and row["active_intents"][role]["intent"]["intent_id"] != command["intent_id"])
                    or next_feedback[role]["applied_command_id"] != command["command_id"]
                    or not isinstance(values, dict) or set(values) != required or not isinstance(actual, dict)
                    or not set(values).issubset(actual)
                    or any(not _same_control(value, actual[name]) for name, value in values.items())):
                raise ValueError("control command or next-frame readback differs")
            command_ids.add(command_id)


def audit(manifest_path, input_root):
    manifest_path = Path(os.path.abspath(manifest_path))
    batch = _Root(manifest_path.parent.parent)
    manifest_raw = _read(batch.path, str(manifest_path.relative_to(batch.path)), {}, boundary=batch)
    manifest = _parse(manifest_raw)
    runs = manifest.get("runs")
    if (manifest.get("schema_version") != "b100.preapproach_calibration_manifest.v3"
            or not isinstance(runs, list) or len(runs) != 14):
        raise ValueError("v3 fourteen-run calibration manifest required")
    approved = manifest.get("runtime_source")
    if (not isinstance(approved, dict) or not isinstance(approved.get("commit"), str)
            or not re.fullmatch(r"[0-9a-f]{40}", approved["commit"])
            or not isinstance(approved.get("files"), dict) or not approved["files"]):
        raise ValueError("approved runtime source manifest missing")
    required = {"__init__.py", "carla_adapter.py", "configuration.py", "launcher.py", "gpu_evidence.py", "runtime.py", "recording.py"}
    if (not required.issubset(approved["files"])
            or any(not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_]+\.py", name)
                   or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
                   for name, digest in approved["files"].items())
            or approved.get("manifest_sha256") != _source_manifest_sha(approved["files"])):
        raise ValueError("approved runtime source file set or digest invalid")
    for name, digest in manifest["initial_actor_geometry"]["implementation_source_sha256"].items():
        if approved["files"].get(Path(name).name) != digest:
            raise ValueError("initial geometry source differs from approved runtime")
    ids = [item.get("run_id") for item in runs]
    if (any(not isinstance(value, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,79}", value) for value in ids)
            or len(set(ids)) != 14):
        raise ValueError("run IDs invalid or repeated")
    groups = {}
    for item in runs:
        offset = item["offset_m"]
        if (type(offset) is not int or offset not in range(-3, 4) or item["repeat"] not in (1, 2)
                or type(item["repeat"]) is not int or item["seed"] != 1001
                or item.get("batch_output_relative") != "cases/" + item["run_id"]
                or item.get("audit_input_relative") != item["run_id"]
                or abs(_finite(item["initial_s_m"]) - (CENTER + offset)) > 1e-10):
            raise ValueError("calibration grid differs")
        groups.setdefault(offset, []).append(item)
    if set(groups) != set(range(-3, 4)) or any(sorted(item["repeat"] for item in values) != [1, 2] for values in groups.values()):
        raise ValueError("calibration repeats differ")
    root = _Root(input_root)
    results = [_read_run(item, manifest, batch, root) for item in runs]
    shared_renderer = _renderer_evidence(root.path / "launcher", manifest, root)
    for result in results:
        run_launcher = root.path / result["run_id"] / "launcher"
        result["renderer_evidence"] = (_renderer_evidence(run_launcher, manifest, root)
                                       if os.path.lexists(run_launcher) else shared_renderer)
    by_id = {item["run_id"]: item for item in results}
    windows = []
    for offset, values in sorted(groups.items()):
        repeats = [by_id[item["run_id"]] for item in values]
        common = sorted(set(repeats[0]["eligible_branch_frames"]) & set(repeats[1]["eligible_branch_frames"]))
        windows.append({"offset_m": offset, "initial_s_m": CENTER + offset,
                        "run_ids": [item["run_id"] for item in values], "common_branch_frames": common})
    choices = [(abs(row["offset_m"]), row["initial_s_m"], frame)
               for row in windows for frame in row["common_branch_frames"]]
    all_terminal = all(item["terminal_record_seen"] for item in results)
    all_renderer = all(item["renderer_evidence"]["status"] == "present" for item in results)
    selected = None
    if choices and all_terminal and all_renderer:
        _, position, frame = min(choices)
        selected = {"initial_s_m": position, "branch_frame": frame}
    selection_status = ("awaiting_terminal_records" if not all_terminal else
                        "awaiting_renderer_evidence" if not all_renderer else
                        "provisional_center_review" if selected is not None else "no_common_window")
    return {"schema_version": "b100.preapproach_calibration_audit.v1", "status": "offline_precheck",
            "manifest_sha256": _sha(manifest_raw), "runs": results, "windows": windows,
            "selected_candidate": selected, "selection_status": selection_status,
            "passed_runs": sum(item["status"] == "passed" for item in results),
            "failed_runs": sum(item["status"] == "failed" for item in results),
            "provenance_and_gpu": "center_independent_verification_required"}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--input-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    result = audit(args.manifest, args.input_root)
    with args.out.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({"status": result["status"], "passed_runs": result["passed_runs"],
                      "failed_runs": result["failed_runs"], "selected_candidate": result["selected_candidate"]}))
    return int(result["failed_runs"] != 0 or result["selection_status"].startswith("awaiting_"))


if __name__ == "__main__":
    raise SystemExit(main())
