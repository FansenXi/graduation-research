"""Synthetic checks for shared request and stream helpers."""

from hashlib import sha256
from pathlib import Path
import sys
import unittest

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
sys.path.insert(0, str(BATCH / 'tests'))
import m05_role_assembly as assembly
from test_m05_episode_audit import FIXTURES, canonical
from test_m05_role_assembly import MemoryStream, make_case


class StreamHelperTests(unittest.TestCase):
    def test_success_records_eof_and_stream_exit(self):
        raw = b'synthetic'
        observation = {}
        ref = {'relative_path': 'data', 'nbytes': len(raw), 'sha256': sha256(raw).hexdigest()}
        self.assertEqual(assembly._read_verified_stream(MemoryStream(raw), ref, limit=50,
                                                        observation=observation), raw)
        self.assertEqual(observation, {'eof_status': 'complete', 'close_status': 'complete'})

    def test_content_conflict_and_close_failure_are_both_preserved(self):
        raw = b'synthetic'
        ref = {'relative_path': 'data', 'nbytes': len(raw), 'sha256': '0' * 64}
        observation = {}
        with self.assertRaises(assembly._Evidence) as caught:
            assembly._read_verified_stream(MemoryStream(raw, exit_error=True), ref,
                                           limit=50, observation=observation)
        self.assertEqual((caught.exception.kind, caught.exception.code), ('mismatch', 'file_bytes_differ'))
        self.assertEqual(caught.exception.secondary, ['reader_close_failed'])
        self.assertEqual(observation, {'eof_status': 'complete', 'close_status': 'failed'})

    def test_read_failure_preserves_close_failure_and_unknown_eof(self):
        raw = b'synthetic'
        ref = {'relative_path': 'data', 'nbytes': len(raw), 'sha256': sha256(raw).hexdigest()}
        observation = {}
        with self.assertRaises(assembly._Evidence) as caught:
            assembly._read_verified_stream(MemoryStream(raw, read_error=True, exit_error=True), ref,
                                           limit=50, observation=observation)
        self.assertEqual((caught.exception.kind, caught.exception.code), ('gap', 'reader_stream_failed'))
        self.assertEqual(caught.exception.secondary, ['reader_close_failed'])
        self.assertEqual(observation, {'eof_status': 'unknown', 'close_status': 'failed'})


@unittest.skipUnless(all(path.is_file() for path, _ in FIXTURES.values()), 'synthetic role fixtures are unavailable')
class AssemblyRequestHelperTests(unittest.TestCase):
    def test_request_result_and_partial_digest_on_mismatch(self):
        request, _ = make_case()
        raw = canonical(request)
        good = assembly._prepare_assembly_request(raw, expected_request_sha256=sha256(raw).hexdigest())
        self.assertEqual(good['request_status'], 'matched')
        self.assertEqual(good['prepared']['scope'], request['scope'])
        bad = assembly._prepare_assembly_request(raw, expected_request_sha256='0' * 64)
        self.assertIsNone(bad['prepared'])
        self.assertIsNone(bad['scope'])
        self.assertEqual(bad['request_sha256'], sha256(raw).hexdigest())
        self.assertEqual(bad['issues'][0]['code'], 'external_request_digest_differs')


if __name__ == '__main__':
    unittest.main()
