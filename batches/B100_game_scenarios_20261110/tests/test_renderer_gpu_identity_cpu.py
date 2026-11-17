"""Synthetic container and NVML records for CARLA renderer attribution."""
import unittest
from types import SimpleNamespace as NS
from unittest.mock import patch

from trajectory_game.gpu_evidence import (parse_renderer_process, capture_renderer_os_identity,
                                          remember_renderer_identity, stop_renderer_processes)


GPU = ('GPU-' + '0' * 8 + '-' + '0' * 4 + '-' + '4' + '0' * 3 + '-' + '8' + '0' * 3 + '-' + '0' * 12)
EXECUTABLE = '/opt/CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping'
TOP = '''PID PPID COMMAND
101 5 /opt/CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping CarlaUE4 -RenderOffScreen -carla-rpc-port=49155
102 5 python unrelated.py -carla-rpc-port=49155
103 5 /opt/CarlaUE4-Linux-Shipping CarlaUE4 -carla-rpc-port=9999
'''


def xml(gpu=GPU, pids=(101,)):
    processes = ''.join(f'<process_info><pid>{pid}</pid><type>C+G</type></process_info>' for pid in pids)
    return f'<nvidia_smi_log><gpu><uuid>{gpu}</uuid><processes>{processes}</processes></gpu></nvidia_smi_log>'


