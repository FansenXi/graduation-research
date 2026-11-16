"""CPU checks for the source bytes compiled by the shared import core."""

import builtins
import hashlib
import importlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest


ROOT = Path(__file__).resolve().parents[3]
CORE = ROOT / "src/trajectory_game/verified_source_loader.py"
_core_globals = {"__name__": "_verified_core_bootstrap"}
exec(compile(CORE.read_bytes(), str(CORE), "exec"), _core_globals)
VerifiedSourceLoader = _core_globals["VerifiedSourceLoader"]


def entry(name, path, raw, *, package=False):
    return {"module": name, "relative_path": path, "sha256": hashlib.sha256(raw).hexdigest(), "is_package": package}


class VerifiedSourceLoaderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="verified_source_")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.sources = {
            "fixture/__init__.py": b"from . import one\nname = 'package'\n",
            "fixture/one.py": b"from . import two\nvalue = 'one-' + two.value\n",
            "fixture/two.py": b"from . import one\nvalue = 'two'\n",
        }
        self.manifest = [
            entry("vsource_fixture", "fixture/__init__.py", self.sources["fixture/__init__.py"], package=True),
            entry("vsource_fixture.one", "fixture/one.py", self.sources["fixture/one.py"]),
            entry("vsource_fixture.two", "fixture/two.py", self.sources["fixture/two.py"]),
        ]
        self.events = []
        self.loader = None
        self.addCleanup(self.cleanup_namespace)

    def cleanup_namespace(self):
        if self.loader is not None:
            self.loader.close()
        for name in tuple(sys.modules):
            if name == "vsource_fixture" or name.startswith("vsource_fixture.") or name == "vsource_shadow":
                sys.modules.pop(name, None)
        if hasattr(builtins, "_verified_source_marker"):
            del builtins._verified_source_marker

    def read(self, relative_path, expected_sha256):
        return self.sources[relative_path], {
            "root_id": "synthetic", "relative_path": relative_path,
            "file_identity": {"device": 1, "inode": relative_path},
        }

    def new_loader(self, *, manifest=None, reader=None, roots=("vsource_fixture",), callback=None):
        self.loader = VerifiedSourceLoader(
            self.manifest if manifest is None else manifest,
            self.read if reader is None else reader,
            project_roots=roots, source_root=str(self.root),
            on_loaded=self.events.append if callback is None else callback,
        )
        return self.loader

    def test_package_relative_and_circular_imports_use_verified_bytes(self):
        loader = self.new_loader()
        loader.install()
        package = importlib.import_module("vsource_fixture")
        self.assertEqual(package.one.value, "one-two")
        self.assertEqual({event["module"] for event in self.events}, {
            "vsource_fixture", "vsource_fixture.one", "vsource_fixture.two"})
        for event in self.events:
            self.assertEqual(event["pid"], os.getpid())
            self.assertEqual(event["nbytes"], len(self.sources[event["relative_path"]]))
            self.assertEqual(event["sha256"], hashlib.sha256(self.sources[event["relative_path"]]).hexdigest())
            self.assertEqual(event["identity"]["relative_path"], event["relative_path"])
        self.assertEqual(package.__file__, str(self.root / "fixture/__init__.py"))
        loader.verify_bindings()
        self.assertFalse(list(self.root.rglob("*.pyc")))
        loader.close()
        self.assertIs(sys.modules["vsource_fixture"], package)

    def test_rejects_unregistered_source_even_when_it_is_on_sys_path(self):
        shadow = self.root / "vsource_shadow.py"
        shadow.write_text("raise AssertionError('fallback executed')", encoding="utf-8")
        sys.path.insert(0, str(self.root))
        self.addCleanup(sys.path.remove, str(self.root))
        loader = self.new_loader(roots=("vsource_fixture", "vsource_shadow"))
        loader.install()
        with self.assertRaisesRegex(ModuleNotFoundError, "not registered"):
            importlib.import_module("vsource_shadow")
        importlib.import_module("vsource_fixture")
        loader.verify_bindings()
        self.assertFalse(list(self.root.rglob("*.pyc")))

    def test_mismatch_is_rejected_before_code_executes(self):
        def wrong_bytes(path, digest):
            return b"import builtins\nbuiltins._verified_source_marker = True\n", {
                "root_id": "synthetic", "relative_path": path, "file_identity": {"inode": 1}}
        loader = self.new_loader(reader=wrong_bytes)
        loader.install()
        with self.assertRaisesRegex(ValueError, "do not match"):
            importlib.import_module("vsource_fixture")
        self.assertFalse(hasattr(builtins, "_verified_source_marker"))
        with self.assertRaisesRegex(RuntimeError, "failed"):
            loader.verify_bindings()

    def test_manifest_rejects_duplicates_missing_parents_and_invalid_paths(self):
        for bad_path in ("/absolute.py", "a//b.py", "a/./b.py", "a/../b.py", "a\\b.py", "C:foo.py", "a/\x00b.py"):
            with self.subTest(path=bad_path):
                item = dict(self.manifest[0], relative_path=bad_path)
                with self.assertRaises(ValueError):
                    self.new_loader(manifest=[item])
        for bad_manifest in (
            [self.manifest[0], self.manifest[0]],
            [self.manifest[0], dict(self.manifest[1], relative_path=self.manifest[0]["relative_path"])],
            [self.manifest[1]],
            [dict(self.manifest[0], is_package=False), self.manifest[1]],
            [dict(self.manifest[0], sha256="A" * 64)],
            [dict(self.manifest[0], module="other.project")],
            [dict(self.manifest[0], module="vsource_fixture.__init__")],
        ):
            with self.subTest(manifest=bad_manifest):
                with self.assertRaises(ValueError):
                    self.new_loader(manifest=bad_manifest)

    def test_preloaded_or_overlapping_namespace_is_rejected(self):
        sys.modules["vsource_fixture"] = types.ModuleType("vsource_fixture")
        with self.assertRaisesRegex(RuntimeError, "before verification"):
            self.new_loader().install()
        del sys.modules["vsource_fixture"]
        first = self.new_loader()
        first.install()
        other = VerifiedSourceLoader(self.manifest, self.read, project_roots=("vsource_fixture",), source_root=str(self.root))
        with self.assertRaisesRegex(RuntimeError, "already has"):
            other.install()

    def test_source_identity_is_checked_before_execution(self):
        for invalid in (
            {},
            {"root_id": "", "relative_path": "fixture/__init__.py", "file_identity": 1},
            {"root_id": "root", "relative_path": "different", "file_identity": 1},
            {"root_id": "root", "relative_path": "fixture/__init__.py", "file_identity": {}},
            {"root_id": "root", "relative_path": "fixture/__init__.py", "file_identity": {1: "bad"}},
            {"root_id": "root", "relative_path": "fixture/__init__.py", "file_identity": {"value": float("nan")}},
        ):
            with self.subTest(identity=invalid):
                loader = self.new_loader(reader=lambda path, sha: (self.sources[path], invalid))
                loader.install()
                with self.assertRaises(ValueError):
                    importlib.import_module("vsource_fixture")
                loader.close()

    def test_reader_and_callback_errors_propagate_and_invalidate_loader(self):
        class PortError(Exception):
            pass

        def fail(*args):
            raise PortError("port failed")

        for reader, callback in ((fail, self.events.append), (self.read, fail)):
            with self.subTest(reader=reader):
                loader = self.new_loader(reader=reader, callback=callback)
                loader.install()
                with self.assertRaisesRegex(PortError, "port failed"):
                    importlib.import_module("vsource_fixture")
                with self.assertRaisesRegex(RuntimeError, "failed"):
                    loader.verify_bindings()
                loader.close()
                for name in tuple(sys.modules):
                    if name == "vsource_fixture" or name.startswith("vsource_fixture."):
                        sys.modules.pop(name, None)

    def test_detects_module_file_spec_loader_and_namespace_changes(self):
        loader = self.new_loader()
        loader.install()
        package = importlib.import_module("vsource_fixture")
        for attribute, replacement in (("__file__", "other"), ("__loader__", object()), ("__spec__", object()),
                                       ("__name__", "other"), ("__package__", "other")):
            with self.subTest(attribute=attribute):
                original = getattr(package, attribute)
                setattr(package, attribute, replacement)
                with self.assertRaises(RuntimeError):
                    loader.verify_bindings()
                setattr(package, attribute, original)
        original_origin = package.__spec__.origin
        package.__spec__.origin = "other"
        with self.assertRaises(RuntimeError):
            loader.verify_bindings()
        package.__spec__.origin = original_origin
        original_child = package.one
        package.one = object()
        from vsource_fixture import one as imported_child
        self.assertIs(imported_child, package.one)
        with self.assertRaisesRegex(RuntimeError, "parent package binding changed"):
            loader.verify_bindings()
        package.one = original_child
        sys.modules["vsource_fixture.extra"] = types.ModuleType("vsource_fixture.extra")
        with self.assertRaisesRegex(RuntimeError, "unverified"):
            loader.verify_bindings()
        del sys.modules["vsource_fixture.extra"]
        sys.modules["vsource_fixture"] = types.ModuleType("vsource_fixture")
        with self.assertRaisesRegex(RuntimeError, "binding changed"):
            loader.verify_bindings()
        sys.modules["vsource_fixture"] = package
        loader.verify_bindings()

    def test_finder_order_reload_and_close(self):
        loader = self.new_loader()
        loader.install()
        package = importlib.import_module("vsource_fixture")
        with self.assertRaisesRegex(ImportError, "reloading"):
            importlib.reload(package)
        # reload asks the finder for a new spec, so restore the original one.
        package.__spec__ = loader._loaded["vsource_fixture"]["spec"]
        marker = object()
        sys.meta_path.insert(0, marker)
        try:
            with self.assertRaisesRegex(RuntimeError, "no longer first"):
                loader.verify_bindings()
        finally:
            sys.meta_path.remove(marker)
        loader.verify_bindings()
        loader.close()
        with self.assertRaisesRegex(RuntimeError, "closed"):
            loader.verify_bindings()


