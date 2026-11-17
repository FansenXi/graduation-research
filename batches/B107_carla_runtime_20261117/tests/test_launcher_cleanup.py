"""Synthetic process-table tests: no real processes, Docker, GPU, or signals."""
import copy
import signal
import unittest
from unittest.mock import patch

from trajectory_game.client_results import validate_summary
from trajectory_game.process_lifecycle import (LinuxProcessOps, capture_baseline,
                                                cleanup_clients, final_resource_check)

TOKEN = 'a' * 32
UUID = 'GPU-' + '0' * 8 + '-' + '0' * 4 + '-' + '4' + '0' * 3 + '-' + '8' + '0' * 3 + '-' + '0' * 12
PORTS = [49152, 49153, 49154]


def ident(pid, ticks=200, inode=1):
    return {'pid': pid, 'start_ticks': ticks, 'executable_device': 2,
            'executable_inode': inode, 'executable_path': '/bin/python'}


class FakeOps:
    def __init__(self, rows):
        self.rows = copy.deepcopy(rows)
        self.sent = []
        self.closed = []
        self.changed = {}
        self.already_exited = set()
        self.never_exit = set()
        self.busy_ports = set()
        self.gpu_value = {'gpu_uuid': UUID, 'memory_used_mib': 0, 'utilization_percent': 0, 'pids': []}
        self.inventory_error = False
        self.gpu_error = False

    def list_pids(self, _container):
        if self.inventory_error:
            raise OSError('container unavailable')
        return sorted(self.rows)

    def identity(self, pid):
        return copy.deepcopy(self.rows[pid]['identity'])

    def observe(self, pid, _token):
        result = copy.deepcopy(self.rows[pid])
        if pid in self.changed:
            self.changed[pid] -= 1
            if self.changed[pid] <= 0:
                result['identity']['start_ticks'] += 1
        return result

    def open_pidfd(self, pid):
        if pid in self.already_exited:
            raise ProcessLookupError('already gone')
        return pid

    def exited(self, fd, _timeout):
        return fd not in self.rows

    def send(self, fd, sig):
        self.sent.append((fd, sig))
        if fd not in self.never_exit:
            self.rows.pop(fd, None)

    def close(self, fd):
        self.closed.append(fd)

    def gpu(self, _uuid):
        if self.gpu_error:
            raise OSError('NVML unavailable')
        return copy.deepcopy(self.gpu_value)

    def check_port(self, port):
        if port in self.busy_ports:
            raise OSError('port unavailable')