class RendererGpuIdentityTests(unittest.TestCase):
    def test_matching_carla_executable_and_rpc_port_are_retained(self):
        records = parse_renderer_process(TOP, xml(pids=(101, 102, 103)), 49155, GPU, EXECUTABLE)
        self.assertEqual(len(records), 1)
        self.assertEqual((records[0]['pid'], records[0]['ppid'], records[0]['gpu_uuid']), (101, 5, GPU))
        self.assertEqual(records[0]['executable'], 'CarlaUE4-Linux-Shipping')
        self.assertIn('-carla-rpc-port=49155', records[0]['command'].split())

    def test_unrelated_process_or_wrong_port_cannot_supply_identity(self):
        self.assertEqual(parse_renderer_process(TOP, xml(pids=(102, 103)), 49155, GPU, EXECUTABLE), [])
        self.assertEqual(parse_renderer_process(TOP, xml(), 49156, GPU, EXECUTABLE), [])
        impostor = 'PID PPID COMMAND\n101 1 /tmp/CarlaUE4-unrelated -carla-rpc-port=49155\n'
        self.assertEqual(parse_renderer_process(impostor, xml(), 49155, GPU, EXECUTABLE), [])
        duplicate = 'PID PPID COMMAND\n101 1 ' + EXECUTABLE + ' -carla-rpc-port=49155 -carla-rpc-port=49156\n'
        self.assertEqual(parse_renderer_process(duplicate, xml(), 49155, GPU, EXECUTABLE), [])

    def test_wrong_gpu_and_invalid_inventory_fail(self):
        with self.assertRaisesRegex(RuntimeError, 'outside'):
            parse_renderer_process(TOP, xml(gpu='GPU-other'), 49155, GPU, EXECUTABLE)
        with self.assertRaises(ValueError):
            parse_renderer_process('PID PPID COMMAND\ninvalid entry', xml(), 49155, GPU, EXECUTABLE)
        with self.assertRaises(ValueError):
            parse_renderer_process(TOP, xml(), True, GPU, EXECUTABLE)

    def test_process_birth_executable_and_listener_must_match(self):
        stat = '101 (CarlaUE4) ' + ' '.join(['S'] + ['0'] * 18 + ['200'])
        tcp = 'header\n0: 0100007F:C003 00000000:0000 0A 0:0 0:0 0 1000 0 81234\n'
        values = {'/proc/101/stat': stat, '/proc/101/net/tcp': tcp,
                  '/proc/101/net/tcp6': 'header\n'}
        links = {'/proc/101/exe': EXECUTABLE, '/proc/101/fd/7': 'socket:[81234]'}
        actual_inode = [3]

        class FakePath:
            def __init__(self, value):
                self.value = str(value)

            def __truediv__(self, part):
                return FakePath(self.value.rstrip('/') + '/' + str(part))

            def __str__(self):
                return self.value

            def read_text(self):
                return values[self.value]

            def read_bytes(self):
                return (EXECUTABLE + '\0-carla-rpc-port=49155\0').encode()

            def stat(self):
                return NS(st_dev=2, st_ino=actual_inode[0] if self.value == '/proc/101/exe' else 3)

            def iterdir(self):
                return iter([FakePath('/proc/101/fd/7')])

        with patch('trajectory_game.gpu_evidence.Path', FakePath), \
             patch('trajectory_game.gpu_evidence.os.readlink', side_effect=lambda p: links[str(p)]):
            result = capture_renderer_os_identity(101, EXECUTABLE, 49155, 199)
            self.assertEqual(result['rpc_listening_socket_inodes'], ['81234'])
            self.assertEqual(result['process_start_ticks'], 200)
            with self.assertRaisesRegex(ValueError, 'predates'):
                capture_renderer_os_identity(101, EXECUTABLE, 49155, 201)
            actual_inode[0] = 4
            with self.assertRaisesRegex(ValueError, 'executable identity'):
                capture_renderer_os_identity(101, EXECUTABLE, 49155, 199)
            actual_inode[0] = 3
            links['/proc/101/fd/7'] = 'socket:[99999]'
            with self.assertRaisesRegex(ValueError, 'listening socket'):
                capture_renderer_os_identity(101, EXECUTABLE, 49155, 199)

    def test_cleanup_signals_only_the_same_observed_process(self):
        prior = {'process_start_ticks': 200, 'minimum_start_ticks': 199, 'executable_path': EXECUTABLE,
                 'executable_device': 2, 'executable_inode': 3}
        class Poll:
            def register(self, fd, event):
                self.fd = fd

            def poll(self, timeout):
                return [] if timeout == 0 else [(self.fd, 1)]

        with patch('trajectory_game.gpu_evidence.os.pidfd_open', return_value=77, create=True), \
             patch('trajectory_game.gpu_evidence.os.close') as close_fd, \
             patch('trajectory_game.gpu_evidence.select.poll', return_value=Poll(), create=True), \
             patch('trajectory_game.gpu_evidence.select.POLLIN', 1, create=True), \
             patch('trajectory_game.gpu_evidence.signal.pidfd_send_signal', create=True) as send, \
             patch('trajectory_game.gpu_evidence.capture_renderer_start_identity', return_value=prior):
            result = stop_renderer_processes({101: prior}, EXECUTABLE, 49155, 199)
            self.assertTrue(result['success'])
            self.assertEqual(result['targets'][0]['status'], 'exited')
            self.assertEqual(send.call_count, 1)
            close_fd.assert_called_once_with(77)

        changed = dict(prior, process_start_ticks=201)
        with patch('trajectory_game.gpu_evidence.os.pidfd_open', return_value=77, create=True), \
             patch('trajectory_game.gpu_evidence.os.close'), \
             patch('trajectory_game.gpu_evidence.select.poll', return_value=Poll(), create=True), \
             patch('trajectory_game.gpu_evidence.select.POLLIN', 1, create=True), \
             patch('trajectory_game.gpu_evidence.signal.pidfd_send_signal', create=True) as send, \
             patch('trajectory_game.gpu_evidence.capture_renderer_start_identity', return_value=changed):
            result = stop_renderer_processes({101: prior}, EXECUTABLE, 49155, 199)
            self.assertFalse(result['success'])
            self.assertEqual(result['targets'][0]['status'], 'unconfirmed')
            send.assert_not_called()

        class InvalidPoll(Poll):
            def poll(self, timeout):
                return [(self.fd, 32)]

        with patch('trajectory_game.gpu_evidence.os.pidfd_open', return_value=77, create=True), \
             patch('trajectory_game.gpu_evidence.os.close'), \
             patch('trajectory_game.gpu_evidence.select.poll', return_value=InvalidPoll(), create=True), \
             patch('trajectory_game.gpu_evidence.select.POLLIN', 1, create=True), \
             patch('trajectory_game.gpu_evidence.signal.pidfd_send_signal', create=True) as send:
            result = stop_renderer_processes({101: prior}, EXECUTABLE, 49155, 199)
            self.assertFalse(result['success'])
            self.assertIn('invalid', result['targets'][0]['error'])
            send.assert_not_called()

    def test_pid_reuse_keeps_the_first_observed_identity(self):
        first = {'process_start_ticks': 200, 'executable_path': EXECUTABLE,
                 'executable_device': 2, 'executable_inode': 3}
        known = {}
        self.assertTrue(remember_renderer_identity(known, 101, first))
        self.assertFalse(remember_renderer_identity(known, 101, dict(first, process_start_ticks=245)))
        self.assertEqual(known[101], first)


if __name__ == '__main__':
    unittest.main()
