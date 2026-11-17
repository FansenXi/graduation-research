"""Launch-marker ownership checks; all processes and signals are synthetic."""

import unittest
from hashlib import sha256
from unittest.mock import patch

import trajectory_game.gpu_evidence as gpu_evidence
from trajectory_game.gpu_evidence import has_launch_token, stop_renderer_processes


TOKEN = 'ab' * 16
STAT = '101 (CarlaUE4) ' + ' '.join(['S'] + ['0'] * 18 + ['200'])


class FakePath:
    marker = ('TRAJECTORY_LAUNCH_TOKEN=' + TOKEN).encode()

    def __init__(self, value):
        self.value = str(value)

    def __truediv__(self, part):
        return FakePath(self.value.rstrip('/') + '/' + str(part))

    def read_text(self):
        return STAT

    def read_bytes(self):
        return b'PATH=/bin\0' + self.marker + b'\0'


class LaunchMarkerTests(unittest.TestCase):
    def test_exact_single_marker_is_required(self):
        with patch('trajectory_game.gpu_evidence.Path', FakePath):
            FakePath.marker = ('TRAJECTORY_LAUNCH_TOKEN=' + TOKEN).encode()
            self.assertTrue(has_launch_token(101, TOKEN))
            FakePath.marker = b'TRAJECTORY_LAUNCH_TOKEN=' + b'cd' * 16
            self.assertFalse(has_launch_token(101, TOKEN))
            FakePath.marker = (b'TRAJECTORY_LAUNCH_TOKEN=' + TOKEN.encode() +
                               b'\0TRAJECTORY_LAUNCH_TOKEN=' + TOKEN.encode())
            self.assertFalse(has_launch_token(101, TOKEN))

    def test_unverified_renderer_never_receives_a_signal(self):
        prior = {'process_start_ticks': 200, 'executable_path': '/carla',
                 'executable_device': 2, 'executable_inode': 3,
                 'launch_token_sha256': 'not-this-run'}

        class Poll:
            def register(self, fd, event):
                self.fd = fd

            def poll(self, timeout):
                return []

        with patch('trajectory_game.gpu_evidence.os.pidfd_open', return_value=77, create=True), \
             patch('trajectory_game.gpu_evidence.os.close'), \
             patch('trajectory_game.gpu_evidence.select.poll', return_value=Poll(), create=True), \
             patch('trajectory_game.gpu_evidence.select.POLLIN', 1, create=True), \
             patch('trajectory_game.gpu_evidence.signal.pidfd_send_signal', create=True) as send, \
             patch('trajectory_game.gpu_evidence.capture_renderer_start_identity',
                   side_effect=ValueError('renderer lacks this run launch marker')):
            result = stop_renderer_processes({101: prior}, '/carla', 49155, 199,
                                             expected_launch_token=TOKEN)
            self.assertFalse(result['success'])
            self.assertEqual(result['targets'][0]['status'], 'unconfirmed')
            send.assert_not_called()


