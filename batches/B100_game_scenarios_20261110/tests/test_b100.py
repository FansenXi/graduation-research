import copy
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]


def module(name):
    spec = importlib.util.spec_from_file_location(name, BASE / (name + ".py"))
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


screen = module("screen_recipes")
road_screen = module("real_road_screen")
audit_mod = module("audit_bundle")
CFG = json.loads((BASE / "configs/audit_protocol.json").read_text(encoding="utf-8"))
PARSER_VERSION = "pure_visual_json_action.v1"
PARSER_SOURCE_SHA256 = "17eae4e7717856d323644f11d54afc9c050e7d5fbfcbc9024916f3866eef9b75"
SCHEDULER_VERSION = "intent_scheduler.v1"
SCHEDULER_SOURCE_SHA256 = "49dcdc732eb6c08756beff35b850fb8ecd82ae4cb0c10b72afec4f9ea1d35b43"
PINNED_SOURCES = {
    "src/trajectory_game/role_vision_adapter.py": BASE / "tests/fixtures/pinned_sources/role_vision_adapter.v1.source",
    "src/trajectory_game/scheduler.py": BASE / "tests/fixtures/pinned_sources/scheduler.v1.source",
}


def state(x, y, vx, vy, ego=False, inside=False, before=True):
    return {"x": x, "y": y, "vx": vx, "vy": vy, "heading_rad": 0.0,
            "footprint": [[x - .2, y - .2], [x + .2, y - .2], [x + .2, y + .2], [x - .2, y + .2]],
            **({"front_before_conflict": before} if ego else {"in_corridor": inside})}


def execution(intent, readback):
    return {"features": None, "belief": None, "decision": None, "active_intent": intent,
            "pending_intents": [], "motion_plan": {"phase": "tracking"}, "control_readback": readback}


def synthetic_sample(target="normal_pass"):
    actor_roles = {"ego": "vehicle", "ped": "pedestrian"}
    signature = {"source": "source1", "road": "road1", "seed": 17, "role_policies": {"ped": "visual_v1"},
                 "models": {"ego": "simlingo_frozen", "ped": "frozen"}, "sensors": {"ped": "camera"}, "clock": {"physics_dt_s": .05}, "environment": "TownX"}
    frames = []
    for i in range(60):
        row = {"frame": i, "states": {"ego": state(i * .05, 0, 1, 0, ego=True, before=i < 45),
                    "ped": state(4, 3, 0, 0)},
               "controls": {"ego": {"throttle": .3, "brake": 0.}, "ped": {"speed": 0.}},
               "observations": {"ego": {"image": "abc"}, "ped": {"capture_frame": i, "available_frame": i, "image_sha256": "d" * 64}},
               "execution": {"ego": execution("PROCEED", {"throttle": .3}), "ped": execution("STOP", {"speed": 0.})},
               "pairs": {"ego|ped": {"clearance_m": 1.2, "contact": False, "overlap": False}}}
        frames.append(row)
    decisions = [{"actor": "ped", "decision_frame": 5, "valid": True, "raw_output": '{"action":"STOP"}', "output": "STOP",
                  "candidates": ["STOP", "PROCEED"], "input_fields": ["images", "own_state", "own_goal", "candidates"],
                  "request_sha256": "a" * 64, "proposed_frame": 5, "effective_frame": 6,
                  "images": [{"capture_frame": 3, "available_frame": 4, "sha256": "b" * 64}]}]
    arm = {"common_signature": signature, "frames": frames, "decisions": decisions,
           "outcome": "complete", "completed_actors": list(actor_roles),
           "label_scope": {"condition_start_frame": 10, "condition_end_frame": 50,
                           "condition_source": "precommitted_plan", "condition_available_frame": 10,
                           "label_start_frame": 10, "label_end_frame": 50, "label_kind": "time_to_event",
                           "event_observed": True, "right_censored": False}}
    other = copy.deepcopy(arm)
    for row in other["frames"][10:]:
        row["controls"]["ego"]["throttle"] = .1
        row["execution"]["ego"]["control_readback"]["throttle"] = .1
        if row["frame"] >= 20:
            row["states"]["ped"] = state(4.2, 3, 0, 0)
    return {"kind": "synthetic", "group_id": "case1", "source_group": "source1", "road_group": "road1",
            "policy_group": "policy1", "split": "development", "roles": actor_roles, "input_modes": {"ego": "official_sensors", "ped": "pure_visual"},
            "target": target, "family": "vehicle_pedestrian", "primary_actor": "ped", "fork_frame": 10,
            "requires_early_response": False, "arms": [arm, other]}


def put(root, name, obj):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    data = obj if isinstance(obj, bytes) else json.dumps(obj, sort_keys=True).encode()
    path.write_bytes(data)
    return {"path": name, "sha256": sha256(data).hexdigest()}