class LifecycleTests(unittest.TestCase):
    def baseline(self, ops):
        return capture_baseline('container', TOKEN, ops=ops)

    def test_baseline_marker_conflicts_are_never_signalled_or_accepted(self):
        for marker in ('client', 'run_nonclient', 'external_marked', 'ambiguous', 'unreadable'):
            with self.subTest(marker=marker):
                ops = FakeOps({1: {'identity': ident(1, 100), 'marker': 'unmarked'}})
                baseline = self.baseline(ops)
                ops.rows[1]['marker'] = marker  # PID and executable identity are unchanged.
                cleaned = cleanup_clients('container', baseline, TOKEN, 190, ops=ops)
                checked = final_resource_check('container', baseline, UUID, PORTS, TOKEN, ops=ops)
                self.assertFalse(cleaned['success'])
                self.assertFalse(checked['success'])
                self.assertEqual(cleaned['unknown'][0]['reason'], 'baseline_marker_conflict')
                self.assertEqual(checked['unknown'][0]['reason'], 'baseline_marker_conflict')
                self.assertEqual(ops.sent, [])
                with self.assertRaises(ValueError):
                    self.baseline(ops)

    def test_client_children_are_cleaned_without_signalling_renderer_foreign_or_unknown(self):
        ops = FakeOps({1: {'identity': ident(1, 100), 'marker': 'unmarked'}})
        baseline = self.baseline(ops)
        ops.rows.update({
            101: {'identity': ident(101), 'marker': 'client'},
            102: {'identity': ident(102, inode=9), 'marker': 'client'},  # different executable
            103: {'identity': ident(103), 'marker': 'run_nonclient'},
            104: {'identity': ident(104), 'marker': 'external_marked'},
            105: {'identity': ident(105), 'marker': 'unreadable'},
        })
        result = cleanup_clients('container', baseline, TOKEN, 190, ops=ops)
        self.assertEqual(ops.sent, [(101, signal.SIGTERM), (102, signal.SIGTERM)])
        self.assertEqual([r['status'] for r in result['targets']], ['exited', 'exited'])
        self.assertEqual(result['unknown'], [{'pid': 105, 'reason': 'unreadable'}])
        self.assertFalse(result['success'])
        self.assertEqual(set(ops.rows), {1, 103, 104, 105})

    def test_pid_reuse_and_marker_change_cannot_receive_a_signal(self):
        ops = FakeOps({1: {'identity': ident(1, 100), 'marker': 'unmarked'}})
        baseline = self.baseline(ops)
        ops.rows[101] = {'identity': ident(101), 'marker': 'client'}
        ops.changed[101] = 2  # first observation is valid; identity changes after pidfd_open
        result = cleanup_clients('container', baseline, TOKEN, 190, ops=ops)
        self.assertFalse(result['success'])
        self.assertEqual(result['targets'][0]['status'], 'unconfirmed')
        self.assertEqual(ops.sent, [])
        self.assertEqual(ops.closed, [101])

    def test_recheck_before_kill_and_already_exited(self):
        ops = FakeOps({1: {'identity': ident(1, 100), 'marker': 'unmarked'}})
        baseline = self.baseline(ops)
        ops.rows.update({101: {'identity': ident(101), 'marker': 'client'},
                         102: {'identity': ident(102), 'marker': 'client'}})
        ops.never_exit.add(101)
        ops.changed[101] = 3  # changes only after TERM, before KILL
        ops.already_exited.add(102)
        result = cleanup_clients('container', baseline, TOKEN, 190, ops=ops)
        self.assertEqual(ops.sent, [(101, signal.SIGTERM)])
        self.assertEqual([x['status'] for x in result['targets']], ['unconfirmed', 'already_exited'])
        self.assertFalse(result['success'])

    def test_final_check_distinguishes_residual_external_unknown_and_busy_resources(self):
        ops = FakeOps({1: {'identity': ident(1, 100), 'marker': 'unmarked'}})
        baseline = self.baseline(ops)
        clean = final_resource_check('container', baseline, UUID, PORTS, TOKEN, ops=ops)
        self.assertTrue(clean['success'])
        ops.rows.update({101: {'identity': ident(101), 'marker': 'client'},
                         102: {'identity': ident(102), 'marker': 'external_marked'},
                         103: {'identity': ident(103), 'marker': 'ambiguous'}})
        ops.gpu_value = {'gpu_uuid': UUID, 'memory_used_mib': 5, 'utilization_percent': 0,
                         'pids': [101, 102, 103, 999]}
        ops.busy_ports.add(PORTS[1])
        checked = final_resource_check('container', baseline, UUID, PORTS, TOKEN, ops=ops)
        self.assertFalse(checked['success'])
        self.assertEqual([x['pid'] for x in checked['run_marked']], [101])
        self.assertEqual([x['pid'] for x in checked['external']], [102])
        self.assertEqual([x['pid'] for x in checked['unknown']], [103])
        self.assertEqual([x['category'] for x in checked['gpu']['pid_classification']],
                         ['run_marked', 'external', 'unknown', 'outside_container_snapshot'])
        self.assertFalse(checked['ports'][1]['available'])
        self.assertEqual(ops.sent, [])

    def test_missing_container_or_gpu_evidence_fails_closed(self):
        ops = FakeOps({1: {'identity': ident(1, 100), 'marker': 'unmarked'}})
        baseline = self.baseline(ops)
        ops.inventory_error = ops.gpu_error = True
        result = final_resource_check('container', baseline, UUID, PORTS, TOKEN, ops=ops)
        self.assertFalse(result['success'])
        self.assertEqual(len(result['errors']), 2)
        self.assertEqual(ops.sent, [])

    def test_marker_parsing_requires_one_exact_token_and_role(self):
        class ProcPath:
            data = b''
            def __init__(self, _): pass
            def __truediv__(self, _): return self
            def read_bytes(self): return self.data
        ops = LinuxProcessOps()
        with patch('trajectory_game.process_lifecycle.Path', ProcPath), \
             patch.object(ops, 'identity', return_value=ident(101)):
            ProcPath.data = b'TRAJECTORY_LAUNCH_TOKEN=' + TOKEN.encode() + b'\0TRAJECTORY_PROCESS_ROLE=client\0'
            self.assertEqual(ops.observe(101, TOKEN)['marker'], 'client')
            ProcPath.data += b'TRAJECTORY_PROCESS_ROLE=client\0'
            self.assertEqual(ops.observe(101, TOKEN)['marker'], 'ambiguous')
            ProcPath.data = b'TRAJECTORY_LAUNCH_TOKEN=' + TOKEN.encode() + b'\0'
            self.assertEqual(ops.observe(101, TOKEN)['marker'], 'run_nonclient')
            ProcPath.data = b'TRAJECTORY_LAUNCH_TOKEN=' + b'b' * 32 + b'\0TRAJECTORY_PROCESS_ROLE=client\0'
            self.assertEqual(ops.observe(101, TOKEN)['marker'], 'external_marked')


