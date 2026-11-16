"""Exercise publication and center verification with fabricated sources only."""
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
import base64
import json
import os
import subprocess
import sys
import time
import unittest
from unittest import mock
from uuid import UUID

import secure_development_input as secure
from test_secure_development_input import (BASE, IDS, bind_synthetic_controller, registration_dir,
                                            synthetic_dir, synthetic_inputs)


@contextmanager
def running_session(mode="normal"):
    with synthetic_dir() as temp, registration_dir() as run_dir:
        root = temp / "cache"
        manifest, catalog, protocol, provenance, _ = synthetic_inputs(root)
        for name, data in (("manifest.json", manifest), ("catalog.json", catalog), ("protocol.json", protocol),
                           ("provenance.json", provenance)):
            (temp / name).write_bytes(data)
        command = [sys._base_executable, "-B", str(BASE / "tests/guard_synthetic_worker.py"),
                   "--root", str(root), "--mode", mode]
        with mock.patch.object(secure, "PROTOCOL_SHA256", secure._sha(protocol)):
            controller = secure.GuardController.start(command, BASE, expected_source_count=2)
            bind_synthetic_controller(controller, temp, run_dir)
            try:
                controller.wait_ready(run_dir / "ledger.json", timeout=30)
                anchor = secure._canonical_json(secure._anchor_from_ledger((temp / "ledger.json").read_bytes()))
                controller.accept_frozen_anchor(anchor, secure._sha(anchor), timeout=30)
                yield temp, run_dir, controller, anchor
            finally:
                controller.close()


def publish(temp, run_dir, controller):
    return controller.wait_and_publish(temp / "worker-report.json", temp / "worker-pairs.json",
        temp / "report.json", temp / "pairs.json", temp / "receipt.json", run_dir, timeout=30)


def center_read(temp, run_dir, controller, anchor):
    event = controller.completion_publication
    completion_bytes = secure._metadata_handle(temp / "receipt.json", event["volume"], event["file_id_128"],
                                               event["sha256"], read_content=True)
    completion = secure._json_object(completion_bytes)
    desc = completion["source_receipts"]
    source_bytes = secure._read_registered_metadata(run_dir, "source_receipts", desc["volume"],
                                                    desc["file_id_128"], desc["sha256"])
    verified = secure.verify_source_receipt_bundle(completion_bytes, source_bytes, anchor,
        event["sha256"], secure._sha(anchor), run_dir.name, {key: event[key] for key in ("volume", "file_id_128")})
    return completion_bytes, source_bytes, completion, verified