def make_physical(sample, root):
    sample["kind"] = "physical"
    image = put(root, "images/one.png", b"synthetic test image")
    source_artifact = put(root, "source/open_map.json", {"open_source": "test map"})
    for index, arm in enumerate(sample["arms"]):
        arm["arm_id"] = f"arm{index}"
        events = []
        for d in arm["decisions"]:
            d["images"][0].update(image)
            images = [{"capture_frame": x["capture_frame"], "available_frame": x["available_frame"], "sha256": x["sha256"]} for x in d["images"]]
            fields = {"images": images, "own_state": {"x_m": 4.0, "y_m": 3.0}, "own_goal": {"x_m": 5.0, "y_m": 3.0}, "candidates": d["candidates"]}
            if "simulator_neighbor_state" in d["input_fields"]:
                fields["simulator_neighbor_state"] = {"x_m": 2.0}
            prompt = audit_mod.render_visual_prompt(d["actor"], d["decision_frame"], fields)
            request = {"schema_version": "b100.actual_role_request.v1", "actor": d["actor"], "decision_frame": d["decision_frame"],
                       "model": "frozen", "prompt_version": "b100.visual_prompt.v1", "fields": fields, "prompt": prompt}
            request_ref = put(root, f"arm{index}/request.json", request)
            d["request_path"], d["request_sha256"] = request_ref["path"], request_ref["sha256"]
            events.append({"actor": d["actor"], "decision_frame": d["decision_frame"], "model": "frozen",
                           "prompt_version": "b100.visual_prompt.v1", "request_sha256": request_ref["sha256"],
                           "prompt_sha256": sha256(prompt.encode()).hexdigest(), "image_sha256": [x["sha256"] for x in images]})
        manifest = {"schema_version": "b100.actual_input_manifest.v1", "group_id": sample["group_id"], "arm_id": arm["arm_id"],
                    "role_inputs": events, "predictor_inputs": []}
        source = {"schema_version": "b100.source_manifest.v1", "group_id": sample["group_id"],
                  "source_group": sample["source_group"], "road_group": sample["road_group"], "policy_group": sample["policy_group"],
                  "source_kind": "open_simulation", "artifacts": [source_artifact]}
        policy = {"decision_start_frame": 0, "stop_speed_epsilon_mps": 0.1, "parser_version": PARSER_VERSION,
                  "adapter_sha256": PARSER_SOURCE_SHA256, "scheduler_version": SCHEDULER_VERSION,
                  "scheduler_sha256": SCHEDULER_SOURCE_SHA256}
        config = put(root, f"arm{index}/config.json", {"schema_version": "b100.frozen_config.v1",
                     "common_signature": arm["common_signature"], "pure_visual_policy": {"ped": policy}})
        source_names = {"src/trajectory_game/role_vision_adapter.py": PARSER_SOURCE_SHA256,
                        "src/trajectory_game/scheduler.py": SCHEDULER_SOURCE_SHA256}
        source_refs = {}
        for name, expected in source_names.items():
            source_bytes = PINNED_SOURCES[name].read_bytes()
            if sha256(source_bytes).hexdigest() != expected:
                raise ValueError("synthetic fixture requires the pinned source version")
            source_refs[name] = put(root, f"arm{index}/source/{Path(name).name}", source_bytes)
        source_package = put(root, f"arm{index}/source_package.dat", {"schema_version": "b100.source_package_manifest.v1",
            "source_file_sha256": source_names, "source_files": source_refs})
        run_id = f"test-run-{index}"
        phases = {}
        for phase in ("before", "during", "after"):
            phase_data = {"phase": phase, "run_id": run_id, "gpu_uuid": audit_mod.GPU_UUID}
            if phase == "before": phase_data.update(lock_checked=True, ports_checked=True)
            if phase == "during": phase_data["renderer_pid"] = 1234
            if phase == "after": phase_data["cleanup_verified"] = True
            phases[phase] = put(root, f"arm{index}/gpu-{phase}.json", phase_data)
        receipt = {"schema_version": "b100.runtime_receipt.v1", "group_id": sample["group_id"], "arm_id": arm["arm_id"],
                   "run_id": run_id, "backend": "carla", "server": "10.128.131.169", "gpu_uuid": audit_mod.GPU_UUID,
                   "container": "xfs-grad-trajectory169-gpu4-v2", "physics_dt_s": .05, "quality": "Epic", "official_sensors": True,
                   "operator_lock": audit_mod.GPU_LOCK, "lock_held": True,
                   "common_signature_sha256": audit_mod.signature_hash(arm["common_signature"]), "config": config,
                   "config_sha256": config["sha256"], "source_commit": "a" * 40, "source_package": source_package, "gpu_evidence": phases}
        refs = {"physics_trace": put(root, f"arm{index}/frames.json", arm["frames"]),
                "decisions": put(root, f"arm{index}/decisions.json", arm["decisions"]),
                "input_manifest": put(root, f"arm{index}/input_manifest.json", manifest),
                "runtime_receipt": put(root, f"arm{index}/runtime_receipt.json", receipt),
                "source_manifest": put(root, f"arm{index}/source_manifest.json", source),
                "video": put(root, f"arm{index}/video.dat", b"synthetic test video")}
        arm["evidence"] = refs
    return sample


