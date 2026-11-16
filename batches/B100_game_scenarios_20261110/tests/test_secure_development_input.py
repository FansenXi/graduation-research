"""Windows guard checks using only new files in the B100 synthetic workspace."""
import os
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import sys
import subprocess
from uuid import uuid4

import secure_development_input as secure


BASE = Path(__file__).resolve().parents[1]
RUNS = BASE / "runs"
IDS = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"]
HELD = "20000000-0000-4000-8000-000000000001"


@contextmanager
def synthetic_dir():
    RUNS.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="guard_unit_", dir=RUNS) as temp:
        root = Path(temp).resolve(strict=True)
        if root.parent != RUNS.resolve(strict=True) or not root.name.startswith("guard_unit_"):
            raise ValueError("synthetic cleanup root outside B100")
        yield root


@contextmanager
def registration_dir():
    parent = RUNS / "development_access"
    parent.mkdir(parents=True, exist_ok=True)
    root = parent / str(uuid4())
    root.mkdir()
    if root.resolve(strict=True).parent != parent.resolve(strict=True):
        raise ValueError("synthetic registration root outside B100")
    try:
        yield root
    finally:
        for name in ("provenance.json", "anchor.json", "ledger.json", "source_receipts.json"):
            (root / name).unlink(missing_ok=True)
        root.rmdir()


def synthetic_inputs(root):
    entries = []
    for index, sid in enumerate(IDS):
        relative = f"val/{sid}/scenario_{sid}.parquet"
        path = root / relative
        path.parent.mkdir(parents=True)
        content = f"synthetic-only-{index}".encode("ascii")
        path.write_bytes(content)
        entries.append({"scenario_id": sid, "files": {"tracks": {"relative_path": relative,
                         "bytes": len(content), "sha256": secure._sha(content)}}})
    manifest = secure._canonical_json({"sample_count": len(entries), "scenarios": entries})
    catalog = secure._canonical_json({"candidate_sources": [{"source_id": HELD}], "behavior_inspected": False})
    config = secure._json_object((BASE / "configs/development_behavior_protocol_v2.json").read_bytes())
    config.update({"expected_source_count": len(entries), "expected_heldout_count": 1,
                   "manifest_sha256": secure._sha(manifest), "heldout_catalog_sha256": secure._sha(catalog)})
    protocol = secure._canonical_json(config)
    provenance = secure._canonical_json({"schema_version": "b100.development_cache_provenance.v2",
        "manifest_sha256": secure._sha(manifest), "trusted_cache_host_assumption_accepted": True,
        "intervening_write_monitoring": "unknown", "verified_by": "center", "historical_evidence": ["synthetic-test-only"]})
    return manifest, catalog, protocol, provenance, entries


def bind_synthetic_controller(controller, temp, run_dir):
    """Test-only injection confined to synthetic run files."""
    def read_ledger(path, event):
        if Path(path) != run_dir / "ledger.json":
            raise ValueError("synthetic ledger outside fixture")
        data = (temp / "ledger.json").read_bytes()
        if secure._sha(data) != event.get("ledger_sha256"):
            raise ValueError("synthetic ledger hash mismatch")
        return data
    def read_output(path, role, event):
        path = Path(path)
        parent = path.parent.resolve(strict=True)
        if parent != temp and not (parent.parent == RUNS.resolve(strict=True) and parent.name.startswith("v2_guard_")):
            raise ValueError("synthetic output outside fixture")
        data = path.read_bytes()
        if secure._sha(data) != event["output_sha256"][role]:
            raise ValueError("synthetic output hash mismatch")
        return data
    controller._read_live_ledger = read_ledger
    controller._read_worker_output = read_output


