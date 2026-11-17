import copy
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

BASE = Path(__file__).resolve().parents[1]


def module(name):
    spec = importlib.util.spec_from_file_location(name, BASE / (name + ".py"))
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


geo = module("geo_holdout_audit")
cards = module("scenario_cards")
exporter = module("runner_export")


def synthetic_card_config():
    families = []
    for index, (name, role, secondary) in enumerate((
        ("vehicle_pedestrian", "pedestrian", None),
        ("vehicle_bicycle", "bicycle", None),
        ("merge_vehicle_pedestrian", "pedestrian", "merge_vehicle"),
        ("vehicle_pedestrian_bicycle", "bicycle", "pedestrian"),
    )):
        family = {"id": name, "source_group": f"synthetic-group-{index}", "source_role": role,
                  "primary": role, "conflict_s_m": 20.0}
        if secondary:
            family["secondary"] = secondary
        families.append(family)
    return {
        "split": "development_only", "physical_status": "unverified", "map": {"name": "synthetic"},
        "physics_dt_s": .05, "common_prefix_s": 1., "outward_goal_l_m": 3.6,
        "lane_crossing_goal_l_m": -6., "ego_interventions": ["hold", "stop"],
        "intervention_release_s": 8., "families": families,
        "targets": ["normal_pass", "path_entry", "risk_recedes", "multi_round"],
        "actors": {
            "ego": {"blueprint": "synthetic.vehicle", "half_extent_m": [2., 1.], "information": "synthetic"},
            "pedestrian": {"blueprint": "synthetic.walker", "half_extent_m": [.2, .2], "outside_l_m": 3.,
                           "reference_speed_mps": 1., "information": "synthetic"},
            "bicycle": {"blueprint": "synthetic.bicycle", "half_extent_m": [.8, .3], "outside_l_m": 4.,
                        "reference_speed_mps": 2., "information": "synthetic"},
            "merge_vehicle": {"blueprint": "synthetic.vehicle", "half_extent_m": [2., 1.],
                              "initial_sl_m": [8., -3.5], "goal_sl_m": [40., 0.],
                              "reference_speed_mps": 3., "information": "synthetic"},
        },
    }


def synthetic_episode(root):
    episode = root / "episode"
    episode.mkdir(parents=True)
    source_id = "801ba561-56fd-4dad-ac57-340040cd6208"
    contract = {"approved_episode_root": str(root), "source_class": "open_derived_point",
                "allowed_source_batch": "B085_av2_custom_crossings_20261105", "control_tolerance": 1e-5}
    spec = {"resources": {"backend": "point"}, "clock": {"physics_step_ns": 50000000},
            "scene": {"actors": [{"actor_id": "ego"}, {"actor_id": "bike"}]},
            "episodes": [{"episode_id": "episode", "seed": 1}]}
    source = {"batch": contract["allowed_source_batch"], "road_source": {"scenario_id": source_id}}
    spec["source_manifest"] = source
    control = {"speed_mps": 1.0, "jump": False, "direction_sl": [0.0, 1.0]}
    rows = []
    for frame in range(3):
        actors = {name: {"actor_id": name, "box_vertices_sl_m": [[0, 0], [1, 0], [1, 1], [0, 1]]} for name in ("ego", "bike")}
        feedback = {name: {"actor_id": name, "frame": frame, "applied_command_id": None if frame == 0 else f"{name}-{frame - 1}",
                           "control_readback": {} if frame == 0 else copy.deepcopy(control)} for name in actors}
        commands = [] if frame == 2 else [{"actor_id": name, "command_id": f"{name}-{frame}", "issued_frame": frame,
                                           "apply_frame": frame + 1, "control_values": copy.deepcopy(control)} for name in actors]
        rows.append({"world_frame": {"frame": frame, "native_frame": frame + 100, "time_ns": frame * 50000000,
                                      "actors": actors, "feedback": feedback, "contact_events": []},
                     "decisions": {}, "issued_commands": commands})
    def write_rows():
        data = "".join(json.dumps(x, separators=(",", ":")) + "\n" for x in rows).encode()
        (episode / "steps.jsonl").write_bytes(data)
        return sha256(data).hexdigest()
    steps_hash = write_rows()
    summary = {"episode_id": "episode", "task_outcome": "timeout", "fault": None, "frame_count": 3,
               "artifact_manifest": {"backend": "point", "steps_sha256": steps_hash, "steps_rows": 3}}
    for name, value in (("resolved_run_spec.json", spec), ("source_manifest.json", source), ("episode_summary.json", summary)):
        (episode / name).write_text(json.dumps(value), encoding="utf-8")
    return episode, contract, rows, summary, write_rows


