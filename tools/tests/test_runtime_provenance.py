"""Verify the Git-to-source-snapshot link without a simulator or remote host."""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))
from trajectory_game import cli
from trajectory_game.cli import _git_snapshot_source

verification_spec = importlib.util.spec_from_file_location("verify_run_source", ROOT / "tools/verify_run_source.py")
verification = importlib.util.module_from_spec(verification_spec)
verification_spec.loader.exec_module(verification)


class RuntimeProvenanceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="provenance-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "repo"
        self.root.mkdir()
        self.git("init", "-q")
        self.git("config", "user.email", "quality-test@example.invalid")
        self.git("config", "user.name", "Quality Test")
        self.package = self.root / "src" / "trajectory_game"
        self.package.mkdir(parents=True)
        (self.package / "example.py").write_bytes(b"value = 1\n")
        self.git("add", "src")
        self.git("commit", "-qm", "fixture")

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), *args], check=True,
                              capture_output=True).stdout

    def test_committed_and_changed_package_bytes(self):
        original = {"example.py": b"value = 1\n"}
        result = _git_snapshot_source(self.package, original)
        self.assertEqual(result["status"], "matches_commit")
        self.assertEqual(result["commit"], self.git("rev-parse", "HEAD").decode().strip())
        self.assertEqual(result["object_format"], self.git("rev-parse", "--show-object-format").decode().strip())
        self.assertEqual(result["different_files"], [])
        changed = _git_snapshot_source(self.package, {"example.py": b"value = 2\n"})
        self.assertEqual(changed["status"], "differs_from_commit")
        self.assertEqual(changed["different_files"], ["example.py"])

    def test_missing_and_extra_files_are_recorded(self):
        result = _git_snapshot_source(self.package, {"other.py": b"pass\n"})
        self.assertEqual(result["status"], "differs_from_commit")
        self.assertEqual(result["different_files"], ["example.py", "other.py"])

    def test_historical_commit_and_single_entry_can_be_checked(self):
        old = self.git("rev-parse", "HEAD").decode().strip()
        (self.package / "example.py").write_bytes(b"value = 2\n")
        self.git("add", "src")
        self.git("commit", "-qm", "change")
        result = _git_snapshot_source(self.package, {"example.py": b"value = 1\n"}, old)
        self.assertEqual(result["status"], "matches_commit")
        self.assertEqual(result["commit"], old)
        single = _git_snapshot_source(self.package, {"example.py": b"value = 1\n"}, old, complete=False)
        self.assertEqual(single["status"], "matches_commit")

    def test_frozen_package_without_tracked_sources_is_not_mislabeled(self):
        package = self.root / "work" / "frozen" / "trajectory_game"
        package.mkdir(parents=True)
        result = _git_snapshot_source(package, {"example.py": b"value = 1\n"})
        self.assertEqual(result["status"], "not_tracked")

    def test_git_unavailable_does_not_break_existing_runs(self):
        with patch("trajectory_game.cli.subprocess.run", side_effect=FileNotFoundError):
            result = _git_snapshot_source(self.package, {"example.py": b"value = 1\n"})
        self.assertEqual(result["status"], "unavailable")

    def test_opt_in_guard_records_failure_without_executing_an_episode(self):
        config = Path(self.temp.name) / "config.json"
        config.write_text("{}", encoding="utf-8")
        output = Path(self.temp.name) / "output"
        run_spec = SimpleNamespace(source_manifest={}, episodes=({"episode_id": "should_not_run"},),
                                   architecture_id="test")
        with patch.object(cli, "load_run_spec_bytes", return_value=run_spec), \
             patch.object(cli, "_git_snapshot_source", return_value={"status": "differs_from_commit"}), \
             patch.object(cli, "EpisodeRunner") as runner, contextlib.redirect_stdout(io.StringIO()):
            code = cli.main(["--config", str(config), "--out", str(output), "--require-git-match"])
        self.assertEqual(code, 1)
        runner.assert_not_called()
        result = json.loads((output / "pilot_summary.json").read_text(encoding="utf-8"))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["episodes"], [])
        self.assertIn("do not match", result["fault"]["message"])

    def test_saved_config_is_the_same_bytes_used_for_parsing(self):
        config = Path(self.temp.name) / "config.json"
        original = b'{"original": true}\r\n'
        config.write_bytes(original)
        output = Path(self.temp.name) / "config-output"
        run_spec = SimpleNamespace(source_manifest={}, episodes=(), architecture_id="test")

        def load(raw, *, config_path):
            self.assertEqual(raw, b'{"original": true}\n')
            config.write_bytes(b'{"changed": true}\n')
            return run_spec

        with patch.object(cli, "load_run_spec_bytes", side_effect=load), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main(["--config", str(config), "--out", str(output)]), 0)
        self.assertEqual((output / "source/input_config.json").read_bytes(), original)
        result = json.loads((output / "pilot_summary.json").read_text(encoding="utf-8"))
        self.assertEqual(result["source_manifest"]["config_sha256"], hashlib.sha256(original).hexdigest())

    def test_frozen_source_and_entry_match_the_recorded_commit(self):
        tools = self.root / "tools"
        tools.mkdir()
        (tools / "run_core.py").write_bytes(b"entry = True\n")
        self.git("add", "tools/run_core.py")
        self.git("commit", "-qm", "entry")
        commit = self.git("rev-parse", "HEAD").decode().strip()
        frozen = Path(self.temp.name) / "frozen"
        package = frozen / "trajectory_game"
        package.mkdir(parents=True)
        (package / "example.py").write_bytes(b"value = 1\n")
        (frozen / "run_core.py").write_bytes(b"entry = True\n")
        with patch.object(verification, "ROOT", self.root):
            self.assertEqual(verification.verify(package, commit)["status"], "matches_commit")
            (frozen / "run_core.py").write_bytes(b"entry = False\n")
            changed = verification.verify(package, commit)
        self.assertEqual(changed["status"], "differs_from_commit")
        self.assertEqual(changed["entry"]["different_files"], ["run_core.py"])


if __name__ == "__main__":
    unittest.main()