@unittest.skipUnless(os.name == "nt", "Windows NTFS implementation")
class WindowsMetadataTests(unittest.TestCase):
    def test_synthetic_directory_and_file_metadata(self):
        with synthetic_dir() as root:
            file = root / "synthetic.bin"
            file.write_bytes(b"synthetic guard only")
            win = secure._Windows()
            directory = win.open_directory(str(root))
            source = None
            try:
                win.ntfs(directory)
                directory_meta = win.metadata(directory, True)
                source = win.open_file(str(file))
                file_meta = win.metadata(source, False)
                self.assertEqual(file_meta["size"], 20)
                self.assertEqual(file_meta["links"], 1)
                self.assertEqual(len(file_meta["file_id_128"]), 32)
                self.assertEqual(directory_meta["volume"], file_meta["volume"])
                self.assertEqual(win.read(source, file_meta["size"], lambda: None), b"synthetic guard only")
            finally:
                if source is not None:
                    win.close(source)
                win.close(directory)

    def test_lexical_path_normalization_never_resolves_target(self):
        self.assertEqual(secure._path_parts(r"\\?\C:\cache\val\dev"), ("C:", ["cache", "val", "dev"]))
        self.assertEqual(secure._path_parts(r"\\?\UNC\server\share\cache"), (r"\\server\share", ["cache"]))
        with self.assertRaises(ValueError):
            secure._path_parts(r"C:\cache\..\secret")

    def test_registered_metadata_identity_checked_before_content(self):
        with registration_dir() as run_dir:
            provenance = run_dir / "provenance.json"
            payload = b'{"synthetic":true}\n'
            provenance.write_bytes(payload)
            identity = secure.inspect_registration_metadata(run_dir, "provenance")
            self.assertEqual(secure._read_registered_metadata(run_dir, "provenance", identity["volume"],
                             identity["file_id_128"], secure._sha(payload)), payload)
            with mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                with self.assertRaisesRegex(ValueError, "identity"):
                    secure._read_registered_metadata(run_dir, "provenance", identity["volume"], "0" * 32, secure._sha(payload))
            ledger = b'{"metadata_only":true}\n'
            ledger_id = secure._write_registration_ledger(run_dir, ledger)
            self.assertEqual(secure._read_registered_metadata(run_dir, "ledger", ledger_id["volume"],
                             ledger_id["file_id_128"], secure._sha(ledger)), ledger)

    def test_registration_directory_must_be_new(self):
        with registration_dir() as run_dir:
            (run_dir / "provenance.json").write_bytes(b"synthetic")
            secure._validate_new_registration(run_dir)
            (run_dir / "ledger.json").write_bytes(b"stale")
            with self.assertRaisesRegex(ValueError, "only provenance"):
                secure._validate_new_registration(run_dir)

    def test_unregistered_metadata_paths_rejected_before_open(self):
        with synthetic_dir() as temp:
            sentinel = temp / "not-authorized.parquet"
            sentinel.write_bytes(b"synthetic sentinel")
            with mock.patch.object(secure._Windows, "open_file", side_effect=AssertionError("file opened")):
                for role in secure.FIXED_METADATA:
                    with self.subTest(role=role), self.assertRaisesRegex(ValueError, "registered"):
                        secure._read_fixed_metadata(role, sentinel)
                with self.assertRaisesRegex(ValueError, "outside B100"):
                    secure.inspect_registration_metadata(temp, "anchor")

    def test_metadata_hardlink_rejected_before_content(self):
        with synthetic_dir() as temp, registration_dir() as run_dir:
            sentinel = temp / "sentinel.parquet"
            sentinel.write_bytes(b"synthetic sentinel")
            os.link(sentinel, run_dir / "provenance.json")
            with mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                with self.assertRaisesRegex(ValueError, "one link"):
                    secure.inspect_registration_metadata(run_dir, "provenance")

    def test_generated_output_identity_checked_before_content(self):
        RUNS.mkdir(exist_ok=True)
        path = Path(tempfile.mkdtemp(prefix="v2_guard_", dir=RUNS)).resolve(strict=True)
        if path.parent != RUNS.resolve(strict=True):
            raise ValueError("synthetic output outside B100 runs")
        target = path / "report.json"
        try:
            payload = b'{"complete":true}\n'
            identity = secure._write_guard_output(target, "report", payload)
            self.assertEqual(secure._read_guard_output(target, "report", identity, secure._sha(payload)), payload)
            target.unlink()
            target.write_bytes(b"synthetic other object")
            with mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                with self.assertRaisesRegex(ValueError, "identity"):
                    secure._read_guard_output(target, "report", identity, secure._sha(payload))
        finally:
            target.unlink(missing_ok=True)
            path.rmdir()

    def test_two_sources_anchor_and_same_handle_reads(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                guard, ledger = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
                try:
                    self.assertEqual(guard.state, "ready")
                    self.assertIs(secure._json_object(ledger)["metadata_only"], True)
                    guard._bind_control(lambda: True)
                    anchor = secure._canonical_json(guard._expected_anchor())
                    guard.accept_frozen_anchor(anchor, secure._sha(anchor))
                    first, first_receipt = guard.read_checked(entries[0], secure._sha(anchor))
                    second, _ = guard.read_checked(entries[1], secure._sha(anchor))
                    self.assertEqual((first, second), (b"synthetic-only-0", b"synthetic-only-1"))
                    self.assertEqual(first_receipt["ledger_sha256"], secure._sha(ledger))
                    guard.finish()
                    self.assertEqual(guard.state, "complete")
                finally:
                    guard.close()

    def test_read_before_anchor_aborts_without_content_read(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                guard, _ = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
                guard._bind_control(lambda: True)
                with mock.patch.object(guard._win, "read", side_effect=AssertionError("content read was attempted")):
                    with self.assertRaisesRegex(ValueError, "not authorized"):
                        guard.read_checked(entries[0], "a" * 64)
                self.assertEqual(guard.state, "aborted")

    def test_wrong_anchor_and_missing_control_abort(self):
        for invalid in ("wrong_digest", "no_control"):
            with self.subTest(invalid=invalid), synthetic_dir() as temp:
                root = temp / "cache"
                manifest, catalog, protocol, provenance, _ = synthetic_inputs(root)
                with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                    guard, _ = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
                    if invalid == "wrong_digest":
                        guard._bind_control(lambda: True)
                    anchor = secure._canonical_json(guard._expected_anchor())
                    supplied = "0" * 64 if invalid == "wrong_digest" else secure._sha(anchor)
                    with self.assertRaises((RuntimeError, ValueError)):
                        guard.accept_frozen_anchor(anchor, supplied)
                    self.assertEqual(guard.state, "aborted")

    def test_duplicate_source_and_early_finish_abort(self):
        for invalid in ("duplicate", "early_finish"):
            with self.subTest(invalid=invalid), synthetic_dir() as temp:
                root = temp / "cache"
                manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
                with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                    guard, _ = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
                    guard._bind_control(lambda: True)
                    anchor = secure._canonical_json(guard._expected_anchor())
                    guard.accept_frozen_anchor(anchor, secure._sha(anchor))
                    guard.read_checked(entries[0], secure._sha(anchor))
                    with self.assertRaises(ValueError):
                        if invalid == "duplicate":
                            guard.read_checked(entries[0], secure._sha(anchor))
                        else:
                            guard.finish()
                    self.assertEqual(guard.state, "aborted")

    def test_untrusted_provenance_rejected_before_opening(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, _ = synthetic_inputs(root)
            source = secure._json_object(provenance)
            source["trusted_cache_host_assumption_accepted"] = None
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)), \
                 mock.patch.object(secure._Windows, "open_file", side_effect=AssertionError("opened source")):
                with self.assertRaisesRegex(ValueError, "trust assumption"):
                    secure.GuardSession.acquire_all(manifest, catalog, protocol, root, secure._canonical_json(source))

    def test_hardlink_source_rejected_before_content_read(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            original = root / entries[0]["files"]["tracks"]["relative_path"]
            os.link(original, temp / "hardlink-alias")
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)), \
                 mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                with self.assertRaisesRegex(ValueError, "one link"):
                    secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)

    def test_file_symlink_rejected_before_content_read(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            first = root / entries[0]["files"]["tracks"]["relative_path"]
            second = root / entries[1]["files"]["tracks"]["relative_path"]
            first.unlink()
            try:
                os.symlink(second, first)
            except OSError as exc:
                self.skipTest(f"creating a synthetic symlink is unavailable: {exc}")
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)), \
                 mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                with self.assertRaisesRegex(ValueError, "reparse"):
                    secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)

    def test_directory_junction_rejected_before_content_read(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            first = root / entries[0]["files"]["tracks"]["relative_path"]
            first_directory = first.parent
            target_directory = (root / entries[1]["files"]["tracks"]["relative_path"]).parent
            first.unlink()
            first_directory.rmdir()
            env = dict(os.environ)
            env["B100_TEST_JUNCTION_PATH"] = str(first_directory)
            env["B100_TEST_JUNCTION_TARGET"] = str(target_directory)
            command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                       "New-Item -ItemType Junction -Path $env:B100_TEST_JUNCTION_PATH -Target $env:B100_TEST_JUNCTION_TARGET -ErrorAction Stop | Out-Null"]
            created = subprocess.run(command, cwd=BASE, env=env, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
            if created.returncode:
                self.skipTest("creating a synthetic directory junction is unavailable")
            try:
                with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)), \
                     mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                    with self.assertRaisesRegex(ValueError, "reparse"):
                        secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
            finally:
                os.rmdir(first_directory)

    def test_reopened_same_path_rejected_even_if_handle_integer_reused(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                guard, _ = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
                guard._bind_control(lambda: True)
                anchor = secure._canonical_json(guard._expected_anchor())
                guard.accept_frozen_anchor(anchor, secure._sha(anchor))
                item = guard._sources[IDS[0]]
                original = item["handle"]
                guard._win.close(original)
                guard._handles.remove(original)
                reopened = guard._win.open_file(item["path"])
                guard._handles.append(reopened)
                item["handle"] = reopened
                with mock.patch.object(guard._win, "read", side_effect=AssertionError("content read")):
                    with self.assertRaisesRegex(ValueError, "kernel object"):
                        guard.read_checked(entries[0], secure._sha(anchor))
                self.assertEqual(guard.state, "aborted")

    def test_explicit_record_mismatch_aborts_before_read(self):
        with synthetic_dir() as temp:
            root = temp / "cache"
            manifest, catalog, protocol, provenance, entries = synthetic_inputs(root)
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                guard, _ = secure.GuardSession.acquire_all(manifest, catalog, protocol, root, provenance)
                guard._bind_control(lambda: True)
                anchor = secure._canonical_json(guard._expected_anchor())
                guard.accept_frozen_anchor(anchor, secure._sha(anchor))
                changed = deepcopy(entries[0])
                changed["files"]["tracks"]["sha256"] = "0" * 64
                with mock.patch.object(guard._win, "read", side_effect=AssertionError("content read")):
                    with self.assertRaisesRegex(ValueError, "frozen manifest"):
                        guard.read_checked(changed, secure._sha(anchor))
                self.assertEqual(guard.state, "aborted")

    def test_controller_publishes_only_complete_bound_worker(self):
        for mode in ("normal", "analysis_failed", "forged_complete", "duplicate_receipt", "crash", "crash_after_first", "channel_loss"):
            with self.subTest(mode=mode), synthetic_dir() as temp, registration_dir() as run_dir:
                root = temp / "cache"
                manifest, catalog, protocol, provenance, _ = synthetic_inputs(root)
                for name, data in (("manifest.json", manifest), ("catalog.json", catalog), ("protocol.json", protocol),
                                   ("provenance.json", provenance)):
                    (temp / name).write_bytes(data)
                command = [sys._base_executable, "-B", str(BASE / "tests/guard_synthetic_worker.py"),
                           "--root", str(root), "--mode", mode]
                report, pairs, receipt = (temp / name for name in ("report.json", "pairs.json", "receipt.json"))
                with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                    controller = secure.GuardController.start(command, BASE, expected_source_count=2)
                    bind_synthetic_controller(controller, temp, run_dir)
                    try:
                        controller.wait_ready(run_dir / "ledger.json", timeout=20)
                        anchor = secure._canonical_json(secure._anchor_from_ledger((temp / "ledger.json").read_bytes()))
                        controller.accept_frozen_anchor(anchor, secure._sha(anchor), timeout=20)
                        if mode == "channel_loss":
                            controller._process.stdin.close()
                        call = lambda: controller.wait_and_publish(temp / "worker-report.json", temp / "worker-pairs.json",
                                                                    report, pairs, receipt, run_dir, timeout=20)
                        if mode in ("normal", "analysis_failed"):
                            result = call()
                            self.assertEqual(result["source_count"], 2)
                            self.assertEqual(result["source_ids"], IDS)
                            self.assertEqual(result["analysis_complete"], mode == "normal")
                            self.assertEqual(secure._json_object(report.read_bytes())["complete"], mode == "normal")
                            self.assertTrue(pairs.exists() and receipt.exists())
                        else:
                            with self.assertRaises((ValueError, RuntimeError)):
                                call()
                            self.assertFalse(receipt.exists())
                    finally:
                        controller.close()

    def test_publication_failure_records_partial_and_never_overwrites(self):
        def launch(temp, run_dir):
            root = temp / "cache"
            manifest, catalog, protocol, provenance, _ = synthetic_inputs(root)
            for name, data in (("manifest.json", manifest), ("catalog.json", catalog), ("protocol.json", protocol),
                               ("provenance.json", provenance)):
                (temp / name).write_bytes(data)
            command = [sys._base_executable, "-B", str(BASE / "tests/guard_synthetic_worker.py"), "--root", str(root)]
            controller = secure.GuardController.start(command, BASE, expected_source_count=2)
            bind_synthetic_controller(controller, temp, run_dir)
            with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
                controller.wait_ready(run_dir / "ledger.json", timeout=20)
                anchor = secure._canonical_json(secure._anchor_from_ledger((temp / "ledger.json").read_bytes()))
                controller.accept_frozen_anchor(anchor, secure._sha(anchor), timeout=20)
            return controller

        with synthetic_dir() as first, synthetic_dir() as second, registration_dir() as first_run, registration_dir() as second_run:
            report, pairs, receipt = (first / name for name in ("report.json", "pairs.json", "receipt.json"))
            controller = launch(first, first_run)
            original_create = secure._Windows.create_publication_file
            def fail_pairs(win, path, renameable=False):
                if Path(path) == pairs:
                    raise OSError("synthetic publication interruption")
                return original_create(win, path, renameable)
            try:
                with mock.patch.object(secure._Windows, "create_publication_file", new=fail_pairs):
                    with self.assertRaisesRegex(OSError, "publication interruption"):
                        controller.wait_and_publish(first / "worker-report.json", first / "worker-pairs.json",
                                                    report, pairs, receipt, first_run, timeout=20)
                self.assertTrue(report.exists())
                self.assertFalse(receipt.exists())
                failure = secure._json_object(Path(str(receipt) + ".incomplete.json").read_bytes())
                self.assertEqual(failure["created_paths"], [str(report)])
                original = report.read_bytes()
            finally:
                controller.close()
            retry = launch(second, second_run)
            try:
                with self.assertRaisesRegex(ValueError, "distinct new"):
                    retry.wait_and_publish(second / "worker-report.json", second / "worker-pairs.json",
                                           report, second / "pairs.json", second / "receipt.json", second_run, timeout=20)
                self.assertEqual(report.read_bytes(), original)
            finally:
                retry.close()


if __name__ == "__main__":
    unittest.main()
