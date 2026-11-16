"""Exercise the CPU-only client plan against synthetic frozen inputs."""

from dataclasses import replace
from hashlib import sha256
import json
from pathlib import Path
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "batches/B098_action_memory_20261110"))
from m05_client import main, preflight
from prepare_m05 import derive_configs, verified_templates
from trajectory_game.cli import _payload
from trajectory_game.configuration import load_run_spec_bytes


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def digest(raw):
    return sha256(raw).hexdigest()


class ClientPreflightTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="m05_client_")
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name).resolve()
        self.config_path = root / "config.json"
        self.source_path = root / "source.json"
        self.capture_path = root / "capture_registry.json"
        self.registry_path = root / "execution_registry.json"
        self.output = root / "output"
        schedule = json.loads((ROOT / "batches/B098_action_memory_20261110/records/m05_execution_schedule_v1.json").read_bytes())
        rows, _ = derive_configs(schedule, verified_templates(schedule), 1)
        trial, config = rows[0]
        self.config_raw = canonical(config)
        self.config_path.write_bytes(self.config_raw)
        source = {"source_commit": "synthetic", "kind": "cpu_fixture"}
        source_raw = canonical(source)
        self.source_path.write_bytes(source_raw)
        spec = load_run_spec_bytes(self.config_raw, config_path=self.config_path)
        spec = replace(spec, resources=dict(spec.resources, output=str(self.output / "main")), source_manifest=source)
        self.run_spec = _payload(spec)
        self.run_spec_sha = digest(canonical(self.run_spec))
        self.capture = {"schema_version": "capture_run_registry.v2", "plan_id": "fixture_plan", "run_id": "run_1",
                        "episode_id": trial["episode_id"], "episode_attempt_id": "attempt_1", "run_spec": self.run_spec,
                        "run_spec_sha256": self.run_spec_sha, "trace_root": str(self.output / "main"),
                        "capture_root": str(self.output / "capture")}
        self.registry = {"schema_version": "m05.client_execution_registry.v1", "plan_id": "fixture_plan",
                         "schedule_sha256": digest((ROOT / "batches/B098_action_memory_20261110/records/m05_execution_schedule_v1.json").read_bytes()),
                         "run_id": "run_1", "episode_id": trial["episode_id"], "episode_attempt_id": "attempt_1",
                         "config": {"path": str(self.config_path), "sha256": digest(self.config_raw)},
                         "source_manifest": {"path": str(self.source_path), "sha256": digest(source_raw)},
                         "output_root": str(self.output), "trace_root": str(self.output / "main"),
                         "capture_root": str(self.output / "capture"), "run_spec_sha256": self.run_spec_sha,
                         "capture_anchor": {"schema_version": "capture_run_anchor.v1", "plan_id": "fixture_plan",
                                            "registry_path": str(self.capture_path), "registry_sha256": ""}}

    def write_plan(self):
        capture_raw = canonical(self.capture)
        self.capture_path.write_bytes(capture_raw)
        self.registry["capture_anchor"]["registry_sha256"] = digest(capture_raw)
        raw = canonical(self.registry)
        self.registry_path.write_bytes(raw)
        return digest(raw)

    def call(self, registry_hash):
        return preflight(config_path=self.config_path, output_root=self.output, plan_id="fixture_plan",
                         execution_registry=self.registry_path, execution_registry_sha256=registry_hash)

    def test_valid_plan_assembles_without_creating_output(self):
        result = self.call(self.write_plan())
        self.assertEqual((result["status"], result["group"]), ("preflight_passed", "A"))
        self.assertFalse(result["dispatch_ready"])
        self.assertFalse(self.output.exists())

    def test_digest_and_duplicate_registry_keys_are_rejected(self):
        registry_hash = self.write_plan()
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.call("0" * 64)
        self.assertIsNotNone(registry_hash)
        raw = self.registry_path.read_bytes().replace(b'"plan_id":"fixture_plan"',
                                                       b'"plan_id":"wrong","plan_id":"fixture_plan"', 1)
        self.registry_path.write_bytes(raw)
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.call(digest(raw))

    def test_registry_whitespace_is_rejected_even_with_correct_outer_hash(self):
        self.write_plan()
        raw = json.dumps(self.registry, indent=2).encode("utf-8")
        self.registry_path.write_bytes(raw)
        with self.assertRaisesRegex(ValueError, "canonical JSON"):
            self.call(digest(raw))

    def test_changed_config_and_existing_output_are_rejected(self):
        registry_hash = self.write_plan()
        self.config_path.write_bytes(self.config_raw + b" ")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.call(registry_hash)
        self.config_path.write_bytes(self.config_raw)
        self.output.mkdir()
        with self.assertRaisesRegex(ValueError, "output"):
            self.call(registry_hash)

    def test_capture_attempt_and_runspec_mismatch_are_rejected_even_when_rehashed(self):
        self.capture["episode_attempt_id"] = "attempt_other"
        with self.assertRaisesRegex(ValueError, "capture registry"):
            self.call(self.write_plan())
        self.capture["episode_attempt_id"] = "attempt_1"
        self.capture["run_spec"]["episodes"][0]["seed"] += 1
        with self.assertRaisesRegex(ValueError, "capture registry"):
            self.call(self.write_plan())

    def test_capture_integer_to_float_is_rejected_even_when_outer_hashes_are_updated(self):
        self.capture["run_spec"]["episodes"][0]["seed"] = float(self.capture["run_spec"]["episodes"][0]["seed"])
        with self.assertRaisesRegex(ValueError, "capture registry"):
            self.call(self.write_plan())

    def test_group_mismatch_is_rejected_after_rehashing_config(self):
        config = json.loads(self.config_raw)
        role = next(actor for actor in config["scene"]["actors"] if actor["behavior"]["kind"] == "pure_visual_role")
        role["behavior"]["pure_visual_model"]["m05_arm"] = "B"
        raw = canonical(config)
        self.config_path.write_bytes(raw)
        self.registry["config"]["sha256"] = digest(raw)
        with self.assertRaisesRegex(ValueError, "group"):
            self.call(self.write_plan())

    def test_physical_entry_refuses_before_reading_inputs(self):
        with self.assertRaisesRegex(RuntimeError, "not yet implemented"):
            main(["--config", str(self.config_path), "--out", str(self.output), "--plan-id", "fixture_plan",
                  "--execution-registry", str(self.registry_path), "--execution-registry-sha256", "0" * 64])
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
