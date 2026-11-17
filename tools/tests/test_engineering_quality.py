"""Behavior checks for the engineering hook and staged-file guard."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "engineering_quality.py"
spec = importlib.util.spec_from_file_location("engineering_quality", SCRIPT)
quality = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quality)


class EngineeringQualityTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="quality-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "repo"
        self.root.mkdir()
        self.git("init", "-q")
        self.git("config", "user.email", "quality-test@example.invalid")
        self.git("config", "user.name", "Quality Test")
        (self.root / "src").mkdir()
        self.file = self.root / "src" / "sample.py"
        self.file.write_text("value = 1\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        self.git("commit", "-qm", "fixture")
        self.state = Path(self.temp.name) / "hook-state.json"

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), *args], check=True,
                              capture_output=True).stdout

    def install_precommit_hook(self):
        tools = self.root / "tools"
        tools.mkdir()
        shutil.copyfile(SCRIPT, tools / "engineering_quality.py")
        hook = self.root / ".git" / "hooks" / "pre-commit"
        shutil.copyfile(SCRIPT.parent / "hooks" / "pre-commit", hook)
        hook.chmod(0o755)

    def event(self, name, **extra):
        return {"cwd": str(self.root), "session_id": "test-session", "hook_event_name": name, **extra}

    def test_existing_user_edit_is_baseline_and_new_syntax_error_continues_once(self):
        self.file.write_text("value = 2\n", encoding="utf-8")
        with patch.object(quality, "state_path", return_value=self.state), \
             patch.object(quality, "duplicate_warnings", return_value=[]):
            self.assertEqual(quality.handle_hook(self.event("UserPromptSubmit", prompt="开始")), {})
            self.assertEqual(quality.handle_hook(self.event("Stop")), {})
            self.file.write_text("def invalid(:\n", encoding="utf-8")
            first = quality.handle_hook(self.event("Stop"))
            self.assertEqual(first["decision"], "block")
            self.assertIn("sample.py", first["reason"])
            quality.handle_hook(self.event("UserPromptSubmit", prompt=first["reason"]))
            second = quality.handle_hook(self.event("Stop", stop_hook_active=True))
            self.assertIn("sample.py", second["systemMessage"])
            self.file.write_text("value = 3\n", encoding="utf-8")
            self.assertEqual(quality.handle_hook(self.event("Stop", stop_hook_active=True)), {})

    def test_commit_during_turn_does_not_hide_source_change(self):
        with patch.object(quality, "state_path", return_value=self.state), \
             patch.object(quality, "duplicate_warnings", return_value=[]):
            quality.handle_hook(self.event("UserPromptSubmit", prompt="开始"))
            self.file.write_text("value = 4\n", encoding="utf-8")
            self.git("add", "src/sample.py")
            self.git("commit", "-qm", "change")
            saved = json.loads(self.state.read_text(encoding="utf-8"))
            self.assertEqual(quality.changed_since(saved["files"], quality.source_snapshot(self.root)), ["src/sample.py"])

    def test_staged_check_uses_index_not_unstaged_worktree(self):
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        self.file.write_text("value = 5\n", encoding="utf-8")
        self.assertEqual(len(quality.staged_check(self.root)), 1)
        self.git("add", "src/sample.py")
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        self.assertEqual(quality.staged_check(self.root), [])

    def test_git_invokes_precommit_against_staged_bytes(self):
        self.install_precommit_hook()
        environment = dict(os.environ, ENGINEERING_PYTHON=sys.executable)
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        rejected = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "bad"],
                                  capture_output=True, env=environment)
        self.assertNotEqual(rejected.returncode, 0)
        self.file.write_text("value = 8\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        accepted = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "valid index"],
                                  capture_output=True, env=environment)
        self.assertEqual(accepted.returncode, 0, accepted.stderr.decode(errors="replace"))

    def test_precommit_uses_path_python3_without_explicit_override(self):
        self.install_precommit_hook()
        binaries = Path(self.temp.name) / "bin with spaces"
        binaries.mkdir()
        marker = Path(self.temp.name) / "python3-used.txt"
        shim = binaries / "python3"
        shim.write_text('#!/bin/sh\nprintf used > "$HOOK_PYTHON_MARKER"\nexec "$HOOK_TEST_PYTHON" "$@"\n',
                        encoding="utf-8")
        shim.chmod(0o755)
        environment = dict(os.environ, HOOK_TEST_PYTHON=sys.executable, HOOK_PYTHON_MARKER=str(marker),
                           PATH=str(binaries) + os.pathsep + os.environ.get("PATH", ""))
        environment.pop("ENGINEERING_PYTHON", None)
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        rejected = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "bad"],
                                  capture_output=True, env=environment)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertEqual(marker.read_text(encoding="utf-8"), "used")
        marker.unlink()
        self.file.write_text("value = 8\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        accepted = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "valid"],
                                  capture_output=True, env=environment)
        self.assertEqual(accepted.returncode, 0, accepted.stderr.decode(errors="replace"))
        self.assertEqual(marker.read_text(encoding="utf-8"), "used")

    def test_precommit_explicit_python_path_with_spaces(self):
        self.install_precommit_hook()
        marker = Path(self.temp.name) / "explicit-python-used.txt"
        shim = Path(self.temp.name) / "python override"
        shim.write_text('#!/bin/sh\nprintf used > "$HOOK_PYTHON_MARKER"\nexec "$HOOK_TEST_PYTHON" "$@"\n',
                        encoding="utf-8")
        shim.chmod(0o755)
        environment = dict(os.environ, ENGINEERING_PYTHON=str(shim), HOOK_TEST_PYTHON=sys.executable,
                           HOOK_PYTHON_MARKER=str(marker))
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        rejected = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "bad"],
                                  capture_output=True, env=environment)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertEqual(marker.read_text(encoding="utf-8"), "used")
        marker.unlink()
        self.file.write_text("value = 10\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        accepted = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "valid"],
                                  capture_output=True, env=environment)
        self.assertEqual(accepted.returncode, 0, accepted.stderr.decode(errors="replace"))
        self.assertEqual(marker.read_text(encoding="utf-8"), "used")

    def test_precommit_rejects_unavailable_explicit_python(self):
        self.install_precommit_hook()
        environment = dict(os.environ, ENGINEERING_PYTHON=str(Path(self.temp.name) / "missing-python"))
        self.file.write_text("value = 9\n", encoding="utf-8")
        self.git("add", "src/sample.py")
        result = subprocess.run(["git", "-C", str(self.root), "commit", "-qm", "must fail"],
                                capture_output=True, env=environment)
        self.assertNotEqual(result.returncode, 0)

    def test_hook_command_accepts_codex_event_json(self):
        session = "quality-" + uuid.uuid4().hex
        state = quality.state_path(self.root, session)
        self.addCleanup(lambda: state.unlink(missing_ok=True))

        def invoke(event):
            payload = {"cwd": str(self.root), "session_id": session, **event}
            result = subprocess.run([sys.executable, "-B", str(SCRIPT), "hook"],
                                    input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                                    capture_output=True, check=True)
            return json.loads(result.stdout.decode("utf-8"))

        self.assertEqual(invoke({"hook_event_name": "UserPromptSubmit", "prompt": "开始"}), {})
        self.file.write_text("def invalid(:\n", encoding="utf-8")
        result = invoke({"hook_event_name": "Stop", "stop_hook_active": False})
        self.assertEqual(result["decision"], "block")
        self.assertIn("sample.py", result["reason"])

    def test_non_source_changes_are_not_checked(self):
        (self.root / "notes.md").write_text("notes\n", encoding="utf-8")
        with patch.object(quality, "state_path", return_value=self.state):
            quality.handle_hook(self.event("UserPromptSubmit", prompt="开始"))
            (self.root / "notes.md").write_text("more notes\n", encoding="utf-8")
            with patch.object(quality, "run_checks", side_effect=AssertionError("unexpected check")):
                self.assertEqual(quality.handle_hook(self.event("Stop")), {})

    def test_check_from_base_includes_committed_changes(self):
        removed = self.root / "src" / "removed.py"
        removed.write_text("value = 9\n", encoding="utf-8")
        self.git("add", "src/removed.py")
        self.git("commit", "-qm", "source to remove")
        base = quality.head(self.root)
        self.file.write_text("value = 10\n", encoding="utf-8")
        removed.unlink()
        self.git("add", "-A")
        self.git("commit", "-qm", "committed change")
        result = subprocess.run([sys.executable, "-B", str(SCRIPT), "check", "--root", str(self.root),
                                 "--base", base], capture_output=True, check=True)
        report = json.loads(result.stdout.decode("utf-8"))
        self.assertEqual(report["changed"], ["src/removed.py", "src/sample.py"])
        self.assertEqual(report["errors"], [])

    def test_required_duplicate_scan_reports_unavailable(self):
        self.file.write_text("value = 11\n", encoding="utf-8")
        arguments = [str(SCRIPT), "check", "--root", str(self.root), "--require-duplicate-scan"]
        with patch.object(sys, "argv", arguments), patch.object(quality, "jscpd_path", return_value=None), \
             contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(quality.main(), 1)
        self.assertIn("重复代码检查未运行", output.getvalue())

    def test_scanner_unavailability_is_a_warning_not_a_retry_loop(self):
        with patch.object(quality, "state_path", return_value=self.state), \
             patch.object(quality, "duplicate_warnings", return_value=["重复代码检查未运行：未找到 jscpd。"]):
            quality.handle_hook(self.event("UserPromptSubmit", prompt="开始"))
            self.file.write_text("value = 6\n", encoding="utf-8")
            result = quality.handle_hook(self.event("Stop"))
            self.assertNotIn("decision", result)
            self.assertIn("未运行", result["systemMessage"])

    @unittest.skipUnless(os.environ.get("ENGINEERING_JSCPD"), "real jscpd not configured")
    def test_new_clone_is_reported_against_existing_source(self):
        original = self.root / "src" / "original.py"
        body = "def calculate(value):\n    total = value\n" + "".join(
            f"    total = total * {index + 2} + value\n" for index in range(30)
        ) + "    return total\n"
        original.write_text(body, encoding="utf-8")
        self.git("add", "src/original.py")
        self.git("commit", "-qm", "original")
        (self.root / "src" / "copied.py").write_text(body, encoding="utf-8")
        warnings = quality.duplicate_warnings(self.root, quality.head(self.root), ["src/copied.py"])
        self.assertTrue(any("copied.py" in warning and "original.py" in warning for warning in warnings), warnings)


if __name__ == "__main__":
    unittest.main()
