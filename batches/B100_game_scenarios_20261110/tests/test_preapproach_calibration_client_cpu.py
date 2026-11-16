"""Synthetic ordering and failure checks for the calibration batch client."""
import json
import ast
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import traceback
import unittest

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
import preapproach_calibration_client as client
import preapproach_calibration_dispatch as dispatch


def fixture(root):
    source = root / 'source'
    package = source / 'trajectory_game'
    package.mkdir(parents=True)
    (package / 'one.py').write_text('one = 1\n', encoding='utf-8')
    mapping = {'one.py': client._digest((package / 'one.py').read_bytes())}
    runtime = {'commit': 'a' * 40, 'files': mapping, 'manifest_sha256': client._digest(client._canonical(mapping))}
    manifest = {'schema_version': 'b100.preapproach_calibration_manifest.v3', 'carla_quality': 'Epic',
                'carla_version': '0.9.15', 'gpu_index': 4, 'gpu_uuid': client.GPU,
                'server': '10.128.131.169', 'rpc_port': 22600, 'physics_step_ns': 50_000_000,
                'runtime_source': runtime, 'runs': []}
    for number in range(14):
        run_id = f'case_{number:02d}'
        config = {'episodes': [{'episode_id': run_id, 'seed': 1001}], 'carla_quality': 'Epic',
                  'clock': {'physics_step_ns': 50_000_000},
                  'scene': {'warmup_frames': 0, 'timeout_frames': 120, 'family': 'pedestrian_cross',
                            'actors': [{'actor_id': 'ego'}, {'actor_id': 'ped_01', 'behavior': {'kind': 'rule'}}]},
                  'resources': {'backend': 'carla', 'server': '10.128.131.169', 'gpu_index': 4,
                                'gpu_uuid': client.GPU, 'rpc_port': 22600,
                                'client_container': 'calibration_container', 'capture_initial_actor_geometry': True},
                  'source_manifest': {'runtime_source_commit': runtime['commit'],
                                      'runtime_source_manifest_sha256': runtime['manifest_sha256']}}
        path = source / f'configs/preapproach_calibration_v3/{run_id}.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = json.dumps(config).encode('utf-8')
        path.write_bytes(raw)
        manifest['runs'].append({'run_id': run_id, 'seed': 1001,
                                 'config': f'configs/preapproach_calibration_v3/{run_id}.json',
                                 'config_sha256': client._digest(raw),
                                 'batch_output_relative': 'cases/' + run_id, 'audit_input_relative': run_id})
    launch = {'baseline_protocol': manifest, 'quality': 'Epic', 'simulation_dt_s': .05,
              'require_renderer_process_identity': True, 'client_container': 'calibration_container'}
    return source, manifest, launch


def fake_cli(calls, *, spawn_failure=None, cleanup_failure=None, inconsistent_cleanup=None, terminal_conflict=None):
    def invoke(args):
        target = Path(args[args.index('--out') + 1])
        run_id = target.name
        calls.append(run_id)
        target.mkdir(parents=True)
        fault = ({'stage': 'world_reset', 'message': 'Spawn failed because of collision at spawn position'}
                 if run_id == spawn_failure else None)
        cleanup = {'errors': ['incomplete'] if run_id == cleanup_failure else [],
                   'owned_actor_ids': ['1', '2'], 'destroyed_actor_ids': ['1', '2'], 'world_ticks_requested': 0}
        result = {'status': 'failed' if fault else 'passed', 'fault': fault,
                  'episodes': [{'episode_id': run_id, 'fault': fault, 'artifact_manifest': {'cleanup': cleanup}}]}
        if run_id == terminal_conflict:
            result['status'] = 'failed'
        record = {'status': 'passed', 'requested_world_tick': False, 'errors': [],
                  'owned_actor_ids': [1, 2], 'remaining_actor_ids': [],
                  'absence_rpc': {'1': 'unable to destroy actor: not found', '2': 'unable to destroy actor: not found'}}
        if run_id == inconsistent_cleanup:
            record['absence_rpc'] = {}
        (target / run_id).mkdir()
        (target / run_id / 'carla_cleanup.json').write_text(json.dumps(record), encoding='utf-8')
        (target / run_id / 'carla_world.json').write_text(json.dumps({'actor_ids': {'ego': 1, 'ped_01': 2}}), encoding='utf-8')
        (target / 'pilot_summary.json').write_text(json.dumps(result), encoding='utf-8')
        return int(fault is not None)
    return invoke