class RendererIdentityValidationTests(unittest.TestCase):
    def setUp(self):
        self.valid = {'process_start_ticks': 200, 'executable_device': 2,
                      'executable_inode': 3, 'executable_path': '/synthetic/renderer'}

    def malformed(self):
        for key in self.valid:
            missing = dict(self.valid)
            del missing[key]
            yield key + ':missing', missing
            for value in (None, True, -1, 1.5) if key != 'executable_path' else (None, True, '', 'relative'):
                wrong = dict(self.valid, **{key: value})
                yield key + ':invalid', wrong

    def cleanup(self, prior, current, token=None):
        class Poll:
            def register(self, fd, _event):
                self.fd = fd

            def poll(self, timeout):
                return [] if timeout == 0 else [(self.fd, 1)]

        with patch.object(gpu_evidence.os, 'pidfd_open', return_value=77, create=True) as opened, \
             patch.object(gpu_evidence.os, 'close'), \
             patch.object(gpu_evidence.select, 'poll', return_value=Poll(), create=True), \
             patch.object(gpu_evidence.select, 'POLLIN', 1, create=True), \
             patch.object(gpu_evidence.signal, 'pidfd_send_signal', create=True) as send, \
             patch.object(gpu_evidence, 'capture_renderer_start_identity', return_value=current):
            result = stop_renderer_processes({101: prior}, '/synthetic/renderer', 49155, 0,
                                             expected_launch_token=token)
            return result, opened.call_count, send.call_count

    def test_incomplete_or_ill_typed_records_are_never_remembered(self):
        for label, invalid in self.malformed():
            with self.subTest(label=label, where='first'):
                known = {}
                self.assertFalse(gpu_evidence.remember_renderer_identity(known, 101, invalid))
                self.assertEqual(known, {})
            with self.subTest(label=label, where='both'):
                known = {101: dict(invalid)}
                before = dict(known[101])
                self.assertFalse(gpu_evidence.remember_renderer_identity(known, 101, invalid))
                self.assertEqual(known[101], before)
            with self.subTest(label=label, where='current'):
                known = {101: dict(self.valid)}
                self.assertFalse(gpu_evidence.remember_renderer_identity(known, 101, invalid))
                self.assertEqual(known[101], self.valid)

    def test_incomplete_prior_or_current_never_reaches_a_signal(self):
        for label, invalid in self.malformed():
            for prior, current, prior_invalid in ((invalid, invalid, True), (invalid, self.valid, True),
                                                   (self.valid, invalid, False)):
                with self.subTest(label=label, prior_invalid=prior_invalid):
                    result, opened, sent = self.cleanup(prior, current)
                    self.assertFalse(result['success'])
                    self.assertEqual(result['targets'][0]['status'], 'unconfirmed')
                    self.assertEqual(sent, 0)
                    if prior_invalid:
                        self.assertEqual(opened, 0)

    def test_legacy_no_token_and_additional_fields_remain_compatible(self):
        known = {}
        extra = dict(self.valid, minimum_start_ticks=100, extra='allowed')
        self.assertTrue(gpu_evidence.remember_renderer_identity(known, 101, extra))
        self.assertTrue(gpu_evidence.remember_renderer_identity(known, 101, self.valid))
        result, opened, sent = self.cleanup(extra, self.valid)
        self.assertTrue(result['success'])
        self.assertEqual((opened, sent), (1, 1))

    def test_invalid_pid_or_non_mapping_identity_fails_closed(self):
        for pid in (True, 0, -1, '101'):
            with self.subTest(pid_type=type(pid).__name__):
                known = {}
                self.assertFalse(gpu_evidence.remember_renderer_identity(known, pid, self.valid))
                self.assertEqual(known, {})
                with patch.object(gpu_evidence.os, 'pidfd_open', create=True) as opened, \
                     patch.object(gpu_evidence.signal, 'pidfd_send_signal', create=True) as send:
                    result = stop_renderer_processes({pid: self.valid}, '/synthetic/renderer', 49155, 0)
                    self.assertFalse(result['success'])
                    self.assertEqual(result['targets'][0]['status'], 'unconfirmed')
                    opened.assert_not_called()
                    send.assert_not_called()
        self.assertFalse(gpu_evidence.remember_renderer_identity({}, 101, None))
        self.assertFalse(gpu_evidence.remember_renderer_identity({101: None}, 101, self.valid))
        result, opened, sent = self.cleanup(None, self.valid)
        self.assertFalse(result['success'])
        self.assertEqual((opened, sent), (0, 0))

    def test_optional_digest_must_be_valid_and_match_if_present(self):
        digest = sha256(TOKEN.encode('ascii')).hexdigest()
        marked = dict(self.valid, launch_token_sha256=digest)
        for value in (None, '', 'f' * 63, 'F' * 64, 'g' * 64, True, 4):
            invalid = dict(self.valid, launch_token_sha256=value)
            with self.subTest(value_type=type(value).__name__):
                self.assertFalse(gpu_evidence.remember_renderer_identity({}, 101, invalid))
                self.assertEqual(self.cleanup(invalid, invalid)[2], 0)
                self.assertEqual(self.cleanup(self.valid, invalid)[2], 0)
        other = dict(self.valid, launch_token_sha256='f' * 64)
        for prior, current in ((self.valid, marked), (marked, self.valid), (marked, other)):
            with self.subTest(pair='mismatch'):
                self.assertFalse(gpu_evidence.remember_renderer_identity({101: prior}, 101, current))
                self.assertEqual(self.cleanup(prior, current)[2], 0)
        self.assertTrue(gpu_evidence.remember_renderer_identity({101: marked}, 101, marked))
        self.assertEqual(self.cleanup(marked, marked)[2], 1)

    def test_explicit_token_requires_both_matching_token_digests(self):
        digest = sha256(TOKEN.encode('ascii')).hexdigest()
        marked = dict(self.valid, launch_token_sha256=digest)
        other = dict(self.valid, launch_token_sha256='f' * 64)
        for prior, current, token in ((self.valid, self.valid, TOKEN), (marked, self.valid, TOKEN),
                                      (marked, other, TOKEN), (other, other, TOKEN), (marked, marked, 'bad')):
            with self.subTest(case='invalid'):
                result, _, sent = self.cleanup(prior, current, token)
                self.assertFalse(result['success'])
                self.assertEqual(sent, 0)
        result, _, sent = self.cleanup(marked, marked, TOKEN)
        self.assertTrue(result['success'])
        self.assertEqual(sent, 1)


if __name__ == '__main__':
    unittest.main()
