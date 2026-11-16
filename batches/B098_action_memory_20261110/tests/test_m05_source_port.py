"""Linux CPU checks for the M05 source port and its loader integration."""

import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


if os.environ.get("M05_TEST_PORT_PATH"):
    PORT = Path(os.environ["M05_TEST_PORT_PATH"])
    CORE = Path(os.environ["M05_TEST_CORE_PATH"])
    WRAPPER = Path(os.environ["M05_TEST_WRAPPER_PATH"])
else:
    ROOT = Path(__file__).resolve().parents[3]
    PORT = ROOT / "batches/B098_action_memory_20261110/m05_source_port.py"
    CORE = ROOT / "src/trajectory_game/verified_source_loader.py"
    WRAPPER = ROOT / "batches/B098_action_memory_20261110/m05_verified_loader.py"

port_globals = {"__name__": "_m05_source_port_bootstrap"}
exec(compile(PORT.read_bytes(), str(PORT), "exec"), port_globals)
LinuxSourcePort = port_globals["LinuxSourcePort"]


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(path):
    info = path.stat()
    return {"kind": "posix_dev_ino", "device": info.st_dev, "file": info.st_ino}


@unittest.skipUnless(sys.platform.startswith("linux"), "Linux directory-relative access required")
class LinuxSourcePortTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="m05_source_port_")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "source"
        self.root.mkdir()
        (self.root / "nested").mkdir()
        self.raw = b"value = 23\n"
        (self.root / "nested/module.py").write_bytes(self.raw)
        self.ports = []
        self.addCleanup(self.close_ports)

    def close_ports(self):
        for port in self.ports:
            port.close()

    def port(self):
        result = LinuxSourcePort(str(self.root), "project", identity(self.root))
        self.ports.append(result)
        return result

    def test_reads_same_file_and_reports_registered_identity(self):
        port = self.port()
        raw, evidence = port.read_source("nested/module.py", sha(self.raw))
        self.assertEqual(raw, self.raw)
        self.assertEqual(evidence["root_id"], "project")
        self.assertEqual(evidence["relative_path"], "nested/module.py")
        self.assertEqual(evidence["root_identity"], identity(self.root))
        self.assertEqual(evidence["file_identity"], identity(self.root / "nested/module.py"))
        port.verify_root()
        port.close()
        with self.assertRaisesRegex(RuntimeError, "closed"):
            port.read_source("nested/module.py", sha(self.raw))

    def test_root_identity_and_canonical_path_are_required(self):
        expected = identity(self.root)
        with self.assertRaisesRegex(ValueError, "identity differs"):
            LinuxSourcePort(str(self.root), "project", dict(expected, file=expected["file"] + 1))
        with self.assertRaises(ValueError):
            LinuxSourcePort(str(self.root / ".." / "source"), "project", expected)
        with self.assertRaises(ValueError):
            LinuxSourcePort(str(self.root), "project", dict(expected, device=True))

    def test_rejects_path_escape_and_invalid_hash(self):
        for relative, digest in (("/nested/module.py", sha(self.raw)), ("../source/nested/module.py", sha(self.raw)),
                                 ("nested//module.py", sha(self.raw)), ("nested\\module.py", sha(self.raw)),
                                 ("nested/./module.py", sha(self.raw)), ("nested/module.py", "A" * 64)):
            with self.subTest(path=relative):
                port = self.port()
                with self.assertRaises(ValueError):
                    port.read_source(relative, digest)
                with self.assertRaisesRegex(RuntimeError, "failed"):
                    port.verify_root()

    def test_rejects_symlinks_at_root_directory_and_file(self):
        os.symlink("nested/module.py", self.root / "link.py")
        os.symlink("nested", self.root / "linkdir")
        os.symlink(self.root, Path(self.temp.name) / "linked_root")
        for relative in ("link.py", "linkdir/module.py"):
            with self.subTest(path=relative):
                with self.assertRaises(OSError):
                    self.port().read_source(relative, sha(self.raw))
        with self.assertRaises(OSError):
            LinuxSourcePort(str(Path(self.temp.name) / "linked_root"), "project", identity(self.root))

    def test_rejects_hard_link_alias_and_digest_mismatch(self):
        os.link(self.root / "nested/module.py", self.root / "alias.py")
        port = self.port()
        port.read_source("nested/module.py", sha(self.raw))
        with patch.object(os, "read", side_effect=AssertionError("alias bytes were read")):
            with self.assertRaisesRegex(ValueError, "same source file"):
                port.read_source("alias.py", sha(self.raw))
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.port().read_source("nested/module.py", "0" * 64)

    def test_detects_file_change_during_read(self):
        path = self.root / "nested/module.py"
        raw = b"a" * (2 * 1024 * 1024)
        path.write_bytes(raw)
        original_read = os.read
        changed = False

        def read_then_change(fd, count):
            nonlocal changed
            chunk = original_read(fd, count)
            if chunk and not changed:
                changed = True
                path.write_bytes(b"b" * len(raw))
            return chunk

        with patch.object(os, "read", side_effect=read_then_change):
            with self.assertRaisesRegex(ValueError, "changed during reading|SHA-256"):
                self.port().read_source("nested/module.py", sha(raw))
        self.assertTrue(changed)

    def test_detects_root_path_replacement(self):
        port = self.port()
        self.root.rename(Path(self.temp.name) / "original_source")
        self.root.mkdir()
        with self.assertRaisesRegex(ValueError, "root path changed"):
            port.verify_root()
        with self.assertRaisesRegex(RuntimeError, "failed"):
            port.read_source("nested/module.py", sha(self.raw))

    def test_client_bridge_uses_real_directory_handles(self):
        package = self.root / "src/trajectory_game"
        package.mkdir(parents=True)
        (package / "__init__.py").write_bytes(b"value = 42\n")
        client = self.root / "m05_client.py"
        client.write_bytes(b"import trajectory_game\nvalue = trajectory_game.value\n")
        files = (("m05_client", client, False), ("trajectory_game", package / "__init__.py", True))
        modules = [{"module": name, "relative_path": path.relative_to(self.root).as_posix(),
                    "sha256": sha(path.read_bytes()), "is_package": is_package}
                   for name, path, is_package in files]
        manifest = json.dumps({"schema_version": "m05.project_source_manifest.v1", "modules": modules},
                              ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
        core = CORE.read_bytes()
        scope = {"schema_version": "m05.client_source_scope.v1", "plan_id": "p1", "run_id": "r1",
                 "episode_id": "e1", "episode_attempt_id": "a1", "execution_registry_sha256": "1" * 64,
                 "manifest_sha256": sha(manifest), "core_sha256": sha(core), "wrapper_sha256": "2" * 64,
                 "bootstrap_sha256": "3" * 64, "source_root_id": "project"}
        namespace = {"__name__": "_m05_verified_loader_bootstrap"}
        exec(compile(WRAPPER.read_bytes(), str(WRAPPER), "exec"), namespace)
        events = []
        port = self.port()
        session = namespace["install_client_loader"](core_bytes=core, manifest_bytes=manifest, scope=scope,
                     source_root=str(self.root), read_source=port.read_source, on_loaded=events.append)
        try:
            self.assertEqual(session.import_client().value, 42)
            session.verify_bindings()
            port.verify_root()
            self.assertEqual({event["module"] for event in events}, {"m05_client", "trajectory_game"})
            self.assertTrue(all(event["identity"]["root_identity"] == identity(self.root) for event in events))
        finally:
            session.close()
            for name in tuple(sys.modules):
                if name == "trajectory_game" or name.startswith("trajectory_game.") or name == "m05_client":
                    sys.modules.pop(name, None)


if __name__ == "__main__":
    unittest.main()
