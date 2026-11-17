"""Launch-marker ownership checks; all processes and signals are synthetic."""

import unittest
from unittest.mock import patch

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


if __name__ == '__main__':
    unittest.main()
