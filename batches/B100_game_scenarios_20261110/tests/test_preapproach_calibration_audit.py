"""Synthetic calibration output checks; no CARLA, GPU or real trajectories."""
from copy import deepcopy
from dataclasses import replace
from itertools import product
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
import preapproach_calibration_audit as checker


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode(value))


def rectangle(s, lateral, heading, extent):
    c, v = math.cos(heading), math.sin(heading)
    return [[s + c*x - v*y, lateral + v*x + c*y]
            for x, y in ((extent[0], extent[1]), (-extent[0], extent[1]),
                         (-extent[0], -extent[1]), (extent[0], -extent[1]))]


def make_fixture(directory):
    batch, runs = directory / "batch", directory / "runs"
    manifest_path = batch / "configs/preapproach_calibration_manifest_v3.json"
    manifest_path.parent.mkdir(parents=True)
    manifest = json.loads((BATCH / "configs/preapproach_calibration_manifest_v2.json").read_bytes())
    write(runs / "launcher/config.json", {"require_renderer_process_identity": True, "gpu_index": 4,
          "carla_root": checker.CARLA_ROOT,
          "gpu_uuid": manifest["gpu_uuid"], "rpc_port": manifest["rpc_port"], "quality": "Epic",
          "client_container": "xfs-grad-trajectory169-gpu4-v2"})
    write(runs / "launcher/renderer_process_identity.json", {"captured_at": "2026-11-11T09:00:00+00:00",
          "rpc_port": manifest["rpc_port"], "required_gpu_uuid": manifest["gpu_uuid"], "records": [{
              "pid": 201, "ppid": 5, "executable": "CarlaUE4-Linux-Shipping",
              "command": checker.CARLA_ROOT + "/CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping -RenderOffScreen -carla-rpc-port=22600",
              "gpu_uuid": manifest["gpu_uuid"], "process_type": "C+G", "os_identity": {
                  "process_start_ticks": 201, "minimum_start_ticks": 200,
                  "executable_path": checker.CARLA_ROOT + "/CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping",
                  "executable_device": 22, "executable_inode": 33, "rpc_listening_socket_inodes": ["444"]}}]})
    write(runs / "launcher/renderer_cleanup.json", {"success": True,
          "targets": [{"pid": 201, "status": "exited", "forced": False}]})
    write(runs / "launcher/status.json", {"stage": "passed"})
    source_files = {}
    commit = manifest["initial_actor_geometry"]["implementation_commit"]
    names = ("__init__.py", "carla_adapter.py", "configuration.py", "launcher.py", "gpu_evidence.py", "runtime.py", "recording.py")
    for basename in names:
        name = "src/trajectory_game/" + basename
        raw = subprocess.check_output(["git", "show", f"{commit}:{name}"], cwd=ROOT)
        expected = manifest["initial_actor_geometry"]["implementation_source_sha256"].get(name)
        if expected is not None:
            assert hashlib.sha256(raw).hexdigest() == expected
        source_files[Path(name).name] = raw
    source_hashes = {name: hashlib.sha256(raw).hexdigest() for name, raw in source_files.items()}
    source_manifest_sha = checker._source_manifest_sha(source_hashes)
    manifest["schema_version"] = "b100.preapproach_calibration_manifest.v3"
    manifest["runtime_source"] = {"commit": commit, "files": source_hashes, "manifest_sha256": source_manifest_sha}
    yaw = math.radians(.352127075)
    origin = (-28.581729889, 140.535552979, 0.)
    axes = ((math.cos(yaw), math.sin(yaw)), (-math.sin(yaw), math.cos(yaw)))
    def xyz(s, lateral, z):
        return [origin[0] + s*axes[0][0] + lateral*axes[1][0],
                origin[1] + s*axes[0][1] + lateral*axes[1][1], z]
    for item in manifest["runs"]:
        item.pop("remote_output", None)
        item.pop("remote_config", None)
        item["batch_output_relative"] = "cases/" + item["run_id"]
        item["audit_input_relative"] = item["run_id"]
        cfg_path = batch / item["config"]
        cfg_path.parent.mkdir(parents=True, exist_ok=True)
        cfg = json.loads((BATCH / item["config"]).read_bytes())
        cfg["source_manifest"].update(runtime_source_commit=commit, runtime_source_manifest_sha256=source_manifest_sha)
        cfg_path.write_bytes(encode(cfg))
        item["config_sha256"] = hashlib.sha256(cfg_path.read_bytes()).hexdigest()
        run_id = item["run_id"]
        run_root, episode = runs / run_id, runs / run_id / run_id
        episode.mkdir(parents=True)
        (run_root / "source/trajectory_game").mkdir(parents=True)
        (run_root / "source/input_config.json").write_bytes(cfg_path.read_bytes())
        for name, raw in source_files.items():
            (run_root / "source/trajectory_game" / name).write_bytes(raw)
        source = {"config_sha256": item["config_sha256"], "runtime_source_commit": commit,
                  "runtime_source_manifest_sha256": source_manifest_sha, "runtime_source_sha256": source_hashes}
        write(run_root / "pilot_summary.json", {"status": "passed", "fault": None,
              "episodes": [{"episode_id": run_id, "fault": None, "task_outcome": "timeout", "frame_count": 121}],
              "source_manifest": source})
        write(episode / "source_manifest.json", source)
        actor_ids = {"ego": 11, "ped_01": 12}
        blueprints = {"ego": manifest["expected_vehicle_blueprint"],
                      "ped_01": manifest["expected_pedestrian_blueprint_from_probe"]}
        info = {"map": "Carla/Maps/Town10HD_Opt", "origin_xyz_m": list(origin), "yaw_rad": yaw,
                "axes": axes, "actor_ids": actor_ids, "blueprints": blueprints, "first_native_frame": 100}
        write(episode / "carla_world.json", info)
        initial = {"ego": (item["initial_s_m"], 0., 0., (2.4, .95, .8)),
                   "ped_01": (18., 3., -math.pi/2, (.3, .3, .9))}
        geometry = {"schema_version": "carla_initial_actor_geometry.v1", "episode_frame": 0,
                    "native_frame": 100, "actors": {}}
        for role, (s, lateral, heading, extent) in initial.items():
            center = xyz(s, lateral, 1.)
            angle = yaw + heading
            c, v = math.cos(angle), math.sin(angle)
            vertices = [[center[0] + c*x - v*y, center[1] + v*x + c*y, center[2] + z]
                        for x, y, z in product((-extent[0], extent[0]), (-extent[1], extent[1]),
                                               (-extent[2], extent[2]))]
            geometry["actors"][role] = {"actor_id": actor_ids[role], "blueprint_id": blueprints[role],
                "world_position_xyz_m": center, "world_rotation_roll_pitch_yaw_deg": [0., 0., math.degrees(angle)],
                "box_local_center_xyz_m": [0., 0., 0.], "box_local_extent_xyz_m": list(extent),
                "box_local_rotation_roll_pitch_yaw_deg": [0., 0., 0.], "box_world_vertices_xyz_m": vertices}
        write(episode / "carla_initial_actor_geometry.json", geometry)
        write(episode / "carla_cleanup.json", {"status": "passed", "requested_world_tick": False,
              "owned_actor_ids": [11, 12, 13], "absence_rpc": {
                  str(value): "unable to destroy actor: not found" for value in (11, 12, 13)},
              "errors": [], "remaining_actor_ids": [], "collision_callbacks": []})
        rows, previous, s = [], {}, item["initial_s_m"]
        for frame in range(121):
            speed = 4.2205 * min(frame / 20., 1.)
            if frame:
                last_speed = 4.2205 * min((frame-1) / 20., 1.)
                s += (last_speed + speed) * .025
            states = {}
            for role in ("ego", "ped_01"):
                start_s, lateral, heading, extent = initial[role]
                position = [s if role == "ego" else start_s, lateral]
                velocity = [speed if role == "ego" else 0., 0.]
                states[role] = {"actor_id": role, "position_sl_m": position, "velocity_sl_m": velocity,
                    "body_heading_rad": heading, "motion_heading_rad": None,
                    "box_vertices_sl_m": rectangle(*position, heading, extent), "availability": "live"}
            feedback = {role: {"actor_id": role, "frame": frame, "own_state": deepcopy(states[role]),
                "applied_command_id": previous[role]["command_id"] if previous else None,
                "control_readback": deepcopy(previous[role]["control_values"]) if previous else {}, "tracking_error": {}}
                for role in states}
            commands = []
            if frame < 120:
                for role in states:
                    values = ({"throttle": .2, "brake": 0., "steer": 0., "hand_brake": False, "reverse": False}
                              if role == "ego" else {"speed_mps": 0., "heading_rad": -math.pi/2,
                                                     "direction_sl": [0., -1.], "jump": False})
                    commands.append({"actor_id": role, "command_id": f"{role}.control.{frame}",
                                     "issued_frame": frame, "apply_frame": frame+1,
                                     "valid_through_frame": frame+1, "plan_id": f"{role}.plan.{frame}",
                                     "intent_id": "ego.fixed" if role == "ego" else "ped_01.intent.0",
                                     "control_type": "vehicle" if role == "ego" else "walker", "control_values": values})
            world = {"episode_id": run_id, "frame": frame, "native_frame": 100+frame,
                     "time_ns": frame*50_000_000, "actors": states, "feedback": feedback, "contact_events": []}
            rows.append({"world_frame": world, "issued_commands": commands,
                         "plans": {command["actor_id"]: {"actor_id": command["actor_id"],
                                   "plan_id": command["plan_id"], "intent_id": command["intent_id"],
                                   "valid_from_frame": frame+1, "valid_until_frame": frame+1,
                                   "samples": [{"frame": frame+1}]} for command in commands},
                         "active_intents": {"ped_01": {"intent": {"action": "WAIT", "intent_id": "ped_01.intent.0"}}},
                         "task_result": {"frame": frame, "contact_events": [],
                                         "termination_reason": "timeout" if frame == 120 else None}})
            previous = {command["actor_id"]: command for command in commands}
        trace = b"".join(encode(row) for row in rows)
        (episode / "steps.jsonl").write_bytes(trace)
        write(episode / "episode_summary.json", {"episode_id": run_id, "fault": None, "task_outcome": "timeout",
            "frame_count": 121, "clock": {"physics_step_ns": 50_000_000}, "artifact_manifest": {
                "backend": "carla", "steps_sha256": hashlib.sha256(trace).hexdigest(), "steps_rows": 121,
                "cleanup": {"owned_actor_ids": ["11", "12", "13"], "destroyed_actor_ids": ["11", "12", "13"],
                            "errors": [], "world_ticks_requested": 0}}})
    write(manifest_path, manifest)
    return manifest_path, runs, manifest


class CalibrationAuditTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="b100_calibration_audit_", dir=BATCH / "runs")
        cls.manifest, cls.runs, cls.data = make_fixture(Path(cls.temp.name))

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def setUp(self):
        self.run_id = self.data["runs"][0]["run_id"]
        self.episode = self.runs / self.run_id / self.run_id
        self.saved = {}

    def tearDown(self):
        for path, raw in self.saved.items():
            path.write_bytes(raw)

    def alter(self, path, change):
        raw = path.read_bytes()
        self.saved.setdefault(path, raw)
        value = json.loads(raw)
        change(value)
        path.write_bytes(encode(value))

    def alter_trace(self, change):
        path, summary = self.episode / "steps.jsonl", self.episode / "episode_summary.json"
        self.saved.setdefault(path, path.read_bytes())
        rows = [json.loads(line) for line in path.read_bytes().splitlines()]
        change(rows)
        raw = b"".join(encode(row) for row in rows)
        path.write_bytes(raw)
        self.alter(summary, lambda value: value["artifact_manifest"].update(steps_sha256=hashlib.sha256(raw).hexdigest()))

    def run_audit(self):
        return checker.audit(self.manifest, self.runs)

    def test_complete_fixture_and_common_window_selection(self):
        report = self.run_audit()
        self.assertEqual((report["passed_runs"], report["failed_runs"]), (14, 0))
        self.assertEqual(report["selected_candidate"]["initial_s_m"], checker.CENTER)
        self.assertGreaterEqual(report["selected_candidate"]["branch_frame"], 10)
        self.assertEqual(report["status"], "offline_precheck")

    def test_cli_creates_output_once_and_keeps_it_on_retry(self):
        output = Path(self.temp.name) / "cli_report.json"
        command = [sys.executable, "-B", str(BATCH / "preapproach_calibration_audit.py"),
                   "--manifest", str(self.manifest), "--input-root", str(self.runs), "--out", str(output)]
        first = subprocess.run(command, capture_output=True, timeout=30)
        self.assertEqual(first.returncode, 0, first.stderr.decode(errors="replace"))
        original = output.read_bytes()
        self.assertEqual(json.loads(original)["passed_runs"], 14)
        second = subprocess.run(command, capture_output=True, timeout=30)
        self.assertNotEqual(second.returncode, 0)
        self.assertEqual(output.read_bytes(), original)

    def test_shared_point_runner_trace_with_mocked_carla_evidence(self):
        sys.path.insert(0, str(ROOT / "src"))
        from trajectory_game.configuration import assemble, load_run_spec
        from trajectory_game.runtime import EpisodeRunner
        item = next(value for value in self.data["runs"] if value["offset_m"] == 0 and value["repeat"] == 1)
        self.run_id = item["run_id"]
        self.episode = self.runs / self.run_id / self.run_id
        spec = load_run_spec(self.manifest.parent.parent / item["config"])
        output = Path(self.temp.name) / "real_point_runner_output"
        point = replace(spec, resources=dict(spec.resources, backend="point", capture_initial_actor_geometry=False,
                                             output=str(output)))
        self.assertIsNone(EpisodeRunner().run(point, assemble(point)).fault)
        path = self.episode / "steps.jsonl"
        self.saved[path] = path.read_bytes()
        raw = (output / "steps.jsonl").read_bytes()
        path.write_bytes(raw)
        self.alter(self.episode / "episode_summary.json",
                   lambda value: value["artifact_manifest"].update(steps_sha256=hashlib.sha256(raw).hexdigest()))
        self.alter(self.episode / "carla_world.json", lambda value: value.update(first_native_frame=0))
        self.alter(self.episode / "carla_initial_actor_geometry.json", lambda value: value.update(native_frame=0))
        report = self.run_audit()
        selected = next(value for value in report["runs"] if value["run_id"] == self.run_id)
        self.assertEqual(selected["status"], "passed", selected["errors"])

    def test_geometry_identity_frame_and_vertices_rejected(self):
        path = self.episode / "carla_initial_actor_geometry.json"
        for mutate in (lambda value: value.update(native_frame=101),
                       lambda value: value["actors"]["ego"].update(actor_id=999),
                       lambda value: value["actors"]["ego"]["box_world_vertices_xyz_m"][0].__setitem__(0, 123.),
                       lambda value: [point.__setitem__(2, point[2]+100.) for point in value["actors"]["ego"]["box_world_vertices_xyz_m"]],
                       lambda value: value["actors"]["ego"].update(box_local_center_xyz_m=[100., 0., 0.]),
                       lambda value: value["actors"]["ego"].update(box_local_rotation_roll_pitch_yaw_deg=[0., 0., 60.])):
            original = path.read_bytes()
            self.alter(path, mutate)
            report = self.run_audit()
            self.assertEqual((report["passed_runs"], report["failed_runs"]), (13, 1))
            path.write_bytes(original)

    def test_nonzero_local_center_and_quarter_turn_are_accepted(self):
        config = json.loads((self.manifest.parent.parent / self.data["runs"][0]["config"]).read_bytes())
        info = json.loads((self.episode / "carla_world.json").read_bytes())
        geometry = json.loads((self.episode / "carla_initial_actor_geometry.json").read_bytes())
        first = json.loads((self.episode / "steps.jsonl").read_bytes().splitlines()[0])
        actor = geometry["actors"]["ego"]
        actor["box_local_center_xyz_m"] = [1., 0., 0.]
        actor["box_local_rotation_roll_pitch_yaw_deg"] = [0., 0., 90.]
        s = self.data["runs"][0]["initial_s_m"]
        yaw = info["yaw_rad"]
        origin = info["origin_xyz_m"]
        axes = ((math.cos(yaw), math.sin(yaw)), (-math.sin(yaw), math.cos(yaw)))
        actor["box_world_vertices_xyz_m"] = [[origin[0] + (s+1-y)*axes[0][0] + x*axes[1][0],
                                              origin[1] + (s+1-y)*axes[0][1] + x*axes[1][1], 1.+z]
                                             for x, y, z in product((-2.4, 2.4), (-.95, .95), (-.8, .8))]
        first["world_frame"]["actors"]["ego"]["box_vertices_sl_m"] = rectangle(s+1., 0., math.pi/2, (2.4, .95, .8))
        checker._verify_geometry(config, self.data, info, geometry, first)

    def test_quarter_pitch_uses_carla_rotation_convention(self):
        config = json.loads((self.manifest.parent.parent / self.data["runs"][0]["config"]).read_bytes())
        info = json.loads((self.episode / "carla_world.json").read_bytes())
        geometry = json.loads((self.episode / "carla_initial_actor_geometry.json").read_bytes())
        first = json.loads((self.episode / "steps.jsonl").read_bytes().splitlines()[0])
        actor = geometry["actors"]["ego"]
        s = self.data["runs"][0]["initial_s_m"]
        yaw, origin = info["yaw_rad"], info["origin_xyz_m"]
        axes = ((math.cos(yaw), math.sin(yaw)), (-math.sin(yaw), math.cos(yaw)))
        actor["world_rotation_roll_pitch_yaw_deg"] = [0., 90., math.degrees(yaw)]
        actor["box_world_vertices_xyz_m"] = [[origin[0] + (s-z)*axes[0][0] + y*axes[1][0],
                                              origin[1] + (s-z)*axes[0][1] + y*axes[1][1], 1.+x]
                                             for x, y, z in product((-2.4, 2.4), (-.95, .95), (-.8, .8))]
        first["world_frame"]["actors"]["ego"]["box_vertices_sl_m"] = rectangle(s, 0., 0., (.8, .95, 2.4))
        checker._verify_geometry(config, self.data, info, geometry, first)

    def test_negative_native_frames_rejected_even_if_all_sources_agree(self):
        self.alter(self.episode / "carla_world.json", lambda value: value.update(first_native_frame=-10))
        self.alter(self.episode / "carla_initial_actor_geometry.json", lambda value: value.update(native_frame=-10))
        self.alter_trace(lambda rows: [row["world_frame"].update(native_frame=index-10) for index, row in enumerate(rows)])
        report = self.run_audit()
        self.assertEqual(report["runs"][0]["status"], "failed")

    def test_bad_control_fails_even_with_updated_trace_digest(self):
        self.alter_trace(lambda rows: rows[1]["world_frame"]["feedback"]["ego"]["control_readback"].update(throttle=.9))
        report = self.run_audit()
        self.assertEqual(report["runs"][0]["status"], "failed")
        self.assertIn("readback", report["runs"][0]["errors"][0]["message"])

    def test_duplicate_frame_fails_even_with_updated_trace_digest(self):
        self.alter_trace(lambda rows: rows[41]["world_frame"].update(frame=40))
        report = self.run_audit()
        self.assertEqual(report["runs"][0]["status"], "failed")
        self.assertIn("frame", report["runs"][0]["errors"][0]["message"])

    def test_reused_command_id_fails_even_if_next_readback_matches(self):
        def duplicate(rows):
            command_id = rows[0]["issued_commands"][0]["command_id"]
            rows[1]["issued_commands"][0]["command_id"] = command_id
            rows[2]["world_frame"]["feedback"]["ego"]["applied_command_id"] = command_id
        self.alter_trace(duplicate)
        self.assertEqual(self.run_audit()["runs"][0]["status"], "failed")

    def test_wrong_command_validity_and_plan_binding_are_rejected(self):
        for mutate in (lambda rows: rows[1]["issued_commands"][0].update(valid_through_frame=3),
                       lambda rows: rows[1]["issued_commands"][0].update(plan_id="another-plan")):
            trace = self.episode / "steps.jsonl"
            summary = self.episode / "episode_summary.json"
            original_trace, original_summary = trace.read_bytes(), summary.read_bytes()
            self.alter_trace(mutate)
            self.assertEqual(self.run_audit()["runs"][0]["status"], "failed")
            trace.write_bytes(original_trace)
            summary.write_bytes(original_summary)

    def test_late_contact_and_cleanup_failure_are_not_ignored(self):
        path = self.episode / "carla_cleanup.json"
        self.alter(path, lambda value: value["collision_callbacks"].append({"native_frame": 220, "other_id": 77}))
        report = self.run_audit()
        self.assertEqual(report["runs"][0]["status"], "failed")
        self.assertIn("contact", report["runs"][0]["errors"][0]["message"])
        self.assertEqual(report["runs"][0]["collision_callbacks"], [{"native_frame": 220, "other_id": 77}])

    def test_participant_cleanup_receipts_must_agree(self):
        info = {"actor_ids": {"ego": 11, "ped_01": 12}}
        cleanup = {"status": "passed", "requested_world_tick": False, "owned_actor_ids": [11, 12, 13],
                   "absence_rpc": {str(value): "unable to destroy actor: not found" for value in (11, 12, 13)},
                   "errors": [], "remaining_actor_ids": [], "collision_callbacks": []}
        receipt = {"owned_actor_ids": ["11", "12", "13"], "destroyed_actor_ids": ["11", "12", "13"],
                   "errors": [], "world_ticks_requested": 0}
        summary = {"artifact_manifest": {"cleanup": receipt}}
        checker._verify_cleanup(info, cleanup, summary)
        for change in (lambda data, result: data.update(status="failed"),
                       lambda data, result: data.update(requested_world_tick=True),
                       lambda data, result: data.update(owned_actor_ids=[11, 12, 99]),
                       lambda data, result: data.update(absence_rpc={}),
                       lambda data, result: data["absence_rpc"].update({"13": "timeout"}),
                       lambda data, result: result["artifact_manifest"]["cleanup"].update(world_ticks_requested=1),
                       lambda data, result: result["artifact_manifest"]["cleanup"].update(destroyed_actor_ids=["11", "12", "13", "13"])):
            with self.subTest(change=change):
                invalid_cleanup, invalid_summary = deepcopy(cleanup), deepcopy(summary)
                change(invalid_cleanup, invalid_summary)
                with self.assertRaises(ValueError):
                    checker._verify_cleanup(info, invalid_cleanup, invalid_summary)
        path = self.episode / "carla_cleanup.json"
        self.alter(path, lambda value: value.update(status="failed"))
        report = self.run_audit()
        self.assertEqual(report["runs"][0]["status"], "failed")
        self.assertEqual(report["runs"][0]["eligible_branch_frames"], [])

    def test_overlap_is_recomputed_when_contact_event_is_missing(self):
        center = next(item for item in self.data["runs"] if item["offset_m"] == 0 and item["repeat"] == 1)
        self.run_id = center["run_id"]
        self.episode = self.runs / self.run_id / self.run_id
        def overlap(rows):
            for frame, row in enumerate(rows[1:], 1):
                state = row["world_frame"]["actors"]["ego"]
                state["position_sl_m"][1] = min(frame*.02, 2.)
                state["velocity_sl_m"][1] = .4 if frame <= 100 else 0.
                state["box_vertices_sl_m"] = rectangle(*state["position_sl_m"], 0., (2.4, .95, .8))
                row["world_frame"]["feedback"]["ego"]["own_state"] = deepcopy(state)
        self.alter_trace(overlap)
        report = self.run_audit()
        checked = next(item for item in report["runs"] if item["run_id"] == self.run_id)
        self.assertEqual(checked["status"], "failed")
        self.assertIn("overlap", checked["errors"][0]["message"])

    def test_position_jump_and_outline_detachment_are_rejected(self):
        def jump(rows, move_box):
            state = rows[40]["world_frame"]["actors"]["ego"]
            state["position_sl_m"][0] += 100.
            if move_box:
                for point in state["box_vertices_sl_m"]:
                    point[0] += 100.
            rows[40]["world_frame"]["feedback"]["ego"]["own_state"] = deepcopy(state)
        for move_box in (True, False):
            trace, summary = self.episode / "steps.jsonl", self.episode / "episode_summary.json"
            old_trace, old_summary = trace.read_bytes(), summary.read_bytes()
            self.alter_trace(lambda rows: jump(rows, move_box))
            report = self.run_audit()
            self.assertEqual(report["runs"][0]["status"], "failed")
            self.assertIn("temporally inconsistent" if move_box else "outline center", report["runs"][0]["errors"][0]["message"])
            trace.write_bytes(old_trace)
            summary.write_bytes(old_summary)

    def test_temporal_and_outline_thresholds_on_both_sides(self):
        trace, summary = self.episode / "steps.jsonl", self.episode / "episode_summary.json"
        original_trace, original_summary = trace.read_bytes(), summary.read_bytes()
        for kind, delta, expected in (("temporal", .049, "passed"), ("temporal", .051, "failed"),
                                      ("outline", .249, "passed"), ("outline", .251, "failed")):
            def perturb(rows):
                state = rows[40]["world_frame"]["actors"]["ego"]
                if kind == "temporal":
                    state["position_sl_m"][0] += delta
                for point in state["box_vertices_sl_m"]:
                    point[0] += delta
                rows[40]["world_frame"]["feedback"]["ego"]["own_state"] = deepcopy(state)
            self.alter_trace(perturb)
            self.assertEqual(self.run_audit()["runs"][0]["status"], expected, (kind, delta))
            trace.write_bytes(original_trace)
            summary.write_bytes(original_summary)

    def test_missing_geometry_preserves_other_runs(self):
        path = self.episode / "carla_initial_actor_geometry.json"
        self.saved[path] = path.read_bytes()
        path.unlink()
        report = self.run_audit()
        self.assertEqual((report["passed_runs"], report["failed_runs"]), (13, 1))

    def test_wrong_field_type_does_not_abort_other_runs(self):
        self.alter(self.episode / "carla_world.json", lambda value: value.update(map=42))
        report = self.run_audit()
        self.assertEqual((report["passed_runs"], report["failed_runs"]), (13, 1))
        self.assertEqual(report["runs"][0]["errors"][0]["type"], "AttributeError")

    def test_missing_terminal_record_prevents_early_selection(self):
        path = self.runs / self.run_id / "pilot_summary.json"
        self.saved[path] = path.read_bytes()
        path.unlink()
        report = self.run_audit()
        self.assertEqual(report["selection_status"], "awaiting_terminal_records")
        self.assertIsNone(report["selected_candidate"])
        self.assertEqual(report["passed_runs"], 13)

    def test_incomplete_terminal_is_not_counted_but_config_failure_does_not_hide_terminal(self):
        path = self.runs / self.run_id / "pilot_summary.json"
        original = path.read_bytes()
        self.saved[path] = original
        path.write_bytes(encode({"status": "passed"}))
        report = self.run_audit()
        self.assertFalse(report["runs"][0]["terminal_record_seen"])
        self.assertIsNone(report["selected_candidate"])
        path.write_bytes(original)
        config = self.manifest.parent.parent / self.data["runs"][0]["config"]
        self.saved[config] = config.read_bytes()
        config.write_bytes(config.read_bytes() + b" ")
        report = self.run_audit()
        self.assertTrue(report["runs"][0]["terminal_record_seen"])
        self.assertEqual(report["runs"][0]["status"], "failed")

    def test_failed_terminal_agrees_with_episode_or_precedes_it(self):
        fault = {"stage": "world_reset", "type": "RuntimeError", "message": "spawn collision"}
        episode = {"episode_id": self.run_id, "fault": deepcopy(fault),
                   "task_outcome": "incomplete", "frame_count": 0}
        pilot = {"status": "failed", "fault": fault, "episodes": [episode], "source_manifest": {}}
        self.assertEqual(checker._terminal(pilot, self.run_id)["status"], "failed")
        before_episode = dict(pilot, episodes=[])
        self.assertEqual(checker._terminal(before_episode, self.run_id)["status"], "failed")
        for change in (lambda value: value["episodes"][0].update(fault=None),
                       lambda value: value["episodes"][0].update(fault={"type": "Other", "message": "x"}),
                       lambda value: value["episodes"][0].update(frame_count=-1),
                       lambda value: value["episodes"][0].pop("frame_count"),
                       lambda value: value["episodes"][0].update(task_outcome=""),
                       lambda value: value["fault"].pop("type"),
                       lambda value: value["fault"].pop("message")):
            with self.subTest(change=change):
                invalid = deepcopy(pilot)
                change(invalid)
                with self.assertRaises(ValueError):
                    checker._terminal(invalid, self.run_id)
        path = self.runs / self.run_id / "pilot_summary.json"
        self.saved[path] = path.read_bytes()
        invalid = deepcopy(pilot)
        invalid["episodes"][0]["fault"] = None
        path.write_bytes(encode(invalid))
        report = self.run_audit()
        self.assertEqual(report["selection_status"], "awaiting_terminal_records")
        self.assertIsNone(report["selected_candidate"])
        path.write_bytes(encode(pilot))
        report = self.run_audit()
        self.assertTrue(report["runs"][0]["terminal_record_seen"])
        self.assertEqual(report["runs"][0]["status"], "failed")

    def test_renderer_missing_wrong_gpu_or_rpc_prevents_selection(self):
        path = self.runs / "launcher/renderer_process_identity.json"
        original = path.read_bytes()
        self.saved[path] = original
        path.unlink()
        report = self.run_audit()
        self.assertEqual(report["selection_status"], "awaiting_renderer_evidence")
        self.assertIsNone(report["selected_candidate"])
        path.write_bytes(original)
        for mutate in (lambda value: value["records"][0].update(gpu_uuid="GPU-wrong"),
                       lambda value: value["records"][0].update(command="/opt/CarlaUE4-Linux-Shipping -carla-rpc-port=9999"),
                       lambda value: value["records"][0].update(executable="python"),
                       lambda value: value["records"][0]["os_identity"].update(rpc_listening_socket_inodes=[]),
                       lambda value: value["records"][0]["os_identity"].update(process_start_ticks=199)):
            self.alter(path, mutate)
            report = self.run_audit()
            self.assertEqual(report["selection_status"], "awaiting_renderer_evidence")
            path.write_bytes(original)

    def test_renderer_cleanup_and_terminal_are_required(self):
        cleanup = self.runs / "launcher/renderer_cleanup.json"
        original = cleanup.read_bytes()
        self.saved[cleanup] = original
        for mutate in (lambda value: value.update(success=False),
                       lambda value: value.update(targets=[]),
                       lambda value: value["targets"][0].update(pid=999),
                       lambda value: value["targets"][0].update(status="unconfirmed")):
            self.alter(cleanup, mutate)
            self.assertEqual(self.run_audit()["selection_status"], "awaiting_renderer_evidence")
            cleanup.write_bytes(original)
        terminal = self.runs / "launcher/status.json"
        self.alter(terminal, lambda value: value.update(stage="failed"))
        self.assertEqual(self.run_audit()["selection_status"], "awaiting_renderer_evidence")

    def test_renderer_success_cannot_include_error(self):
        for name in ("renderer_cleanup.json", "status.json"):
            path = self.runs / "launcher" / name
            original = path.read_bytes()
            self.saved[path] = original
            for field in ("error", "cleanup_error"):
                self.alter(path, lambda value: value.update({field: "cleanup failed"}))
                report = self.run_audit()
                self.assertEqual(report["selection_status"], "awaiting_renderer_evidence")
                self.assertIsNone(report["selected_candidate"])
                path.write_bytes(original)
            self.alter(path, lambda value: value.update(error=None, cleanup_error=None))
            self.assertEqual(self.run_audit()["selection_status"], "provisional_center_review")
            path.write_bytes(original)

    def test_run_specific_launcher_evidence_overrides_shared_record(self):
        target = self.runs / self.run_id / "launcher"
        shutil.copytree(self.runs / "launcher", target)
        try:
            path = target / "renderer_cleanup.json"
            value = json.loads(path.read_bytes())
            value["targets"][0]["status"] = "unconfirmed"
            path.write_bytes(encode(value))
            report = self.run_audit()
            self.assertEqual(report["selection_status"], "awaiting_renderer_evidence")
            self.assertEqual(report["runs"][0]["renderer_evidence"]["status"], "failed")
            self.assertTrue(all(item["renderer_evidence"]["status"] == "present" for item in report["runs"][1:]))
        finally:
            for path in target.iterdir():
                path.unlink()
            target.rmdir()

    def test_same_position_repeats_need_same_frame(self):
        center = next(item for item in self.data["runs"] if item["offset_m"] == 0 and item["repeat"] == 1)
        self.run_id = center["run_id"]
        self.episode = self.runs / self.run_id / self.run_id
        def slow(rows):
            for frame, row in enumerate(rows[1:], 1):
                state = row["world_frame"]["actors"]["ego"]
                state["position_sl_m"] = [checker.CENTER + .5 * .05 * frame, 0.]
                state["velocity_sl_m"] = [.5, 0.]
                state["box_vertices_sl_m"] = rectangle(*state["position_sl_m"], 0., (2.4, .95, .8))
                row["world_frame"]["feedback"]["ego"]["own_state"] = deepcopy(state)
        self.alter_trace(slow)
        report = self.run_audit()
        central = next(item for item in report["windows"] if item["offset_m"] == 0)
        self.assertEqual(central["common_branch_frames"], [])
        self.assertNotEqual(report["selected_candidate"]["initial_s_m"], checker.CENTER)

    def test_config_digest_mismatch_and_nonfinite_value_fail(self):
        path = self.runs / self.run_id / "source/input_config.json"
        self.saved[path] = path.read_bytes()
        path.write_bytes(path.read_bytes() + b" ")
        self.assertEqual(self.run_audit()["runs"][0]["status"], "failed")
        path.write_bytes(self.saved[path])
        geometry = self.episode / "carla_initial_actor_geometry.json"
        self.saved.setdefault(geometry, geometry.read_bytes())
        for invalid in (b"NaN", b"1e999"):
            geometry.write_bytes(self.saved[geometry].replace(b'"episode_frame":0', b'"episode_frame":' + invalid))
            self.assertEqual(self.run_audit()["runs"][0]["status"], "failed")

    def test_archived_source_change_and_unlisted_file_are_rejected(self):
        source = self.runs / self.run_id / "source/trajectory_game/configuration.py"
        self.saved[source] = source.read_bytes()
        source.write_bytes(self.saved[source] + b"# modified\n")
        self.assertEqual(self.run_audit()["runs"][0]["status"], "failed")
        source.write_bytes(self.saved[source])
        extra = source.parent / "unlisted.py"
        extra.write_bytes(b"# unlisted synthetic file\n")
        try:
            report = self.run_audit()
            self.assertEqual(report["runs"][0]["status"], "failed")
            self.assertIn("file set", report["runs"][0]["errors"][0]["message"])
        finally:
            extra.unlink()

    def test_synchronized_self_reported_source_change_conflicts_with_frozen_manifest(self):
        source = self.runs / self.run_id / "source/trajectory_game/runtime.py"
        self.saved[source] = source.read_bytes()
        changed = self.saved[source] + b"# forged synthetic source\n"
        source.write_bytes(changed)
        digest = hashlib.sha256(changed).hexdigest()
        pilot = self.runs / self.run_id / "pilot_summary.json"
        episode_source = self.episode / "source_manifest.json"
        self.alter(pilot, lambda value: value["source_manifest"]["runtime_source_sha256"].update({"runtime.py": digest}))
        self.alter(episode_source, lambda value: value["runtime_source_sha256"].update({"runtime.py": digest}))
        report = self.run_audit()
        self.assertEqual(report["runs"][0]["status"], "failed")
        self.assertIn("approved frozen source", report["runs"][0]["errors"][0]["message"])

    def test_batch_output_path_cannot_escape_or_change_run(self):
        self.saved[self.manifest] = self.manifest.read_bytes()
        for path in ("../outside", "cases/another_run"):
            value = json.loads(self.saved[self.manifest])
            value["runs"][0]["batch_output_relative"] = path
            self.manifest.write_bytes(encode(value))
            with self.assertRaisesRegex(ValueError, "calibration grid differs"):
                self.run_audit()

    @unittest.skipUnless(os.name == "nt", "Windows junction check")
    def test_run_and_episode_junctions_outside_input_root_are_rejected(self):
        base = Path(self.temp.name) / "junction_checks"
        base.mkdir()
        original_run = self.runs / self.run_id
        for nested in (False, True):
            root = base / ("nested" if nested else "run")
            root.mkdir()
            if nested:
                destination = root / self.run_id
                destination.mkdir()
                shutil.copytree(original_run / "source", destination / "source")
                shutil.copyfile(original_run / "pilot_summary.json", destination / "pilot_summary.json")
                junction, target = destination / self.run_id, original_run / self.run_id
            else:
                junction, target = root / self.run_id, original_run
            process = subprocess.run(["cmd", "/c", "mklink", "/J", str(junction), str(target)],
                                     capture_output=True, timeout=15)
            if process.returncode:
                self.skipTest("Windows could not create a junction for this test")
            try:
                report = checker.audit(self.manifest, root)
                self.assertEqual(report["runs"][0]["status"], "failed")
                self.assertIn("reparse point", report["runs"][0]["errors"][0]["message"])
            finally:
                os.rmdir(junction)

    @unittest.skipUnless(os.name == "nt", "Windows junction check")
    def test_input_root_and_ancestor_junctions_are_rejected(self):
        base = Path(self.temp.name) / "root_junction_checks"
        base.mkdir()
        for ancestor in (False, True):
            junction = base / ("ancestor" if ancestor else "root")
            process = subprocess.run(["cmd", "/c", "mklink", "/J", str(junction), str(self.runs)],
                                     capture_output=True, timeout=15)
            if process.returncode:
                self.skipTest("Windows could not create a junction for this test")
            try:
                selected_root = junction / self.run_id if ancestor else junction
                with self.assertRaisesRegex(ValueError, "reparse point"):
                    checker.audit(self.manifest, selected_root)
            finally:
                os.rmdir(junction)


if __name__ == "__main__":
    unittest.main()
