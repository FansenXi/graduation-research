"""CPU checks for ordered client source-load diagnostics."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest


ROOT = Path(__file__).resolve().parents[3]
BATCH = ROOT / "batches/B098_action_memory_20261110"
MODULE = BATCH / "m05_source_receipts.py"
spec = importlib.util.spec_from_file_location("_m05_source_receipt_test", MODULE)
receipt_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receipt_module)
Ledger = receipt_module.ClientSourceLoadLedger


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def fixture():
    modules = [
        {"module": "m05_client", "relative_path": "batch/client.py", "sha256": "1" * 64, "is_package": False},
        {"module": "trajectory_game", "relative_path": "src/trajectory_game/__init__.py", "sha256": "2" * 64, "is_package": True},
        {"module": "trajectory_game.a", "relative_path": "src/trajectory_game/a.py", "sha256": "3" * 64, "is_package": False},
        {"module": "trajectory_game.b", "relative_path": "src/trajectory_game/b.py", "sha256": "4" * 64, "is_package": False},
    ]
    raw = canonical({"schema_version": "m05.project_source_manifest.v1", "modules": modules})
    scope = {"schema_version": "m05.client_source_scope.v1", "plan_id": "plan", "run_id": "run",
             "episode_id": "episode", "episode_attempt_id": "attempt", "execution_registry_sha256": "5" * 64,
             "manifest_sha256": sha256(raw).hexdigest(), "core_sha256": "6" * 64, "wrapper_sha256": "7" * 64,
             "bootstrap_sha256": "8" * 64, "source_root_id": "project"}
    root = {"kind": "posix_dev_ino", "device": 3, "file": 4}
    events = []
    for index, item in enumerate(modules):
        events.append({"schema_version": "m05.client_source_load.v1", "scope": deepcopy(scope), "sequence": index,
                       **item, "nbytes": 12, "pid": 42,
                       "identity": {"root_id": "project", "relative_path": item["relative_path"],
                                    "file_identity": {"kind": "posix_dev_ino", "device": 3, "file": 10 + index},
                                    "root_identity": dict(root)}})
    return scope, raw, root, events


def make_ledger():
    scope, raw, root, events = fixture()
    return Ledger(scope, raw, 42, root), events


class SourceLoadLedgerTests(unittest.TestCase):
    def test_concurrent_out_of_order_events_are_detached_and_sorted(self):
        ledger, events = make_ledger()
        later = threading.Event()

        def deliver(index):
            if index == 2:
                self.assertTrue(later.wait(5))
            ledger.record(events[index])
            if index == 3:
                later.set()

        ledger.record(events[0])
        ledger.record(events[1])
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(deliver, (2, 3)))
        events[0]["scope"]["run_id"] = "mutated"
        result = ledger.seal(4, ("m05_client", "trajectory_game", "trajectory_game.a"))
        self.assertIs(type(result), bytes)
        report = json.loads(result)
        self.assertEqual([item["sequence"] for item in report["events"]], [0, 1, 2, 3])
        self.assertEqual(report["events"][0]["scope"]["run_id"], "run")
        self.assertEqual(report["status"], "diagnostic")
        self.assertEqual(result, canonical(report))
        with self.assertRaises(RuntimeError):
            ledger.record(events[0])
        with self.assertRaises(RuntimeError):
            ledger.seal(4, ("m05_client", "trajectory_game"))

    def test_missing_events_and_incorrect_sender_count_cannot_be_sealed(self):
        for indexes, expected in (((0, 1, 3), 4), ((0, 1), 3), ((0, 1, 2), 2), ((0, 1), True)):
            with self.subTest(indexes=indexes, expected=expected):
                ledger, events = make_ledger()
                for index in indexes:
                    ledger.record(events[index])
                with self.assertRaises(ValueError):
                    ledger.seal(expected, ("m05_client", "trajectory_game"))
                with self.assertRaises(RuntimeError):
                    ledger.record(events[3])

    def test_mandatory_and_registered_modules_are_required(self):
        for required in (("m05_client",), ("m05_client", "trajectory_game", "trajectory_game.b"),
                         ("m05_client", "trajectory_game", "unknown"),
                         ("m05_client", "trajectory_game", "trajectory_game")):
            with self.subTest(required=required):
                ledger, events = make_ledger()
                ledger.record(events[0])
                ledger.record(events[1])
                with self.assertRaises(ValueError):
                    ledger.seal(2, required)

    def test_each_event_is_bound_to_scope_manifest_process_and_identity(self):
        alterations = (
            lambda event: event["scope"].update(run_id="different"),
            lambda event: event.update(sequence=True),
            lambda event: event.update(sequence=4),
            lambda event: event.update(module="trajectory_game.unknown"),
            lambda event: event.update(relative_path="other.py"),
            lambda event: event.update(sha256="9" * 64),
            lambda event: event.update(is_package=1),
            lambda event: event.update(nbytes=-1),
            lambda event: event.update(nbytes=16 * 1024 * 1024 + 1),
            lambda event: event.update(pid=43),
            lambda event: event["identity"].update(root_id="other"),
            lambda event: event["identity"].update(relative_path="other.py"),
            lambda event: event["identity"]["root_identity"].update(file=100),
            lambda event: event["identity"]["file_identity"].update(file=True),
            lambda event: event["identity"]["file_identity"].update(file=4),
            lambda event: event.update(extra="unexpected"),
        )
        for alter in alterations:
            with self.subTest(alter=alter):
                ledger, events = make_ledger()
                alter(events[0])
                with self.assertRaises(ValueError):
                    ledger.record(events[0])
                with self.assertRaises(RuntimeError):
                    ledger.seal(1, ("m05_client", "trajectory_game"))

    def test_duplicate_sequence_module_and_file_identity_fail_closed(self):
        for field in ("sequence", "module", "file"):
            with self.subTest(field=field):
                ledger, events = make_ledger()
                ledger.record(events[0])
                if field == "sequence":
                    events[1]["sequence"] = 0
                elif field == "module":
                    events[1] = deepcopy(events[0])
                    events[1]["sequence"] = 1
                else:
                    events[1]["identity"]["file_identity"] = deepcopy(events[0]["identity"]["file_identity"])
                with self.assertRaises(ValueError):
                    ledger.record(events[1])
                with self.assertRaises(RuntimeError):
                    ledger.seal(2, ("m05_client", "trajectory_game"))

    def test_manifest_and_external_registration_are_checked(self):
        scope, raw, root, _ = fixture()
        for changed_raw, changed_scope in ((raw + b" ", scope), (raw, dict(scope, manifest_sha256="a" * 64))):
            with self.subTest(raw=changed_raw[-1:]):
                with self.assertRaises(ValueError):
                    Ledger(changed_scope, changed_raw, 42, root)
        value = json.loads(raw)
        value["modules"].reverse()
        changed_raw = canonical(value)
        with self.assertRaises(ValueError):
            Ledger(dict(scope, manifest_sha256=sha256(changed_raw).hexdigest()), changed_raw, 42, root)
        with self.assertRaises(ValueError):
            Ledger(scope, raw, True, root)
        with self.assertRaises(ValueError):
            Ledger(scope, raw, 42, dict(root, file=True))

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux directory-relative access required")
    def test_real_source_port_and_bridge_emit_a_sealable_receipt(self):
        script = r'''
import hashlib,json,os,pathlib,sys,tempfile
port_path,core_path,wrapper_path,receipt_path=map(pathlib.Path,sys.argv[1:])
def loaded(path,name):
    scope={'__name__':name};exec(compile(path.read_bytes(),str(path),'exec'),scope);return scope
port_class=loaded(port_path,'_port_bootstrap')['LinuxSourcePort']
install=loaded(wrapper_path,'_wrapper_bootstrap')['install_client_loader']
ledger_class=loaded(receipt_path,'_receipt_bootstrap')['ClientSourceLoadLedger']
def canon(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()
def identity(path):
    info=path.stat();return {'kind':'posix_dev_ino','device':info.st_dev,'file':info.st_ino}
with tempfile.TemporaryDirectory(prefix='m05-ledger-') as tmp:
    root=pathlib.Path(tmp)/'source';package=root/'src/trajectory_game';package.mkdir(parents=True)
    (package/'__init__.py').write_bytes(b'value = 42\n')
    (root/'m05_client.py').write_bytes(b'import trajectory_game\nvalue = trajectory_game.value\n')
    files=(('m05_client',root/'m05_client.py',False),('trajectory_game',package/'__init__.py',True))
    modules=[{'module':name,'relative_path':path.relative_to(root).as_posix(),'sha256':digest(path.read_bytes()),'is_package':pkg} for name,path,pkg in files]
    manifest=canon({'schema_version':'m05.project_source_manifest.v1','modules':modules})
    core=core_path.read_bytes()
    scope={'schema_version':'m05.client_source_scope.v1','plan_id':'p','run_id':'r','episode_id':'e','episode_attempt_id':'a',
           'execution_registry_sha256':'1'*64,'manifest_sha256':digest(manifest),'core_sha256':digest(core),
           'wrapper_sha256':'2'*64,'bootstrap_sha256':'3'*64,'source_root_id':'project'}
    ledger=ledger_class(scope,manifest,os.getpid(),identity(root));port=port_class(str(root),'project',identity(root))
    session=install(core_bytes=core,manifest_bytes=manifest,scope=scope,source_root=str(root),read_source=port.read_source,on_loaded=ledger.record)
    try:
        assert session.import_client().value==42
        count=session.verified_load_count();port.verify_root()
        result=json.loads(ledger.seal(count,('m05_client','trajectory_game')))
        assert count==2 and result['event_count']==2 and result['pid']==os.getpid()
        assert all(event['identity']['root_identity']==identity(root) for event in result['events'])
    finally:
        session.close();port.close()
print('PASS actual bridge and Linux source port')
'''
        command = [sys.executable, "-I", "-S", "-B", "-c", script,
                   str(BATCH / "m05_source_port.py"), str(ROOT / "src/trajectory_game/verified_source_loader.py"),
                   str(BATCH / "m05_verified_loader.py"), str(MODULE)]
        run = subprocess.run(command, text=True, capture_output=True, timeout=30)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("PASS actual bridge and Linux source port", run.stdout)


if __name__ == "__main__":
    unittest.main()