class RealProjectImportTests(unittest.TestCase):
    def test_project_configuration_loaded_in_fresh_interpreter(self):
        script = r'''
import hashlib, importlib, json, os, pathlib, sys
root = pathlib.Path(sys.argv[1])
core = root / "trajectory_game" / "verified_source_loader.py"
scope = {"__name__": "_bootstrap_core"}
exec(compile(core.read_bytes(), str(core), "exec"), scope)
manifest = []
for file in sorted((root / "trajectory_game").rglob("*.py")):
    rel = file.relative_to(root).as_posix()
    parts = list(file.relative_to(root).with_suffix("").parts)
    package = parts[-1] == "__init__"
    if package: parts.pop()
    manifest.append({"module": ".".join(parts), "relative_path": rel,
                     "sha256": hashlib.sha256(file.read_bytes()).hexdigest(), "is_package": package})
def read(path, expected):
    with (root / path).open("rb") as stream:
        raw = stream.read()
        st = os.fstat(stream.fileno())
    return raw, {"root_id": "project", "relative_path": path,
                 "file_identity": {"device": st.st_dev, "inode": st.st_ino}}
events = []
loader = scope["VerifiedSourceLoader"](manifest, read, project_roots=("trajectory_game",),
                                        source_root=str(root), on_loaded=events.append)
loader.install()
configuration = importlib.import_module("trajectory_game.configuration")
assert callable(configuration.load_run_spec_bytes)
loader.verify_bindings()
assert all(event["pid"] == os.getpid() for event in events)
print(json.dumps({"modules_loaded": len(events), "pid": os.getpid()}))
loader.close()
'''
        result = subprocess.run(
            [sys.executable, "-I", "-S", "-B", "-c", script, str((ROOT / "src").resolve())],
            capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('"modules_loaded":', result.stdout)


if __name__ == "__main__":
    unittest.main()