class SummaryTests(unittest.TestCase):
    def test_registered_legacy_shapes_are_execution_only(self):
        protocol = {'scenarios': [{'name': 'c'}, {'name': 'd'}]}
        b096 = {'status': 'passed', 'backend': 'carla', 'cases': [
            {'name': name, 'result': {'episode_id': name}, 'fault': None} for name in ('c', 'd')]}
        cli = {'status': 'passed', 'episodes': [{'episode_id': 'one'}], 'fault': None}
        method = {'completed': 2, 'expected': 2, 'episodes': [{}, {}]}
        for summary in (b096, cli, method):
            with self.subTest(summary=summary):
                result = validate_summary(summary, protocol)
                self.assertEqual(result['execution_status'], 'passed')
                self.assertEqual(result['diagnostic_status'], 'not_reported')
                self.assertFalse(result['formal_pair_verified'])
        b096['cases'][0]['fault'] = {'message': 'failure'}
        with self.assertRaises(ValueError):
            validate_summary(b096, protocol)

    def test_b103_requires_matching_observed_status_and_unverified_flags(self):
        arms = ['hold', 'gentle_deceleration']
        protocol = {'arms': arms, 'branch_frame': 77, 'pedestrian_start_frame': 197,
                    'timeout_frames': 240, 'clock': {'physics_step_ns': 50000000},
                    'pedestrian_execution': {'activation_delay_frames': 5, 'readback_deadline_frames': 10,
                        'motion_window_steps': 20, 'min_control_speed_mps': 0.1,
                        'min_actual_speed_mps': 0.1, 'min_displacement_m': 0.1}}
        checks = {key: True for key in ('speed_window', 'position', 'lateral', 'heading',
                                        'pedestrian_stationary', 'pedestrian_wait_intent', 'no_contacts')}
        def case(arm):
            artifact = {'last_world_frame': 240, 'steps_rows': 241, 'steps': 'steps.jsonl',
                        'backend': 'carla', 'steps_sha256': 'a' * 64,
                        'cleanup': {'errors': [], 'world_ticks_requested': 0,
                                    'owned_actor_ids': ['ego', 'ped_01'],
                                    'destroyed_actor_ids': ['ego', 'ped_01']}}
            record = {'episode_id': arm, 'fault': None, 'frame_count': 241,
                      'task_outcome': 'timeout', 'clock': {'physics_step_ns': 50000000},
                      'artifact_manifest': artifact}
            runner = copy.deepcopy(record)
            runner['artifact_manifest'].pop('steps_rows')
            runner['artifact_manifest'].pop('steps_sha256')
            terminal = {'status': 'passed', 'reason': 'timeout', 'last_frame': 240,
                        'frame_count': 241, 'steps_sha256': 'a' * 64}
            return {'arm': arm, 'cleanup_confirmed': True, 'summary': record,
                    'runner_summary': runner, 'summary_validation': {'status': 'passed', 'terminal': terminal}}
        summary = {'schema': 'b103_carla_pilot_summary.v1', 'status': 'passed',
                   'execution_status': 'completed', 'pair_diagnostic_status': 'observed_unauthenticated',
                   'cases': [case(arm) for arm in arms],
                   'pair_diagnostic': {'status': 'observed_unauthenticated', 'formal_pair_verified': False,
                        'preset_nonresponse_diagnostic': 'same_intent_sequence',
                        'first_command_difference_frame': 77, 'first_readback_difference_frame': 78,
                        'pedestrian_position_difference_max_m': 0.1,
                        'preset_intent_common_last_frame': 239,
                        'windows': {arm: {'status': 'passed', 'checks': dict(checks), 'contact_events': 0} for arm in arms},
                        'contacts': {arm: {'status': 'none', 'observed_kinds': [], 'terminal_reason': 'timeout'} for arm in arms},
                        'arms': {arm: {'frames': 241, 'terminal_reason': 'timeout',
                                       'first_pedestrian_proceed_proposal_frame': 200,
                                       'first_pedestrian_movement_frame': 206} for arm in arms},
                        'pedestrian_execution': {arm: {'status': 'passed', 'reason': 'criteria_met',
                            'actor_id': 'ped_01', 'proceed_proposal_frame': 200,
                            'proceed_intent_id': 'ped_01.intent.1', 'activation_frame': 205,
                            'activation_intent_id': 'ped_01.intent.1', 'command_frame': 205,
                            'command_id': 'ped_01.control.205', 'command_intent_id': 'ped_01.intent.1',
                            'readback_frame': 206, 'readback_command_id': 'ped_01.control.205',
                            'readback_speed_mps': 0.125, 'window_first_frame': 206,
                            'window_last_frame': 226, 'observed_through_frame': 226,
                            'peak_speed_mps': 1.0, 'max_displacement_m': 0.1,
                            'terminal_reason': 'timeout'} for arm in arms},
                        'terminal_evidence': {arm: {'status': 'passed', 'reason': 'timeout', 'last_frame': 240,
                                                    'frame_count': 241, 'steps_sha256': 'a' * 64} for arm in arms}},
                   'formal_pair_verified': False, 'research_effect_measured': False}
        self.assertEqual(validate_summary(summary, protocol)['diagnostic_status'], 'observed_unauthenticated')
        boundary = copy.deepcopy(summary)
        for item in boundary['pair_diagnostic']['pedestrian_execution'].values():
            item.update(command_frame=214, readback_frame=215, window_first_frame=215,
                        window_last_frame=235, observed_through_frame=235,
                        command_id='ped_01.control.214', readback_command_id='ped_01.control.214')
        self.assertEqual(validate_summary(boundary, protocol)['diagnostic_status'], 'observed_unauthenticated')
        for field, value in [('status', 'failed'), ('execution_status', 'failed'),
                             ('pair_diagnostic_status', 'unknown'), ('formal_pair_verified', True),
                             ('research_effect_measured', True)]:
            wrong = copy.deepcopy(summary); wrong[field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_summary(wrong, protocol)
        wrong = copy.deepcopy(summary); wrong['pair_diagnostic']['status'] = 'failed'
        with self.assertRaises(ValueError):
            validate_summary(wrong, protocol)
        def disagreeing_intent(x):
            item = x['pair_diagnostic']['pedestrian_execution']['gentle_deceleration']
            item.update(proceed_intent_id='ped_01.intent.2', activation_intent_id='ped_01.intent.2',
                        command_intent_id='ped_01.intent.2')

        def disagreeing_proposal(x):
            item = x['pair_diagnostic']['pedestrian_execution']['gentle_deceleration']
            item.update(proceed_proposal_frame=201, activation_frame=206, command_frame=206,
                        readback_frame=207, window_first_frame=207, window_last_frame=227,
                        observed_through_frame=227)
            x['pair_diagnostic']['arms']['gentle_deceleration']['first_pedestrian_proceed_proposal_frame'] = 201

        def incomplete_window_at_terminal(x):
            case = x['cases'][0]
            for item in (case['runner_summary'], case['summary']):
                item.update(frame_count=220, task_outcome='complete')
                item['artifact_manifest']['last_world_frame'] = 219
            case['summary']['artifact_manifest']['steps_rows'] = 220
            for terminal in (case['summary_validation']['terminal'],
                             x['pair_diagnostic']['terminal_evidence']['hold']):
                terminal.update(reason='complete', frame_count=220, last_frame=219)
            x['pair_diagnostic']['contacts']['hold']['terminal_reason'] = 'complete'
            x['pair_diagnostic']['arms']['hold'].update(frames=220, terminal_reason='complete')
            x['pair_diagnostic']['pedestrian_execution']['hold']['terminal_reason'] = 'complete'
            x['pair_diagnostic']['preset_intent_common_last_frame'] = 218

        mutations = [
            lambda x: x.pop('cases'),
            lambda x: x['cases'][1].update(arm='hold'),
            lambda x: x['cases'][0].pop('runner_summary'),
            lambda x: x['cases'][0].pop('summary_validation'),
            lambda x: x['cases'][0]['summary_validation'].update(status='failed'),
            lambda x: x['cases'][0]['summary_validation']['terminal'].update(steps_sha256='b' * 64),
            lambda x: x['cases'][0]['runner_summary'].update(frame_count=240),
            lambda x: x['cases'][0]['runner_summary'].update(frame_count=241.0),
            lambda x: (x['cases'][0]['runner_summary'].update(signed_zero=-0.0),
                       x['cases'][0]['summary'].update(signed_zero=0.0)),
            lambda x: x['cases'][0]['runner_summary'].pop('fault'),
            lambda x: x['cases'][0]['runner_summary']['artifact_manifest']['cleanup'].update(errors=['bad']),
            lambda x: x['cases'][0]['summary']['artifact_manifest'].update(unapproved='value'),
            lambda x: x['cases'][0]['summary']['artifact_manifest'].pop('steps_rows'),
            lambda x: x['cases'][0]['summary']['artifact_manifest'].update(steps_rows=241.0),
            lambda x: x['cases'][0]['summary'].update(fault={'message': 'failure'}),
            lambda x: x['cases'][0].update(cleanup_confirmed=False),
            lambda x: x['cases'][0]['summary']['artifact_manifest']['cleanup'].update(destroyed_actor_ids=[]),
            lambda x: x['pair_diagnostic']['windows']['hold']['checks'].pop('speed_window'),
            lambda x: x['pair_diagnostic']['contacts']['hold'].update(status='contact'),
            lambda x: x['pair_diagnostic'].update(first_command_difference_frame=76),
            lambda x: x['pair_diagnostic'].update(first_readback_difference_frame=77),
            lambda x: x['pair_diagnostic'].update(pedestrian_position_difference_max_m=10**400),
            lambda x: x['pair_diagnostic']['terminal_evidence']['hold'].update(frame_count=240),
            lambda x: x['pair_diagnostic']['terminal_evidence']['hold'].update(steps_sha256='b' * 64),
            lambda x: x['pair_diagnostic']['arms']['hold'].update(terminal_reason='complete'),
            lambda x: x['pair_diagnostic'].pop('terminal_evidence'),
            lambda x: x['pair_diagnostic'].pop('pedestrian_execution'),
            lambda x: x['pair_diagnostic']['pedestrian_execution'].pop('hold'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(status='not_observed'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(unregistered='value'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(reason='missing_motion'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(actor_id='ped_02'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(proceed_proposal_frame=196),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(proceed_proposal_frame=True),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(proceed_proposal_frame=240),
            lambda x: x['pair_diagnostic']['arms']['hold'].update(first_pedestrian_proceed_proposal_frame=201),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(activation_frame=206),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(command_frame=204),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(readback_frame=207),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(command_frame=215, readback_frame=216),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(activation_intent_id='other'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(command_intent_id='other'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(readback_command_id='other'),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(window_first_frame=207),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(window_last_frame=225),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(observed_through_frame=225),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(readback_speed_mps=0.1),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(peak_speed_mps=0.1),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(max_displacement_m=0.099),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(max_displacement_m=float('nan')),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(max_displacement_m=10**400),
            lambda x: x['pair_diagnostic']['pedestrian_execution']['hold'].update(terminal_reason='complete'),
            lambda x: x['pair_diagnostic']['arms']['hold'].update(first_pedestrian_movement_frame=None),
            lambda x: x['pair_diagnostic'].update(preset_intent_common_last_frame=238),
            disagreeing_intent,
            disagreeing_proposal,
            incomplete_window_at_terminal,
        ]
        for mutate in mutations:
            wrong = copy.deepcopy(summary); mutate(wrong)
            with self.subTest(mutation=mutate), self.assertRaises(ValueError):
                validate_summary(wrong, protocol)
        for change in (
            lambda x: x.pop('pedestrian_execution'),
            lambda x: x['pedestrian_execution'].update(readback_deadline_frames=11),
            lambda x: x['pedestrian_execution'].update(unregistered='value'),
            lambda x: x['pedestrian_execution'].update(min_actual_speed_mps=float('inf')),
            lambda x: x['clock'].update(physics_step_ns=100000000),
        ):
            wrong_protocol = copy.deepcopy(protocol); change(wrong_protocol)
            with self.subTest(protocol_change=change), self.assertRaises(ValueError):
                validate_summary(summary, wrong_protocol)
        with self.assertRaises(ValueError):
            validate_summary({'schema': 'future', 'status': 'passed'}, {})
        with self.assertRaises(ValueError):
            validate_summary({'schema': 'future', 'status': 'passed', 'episodes': [{}], 'fault': None}, {})


if __name__ == '__main__':
    unittest.main()