class ScenarioTests(unittest.TestCase):
    def test_pinned_fixture_is_independent_of_current_shared_sources(self):
        original_read = Path.read_bytes
        current_sources = {BASE.parents[1] / name for name in PINNED_SOURCES}

        def reject_current(path):
            if path in current_sources:
                raise AssertionError("synthetic fixture read current shared source")
            return original_read(path)

        with tempfile.TemporaryDirectory() as tmp, patch.object(Path, "read_bytes", reject_current):
            root = Path(tmp)
            sample = make_physical(synthetic_sample(), root)
            expected = {"src/trajectory_game/role_vision_adapter.py": PARSER_SOURCE_SHA256,
                        "src/trajectory_game/scheduler.py": SCHEDULER_SOURCE_SHA256}
            for arm in sample["arms"]:
                receipt = json.loads((root / arm["evidence"]["runtime_receipt"]["path"]).read_text(encoding="utf-8"))
                package = json.loads((root / receipt["source_package"]["path"]).read_text(encoding="utf-8"))
                self.assertEqual(package["source_file_sha256"], expected)
                for name, digest in expected.items():
                    ref = package["source_files"][name]
                    self.assertEqual(ref["sha256"], digest)
                    self.assertEqual(sha256((root / ref["path"]).read_bytes()).hexdigest(), digest)

    def test_pinned_fixture_rejects_missing_or_modified_bytes(self):
        original_read = Path.read_bytes
        for fixture in PINNED_SOURCES.values():
            for missing in (False, True):
                with self.subTest(fixture=fixture.name, missing=missing), tempfile.TemporaryDirectory() as tmp:
                    def invalid_fixture(path):
                        if path == fixture:
                            if missing:
                                raise FileNotFoundError(str(path))
                            return b"tampered fixture"
                        return original_read(path)

                    with patch.object(Path, "read_bytes", invalid_fixture):
                        with self.assertRaises(FileNotFoundError if missing else ValueError):
                            make_physical(synthetic_sample(), Path(tmp))

    def test_future_memory_counterexample_fails_integrity_and_pairing(self):
        import reproduce_future_memory
        with tempfile.TemporaryDirectory() as tmp:
            result = reproduce_future_memory.reproduce(audit_mod, Path(tmp))
        self.assertEqual(result["episode_valid"], [False, False])
        self.assertTrue(all(value != "verified_structured_prompt_v1" for value in result["permission_status"]))
        self.assertFalse(result["paired_precheck"])
        self.assertFalse(result["safe_baseline_precheck"])

    def test_synthetic_grid_and_split_leak(self):
        cfg = json.loads((BASE / "configs/recipes.json").read_text(encoding="utf-8"))
        result = screen.screen(cfg)
        self.assertEqual(len(result["candidates"]), 48)
        self.assertEqual(result["physical_samples"], 0)
        self.assertTrue(all(x["status"] == "synthetic_candidate" for x in result["candidates"]))
        cfg["splits"][2]["policy_group"] = cfg["splits"][0]["policy_group"]
        with self.assertRaises(ValueError):
            screen.screen(cfg)

    def test_stopping_reserve_and_pedestrian_permission(self):
        cfg = json.loads((BASE / "configs/recipes.json").read_text(encoding="utf-8"))
        cfg["families"][0]["distance_m"] = 1
        cfg["actor_inputs"]["pedestrian"] = "simulator_truth"
        row = next(x for x in screen.screen(cfg)["candidates"] if x["family"] == "vehicle_pedestrian")
        self.assertEqual(set(row["reasons"]), {"nominal_stopping_reserve", "pedestrian_input_not_pure_visual"})

    def test_real_road_screen_excludes_used_sources_and_crosswalks_and_deduplicates(self):
        cfg = json.loads((BASE / "configs/road_screen.json").read_text(encoding="utf-8"))
        def road(source, frame, crosswalk, distance):
            return {"scenario_id": source, "city": "city1", "crosswalk_id": crosswalk, "source_lane_id": 9,
                    "source_frame": frame, "distance_m": distance, "speed_mps": 4.15, "source_lane_width_m": 3.5}
        rows = [road("good", 1, 10, 14.7), road("good", 2, 10, 14.6), road("used", 1, 11, 14.6),
                road("other_used_crosswalk", 1, 12, 14.6)]
        result = road_screen.screen_candidates(rows, {"used"}, {("city1", "12")}, cfg)["pedestrian"]
        self.assertEqual(result["unique_source_candidates"], 1)
        self.assertEqual(result["candidates"][0]["source_frame"], 2)
        self.assertEqual(result["excluded_source_or_crosswalk_frames"], 2)

    def check(self, sample):
        return audit_mod.audit({"samples": [sample]}, CFG, Path("."))

    def test_synthetic_early_response_never_counts_as_physical(self):
        sample = synthetic_sample()
        sample["requires_early_response"] = True
        result = self.check(sample)
        group = result["groups"][0]
        self.assertTrue(group["paired_precheck"])
        self.assertTrue(group["pairs"][0]["early_response"])
        self.assertEqual(result["counts_precheck"].get("physical_safe_baseline_group_precheck", 0), 0)
        self.assertEqual(group["final_acceptance"], "synthetic_only")
        self.assertTrue(all(x["reviewed_accepted"] == 0 for x in result["pilot_gaps"]))

    def test_contact_near_timeout_and_invalid_output_remain_valid_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for outcome in ("contact", "near", "timeout", "invalid_output"):
                sample = synthetic_sample()
                first = sample["arms"][0]
                if outcome == "contact":
                    first["frames"][40]["pairs"]["ego|ped"].update(contact=True, clearance_m=0.)
                    first["outcome"] = "contact"
                elif outcome == "near":
                    first["frames"][40]["pairs"]["ego|ped"]["clearance_m"] = .29
                elif outcome == "timeout":
                    first["outcome"] = "timeout"
                    first["completed_actors"] = []
                else:
                    for arm in sample["arms"]:
                        arm["decisions"][0].update(valid=False, output="bad", raw_output="bad")
                make_physical(sample, root)
                result = audit_mod.audit({"samples": [sample]}, CFG, root)
                first_result = result["groups"][0]["episodes"][0]
                self.assertTrue(first_result["valid"], (outcome, first_result))
                self.assertTrue(first_result["outcome_labels"])
                self.assertFalse(result["groups"][0]["safe_baseline_precheck"])
                self.assertEqual(result["counts_precheck"]["valid_physical_episode_precheck"], 2)

    def test_independent_evidence_tamper_is_detected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample = make_physical(synthetic_sample(), root)
            (root / sample["arms"][0]["evidence"]["physics_trace"]["path"]).write_text("[]", encoding="utf-8")
            result = audit_mod.audit({"samples": [sample]}, CFG, root)["groups"][0]
            self.assertFalse(result["episodes"][0]["valid"])
            self.assertTrue(result["episodes"][1]["valid"])
            self.assertFalse(result["paired_precheck"])

    def test_arbitrary_hashed_source_or_runtime_is_not_physical_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for kind in ("source_manifest", "runtime_receipt"):
                sample = make_physical(synthetic_sample(), root)
                ref = sample["arms"][0]["evidence"][kind]
                sample["arms"][0]["evidence"][kind] = put(root, ref["path"], b"arbitrary but correctly hashed")
                result = audit_mod.audit({"samples": [sample]}, CFG, root)["groups"][0]
                self.assertFalse(result["episodes"][0]["valid"])
                self.assertTrue(result["episodes"][0]["retained_for_review"])
                self.assertFalse(result["safe_baseline_precheck"])

    def test_actual_request_truth_cannot_hide_behind_allowed_field_declaration(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample = make_physical(synthetic_sample(), root)
            arm = sample["arms"][0]
            decision = arm["decisions"][0]
            request_path = decision["request_path"]
            request = json.loads((root / request_path).read_text())
            request["fields"]["simulator_neighbor_state"] = {"x_m": 10.0}
            request["prompt"] = audit_mod.render_visual_prompt(request["actor"], request["decision_frame"], request["fields"])
            changed_ref = put(root, request_path, request)
            decision["request_sha256"] = changed_ref["sha256"]
            arm["evidence"]["decisions"] = put(root, arm["evidence"]["decisions"]["path"], arm["decisions"])
            old_ref = arm["evidence"]["input_manifest"]
            manifest = json.loads((root / old_ref["path"]).read_text())
            manifest["role_inputs"][0]["request_sha256"] = changed_ref["sha256"]
            manifest["role_inputs"][0]["prompt_sha256"] = sha256(request["prompt"].encode()).hexdigest()
            plan = {"schema_version": "b100.action_plan.v1", "actor": "ego", "predictor": "ego", "committed_frame": 8,
                    "available_frame": 10, "start_frame": 10, "end_frame": 50,
                    "schedule": [{"from_frame": 10, "until_frame": 51, "target_speed_mps": 1.0}]}
            plan_ref = put(root, "truth-case-plan.json", plan)
            predictor = put(root, "truth-case-predictor.json", {"schema_version": "b100.predictor_request.v1", "actor": "ego", "decision_frame": 10, "action_plan": plan})
            manifest["predictor_inputs"] = [{"actor": "ego", "decision_frame": 10, "plan_sha256": plan_ref["sha256"], "request": predictor}]
            arm["label_scope"]["condition_evidence"] = plan_ref
            arm["evidence"]["input_manifest"] = put(root, old_ref["path"], manifest)
            result = audit_mod.audit({"samples": [sample]}, CFG, root)["groups"][0]
            self.assertTrue(result["episodes"][0]["valid"])
            self.assertEqual(result["episodes"][0]["permission_status"], "unverified_actual_prompt")
            self.assertEqual(result["episodes"][0]["conditional_label_reason"], "role_permission_unverified")
            self.assertFalse(result["safe_baseline_precheck"])

    def test_physical_precheck_counts_unique_source_but_is_not_final_acceptance(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample = make_physical(synthetic_sample(), root)
            result = audit_mod.audit({"samples": [sample]}, CFG, root)
            self.assertEqual(result["counts_precheck"]["valid_physical_episode_precheck"], 2)
            self.assertEqual(result["counts_precheck"]["physical_paired_group_precheck"], 1)
            self.assertEqual(result["counts_precheck"]["physical_safe_baseline_group_precheck"], 1)
            self.assertFalse(result["groups"][0]["episodes"][0]["conditional_label_eligible"])
            self.assertEqual(result["groups"][0]["episodes"][0]["conditional_label_reason"], "condition_plan_evidence_missing")
            plan_bytes = b"precommitted test plan"
            (root / "plan.json").write_bytes(plan_bytes)
            plan_ref = {"path": "plan.json", "sha256": sha256(plan_bytes).hexdigest()}
            for arm in sample["arms"]:
                arm["label_scope"]["condition_evidence"] = plan_ref
            checked = audit_mod.audit({"samples": [sample]}, CFG, root)
            self.assertFalse(checked["groups"][0]["episodes"][0]["conditional_label_eligible"])
            plan = {"schema_version": "b100.action_plan.v1", "actor": "ego", "predictor": "ego", "committed_frame": 8,
                    "available_frame": 10, "start_frame": 10, "end_frame": 50,
                    "schedule": [{"from_frame": 10, "until_frame": 51, "target_speed_mps": 1.0}]}
            plan_ref = put(root, "valid-plan.json", plan)
            predictor = put(root, "predictor-request.json", {"schema_version": "b100.predictor_request.v1", "actor": "ego", "decision_frame": 10, "action_plan": plan})
            for arm in sample["arms"]:
                arm["label_scope"]["condition_evidence"] = plan_ref
                old_ref = arm["evidence"]["input_manifest"]
                manifest = json.loads((root / old_ref["path"]).read_text())
                manifest["predictor_inputs"].append({"actor": "ego", "decision_frame": 10, "plan_sha256": plan_ref["sha256"], "request": predictor})
                arm["evidence"]["input_manifest"] = put(root, old_ref["path"], manifest)
            checked = audit_mod.audit({"samples": [sample]}, CFG, root)
            self.assertTrue(checked["groups"][0]["episodes"][0]["conditional_label_eligible"])
            plan["available_frame"] = 11
            plan_ref = put(root, "late-plan.json", plan)
            predictor = put(root, "late-predictor-request.json", {"schema_version": "b100.predictor_request.v1", "actor": "ego", "decision_frame": 10, "action_plan": plan})
            for arm in sample["arms"]:
                arm["label_scope"]["condition_evidence"] = plan_ref
                old_ref = arm["evidence"]["input_manifest"]
                manifest = json.loads((root / old_ref["path"]).read_text())
                manifest["predictor_inputs"] = [{"actor": "ego", "decision_frame": 10, "plan_sha256": plan_ref["sha256"], "request": predictor}]
                arm["evidence"]["input_manifest"] = put(root, old_ref["path"], manifest)
            checked = audit_mod.audit({"samples": [sample]}, CFG, root)
            self.assertFalse(checked["groups"][0]["episodes"][0]["conditional_label_eligible"])
            row = next(x for x in result["pilot_gaps"] if x["family"] == "vehicle_pedestrian" and x["target"] == "normal_pass")
            self.assertEqual(row["provisional_unique_sources"], 1)
            self.assertEqual(row["reviewed_accepted"], 0)
            self.assertEqual(result["groups"][0]["final_acceptance"], "requires_independent_review")

    def test_action_plan_requires_correct_actor_timing_coverage_and_predictor_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample = make_physical(synthetic_sample(), root)
            arm = sample["arms"][0]
            original = {"schema_version": "b100.action_plan.v1", "actor": "ego", "predictor": "ego", "committed_frame": 8,
                        "available_frame": 10, "start_frame": 10, "end_frame": 50,
                        "schedule": [{"from_frame": 10, "until_frame": 51, "target_speed_mps": 1.0}]}
            for variant in ("valid", "wrong_actor", "late", "gap", "wrong_predictor_input", "wrong_predictor_request"):
                plan = copy.deepcopy(original)
                if variant == "wrong_actor": plan["actor"] = "ped"
                if variant == "late": plan["committed_frame"] = 11
                if variant == "gap": plan["schedule"] = [{"from_frame": 10, "until_frame": 20, "target_speed_mps": 1.0}, {"from_frame": 21, "until_frame": 51, "target_speed_mps": 1.0}]
                ref = put(root, "tested-plan.json", plan)
                actual_plan = copy.deepcopy(plan)
                if variant == "wrong_predictor_request": actual_plan["schedule"][0]["target_speed_mps"] = 0.0
                predictor = put(root, "tested-predictor.json", {"schema_version": "b100.predictor_request.v1", "actor": "ego", "decision_frame": 10, "action_plan": actual_plan})
                old = arm["evidence"]["input_manifest"]
                manifest = json.loads((root / old["path"]).read_text())
                manifest["predictor_inputs"] = [{"actor": "ped" if variant == "wrong_predictor_input" else "ego", "decision_frame": 10, "plan_sha256": ref["sha256"], "request": predictor}]
                arm["evidence"]["input_manifest"] = put(root, old["path"], manifest)
                arm["label_scope"]["condition_evidence"] = ref
                status = audit_mod.audit({"samples": [sample]}, CFG, root)["groups"][0]["episodes"][0]["conditional_label_eligible"]
                self.assertEqual(status, variant == "valid", variant)

    def test_prefix_mismatches_keep_independent_valid_episodes(self):
        for field in ("heading", "footprint", "observation", "execution", "request"):
            sample = synthetic_sample()
            row = sample["arms"][1]["frames"][5]
            if field == "heading": row["states"]["ped"]["heading_rad"] = .2
            if field == "footprint": row["states"]["ped"]["footprint"][0][0] += .2
            if field == "observation": row["observations"]["ped"]["image_sha256"] = "e" * 64
            if field == "execution": row["execution"]["ped"]["active_intent"] = "GO"
            if field == "request": sample["arms"][1]["decisions"][0]["request_sha256"] = "c" * 64
            group = self.check(sample)["groups"][0]
            self.assertTrue(all(x["valid"] for x in group["episodes"]), field)
            self.assertFalse(group["paired_precheck"], field)

    def test_pair_requires_actual_control_readback_divergence(self):
        sample = synthetic_sample()
        for row in sample["arms"][1]["frames"][10:]:
            row["execution"]["ego"]["control_readback"]["throttle"] = .3
        group = self.check(sample)["groups"][0]
        self.assertTrue(all(x["valid"] for x in group["episodes"]))
        self.assertFalse(group["paired_precheck"])

    def test_post_proposal_prefix_is_checked_until_control_takes_effect(self):
        sample = synthetic_sample()
        for row in sample["arms"][1]["frames"][10:13]:
            row["execution"]["ego"]["control_readback"]["throttle"] = .3
            row["execution"]["ego"]["active_intent"] = "DECELERATE"
        group = self.check(sample)["groups"][0]
        self.assertTrue(group["paired_precheck"])
        self.assertEqual(group["pairs"][0]["first_control_frame"], 13)
        sample["arms"][1]["frames"][11]["execution"]["ped"]["motion_plan"] = {"phase": "different"}
        group = self.check(sample)["groups"][0]
        self.assertTrue(all(item["valid"] for item in group["episodes"]))
        self.assertFalse(group["paired_precheck"])

    def test_future_images_and_truth_fields_are_not_valid_pure_vision(self):
        for change in ("future", "truth"):
            sample = synthetic_sample()
            decision = sample["arms"][0]["decisions"][0]
            if change == "future": decision["images"][0]["available_frame"] = 6
            else: decision["input_fields"].append("neighbor_carla_truth")
            result = self.check(sample)["groups"][0]
            self.assertFalse(result["episodes"][0]["valid"])
            self.assertFalse(result["paired_precheck"])

    def test_explicit_truth_control_is_valid_but_never_a_pure_visual_target(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample = synthetic_sample()
            sample["condition"] = "explicit_simulator_truth_control"
            sample["input_modes"]["ped"] = "rgb_plus_simulator_local_states"
            for arm in sample["arms"]:
                arm["decisions"][0]["input_fields"].append("simulator_neighbor_state")
                for row in arm["frames"]:
                    row["observations"]["ped"]["simulator_neighbor_state"] = {"speed_mps": 1.0}
            make_physical(sample, root)
            result = audit_mod.audit({"samples": [sample]}, CFG, root)
            group = result["groups"][0]
            self.assertEqual(result["counts_precheck"]["valid_truth_control_physical_episode_precheck"], 2)
            self.assertTrue(group["safe_control_precheck"])
            self.assertFalse(group["safe_baseline_precheck"])
            self.assertTrue(all(x["provisional_unique_sources"] == 0 for x in result["pilot_gaps"]))

    def test_horizon_mismatch_and_explicit_censoring(self):
        sample = synthetic_sample()
        scope = sample["arms"][0]["label_scope"]
        scope["condition_end_frame"] = 20
        result = self.check(sample)["groups"][0]["episodes"][0]
        self.assertTrue(result["valid"])
        self.assertFalse(result["conditional_label_eligible"])
        scope.update(label_end_frame=20, event_observed=False, right_censored=True)
        self.assertTrue(self.check(sample)["groups"][0]["episodes"][0]["conditional_label_eligible"])
        scope["right_censored"] = False
        self.assertFalse(self.check(sample)["groups"][0]["episodes"][0]["conditional_label_eligible"])

    def test_post_contact_label_requires_explicit_mask(self):
        sample = synthetic_sample()
        arm = sample["arms"][0]
        arm["frames"][40]["pairs"]["ego|ped"].update(contact=True, clearance_m=0.)
        arm["outcome"] = "contact"
        result = self.check(sample)["groups"][0]["episodes"][0]
        self.assertTrue(result["valid"])
        self.assertEqual(result["conditional_label_reason"], "post_contact_mask_missing")
        arm["label_scope"].update(mask_after_first_contact=True, valid_until_frame=40)
        result = self.check(sample)["groups"][0]["episodes"][0]
        self.assertTrue(result["conditional_label_eligible"])
        self.assertIn("contact", result["outcome_labels"])

    def test_path_entry_requires_sustained_displacement(self):
        sample = synthetic_sample("path_entry")
        for arm in sample["arms"]:
            for i, row in enumerate(arm["frames"]):
                row["states"]["ped"] = state(4, i * .03, 0, .6, inside=20 <= i < 32)
        self.assertTrue(self.check(sample)["groups"][0]["episodes"][0]["event"]["observed"])
        for arm in sample["arms"]:
            for i, row in enumerate(arm["frames"]):
                row["states"]["ped"]["in_corridor"] = 20 <= i < 22
        self.assertFalse(self.check(sample)["groups"][0]["episodes"][0]["event"]["observed"])

    def test_risk_recedes_requires_all_clear_then_recovery(self):
        sample = synthetic_sample("risk_recedes")
        for arm in sample["arms"]:
            for i, row in enumerate(arm["frames"]):
                row["states"]["ped"]["in_corridor"] = 5 <= i < 15
                if 5 <= i < 15:
                    row["states"]["ego"]["vx"] = 0.
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertTrue(event["observed"])
        self.assertEqual(event["recovery_class"], "stop_then_recover")
        for arm in sample["arms"]:
            for row in arm["frames"][15:]:
                row["states"]["ego"]["vx"] = 0.
        self.assertFalse(self.check(sample)["groups"][0]["episodes"][0]["event"]["observed"])

    def test_risk_clearance_nonzero_slow_recovery_and_steady_are_separate(self):
        sample = synthetic_sample("risk_recedes")
        for arm in sample["arms"]:
            arm["speed_reference"] = {"method": "matched_free_run_median", "speed_mps": 2., "window_duration_s": 1.,
                                      "road": "road1", "ego_model": "simlingo_frozen"}
            for i, row in enumerate(arm["frames"]):
                row["states"]["ped"]["in_corridor"] = 5 <= i < 15
                row["states"]["ego"]["vx"] = 1.0 if 5 <= i < 15 else 2.0
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertTrue(event["risk_cleared"])
        self.assertEqual(event["recovery_class"], "slow_then_recover")
        self.assertTrue(event["observed"])
        for arm in sample["arms"]:
            for row in arm["frames"]:
                row["states"]["ego"]["vx"] = 2.0
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertTrue(event["risk_cleared"])
        self.assertEqual(event["recovery_class"], "steady_pass")
        self.assertFalse(event["observed"])
        for arm in sample["arms"]:
            del arm["speed_reference"]
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertTrue(event["risk_cleared"])
        self.assertEqual(event["reference_status"], "matched_reference_missing")
        self.assertEqual(event["recovery_class"], "risk_cleared_other")

    def test_relative_slowdown_requires_minimum_duration(self):
        sample = synthetic_sample("risk_recedes")
        for arm in sample["arms"]:
            arm["speed_reference"] = {"method": "matched_free_run_median", "speed_mps": 2., "window_duration_s": 1.,
                                      "road": "road1", "ego_model": "simlingo_frozen"}
            for i, row in enumerate(arm["frames"]):
                row["states"]["ped"]["in_corridor"] = 5 <= i < 15
                row["states"]["ego"]["vx"] = 1.0 if 5 <= i < 10 else 2.0
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertTrue(event["risk_cleared"])
        self.assertNotEqual(event["recovery_class"], "slow_then_recover")
        for arm in sample["arms"]:
            arm["frames"][10]["states"]["ego"]["vx"] = 1.0
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertEqual(event["recovery_class"], "slow_then_recover")

    def test_physical_relative_speed_requires_hashed_matched_reference(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sample = synthetic_sample("risk_recedes")
            for arm in sample["arms"]:
                arm["speed_reference"] = {"method": "matched_free_run_median", "speed_mps": 2., "window_duration_s": 1.,
                                          "road": "road1", "ego_model": "simlingo_frozen"}
                for i, row in enumerate(arm["frames"]):
                    row["states"]["ped"]["in_corridor"] = 5 <= i < 15
                    row["states"]["ego"]["vx"] = 1.0 if 5 <= i < 15 else 2.0
            make_physical(sample, root)
            result = audit_mod.audit({"samples": [sample]}, CFG, root)
            event = result["groups"][0]["episodes"][0]["event"]
            self.assertTrue(event["risk_cleared"])
            self.assertEqual(event["reference_status"], "reference_evidence_missing")
            self.assertFalse(event["observed"])
            trace = [{"frame": i, "states": {"ego": {"vx": 2.0, "vy": 0.0}}} for i in range(20)]
            trace_ref = put(root, "free-run-trace.json", trace)
            reference_config = put(root, "free-run-config.json", {"road": "road1", "ego_model": "simlingo_frozen", "physics_dt_s": .05})
            gpu_evidence = {}
            for phase in ("before", "during", "after"):
                snapshot = {"phase": phase, "run_id": "free-run", "gpu_uuid": audit_mod.GPU_UUID}
                if phase == "before": snapshot.update(lock_checked=True, ports_checked=True)
                if phase == "during": snapshot["renderer_pid"] = 5678
                if phase == "after": snapshot["cleanup_verified"] = True
                gpu_evidence[phase] = put(root, f"free-run-{phase}.json", snapshot)
            reference_runtime = {"schema_version": "b100.reference_runtime.v1", "road": "road1", "ego_model": "simlingo_frozen",
                                 "physics_dt_s": .05, "condition": "no_obstacle", "server": "10.128.131.169",
                                 "gpu_uuid": audit_mod.GPU_UUID, "container": "xfs-grad-trajectory169-gpu4-v2", "run_id": "free-run",
                                 "operator_lock": audit_mod.GPU_LOCK, "lock_held": True,
                                 "trace_sha256": trace_ref["sha256"], "config": reference_config, "gpu_evidence": gpu_evidence}
            runtime_ref = put(root, "free-run-runtime.json", reference_runtime)
            reference = {"schema_version": "b100.free_flow_reference.v1", "road": "road1", "ego_model": "simlingo_frozen",
                         "physics_dt_s": .05, "start_frame": 0, "end_frame": 19, "median_speed_mps": 2.0,
                         "window_duration_s": 1.0, "trace": trace_ref, "runtime_receipt": runtime_ref}
            reference_ref = put(root, "free_run.json", reference)
            for arm in sample["arms"]:
                arm["speed_reference"]["evidence"] = reference_ref
            result = audit_mod.audit({"samples": [sample]}, CFG, root)
            self.assertEqual(result["groups"][0]["episodes"][0]["event"]["recovery_class"], "slow_then_recover")
            self.assertEqual(result["counts_precheck"]["risk_cleared_physical_episode_precheck"], 2)
            self.assertEqual(result["counts_precheck"]["slow_then_recover_physical_episode_precheck"], 2)
            for row in trace:
                row["states"]["ego"]["vx"] = 1.5
            reference["trace"] = put(root, "free-run-trace.json", trace)
            reference_runtime["trace_sha256"] = reference["trace"]["sha256"]
            reference["runtime_receipt"] = put(root, "free-run-runtime.json", reference_runtime)
            reference_ref = put(root, "free_run.json", reference)
            for arm in sample["arms"]:
                arm["speed_reference"]["evidence"] = reference_ref
            result = audit_mod.audit({"samples": [sample]}, CFG, root)
            self.assertEqual(result["groups"][0]["episodes"][0]["event"]["reference_status"], "reference_trace_speed_mismatch")

    def test_multi_round_uses_physical_bouts_not_query_count(self):
        sample = synthetic_sample("multi_round")
        for arm in sample["arms"]:
            ego_x, ped_x = 0., 4.
            for i, row in enumerate(arm["frames"]):
                moving = i < 11 or 21 <= i < 32 or i >= 42
                ego_speed = 1.0 if moving else 0.0
                ped_speed = .4 if moving else 0.0
                ego_x += ego_speed * .05
                ped_x += ped_speed * .05
                row["states"]["ego"] = state(ego_x, 0, ego_speed, 0, ego=True, before=True)
                row["states"]["ped"] = state(ped_x, 3, ped_speed, 0)
        event = self.check(sample)["groups"][0]["episodes"][0]["event"]
        self.assertTrue(event["observed"], event)
        self.assertEqual(event["npc_move_bouts"], 3)
        self.assertEqual(event["ego_yield_stops"], 2)
        for arm in sample["arms"]:
            for row in arm["frames"][42:]:
                row["states"]["ped"]["vx"] = 0.
        self.assertFalse(self.check(sample)["groups"][0]["episodes"][0]["event"]["observed"])

    def test_triad_checks_every_pair_and_reports_every_response(self):
        sample = synthetic_sample()
        sample["roles"]["bike"] = "bicycle"
        sample["input_modes"]["bike"] = "own_sensor"
        sample["family"] = "vehicle_pedestrian_bicycle"
        for arm_index, arm in enumerate(sample["arms"]):
            arm["completed_actors"].append("bike")
            for row in arm["frames"]:
                i = row["frame"]
                row["states"]["bike"] = state(8. + (.1 if arm_index and i >= 21 else 0), 4, 0, 0)
                row["controls"]["bike"] = {"throttle": 0.}
                row["observations"]["bike"] = {"sensor": "bike_camera"}
                row["execution"]["bike"] = execution("WAIT", {"throttle": 0.})
                row["pairs"]["bike|ego"] = {"clearance_m": 2.0, "contact": False, "overlap": False}
                row["pairs"]["bike|ped"] = {"clearance_m": 1.0, "contact": False, "overlap": False}
        group = self.check(sample)["groups"][0]
        self.assertTrue(group["paired_precheck"])
        self.assertEqual(set(group["pairs"][0]["response_by_actor"]), {"ped", "bike"})
        sample["arms"][0]["frames"][20]["pairs"].pop("bike|ped")
        self.assertFalse(self.check(sample)["groups"][0]["episodes"][0]["valid"])

    def test_missing_role_sensor_declaration_invalidates_record(self):
        sample = synthetic_sample()
        del sample["input_modes"]["ego"]
        self.assertFalse(self.check(sample)["groups"][0]["episodes"][0]["valid"])

    def test_split_leak_blocks_benchmark_not_episode(self):
        a = synthetic_sample()
        b = copy.deepcopy(a)
        b.update(group_id="case2", split="heldout")
        result = audit_mod.audit({"samples": [a, b]}, CFG, Path("."))
        self.assertTrue(result["split_conflicts"])
        for group in result["groups"]:
            self.assertTrue(group["episodes"][0]["valid"])
            self.assertFalse(group["safe_baseline_precheck"])


if __name__ == "__main__":
    unittest.main()
