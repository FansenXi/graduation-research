"""Recheck client source receipt bytes against externally supplied expectations."""

from copy import deepcopy
from hashlib import sha256
import json
import unittest

from test_m05_source_receipts import Ledger, canonical, fixture, receipt_module


def prepared():
    scope, manifest, root, events = fixture()
    ledger = Ledger(scope, manifest, 42, root)
    for event in (events[1], events[0], events[3], events[2]):
        ledger.record(event)
    required = ("m05_client", "trajectory_game", "trajectory_game.a")
    raw = ledger.seal(4, required)
    expected = {"expected_receipt_sha256": sha256(raw).hexdigest(), "scope": scope,
                "manifest_bytes": manifest, "process_id": 42, "root_identity": root,
                "expected_count": 4, "required_modules": required}
    return raw, expected


def with_digest(raw, expected):
    return dict(expected, expected_receipt_sha256=sha256(raw).hexdigest())


class SourceReceiptVerificationTests(unittest.TestCase):
    def test_verified_diagnostic_result_binds_exact_bytes(self):
        raw, expected = prepared()
        result = receipt_module.verify_client_source_receipt(raw, **expected)
        self.assertEqual(result, {"status": "diagnostic_verified", "receipt_sha256": sha256(raw).hexdigest(),
                                  "event_count": 4, "formal_source_authenticated": False})

    def test_hash_and_immutable_input_are_required(self):
        raw, expected = prepared()
        with self.assertRaises(TypeError):
            receipt_module.verify_client_source_receipt(bytearray(raw), **expected)
        with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
            receipt_module.verify_client_source_receipt(raw + b' ', **expected)
        with self.assertRaises(ValueError):
            receipt_module.verify_client_source_receipt(raw, **dict(expected, expected_receipt_sha256='ABC'))

    def test_rehashed_noncanonical_duplicate_nonfinite_and_oversized_are_rejected(self):
        raw, expected = prepared()
        cases = (raw + b' ', raw.replace(b'"status":"diagnostic"', b'"status":"diagnostic","status":"diagnostic"'),
                 raw.replace(b'"nbytes":12', b'"nbytes":1e999', 1), b'\xff', b' ' * (16 * 1024 * 1024 + 1))
        for bad in cases:
            with self.subTest(length=len(bad)):
                self.assertNotEqual(bad, raw)
                with self.assertRaises((ValueError, UnicodeDecodeError)):
                    receipt_module.verify_client_source_receipt(bad, **with_digest(bad, expected))

    def test_rehashed_scope_identity_and_event_changes_are_rejected(self):
        raw, expected = prepared()
        alterations = (
            lambda value: value.update(pid=43),
            lambda value: value.update(event_count=3),
            lambda value: value.update(status='complete'),
            lambda value: value['scope'].update(run_id='other'),
            lambda value: value['root_identity'].update(file=88),
            lambda value: value['events'][0].update(sha256='a' * 64),
            lambda value: value['events'][1]['identity'].update(root_id='other'),
            lambda value: value['events'].reverse(),
            lambda value: value.update(extra='unexpected'),
        )
        for alter in alterations:
            with self.subTest(alter=alter):
                value = json.loads(raw)
                alter(value)
                bad = canonical(value)
                with self.assertRaises(ValueError):
                    receipt_module.verify_client_source_receipt(bad, **with_digest(bad, expected))

    def test_external_expected_scope_count_process_and_required_modules_are_independent_inputs(self):
        raw, expected = prepared()
        changes = (
            {'scope': dict(expected['scope'], run_id='other')},
            {'process_id': 99},
            {'root_identity': dict(expected['root_identity'], file=99)},
            {'expected_count': 3},
            {'required_modules': ('m05_client', 'trajectory_game')},
            {'manifest_bytes': expected['manifest_bytes'] + b' '},
        )
        for change in changes:
            with self.subTest(change=change):
                with self.assertRaises(ValueError):
                    receipt_module.verify_client_source_receipt(raw, **dict(expected, **change))

    def test_rehashed_missing_duplicate_and_wrong_sequence_are_rejected(self):
        raw, expected = prepared()
        for name in ('missing', 'duplicate', 'sequence'):
            with self.subTest(name=name):
                value = json.loads(raw)
                if name == 'missing':
                    value['events'].pop()
                elif name == 'duplicate':
                    value['events'][3] = deepcopy(value['events'][2])
                else:
                    value['events'][3]['sequence'] = 2
                bad = canonical(value)
                with self.assertRaises(ValueError):
                    receipt_module.verify_client_source_receipt(bad, **with_digest(bad, expected))


if __name__ == '__main__':
    unittest.main()