class PhaseTwoTests(unittest.TestCase):
    def test_history_enumeration_excludes_sensitive_roots_and_nested_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dirs = list(geo.PUBLIC_HISTORY_DIRS)
            for directory in dirs:
                (root / directory).mkdir(parents=True)
            batch = dirs[0]
            allowed = [f"{batch}/report.md", f"{batch}/records/catalog.json"]
            excluded = [f"{batch}/raw/root.json", f"{batch}/records/raw/nested.json",
                        f"{batch}/model_inputs/root.json", f"{batch}/records/model_inputs/nested.json",
                        f"{batch}/runs/root.json", f"{batch}/records/runs/nested.json",
                        f"{batch}/data/root.json", f"{batch}/records/private/nested.json",
                        f"{batch}/records/internal/nested.json", f"{batch}/records/Raw/mixed_case.json",
                        f"{batch}/B100_game_scenarios_20261110/root.json",
                        f"{batch}/records/B100_game_scenarios_20261110/nested.json",
                        f"{batch}/records/track.jsonl", f"{batch}/other/catalog.json",
                        "batches/unapproved/records/catalog.json"]
            for name in allowed + excluded:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("candidate-source-id", encoding="utf8")
            # This excluded file does not match the query; enumeration must exclude it too.
            (root / batch / "raw/unmatched.json").write_text("other content", encoding="utf8")
            enumerated = geo.enumerate_history_files(root, dirs)
            self.assertEqual(enumerated, sorted(allowed))
            hits = geo.scan_history(root, {"candidate-source-id"}, dirs)
            self.assertEqual([item["path"] for item in hits["hits"]], sorted(allowed))
            with self.assertRaises(ValueError):
                geo.enumerate_history_files(root, ["batches/unapproved"])

    def test_history_rejects_symbolic_link_or_junction_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for directory in geo.PUBLIC_HISTORY_DIRS:
                (root / directory).mkdir(parents=True)
            outside = root / "outside"
            outside.mkdir()
            (outside / "catalog.json").write_text("candidate-source-id", encoding="utf8")
            records = root / geo.PUBLIC_HISTORY_DIRS[0] / "records"
            records.mkdir()
            link = records / "escape"
            if os.name == "nt":
                created = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)],
                                         stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                self.assertEqual(created.returncode, 0, "synthetic directory junction could not be created")
            else:
                link.symlink_to(outside, target_is_directory=True)
            # A normal rg enumeration may omit the link; if it sees it, validation must fail before reading.
            try:
                files = geo.enumerate_history_files(root, list(geo.PUBLIC_HISTORY_DIRS))
            except ValueError as exc:
                self.assertIn("link", str(exc))
            else:
                self.assertFalse(any("/escape/" in name for name in files))
            escaped = (Path(geo.PUBLIC_HISTORY_DIRS[0]) / "records/escape/catalog.json").as_posix()
            fake_result = subprocess.CompletedProcess(args=[], returncode=0, stdout=(escaped + "\n").encode(), stderr=b"")
            with mock.patch.object(geo.subprocess, "run", return_value=fake_result):
                with self.assertRaisesRegex(ValueError, "link"):
                    geo.enumerate_history_files(root, list(geo.PUBLIC_HISTORY_DIRS))

    def test_geo_compares_only_same_city_and_checks_shared_geometry(self):
        lane = {"centerline": [{"x": 0., "y": 0.}, {"x": 2., "y": 0.}]}
        crossing = {"edge1": [{"x": 0., "y": 0.}, {"x": 1., "y": 0.}],
                    "edge2": [{"x": 0., "y": 1.}, {"x": 1., "y": 1.}]}
        map_a = {"lane_segments": {"10": lane}, "pedestrian_crossings": {"20": crossing}}
        first = {"city": "city", "conflict_xy_m": [0., 0.], "map": map_a}
        second = {"city": "city", "conflict_xy_m": [60., 0.], "map": copy.deepcopy(map_a)}
        result = geo.compare_sites(first, second, [25, 50, 100, 200], .05)
        self.assertTrue(result["comparable"])
        self.assertTrue(result["within_m"]["100"])
        self.assertFalse(result["within_m"]["50"])
        self.assertEqual(result["shared_lanes"], ["10"])
        self.assertFalse(result["inconsistent_shared_ids"])
        second["map"]["lane_segments"]["10"]["centerline"][1]["x"] = 3.
        self.assertTrue(geo.compare_sites(first, second, [100], .05)["inconsistent_shared_ids"])
        second["city"] = "different"
        self.assertFalse(geo.compare_sites(first, second, [100], .05)["comparable"])
        second["city"], second["map"] = "city", None
        self.assertFalse(geo.compare_sites(first, second, [100], .05)["map_verified"])
        second["points"] = [[60., 0.], [10., 0.]]
        self.assertEqual(geo.compare_sites(first, second, [100], .05)["distance_m"], 10.)

    def test_cards_cover_all_targets_but_cannot_count_as_physical_or_holdout(self):
        path = BASE / "configs/scenario_cards.json"
        if not path.is_file():
            self.skipTest("research scenario configuration is not included in the code snapshot")
        self.assert_cards(json.loads(path.read_text(encoding="utf-8")))

    def test_synthetic_cards_cover_all_targets_without_research_configuration(self):
        self.assert_cards(synthetic_card_config())

    def assert_cards(self, config):
        geography, roads = {"candidates": []}, {"roles": {"pedestrian": {"candidates": []}, "bicycle": {"candidates": []}}}
        for i, family in enumerate(config["families"]):
            source, role = family["source_group"], family["source_role"]
            view = {"role": role, "source_frame": 20 + i}
            geography["candidates"].append({"source_group": source, "map": {"verified": True}, "prior_uses": [],
                                             "component_has_prior_use": False, "views": [view]})
            roads["roles"][role]["candidates"].append({"source_group": source, "source_frame": 20 + i, "city": "example",
                                                        "crosswalk_id": 10 + i, "lane_id": 100 + i, "distance_m": 16.0,
                                                        "speed_mps": 4.0, "source_lane_width_m": 3.5})
        result = cards.make_cards(geography, roads, config)
        self.assertEqual(len(result["cards"]), 16)
        self.assertEqual(result["physical_samples"], 0)
        self.assertEqual(result["final_holdout_sources"], 0)
        self.assertTrue(all(not x["physical_verified"] and x["split"] == "development_only" for x in result["cards"]))
        for card in result["cards"]:
            self.assertIn("vehicle_initial_speed_and_recorded_preapproach_unverified", card["blocking_reasons"])
            self.assertEqual(card["approach_timing_status"], "nominal_requires_recorded_preapproach")
            self.assertEqual(card["actors"][0]["initial_speed_status"], "design_target_not_physically_verified")
            if card["family"] == "merge_vehicle_pedestrian":
                self.assertEqual(card["actors"][2]["initial_speed_status"], "design_target_not_physically_verified")
        self.assertTrue(all(x["actors"][1]["first_decision_frame"] == 20 for x in result["cards"]))
        geography["candidates"][0]["prior_uses"] = [{"kind": "point_development"}]
        with self.assertRaises(ValueError):
            cards.make_cards(geography, roads, config)

    def test_exporter_preserves_typed_controls_and_timeout_diagnostic(self):
        with tempfile.TemporaryDirectory() as tmp:
            episode, contract, _, _, _ = synthetic_episode(Path(tmp))
            index = exporter.collect_episode(episode, contract)
            self.assertEqual(index["status"], "source_timing_checked")
            self.assertEqual(index["frames"], 3)
            self.assertEqual(index["checked_readback_pairs"], 4)
            self.assertEqual(index["initial_feedback_without_prior_command"], 2)
            self.assertGreater(index["readback_value_types"]["boolean"], 0)
            self.assertGreater(index["readback_value_types"]["vector_or_list"], 0)
            arm = exporter.build_arm(index, {"split": "development_only", "source_group": index["source_group"]})
            self.assertEqual(arm["status"], "point_diagnostic_retained")
            self.assertEqual(index["outcome"], "timeout")
            group = exporter.build_group([arm], {"group_id": "test", "proposed_branch_frame": 0})
            self.assertFalse(group["causal_pair_validated"])
            self.assertIsNone(group["b100_physical_bundle"])
            self.assertEqual(group["physical_samples"], 0)

    def test_exporter_rejects_wrong_readback_and_source_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            episode, contract, rows, summary, write_rows = synthetic_episode(Path(tmp))
            rows[1]["world_frame"]["feedback"]["bike"]["applied_command_id"] = "wrong"
            summary["artifact_manifest"]["steps_sha256"] = write_rows()
            (episode / "episode_summary.json").write_text(json.dumps(summary), encoding="utf-8")
            index = exporter.collect_episode(episode, contract)
            self.assertEqual(index["status"], "integrity_failed")
            self.assertTrue(any(x.startswith("command_readback_time_or_id_mismatch") for x in index["integrity_errors"]))
            rows[1]["world_frame"]["feedback"]["bike"]["applied_command_id"] = "bike-0"
            write_rows()
            index = exporter.collect_episode(episode, contract)
            self.assertIn("steps_sha256_mismatch", index["integrity_errors"])
            source = json.loads((episode / "source_manifest.json").read_text(encoding="utf-8"))
            source["road_source"]["scenario_id"] = "1" * 36
            (episode / "source_manifest.json").write_text(json.dumps(source), encoding="utf-8")
            index = exporter.collect_episode(episode, contract)
            self.assertIn("resolved_spec_source_manifest_mismatch", index["integrity_errors"])

    def test_exporter_rejects_unexpected_initial_feedback_for_each_actor(self):
        cases = (("command_id", {"applied_command_id": "invented"}),
                 ("readback", {"control_readback": {"speed_mps": 1.0}}),
                 ("both", {"applied_command_id": "invented", "control_readback": {"speed_mps": 1.0}}),
                 ("frame", {"frame": 1}))
        for actor in ("ego", "bike"):
            for kind, changes in cases:
                with self.subTest(actor=actor, kind=kind), tempfile.TemporaryDirectory() as tmp:
                    episode, contract, rows, summary, write_rows = synthetic_episode(Path(tmp))
                    rows[0]["world_frame"]["feedback"][actor].update(changes)
                    summary["artifact_manifest"]["steps_sha256"] = write_rows()
                    (episode / "episode_summary.json").write_text(json.dumps(summary), encoding="utf-8")
                    index = exporter.collect_episode(episode, contract)
                    self.assertEqual(index["status"], "integrity_failed")
                    expected = {"command_id": "initial_unexpected_applied_command",
                                "readback": "initial_unexpected_control_readback",
                                "both": "initial_unexpected_applied_command",
                                "frame": "initial_feedback_frame_mismatch"}[kind]
                    self.assertIn(f"{expected}:{actor}", index["integrity_errors"])
                    if kind == "both":
                        self.assertIn(f"initial_unexpected_control_readback:{actor}", index["integrity_errors"])
                    arm = exporter.build_arm(index, {"split": "development_only", "source_group": index["source_group"]})
                    group = exporter.build_group([arm], {"group_id": "test", "proposed_branch_frame": 0})
                    self.assertEqual(arm["status"], "invalid_source_or_timing")
                    self.assertEqual(group["status"], "invalid_or_inconsistent")

    def test_exporter_rejects_path_escape_and_initial_state_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            episode, contract, _, _, _ = synthetic_episode(root)
            with self.assertRaises(ValueError):
                exporter.within_root(root, "../other")
            index = exporter.collect_episode(episode, contract)
            a = exporter.build_arm(index, {"split": "development_only", "source_group": index["source_group"]})
            b = copy.deepcopy(a)
            b["episode"]["initial_state_sha256"] = "0" * 64
            group = exporter.build_group([a, b], {"group_id": "test", "proposed_branch_frame": 0})
            self.assertIn("arm_initial_state_sha256_mismatch", group["integrity_errors"])
            self.assertFalse(group["causal_pair_validated"])


if __name__ == "__main__":
    unittest.main()