class CalibrationClientTests(unittest.TestCase):
    def test_timeout_allows_bounded_slow_cleanup_and_reports_forced_stop(self):
        tree = ast.parse(dispatch.REMOTE)
        functions = [item for item in tree.body if isinstance(item, ast.FunctionDef)
                     and item.name in ('stop_launcher', 'wait_launcher')]
        isolated = ast.fix_missing_locations(ast.Module(body=functions, type_ignores=[]))
        namespace = {'subprocess': subprocess, 'signal': signal}
        exec(compile(isolated, '<synthetic supervisor>', 'exec'), namespace)

        class Child:
            def __init__(self, force):
                self.force = force
                self.timeouts = []
                self.signals = []
                self.killed = False
                self.finished = False

            def poll(self):
                return 0 if self.finished else None

            def wait(self, timeout=None):
                self.timeouts.append(timeout)
                if len(self.timeouts) == 1 or (self.force and len(self.timeouts) == 2):
                    raise subprocess.TimeoutExpired('synthetic launcher', timeout)
                self.finished = True
                return 0

            def send_signal(self, value):
                self.signals.append(value)

            def kill(self):
                self.killed = True

        slow = Child(force=False)
        self.assertEqual(namespace['wait_launcher'](slow), (None, False, True))
        self.assertEqual(slow.timeouts, [5400, 180])
        self.assertEqual(slow.signals, [signal.SIGTERM])
        self.assertFalse(slow.killed)
        forced = Child(force=True)
        self.assertEqual(namespace['wait_launcher'](forced), (None, True, True))
        self.assertTrue(forced.killed)
        self.assertEqual(forced.timeouts, [5400, 180, 30])

    def test_supervisor_exception_recovers_started_child_and_preserves_error(self):
        tree = ast.parse(dispatch.REMOTE)
        functions = [item for item in tree.body if isinstance(item, ast.FunctionDef)
                     and item.name in ('stop_launcher', 'recover_launcher')]
        isolated = ast.fix_missing_locations(ast.Module(body=functions, type_ignores=[]))
        namespace = {'subprocess': subprocess, 'signal': signal, 'traceback': traceback}
        exec(compile(isolated, '<synthetic supervisor>', 'exec'), namespace)

        class Child:
            def __init__(self, cleanup_error=False):
                self.signals = []
                self.waited = False
                self.cleanup_error = cleanup_error

            def poll(self):
                return None

            def send_signal(self, value):
                self.signals.append(value)

            def wait(self, timeout=None):
                self.waited = True
                if self.cleanup_error:
                    raise OSError('synthetic wait failure')
                return 0

        child = Child()
        forced, failed, error = namespace['recover_launcher'](child, False, 'original status write failure')
        self.assertEqual((forced, failed, error), (False, False, 'original status write failure'))
        self.assertEqual(child.signals, [signal.SIGTERM])
        self.assertTrue(child.waited)
        broken = Child(cleanup_error=True)
        forced, failed, error = namespace['recover_launcher'](broken, False, 'original status write failure')
        self.assertFalse(forced)
        self.assertTrue(failed)
        self.assertIn('original status write failure', error)
        self.assertIn('synthetic wait failure', error)

    def test_ordered_runs_preserve_one_spawn_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, manifest, launch = fixture(root)
            prepared = client._validate(manifest, launch, source)
            out = root / 'output'
            out.mkdir()
            calls = []
            code = client._run_cases(prepared, out, fake_cli(calls, spawn_failure='case_02'), lambda port: True, 22600)
            result = json.loads((out / 'pilot_summary.json').read_bytes())
            self.assertEqual(code, 0)
            self.assertEqual(calls, [f'case_{number:02d}' for number in range(14)])
            self.assertEqual(result['status'], 'completed')
            self.assertEqual(result['cases'][2]['status'], 'failed')
            self.assertEqual(result['unattempted'], 0)

    def test_cleanup_failure_aborts_and_preserves_remaining_count(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, manifest, launch = fixture(root)
            prepared = client._validate(manifest, launch, source)
            out = root / 'output'
            out.mkdir()
            calls = []
            code = client._run_cases(prepared, out, fake_cli(calls, cleanup_failure='case_03'), lambda port: True, 22600)
            result = json.loads((out / 'pilot_summary.json').read_bytes())
            self.assertEqual(code, 1)
            self.assertEqual(calls, ['case_00', 'case_01', 'case_02', 'case_03'])
            self.assertEqual((result['status'], result['unattempted']), ('aborted', 10))

    def test_contradictory_actor_cleanup_aborts_before_next_case(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, manifest, launch = fixture(root)
            prepared = client._validate(manifest, launch, source)
            out = root / 'output'
            out.mkdir()
            calls = []
            code = client._run_cases(prepared, out, fake_cli(calls, inconsistent_cleanup='case_03'),
                                     lambda port: True, 22600)
            result = json.loads((out / 'pilot_summary.json').read_bytes())
            self.assertEqual(code, 1)
            self.assertEqual(calls, ['case_00', 'case_01', 'case_02', 'case_03'])
            self.assertEqual((result['status'], result['unattempted']), ('aborted', 10))

    def test_inconsistent_cli_terminal_aborts_before_next_case(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, manifest, launch = fixture(root)
            prepared = client._validate(manifest, launch, source)
            out = root / 'output'
            out.mkdir()
            calls = []
            code = client._run_cases(prepared, out, fake_cli(calls, terminal_conflict='case_03'),
                                     lambda port: True, 22600)
            result = json.loads((out / 'pilot_summary.json').read_bytes())
            self.assertEqual(code, 1)
            self.assertEqual(calls, ['case_00', 'case_01', 'case_02', 'case_03'])
            self.assertIn('terminal record disagree', result['cases'][-1]['batch_error'])
            self.assertEqual(result['unattempted'], 10)

    def test_empty_owned_actor_set_only_allowed_for_spawn_collision(self):
        with tempfile.TemporaryDirectory() as temp:
            fault = {'stage': 'world_reset', 'message': 'Spawn failed because of collision'}
            summary = {'status': 'failed', 'fault': fault,
                       'episodes': [{'episode_id': 'case_00', 'artifact_manifest': {'cleanup': {
                'errors': [], 'owned_actor_ids': [], 'destroyed_actor_ids': [], 'world_ticks_requested': 0}}}]}
            self.assertTrue(client._cleanup_ok(summary, Path(temp), 'case_00'))
            summary['status'], summary['fault'] = 'passed', None
            self.assertFalse(client._cleanup_ok(summary, Path(temp), 'case_00'))
            summary['status'], summary['fault'] = 'failed', {'stage': 'world_reset', 'message': 'RPC failed'}
            self.assertFalse(client._cleanup_ok(summary, Path(temp), 'case_00'))

    def test_successful_cleanup_covers_actual_actor_ids(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / 'case_00'
            fake_cli([])(['--out', str(target)])
            summary = json.loads((target / 'pilot_summary.json').read_bytes())
            world = target / 'case_00' / 'carla_world.json'
            self.assertTrue(client._cleanup_ok(summary, target, 'case_00'))
            world.write_text(json.dumps({'actor_ids': {'ego': 1, 'ped_01': 3}}), encoding='utf-8')
            self.assertFalse(client._cleanup_ok(summary, target, 'case_00'))
            world.unlink()
            self.assertFalse(client._cleanup_ok(summary, target, 'case_00'))

    def test_config_and_source_mismatch_rejected_before_run(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, manifest, launch = fixture(root)
            path = source / manifest['runs'][3]['config']
            path.write_text('{}', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'config digest'):
                client._validate(manifest, launch, source)
            source, manifest, launch = fixture(root / 'second')
            (source / 'trajectory_game' / 'one.py').write_text('altered', encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'runtime files'):
                client._validate(manifest, launch, source)


if __name__ == '__main__':
    unittest.main()
