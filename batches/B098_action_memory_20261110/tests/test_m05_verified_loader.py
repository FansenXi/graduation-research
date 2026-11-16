"""Exercise the client bridge in a fresh CPU interpreter."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[3]
WRAPPER = ROOT / "batches/B098_action_memory_20261110/m05_verified_loader.py"
CORE = ROOT / "src/trajectory_game/verified_source_loader.py"

PRELUDE = r'''
import hashlib, importlib, json, os, pathlib, sys, types
root = pathlib.Path(sys.argv[1])
wrapper_path = pathlib.Path(sys.argv[2])
core_path = pathlib.Path(sys.argv[3])
namespace = {"__name__": "_verified_client_bootstrap"}
exec(compile(wrapper_path.read_bytes(), str(wrapper_path), "exec"), namespace)
install = namespace["install_client_loader"]
core = core_path.read_bytes()
def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
def sha(value): return hashlib.sha256(value).hexdigest()
sources = {"src/trajectory_game/__init__.py": b"value = 17\n",
           "batches/m05_client.py": b"import trajectory_game\nanswer = trajectory_game.value\n"}
modules = []
for module, path, package in (("m05_client", "batches/m05_client.py", False),
                              ("trajectory_game", "src/trajectory_game/__init__.py", True)):
    modules.append({"module": module, "relative_path": path, "sha256": sha(sources[path]), "is_package": package})
manifest = canonical({"schema_version": "m05.project_source_manifest.v1", "modules": modules})
scope = {"schema_version": "m05.client_source_scope.v1", "plan_id": "plan_1", "run_id": "run_1",
         "episode_id": "episode_1", "episode_attempt_id": "attempt_1", "execution_registry_sha256": "1"*64,
         "manifest_sha256": sha(manifest), "core_sha256": sha(core), "wrapper_sha256": "2"*64,
         "bootstrap_sha256": "3"*64, "source_root_id": "project"}
def read(path, expected):
    return sources[path], {"root_id": "project", "relative_path": path, "file_identity": {"inode": path}}
events = []
def make(**overrides):
    args = dict(core_bytes=core, manifest_bytes=manifest, scope=scope, source_root=str(root),
                read_source=read, on_loaded=events.append)
    args.update(overrides)
    return install(**args)
'''


class ClientLoaderTests(unittest.TestCase):
    def run_case(self, script, *args):
        with tempfile.TemporaryDirectory(prefix="m05_source_bridge_") as temp:
            result = subprocess.run(
                [sys.executable, "-I", "-S", "-B", "-c", PRELUDE + "\n" + script,
                 str(Path(temp).resolve()), str(WRAPPER), str(CORE), *map(str, args)],
                capture_output=True, text=True, timeout=60,
            )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def test_imports_client_with_per_process_scoped_events(self):
        self.run_case(r'''
session = make()
client = session.import_client()
assert client.answer == 17
assert [e["sequence"] for e in events] == [0, 1]
assert {e["module"] for e in events} == {"m05_client", "trajectory_game"}
assert all(e["pid"] == os.getpid() and e["scope"] == scope for e in events)
assert all(e["schema_version"] == "m05.client_source_load.v1" for e in events)
assert all(e["identity"]["root_id"] == "project" for e in events)
assert session.verified_load_count() == 2
events[0]["scope"]["run_id"] = "changed"
session.verify_bindings()
session.close()
''')

    def test_rejects_core_manifest_and_scope_mismatches(self):
        self.run_case(r'''
def rejected(**kwargs):
    try: make(**kwargs)
    except (ValueError, TypeError): return
    raise AssertionError("invalid plan accepted")
rejected(core_bytes=core + b" ")
rejected(core_bytes=bytearray(core))
rejected(manifest_bytes=manifest + b" ")
bad = dict(scope, core_sha256="4"*64)
rejected(scope=bad)
bad = dict(scope, run_id="invalid/run")
rejected(scope=bad)
bad = dict(scope, extra=True)
rejected(scope=bad)
for raw in (b'{"schema_version":"m05.project_source_manifest.v1","modules":[],"modules":[]}',
            canonical({"schema_version":"m05.project_source_manifest.v1","modules":list(reversed(modules))}),
            canonical({"schema_version":"m05.project_source_manifest.v1","modules":modules[:1]})):
    rejected(manifest_bytes=raw, scope=dict(scope, manifest_sha256=sha(raw)))
assert "trajectory_game" not in sys.modules and "m05_client" not in sys.modules
''')

    def test_rejects_preloaded_project_or_client(self):
        self.run_case(r'''
for name in ("trajectory_game", "trajectory_game.extra", "m05_client", "m05_verified_loader", "m05_source_port", "m05_source_receipts"):
    sys.modules[name] = types.ModuleType(name)
    try:
        try: make()
        except RuntimeError: pass
        else: raise AssertionError("preloaded namespace accepted: " + name)
    finally: del sys.modules[name]
''')

    def test_wrong_root_and_sink_failure_invalidate_session(self):
        self.run_case(r'''
def bad_root(path, expected):
    raw, identity = read(path, expected)
    identity["root_id"] = "wrong"
    return raw, identity
def fail(event): raise LookupError("sink failure")
for reader, sink, error in ((bad_root, events.append, ValueError), (read, fail, LookupError)):
    session = make(read_source=reader, on_loaded=sink)
    try:
        try: session.import_client()
        except error: pass
        else: raise AssertionError("bad source or sink accepted")
        try: session.verify_bindings()
        except RuntimeError: pass
        else: raise AssertionError("failed session accepted")
    finally:
        session.close()
        for name in tuple(sys.modules):
            if name == "trajectory_game" or name.startswith("trajectory_game.") or name == "m05_client":
                sys.modules.pop(name, None)
''')

    def test_concurrent_callback_delivery_can_be_sorted_by_sequence(self):
        self.run_case(r'''
import threading
for suffix in ("a", "b"):
    path = "src/trajectory_game/" + suffix + ".py"
    sources[path] = ("value = '" + suffix + "'\n").encode()
    modules.append({"module":"trajectory_game." + suffix, "relative_path":path,
                    "sha256":sha(sources[path]), "is_package":False})
modules.sort(key=lambda item: item["module"])
manifest = canonical({"schema_version":"m05.project_source_manifest.v1", "modules":modules})
scope["manifest_sha256"] = sha(manifest)
later_delivered = threading.Event()
event_lock = threading.Lock()
ordered = []
def sink(event):
    if event["sequence"] == 2:
        assert later_delivered.wait(5)
    with event_lock:
        ordered.append(event)
    if event["sequence"] == 3:
        later_delivered.set()
session = make(on_loaded=sink)
session.import_client()
errors = []
def load(name):
    try: importlib.import_module(name)
    except BaseException as exc: errors.append(exc)
threads = [threading.Thread(target=load, args=("trajectory_game." + name,)) for name in ("a", "b")]
for thread in threads: thread.start()
for thread in threads: thread.join(10)
assert not errors and not any(thread.is_alive() for thread in threads)
assert [event["sequence"] for event in ordered] == [0, 1, 3, 2]
assert sorted(event["sequence"] for event in ordered) == list(range(4))
session.verify_bindings()
assert session.verified_load_count() == 4
session.close()
''')

    def test_real_client_preflight_suite_with_controlled_imports(self):
        output = self.run_case(r'''
import unittest
project = pathlib.Path(sys.argv[4])
files = sorted((project / "src/trajectory_game").rglob("*.py"))
real_modules = []
for file in files:
    relative = file.relative_to(project).as_posix()
    parts = list(file.relative_to(project / "src").with_suffix("").parts)
    package = parts[-1] == "__init__"
    if package: parts.pop()
    real_modules.append({"module": ".".join(parts), "relative_path": relative,
                         "sha256": sha(file.read_bytes()), "is_package": package})
client_file = project / "batches/B098_action_memory_20261110/m05_client.py"
real_modules.append({"module": "m05_client", "relative_path": client_file.relative_to(project).as_posix(),
                     "sha256": sha(client_file.read_bytes()), "is_package": False})
real_modules.sort(key=lambda item: item["module"])
real_manifest = canonical({"schema_version": "m05.project_source_manifest.v1", "modules": real_modules})
def real_read(path, expected):
    with (project / path).open("rb") as f:
        raw = f.read()
        st = os.fstat(f.fileno())
    return raw, {"root_id": "project", "relative_path": path,
                 "file_identity": {"device": st.st_dev, "inode": st.st_ino}}
session = make(source_root=str(project), manifest_bytes=real_manifest,
               scope=dict(scope, manifest_sha256=sha(real_manifest)), read_source=real_read)
client = session.import_client()
assert callable(client.preflight)
suite = unittest.defaultTestLoader.discover(str(project / "batches/B098_action_memory_20261110/tests"),
                                           pattern="test_m05_client.py")
result = unittest.TextTestRunner(verbosity=0).run(suite)
assert result.wasSuccessful() and result.testsRun > 0
session.verify_bindings()
assert len(events) > 10
print("client preflight tests", result.testsRun, "verified modules", len(events))
session.close()
''', ROOT)
        self.assertIn("client preflight tests", output)


if __name__ == "__main__":
    unittest.main()
