"""Configuration parsing uses the bytes supplied by the caller."""

import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "batches/B098_action_memory_20261110"))
from prepare_m05 import derive_configs, verified_templates
from trajectory_game.configuration import load_run_spec, load_run_spec_bytes


class ConfigurationByteParserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        schedule_path = ROOT / "batches/B098_action_memory_20261110/records/m05_execution_schedule_v1.json"
        schedule = json.loads(schedule_path.read_bytes())
        rows, _ = derive_configs(schedule, verified_templates(schedule), 1)
        cls.config = rows[0][1]

    def test_bytes_match_existing_path_entry(self):
        raw = (json.dumps(self.config, ensure_ascii=False) + "\n").encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "configuration.json"
            path.write_bytes(raw)
            expected = load_run_spec(path)
            with patch.object(Path, "read_bytes", side_effect=AssertionError("unexpected reopen")), \
                    patch.object(Path, "read_text", side_effect=AssertionError("unexpected reopen")):
                actual = load_run_spec_bytes(raw, config_path=path)
            self.assertEqual(actual, expected)
            self.assertEqual(actual.resources["_config_path"], str(path.resolve()))

    def test_existing_duplicate_key_behavior_is_preserved(self):
        raw = json.dumps(self.config, ensure_ascii=False).replace(
            '"carla_quality": "Epic"', '"carla_quality": "Low", "carla_quality": "Epic"', 1
        ).encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "configuration.json"
            path.write_bytes(raw)
            self.assertEqual(load_run_spec(path), load_run_spec_bytes(raw, config_path=path))

    def test_nonfinite_and_nonbytes_are_rejected(self):
        invalid = dict(self.config, carla_quality=float("nan"))
        raw = json.dumps(invalid).encode("utf-8")
        with self.assertRaises(ValueError):
            load_run_spec_bytes(raw, config_path=Path("config.json"))
        with self.assertRaises(TypeError):
            load_run_spec_bytes(bytearray(raw), config_path=Path("config.json"))

    def test_path_entry_preserves_universal_newline_error_position(self):
        raw = b'{\r\n  "bad": ]}'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "invalid.json"
            path.write_bytes(raw)
            with self.assertRaises(json.JSONDecodeError) as old:
                json.loads(path.read_text(encoding="utf-8"))
            with self.assertRaises(json.JSONDecodeError) as current:
                load_run_spec(path)
            self.assertEqual((current.exception.pos, current.exception.lineno, current.exception.colno),
                             (old.exception.pos, old.exception.lineno, old.exception.colno))


if __name__ == "__main__":
    unittest.main()