@unittest.skipUnless(os.name == "nt", "Windows NTFS implementation")
class SourceReceiptPersistenceTests(unittest.TestCase):
    def test_received_objects_persist_in_actual_order_and_center_binds_identity(self):
        for mode, expected in (("normal", IDS), ("reverse", list(reversed(IDS)))):
            with self.subTest(mode=mode), running_session(mode) as (temp, run_dir, controller, anchor):
                actual = []
                accept = controller._accept_source
                def capture(receipt, event_bytes):
                    actual.append((deepcopy(receipt), event_bytes))
                    return accept(receipt, event_bytes)
                with mock.patch.object(controller, "_accept_source", side_effect=capture):
                    completion = publish(temp, run_dir, controller)
                completion_bytes, source_bytes, read_completion, verified = center_read(temp, run_dir, controller, anchor)
                source = secure._json_object(source_bytes)
                self.assertEqual(read_completion, completion)
                self.assertEqual([row["receipt"] for row in source["receipts"]], [item[0] for item in actual])
                self.assertEqual([base64.b64decode(row["source_event_utf8_base64"], validate=True)
                                  for row in source["receipts"]], [item[1] for item in actual])
                self.assertTrue(all(secure._json_object(raw)["synthetic_note"] == "连续帧" for _, raw in actual))
                self.assertEqual([row["receipt"]["scenario_id"] for row in source["receipts"]], expected)
                self.assertEqual([row["sequence"] for row in source["receipts"]], [1, 2])
                self.assertEqual(verified["source_count"], 2)
                self.assertTrue(verified["analysis_complete"])
                self.assertEqual(secure._sha(completion_bytes), controller.completion_publication["sha256"])
                with self.assertRaisesRegex(ValueError, "independent anchor"):
                    secure.verify_source_receipt_bundle(completion_bytes, source_bytes, anchor,
                        controller.completion_publication["sha256"], secure._sha(anchor), str(UUID(int=9999)),
                        {key: controller.completion_publication[key] for key in ("volume", "file_id_128")})
                desc = completion["source_receipts"]
                with mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                    with self.assertRaisesRegex(ValueError, "identity"):
                        secure._read_registered_metadata(run_dir, "source_receipts", desc["volume"],
                                                         "0" * 32, desc["sha256"])
                    with self.assertRaisesRegex(ValueError, "identity"):
                        secure._metadata_handle(temp / "receipt.json", controller.completion_publication["volume"],
                                                "0" * 32, controller.completion_publication["sha256"], read_content=True)
                if mode == "normal":
                    source_path, receipt_path = run_dir / "source_receipts.json", temp / "receipt.json"
                    source_path.rename(temp / "old-source.json")
                    receipt_path.rename(temp / "old-receipt.json")
                    source_path.write_bytes(b"replacement")
                    receipt_path.write_bytes(b"replacement")
                    with mock.patch.object(secure._Windows, "read", side_effect=AssertionError("content read")):
                        with self.assertRaisesRegex(ValueError, "identity"):
                            secure._read_registered_metadata(run_dir, "source_receipts", desc["volume"],
                                                             desc["file_id_128"], desc["sha256"])
                        with self.assertRaisesRegex(ValueError, "identity"):
                            secure._metadata_handle(receipt_path, controller.completion_publication["volume"],
                                controller.completion_publication["file_id_128"],
                                controller.completion_publication["sha256"], read_content=True)

    def test_failed_analysis_retains_complete_read_receipts(self):
        with running_session("analysis_failed") as (temp, run_dir, controller, anchor):
            completion = publish(temp, run_dir, controller)
            _, source, _, verified = center_read(temp, run_dir, controller, anchor)
            self.assertEqual(completion["guard_state"], "complete")
            self.assertFalse(completion["analysis_complete"])
            self.assertFalse(verified["analysis_complete"])
            self.assertEqual(len(secure._json_object(source)["receipts"]), 2)

    def test_partial_read_or_duplicate_never_publishes_source_receipts(self):
        for mode in ("forged_complete", "duplicate_receipt", "crash", "crash_after_first", "channel_loss"):
            with self.subTest(mode=mode), running_session(mode) as (temp, run_dir, controller, anchor):
                if mode == "channel_loss":
                    controller._process.stdin.close()
                with self.assertRaises((ValueError, RuntimeError)):
                    publish(temp, run_dir, controller)
                self.assertFalse((temp / "receipt.json").exists())
                self.assertFalse((run_dir / "source_receipts.json").exists())
                self.assertIsNone(controller.completion_publication)
                incomplete = secure._json_object((temp / "receipt.json.incomplete.json").read_bytes())
                self.assertEqual(incomplete["created_paths"], [])
                self.assertFalse(incomplete["completion_unregistered"])

    def test_tampering_cannot_be_hidden_by_self_consistent_hashes(self):
        with running_session() as (temp, run_dir, controller, anchor):
            publish(temp, run_dir, controller)
            completion_bytes, source_bytes, completion, _ = center_read(temp, run_dir, controller, anchor)
            anchor_sha = secure._sha(anchor)
            trusted_completion = controller.completion_publication["sha256"]
            completion_identity = {key: controller.completion_publication[key] for key in ("volume", "file_id_128")}
            source = secure._json_object(source_bytes)

            def changed_source(edit):
                other = deepcopy(source)
                edit(other)
                raw = secure._canonical_json(other)
                comp = deepcopy(completion)
                comp["source_receipts"]["sha256"] = secure._sha(raw)
                comp["source_receipts"]["bytes"] = len(raw)
                return secure._canonical_json(comp), raw

            def resync_event(item):
                event = secure._json_object(base64.b64decode(item["source_event_utf8_base64"], validate=True))
                event["receipt"] = deepcopy(item["receipt"])
                item["source_event_utf8_base64"] = base64.b64encode(secure._canonical_json(event)).decode("ascii")

            comp, raw = changed_source(lambda x: x["receipts"][0]["receipt"].update(sha256="f" * 64))
            with self.assertRaisesRegex(ValueError, "independent completion"):
                secure.verify_source_receipt_bundle(comp, raw, anchor, trusted_completion, anchor_sha, run_dir.name, completion_identity)
            edits = (
                lambda x: x["receipts"][0]["receipt"].update(sha256="f" * 64),
                lambda x: x["receipts"][1].update(receipt=deepcopy(x["receipts"][0]["receipt"])),
                lambda x: x["receipts"][0].update(sequence=True),
                lambda x: x["receipts"][0].update(sequence=1.0),
                lambda x: x.update(source_count=True),
                lambda x: x["receipts"][0]["controller_process_handle_check"].update(after="unknown"),
                lambda x: x["receipts"][0]["receipt"]["guard_identity"].update(pid=float(x["guard_identity"]["pid"])),
            )
            for edit in edits:
                comp, raw = changed_source(edit)
                with self.subTest(source=raw[:80]), self.assertRaises(ValueError):
                    secure.verify_source_receipt_bundle(comp, raw, anchor, secure._sha(comp), anchor_sha, run_dir.name, completion_identity)
            for field, value in (("sha256", "f" * 64), ("volume", "9"), ("file_id_128", "f" * 32)):
                def forge_against_anchor(data):
                    item = data["receipts"][0]
                    item["receipt"][field] = value
                    resync_event(item)
                comp, raw = changed_source(forge_against_anchor)
                with self.subTest(field=field), self.assertRaisesRegex(ValueError, "independent anchor"):
                    secure.verify_source_receipt_bundle(comp, raw, anchor, secure._sha(comp), anchor_sha, run_dir.name, completion_identity)
            def forge_float_identity(data):
                item = data["receipts"][0]
                item["receipt"]["guard_identity"]["pid"] = float(data["guard_identity"]["pid"])
                resync_event(item)
            comp, raw = changed_source(forge_float_identity)
            with self.assertRaisesRegex(ValueError, "independent anchor"):
                secure.verify_source_receipt_bundle(comp, raw, anchor, secure._sha(comp), anchor_sha, run_dir.name, completion_identity)
            for raw in (b'{"x":1,"x":2}', b'{"x":NaN}'):
                comp = deepcopy(completion)
                comp["source_receipts"].update(sha256=secure._sha(raw), bytes=len(raw))
                comp_bytes = secure._canonical_json(comp)
                with self.assertRaises(ValueError):
                    secure.verify_source_receipt_bundle(comp_bytes, raw, anchor, secure._sha(comp_bytes), anchor_sha, run_dir.name, completion_identity)
            for bad_path in ("../source_receipts.json", "D:/source_receipts.json"):
                comp = deepcopy(completion)
                comp["source_receipts"]["path"] = bad_path
                comp_bytes = secure._canonical_json(comp)
                with self.assertRaises(ValueError):
                    secure.verify_source_receipt_bundle(comp_bytes, source_bytes, anchor, secure._sha(comp_bytes), anchor_sha, run_dir.name, completion_identity)
            for key, value in (("source_count", True), ("source_count", 2.0), ("run_uuid", "not-a-uuid"),
                               ("output_sha256", {}), ("output_identity", {})):
                comp = deepcopy(completion)
                comp[key] = value
                comp_bytes = secure._canonical_json(comp)
                with self.assertRaises(ValueError):
                    secure.verify_source_receipt_bundle(comp_bytes, source_bytes, anchor, secure._sha(comp_bytes), anchor_sha, run_dir.name, completion_identity)
            comp = deepcopy(completion)
            comp["source_receipts"]["volume"] = comp["output_identity"]["report"]["volume"]
            comp["source_receipts"]["file_id_128"] = comp["output_identity"]["report"]["file_id_128"]
            comp_bytes = secure._canonical_json(comp)
            with self.assertRaisesRegex(ValueError, "share an identity"):
                secure.verify_source_receipt_bundle(comp_bytes, source_bytes, anchor, secure._sha(comp_bytes), anchor_sha, run_dir.name, completion_identity)
            for role in ("source_receipts", "report", "pairs"):
                for key, value in (("volume", "007"), ("volume", "18446744073709551616"),
                                   ("file_id_128", "0" * 32)):
                    comp = deepcopy(completion)
                    target = comp["source_receipts"] if role == "source_receipts" else comp["output_identity"][role]
                    target[key] = value
                    comp_bytes = secure._canonical_json(comp)
                    with self.subTest(role=role, key=key, value=value), self.assertRaises(ValueError):
                        secure.verify_source_receipt_bundle(comp_bytes, source_bytes, anchor, secure._sha(comp_bytes),
                                                            anchor_sha, run_dir.name, completion_identity)
            for bad_identity in ({"volume": "007", "file_id_128": "a" * 32},
                                 {"volume": "18446744073709551616", "file_id_128": "a" * 32},
                                 {"volume": "1", "file_id_128": "0" * 32}):
                with self.subTest(completion_identity=bad_identity), self.assertRaises(ValueError):
                    secure.verify_source_receipt_bundle(completion_bytes, source_bytes, anchor, trusted_completion,
                                                        anchor_sha, run_dir.name, bad_identity)
            anchor_obj = secure._json_object(anchor)
            for key, value in (("volume", "007"), ("volume", "18446744073709551616"),
                               ("file_id_128", "0" * 32)):
                altered = deepcopy(anchor_obj)
                altered["sources"][0][key] = value
                altered_anchor = secure._canonical_json(altered)
                comp = deepcopy(completion)
                comp["anchor_sha256"] = secure._sha(altered_anchor)
                comp_bytes = secure._canonical_json(comp)
                with self.subTest(anchor_key=key, value=value), self.assertRaisesRegex(ValueError, "anchor source"):
                    secure.verify_source_receipt_bundle(comp_bytes, source_bytes, altered_anchor,
                        secure._sha(comp_bytes), secure._sha(altered_anchor), run_dir.name, completion_identity)
            source_identity = {key: anchor_obj["sources"][0][key] for key in ("volume", "file_id_128")}
            with self.assertRaisesRegex(ValueError, "anchor source"):
                secure.verify_source_receipt_bundle(completion_bytes, source_bytes, anchor, trusted_completion,
                                                    anchor_sha, run_dir.name, source_identity)
            for role in ("source_receipts", "report", "pairs"):
                comp = deepcopy(completion)
                target = comp["source_receipts"] if role == "source_receipts" else comp["output_identity"][role]
                target.update(source_identity)
                comp_bytes = secure._canonical_json(comp)
                with self.subTest(role=role), self.assertRaisesRegex(ValueError, "anchor source"):
                    secure.verify_source_receipt_bundle(comp_bytes, source_bytes, anchor, secure._sha(comp_bytes),
                                                        anchor_sha, run_dir.name, completion_identity)

            noncanonical_completion = json.dumps(completion, indent=2).encode("utf-8") + b"\n"
            with self.assertRaisesRegex(ValueError, "canonical"):
                secure.verify_source_receipt_bundle(noncanonical_completion, source_bytes, anchor,
                    secure._sha(noncanonical_completion), anchor_sha, run_dir.name, completion_identity)
            noncanonical_source = json.dumps(source, indent=2).encode("utf-8") + b"\n"
            comp = deepcopy(completion)
            comp["source_receipts"].update(sha256=secure._sha(noncanonical_source), bytes=len(noncanonical_source))
            comp_bytes = secure._canonical_json(comp)
            with self.assertRaisesRegex(ValueError, "canonical"):
                secure.verify_source_receipt_bundle(comp_bytes, noncanonical_source, anchor, secure._sha(comp_bytes),
                                                    anchor_sha, run_dir.name, completion_identity)
            noncanonical_anchor = json.dumps(anchor_obj, indent=2).encode("utf-8") + b"\n"
            comp = deepcopy(completion)
            comp["anchor_sha256"] = secure._sha(noncanonical_anchor)
            comp_bytes = secure._canonical_json(comp)
            with self.assertRaisesRegex(ValueError, "canonical"):
                secure.verify_source_receipt_bundle(comp_bytes, source_bytes, noncanonical_anchor, secure._sha(comp_bytes),
                                                    secure._sha(noncanonical_anchor), run_dir.name, completion_identity)
            comp, raw = changed_source(lambda x: x["receipts"][0].update(source_event_utf8_base64="not!base64"))
            with self.assertRaisesRegex(ValueError, "encoding"):
                secure.verify_source_receipt_bundle(comp, raw, anchor, secure._sha(comp), anchor_sha, run_dir.name, completion_identity)
            def alter_event_bytes(raw):
                comp, source_raw = changed_source(lambda x: x["receipts"][0].update(
                    source_event_utf8_base64=base64.b64encode(raw).decode("ascii")))
                with self.assertRaises(ValueError):
                    secure.verify_source_receipt_bundle(comp, source_raw, anchor, secure._sha(comp), anchor_sha, run_dir.name, completion_identity)
            original_event = base64.b64decode(source["receipts"][0]["source_event_utf8_base64"], validate=True)
            alter_event_bytes(original_event + b"\n")
            alter_event_bytes(b'{"event":"source","event":"source"}\n')
            alter_event_bytes(b'{"event":"source","bad":NaN}\n')
            alter_event_bytes(b'{"event":"source","bad":1e999}\n')
            alter_event_bytes(b'{"event":"source","bad":"\xff"}\n')
            with self.assertRaises(ValueError):
                secure.verify_source_receipt_bundle(completion_bytes, source_bytes, anchor + b" ", trusted_completion, anchor_sha, run_dir.name, completion_identity)

    def test_binary_event_boundaries_and_incomplete_or_extra_output(self):
        for mode in ("line_at_limit", "utf8_split"):
            with self.subTest(mode=mode), running_session(mode) as (temp, run_dir, controller, anchor):
                publish(temp, run_dir, controller)
                _, source_bytes, _, _ = center_read(temp, run_dir, controller, anchor)
                first = secure._json_object(source_bytes)["receipts"][0]
                raw = base64.b64decode(first["source_event_utf8_base64"], validate=True)
                self.assertEqual(secure._json_object(raw)["synthetic_note"], "连续帧")
                if mode == "line_at_limit":
                    self.assertEqual(len(raw), secure.MAX_EVENT_BYTES)
        failures = {
            "line_over_limit": (ValueError, "too large or incomplete"),
            "long_no_newline": (ValueError, "too large or incomplete"),
            "invalid_utf8": (UnicodeDecodeError, "utf-8"),
            "overflow_source": (ValueError, "nonfinite JSON number"),
            "overflow_complete": (ValueError, "nonfinite JSON number"),
            "ready_during_reads": (ValueError, "unexpected guard worker event"),
            "unterminated": (ValueError, "too large or incomplete"),
            "extra_after_complete": (ValueError, "unexpected worker output after completion"),
            "partial_after_complete": (ValueError, "unexpected worker output after completion"),
            "exit_failed": (RuntimeError, "did not exit successfully"),
            "terminal_sleep": (subprocess.TimeoutExpired, "timed out"),
            "inherited_pipe": (TimeoutError, "output channel did not close"),
            "flood_after_complete": (subprocess.TimeoutExpired, "timed out"),
        }
        for mode, (exception, message) in failures.items():
            with self.subTest(mode=mode), running_session(mode) as (temp, run_dir, controller, anchor):
                started = time.monotonic()
                with self.assertRaisesRegex(exception, message):
                    controller.wait_and_publish(temp / "worker-report.json", temp / "worker-pairs.json",
                        temp / "report.json", temp / "pairs.json", temp / "receipt.json", run_dir, timeout=0.8)
                self.assertLess(time.monotonic() - started, 1.8)
                self.assertEqual(controller._events.maxsize, 2)
                self.assertFalse((temp / "receipt.json").exists())
                self.assertFalse((run_dir / "source_receipts.json").exists())

    def test_nonfinite_ready_is_rejected_before_anchor(self):
        for raw in (b'{"value":1e999}', b'{"value":-1e999}', b'{"nested":[{"value":1e309}]}'):
            with self.subTest(raw=raw), self.assertRaisesRegex(ValueError, "nonfinite JSON number"):
                secure._json_object(raw)
        with self.assertRaisesRegex(ValueError, "nonfinite JSON number"):
            with running_session("overflow_ready"):
                self.fail("invalid ready event was accepted")

    def test_ready_source_and_anchor_events_must_follow_session_order(self):
        for mode, message in (("source_before_ready", "ready event"),
                              ("duplicate_ready", "anchor acceptance mismatch"),
                              ("source_before_anchored", "anchor acceptance mismatch")):
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError, message):
                with running_session(mode):
                    self.fail("out-of-order event was accepted")

    def test_partial_publication_and_orphan_are_retained_without_completion_event(self):
        for stage in ("source_write", "after_rename"):
            with self.subTest(stage=stage), running_session() as (temp, run_dir, controller, anchor):
                original_write = secure._LockedPublicationFile.write_and_verify
                original_verify = secure._LockedPublicationFile._verify
                def interrupted_write(output, data, maximum):
                    if stage == "source_write" and output._target == secure._absolute_lexical(run_dir / "source_receipts.json"):
                        output._win.write(output._handle, b"partial")
                        raise OSError("synthetic partial source file")
                    return original_write(output, data, maximum)
                def interrupted_verify(output, data, maximum):
                    if stage == "after_rename" and output._target == secure._absolute_lexical(temp / "receipt.json"):
                        raise OSError("synthetic failure after rename")
                    return original_verify(output, data, maximum)
                with mock.patch.object(secure._LockedPublicationFile, "write_and_verify", interrupted_write), \
                     mock.patch.object(secure._LockedPublicationFile, "_verify", interrupted_verify):
                    with self.assertRaises(OSError):
                        publish(temp, run_dir, controller)
                incomplete = secure._json_object((temp / "receipt.json.incomplete.json").read_bytes())
                self.assertIs(incomplete["completion_unregistered"], stage == "after_rename")
                self.assertIs((temp / "receipt.json").exists(), stage == "after_rename")
                self.assertTrue((run_dir / "source_receipts.json").exists())
                self.assertIsNone(controller.completion_publication)

    def test_controller_refuses_output_identity_overlapping_source(self):
        for role in ("report", "pairs", "source_receipts", "pending"):
            with self.subTest(role=role), running_session() as (temp, run_dir, controller, anchor):
                paths = {"report": temp / "report.json", "pairs": temp / "pairs.json",
                         "source_receipts": run_dir / "source_receipts.json", "pending": temp / "receipt.json.pending"}
                expected = controller._expected_sources[IDS[0]]
                original = secure._LockedPublicationFile.write_and_verify
                def aliased(output, data, maximum):
                    result = original(output, data, maximum)
                    if output._target == secure._absolute_lexical(paths[role]):
                        result.update(volume=expected["volume"], file_id_128=expected["file_id_128"])
                    return result
                with mock.patch.object(secure._LockedPublicationFile, "write_and_verify", aliased):
                    with self.assertRaisesRegex(ValueError, "identity overlaps"):
                        publish(temp, run_dir, controller)
                self.assertFalse((temp / "receipt.json").exists())
                self.assertTrue((temp / "receipt.json.incomplete.json").exists())
                self.assertIsNone(controller.completion_publication)

    def test_handle_bound_rename_refuses_existing_target(self):
        with synthetic_dir() as temp:
            pending, target = temp / "pending.json", temp / "existing.json"
            target.write_bytes(b"keep")
            created = []
            output = secure._LockedPublicationFile(pending, created.append, renameable=True)
            try:
                output.write_and_verify(b"pending", 100)
                with self.assertRaises(OSError):
                    output.rename_and_verify(target, b"pending", 100, lambda path: None)
            finally:
                output.close()
            self.assertEqual(target.read_bytes(), b"keep")
            self.assertEqual(pending.read_bytes(), b"pending")

    def test_reserved_paths_and_changed_ledger_directory_are_rejected(self):
        with synthetic_dir() as temp, registration_dir() as run_dir:
            report, pairs, receipt = (temp / name for name in ("report.json", "pairs.json", "receipt.json"))
            for bad in (run_dir / "ledger.json", run_dir / "anchor.json", run_dir / "source_receipts.json", pairs):
                with self.subTest(path=bad), self.assertRaises(ValueError):
                    secure._validate_publication_paths(run_dir, bad, pairs, receipt)
        with running_session() as (temp, run_dir, controller, anchor), registration_dir() as other:
            with self.assertRaisesRegex(ValueError, "live ledger"):
                controller.wait_and_publish(temp / "worker-report.json", temp / "worker-pairs.json",
                    temp / "report.json", temp / "pairs.json", temp / "receipt.json", other, timeout=30)
            self.assertFalse((temp / "receipt.json").exists())

    def test_process_handle_failure_before_or_after_acceptance_keeps_no_receipt(self):
        for fail_after in (False, True):
            with self.subTest(fail_after=fail_after), running_session() as (temp, run_dir, controller, anchor):
                sid = IDS[0]
                item = {"scenario_id": sid, **controller._expected_sources[sid], "ledger_sha256": controller._ledger_sha256,
                        "anchor_sha256": controller._anchor_sha256, "guard_identity": deepcopy(controller._identity)}
                checks = [None, RuntimeError("synthetic process mismatch")] if fail_after else [RuntimeError("synthetic process mismatch")]
                with mock.patch.object(controller, "_check_process", side_effect=checks):
                    with self.assertRaisesRegex(RuntimeError, "process mismatch"):
                        controller._accept_source(item, secure._canonical_json({"event": "source", "receipt": item}))
                self.assertNotIn(sid, controller._source_receipts)

    def test_576_receipts_enforce_serialized_size_boundary_during_acceptance(self):
        count = 576
        identity = {"pid": 1, "creation_time": 2, "nonce": "a" * 64}
        ledger_sha = "b" * 64
        entries = [{"scenario_id": str(UUID(int=i + 1)), "expected_sha256": secure._sha(str(i).encode()),
                    "volume": "1", "file_id_128": f"{i + 1:032x}"} for i in range(count)]
        anchor = secure._canonical_json({"schema_version": "b100.development_access_anchor.v2",
                                         "ledger_sha256": ledger_sha, "guard_identity": identity, "sources": entries})
        anchor_sha = secure._sha(anchor)
        controller = object.__new__(secure.GuardController)
        controller._check_process = lambda unused: None
        controller._identity, controller._ledger_sha256, controller._anchor_sha256 = identity, ledger_sha, anchor_sha
        controller._expected_source_count = count
        controller._expected_sources = {item["scenario_id"]: {"sha256": item["expected_sha256"],
            "volume": item["volume"], "file_id_128": item["file_id_128"]} for item in entries}
        controller._source_receipts, controller._source_serialized_size = {}, None

        def event_for(index, padding):
            sid = entries[index]["scenario_id"]
            receipt = {"scenario_id": sid, **controller._expected_sources[sid], "ledger_sha256": ledger_sha,
                       "anchor_sha256": anchor_sha, "guard_identity": identity}
            return receipt, secure._canonical_json({"event": "source", "receipt": receipt, "padding": "x" * padding})

        for index in range(count - 1):
            controller._accept_source(*event_for(index, 12000))

        def final_size(padding):
            receipt, event = event_for(count - 1, padding)
            record = {"sequence": count, "controller_process_handle_check": {"before": "matched", "after": "matched"},
                      "source_event_utf8_base64": base64.b64encode(event).decode("ascii"), "receipt": receipt}
            return controller._source_serialized_size + len(secure._canonical_json(record))

        low, high = 0, secure.MAX_EVENT_BYTES // 2
        while low < high:
            middle = (low + high + 1) // 2
            if final_size(middle) <= secure.MAX_METADATA_BYTES:
                low = middle
            else:
                high = middle - 1
        self.assertGreater(low, 0)
        with self.assertRaisesRegex(ValueError, "exceeds 10 MiB"):
            controller._accept_source(*event_for(count - 1, low + 1))
        self.assertEqual(len(controller._source_receipts), count - 1)
        controller._accept_source(*event_for(count - 1, low))
        source = secure._canonical_json({"schema_version": "b100.development_source_receipts.v1",
            "guard_identity": identity, "ledger_sha256": ledger_sha, "anchor_sha256": anchor_sha,
            "source_count": count, "receipts": list(controller._source_receipts.values())})
        self.assertEqual(len(source), controller._source_serialized_size)
        self.assertLessEqual(len(source), secure.MAX_METADATA_BYTES)
        self.assertLess(secure.MAX_METADATA_BYTES - len(source), 5)
        completion = secure._canonical_json({"schema_version": "b100.development_guard_completion.v2",
            "guard_state": "complete", "analysis_complete": True, "run_uuid": str(UUID(int=9999)),
            "guard_identity": identity, "ledger_sha256": ledger_sha, "anchor_sha256": anchor_sha,
            "source_count": count, "source_ids": sorted(controller._source_receipts),
            "output_sha256": {"report": "c" * 64, "pairs": "d" * 64},
            "output_identity": {"report": {"volume": "1", "file_id_128": "a" * 32, "bytes": 10, "sha256": "c" * 64},
                                "pairs": {"volume": "1", "file_id_128": "b" * 32, "bytes": 10, "sha256": "d" * 64}},
            "source_receipts": {"path": "source_receipts.json", "schema_version": "b100.development_source_receipts.v1",
                "source_count": count, "bytes": len(source), "sha256": secure._sha(source),
                "volume": "1", "file_id_128": "f" * 32}})
        result = secure.verify_source_receipt_bundle(completion, source, anchor, secure._sha(completion), anchor_sha,
                                                     str(UUID(int=9999)), {"volume": "1", "file_id_128": "e" * 32})
        self.assertEqual(result["source_count"], count)


if __name__ == "__main__":
    unittest.main()
