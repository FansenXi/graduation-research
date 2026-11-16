"""Synthetic calibration receipt and collection checks."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
import preapproach_calibration_collect as collect
import road_probe_dispatch as common


def make_receipt(status='passed'):
    run = 'batch_01'
    source = b'one = 1\n'
    config = b'{"synthetic":true}'
    manifest = {'runtime_source': {'files': {'one.py': hashlib.sha256(source).hexdigest()}},
                'runs': [{'run_id': f'case_{number:02d}', 'config_sha256': hashlib.sha256(config).hexdigest()}
                         for number in range(14)]}
    root = common.REMOTE_BASE + '/jobs/' + run
    cfg = {'remote_root': root, 'carla_root': '/synthetic/carla'}
    frozen = {'source_commit': 'b' * 40, 'deployed_sha256': {'one': 'a' * 64}}
    encode = lambda value: json.dumps(value).encode('utf-8')
    files = {'job/job_status.json': encode({'stage': 'passed' if status == 'passed' else 'failed',
                                            'supervisor_pid': 101, 'launcher_pid': 202})}
    roots, cases = {}, {}
    def add(name, value):
        raw = encode(value)
        files['run/' + name] = raw
        roots[name] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    if status == 'passed':
        files['job/source_sha256.json'] = encode(frozen['deployed_sha256'])
        add('pilot_summary.json', {'status': 'completed', 'cases': [
            {'run_id': item['run_id'], 'config_sha256': item['config_sha256'], 'status': 'passed',
             'fault': None, 'cli_exit_code': 0} for item in manifest['runs']]})
        add('config.json', {'baseline_protocol': manifest, 'gpu_uuid': common.GPU, 'remote_root': root,
                            'rpc_port': 22600, 'carla_root': cfg['carla_root'],
                            'require_renderer_process_identity': True})
        executable = cfg['carla_root'] + '/CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping'
        add('renderer_gpu_attribution.json', [{'pid': 42, 'gpu_uuid': common.GPU, 'process_type': 'C+G'}])
        add('renderer_process_identity.json', {'required_gpu_uuid': common.GPU, 'rpc_port': 22600,
            'captured_at': '2026-11-11T09:00:00+00:00', 'records': [
                {'pid': 42, 'ppid': 5, 'gpu_uuid': common.GPU, 'process_type': 'C+G',
                 'executable': 'CarlaUE4-Linux-Shipping', 'command': executable + ' -carla-rpc-port=22600',
                 'os_identity': {'executable_path': executable, 'minimum_start_ticks': 100,
                                 'process_start_ticks': 101, 'executable_device': 1, 'executable_inode': 2,
                                 'rpc_listening_socket_inodes': ['3']}}]})
        add('renderer_cleanup.json', {'success': True, 'targets': [{'pid': 42, 'status': 'exited', 'forced': False}]})
        add('status.json', {'stage': 'passed'})
        add('source_sha256.json', frozen['deployed_sha256'])
        add('server_pid.txt', 303)
        add('gpu_inventory.csv', 'synthetic')
        add('other_compute_processes.csv', 'synthetic')
        add('client.log', 'synthetic')
        add('carla.log', 'synthetic')
        for item in manifest['runs']:
            prefix = 'cases/' + item['run_id'] + '/'
            pilot = {'status': 'passed', 'fault': None, 'episodes': [
                {'episode_id': item['run_id'], 'frame_count': 121, 'task_outcome': 'timeout', 'fault': None}]}
            entries = [('pilot_summary.json', encode(pilot)), ('source/input_config.json', config),
                       ('source/trajectory_game/one.py', source)]
            entries += [(item['run_id'] + '/' + name, b'synthetic episode evidence') for name in collect.EPISODE_FILES]
            for name, raw in entries:
                full = prefix + name
                files['run/' + full] = raw
                cases[full] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    jobs = {}
    if status == 'passed':
        raw = b'synthetic launcher log'
        files['job/launcher.log'] = raw
        jobs['launcher.log'] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    receipt = {'status': status, 'run_id': run, 'remote_root': root, 'source_commit': frozen['source_commit'],
               'deployed_sha256': frozen['deployed_sha256'], 'root_artifacts': roots,
               'missing_root_artifacts': sorted(set(collect.ROOT_FILES) - set(roots)),
               'case_artifacts': cases, 'missing_case_artifacts': sorted(collect.expected_cases(manifest) - set(cases)),
               'job_artifacts': jobs, 'supervisor_pid': 101, 'launcher_pid': 202, 'server_launcher_pid': 303,
               'forced_launcher_termination': False, 'cleanup_verified': status == 'passed',
               'supervisor_cleanup_failed': False,
               'launcher_exit_code': 0 if status == 'passed' else 1}
    files['job/receipt.json'] = encode(receipt)
    return run, cfg, manifest, frozen, files


def replace_artifact(files, name, raw):
    receipt = json.loads(files['job/receipt.json'])
    section = 'case_artifacts' if name.startswith('cases/') else 'root_artifacts'
    files['run/' + name] = raw
    receipt[section][name] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    files['job/receipt.json'] = json.dumps(receipt).encode('utf-8')


def remove_artifact(files, name):
    receipt = json.loads(files['job/receipt.json'])
    section = 'case' if name.startswith('cases/') else 'root'
    del files['run/' + name]
    del receipt[section + '_artifacts'][name]
    receipt['missing_' + section + '_artifacts'].append(name)
    files['job/receipt.json'] = json.dumps(receipt).encode('utf-8')


class CalibrationCollectionTests(unittest.TestCase):
    def test_complete_receipt_and_tampered_launcher_artifact(self):
        run, cfg, manifest, frozen, files = make_receipt()
        with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
            receipt, _, _ = collect.verify(run, files)
            self.assertEqual(receipt['status'], 'passed')
            files['run/status.json'] = b'{"stage":"failed"}'
            with self.assertRaisesRegex(ValueError, 'digest differs'):
                collect.verify(run, files)

    def test_failed_preflight_receipt_preserves_available_evidence(self):
        run, cfg, manifest, frozen, files = make_receipt(status='failed')
        with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
            receipt, _, _ = collect.verify(run, files)
        self.assertEqual(receipt['status'], 'failed')
        with tempfile.TemporaryDirectory() as temp, patch.object(collect, 'BATCH', Path(temp)):
            target = collect.save(run, files, manifest)
            self.assertTrue((target / 'job/receipt.json').is_file())
            with self.assertRaises(FileExistsError):
                collect.save(run, files, manifest)

    def test_unregistered_archive_member_is_rejected(self):
        run, cfg, manifest, frozen, files = make_receipt()
        files['run/other.txt'] = b'unregistered'
        with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
            with self.assertRaisesRegex(ValueError, 'archive differs'):
                collect.verify(run, files)

    def test_successful_case_requires_all_episode_evidence(self):
        run, cfg, manifest, frozen, files = make_receipt()
        case = manifest['runs'][2]['run_id']
        for name in collect.EPISODE_FILES:
            remove_artifact(files, f'cases/{case}/{case}/{name}')
        with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
            with self.assertRaisesRegex(ValueError, 'lacks episode evidence'):
                collect.verify(run, files)

    def test_recorded_spawn_failure_retains_partial_evidence(self):
        run, cfg, manifest, frozen, files = make_receipt()
        item = manifest['runs'][2]
        case = item['run_id']
        fault = {'stage': 'world_reset', 'message': 'Spawn failed because of collision'}
        episode = {'episode_id': case, 'frame_count': 0, 'task_outcome': 'fault', 'fault': fault}
        replace_artifact(files, f'cases/{case}/pilot_summary.json', json.dumps(
            {'status': 'failed', 'fault': fault, 'episodes': [episode]}).encode('utf-8'))
        batch = json.loads(files['run/pilot_summary.json'])
        batch['cases'][2].update(status='failed', cli_exit_code=1, fault=fault)
        replace_artifact(files, 'pilot_summary.json', json.dumps(batch).encode('utf-8'))
        for name in collect.EPISODE_FILES:
            remove_artifact(files, f'cases/{case}/{case}/{name}')
        with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
            receipt, _, _ = collect.verify(run, files)
        self.assertEqual(receipt['status'], 'passed')
        self.assertEqual(len(receipt['missing_case_artifacts']), len(collect.EPISODE_FILES))

    def test_contradictory_launcher_errors_are_rejected(self):
        for name in ('status.json', 'renderer_cleanup.json'):
            for field in ('error', 'cleanup_error'):
                with self.subTest(name=name, field=field):
                    run, cfg, manifest, frozen, files = make_receipt()
                    value = json.loads(files['run/' + name])
                    value[field] = 'synthetic failure'
                    replace_artifact(files, name, json.dumps(value).encode('utf-8'))
                    with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
                        with self.assertRaisesRegex(ValueError, 'launcher status|renderer identity'):
                            collect.verify(run, files)

    def test_renderer_cleanup_targets_must_be_consistent_and_unique(self):
        for change in ('error', 'forced_type', 'duplicate'):
            with self.subTest(change=change):
                run, cfg, manifest, frozen, files = make_receipt()
                cleanup = json.loads(files['run/renderer_cleanup.json'])
                if change == 'error':
                    cleanup['targets'][0]['error'] = 'target cleanup failed'
                elif change == 'forced_type':
                    cleanup['targets'][0]['forced'] = 0
                else:
                    cleanup['targets'].append(dict(cleanup['targets'][0]))
                replace_artifact(files, 'renderer_cleanup.json', json.dumps(cleanup).encode('utf-8'))
                with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
                    with self.assertRaisesRegex(ValueError, 'renderer cleanup target'):
                        collect.verify(run, files)

    def test_renderer_gpu_and_process_identity_must_be_consistent(self):
        for change in ('invalid_json', 'wrong_gpu', 'wrong_process', 'missing_socket'):
            with self.subTest(change=change):
                run, cfg, manifest, frozen, files = make_receipt()
                if change == 'invalid_json':
                    replace_artifact(files, 'renderer_gpu_attribution.json', b'not-json')
                elif change == 'wrong_gpu':
                    attribution = json.loads(files['run/renderer_gpu_attribution.json'])
                    attribution[0]['gpu_uuid'] = 'other-gpu'
                    replace_artifact(files, 'renderer_gpu_attribution.json', json.dumps(attribution).encode('utf-8'))
                else:
                    identity = json.loads(files['run/renderer_process_identity.json'])
                    if change == 'wrong_process':
                        identity['records'][0]['command'] = '/other/process -carla-rpc-port=22600'
                    else:
                        identity['records'][0]['os_identity']['rpc_listening_socket_inodes'] = []
                    replace_artifact(files, 'renderer_process_identity.json', json.dumps(identity).encode('utf-8'))
                with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
                    with self.assertRaises(ValueError):
                        collect.verify(run, files)

    def test_batch_and_case_terminal_must_agree(self):
        run, cfg, manifest, frozen, files = make_receipt()
        batch = json.loads(files['run/pilot_summary.json'])
        batch['cases'][2]['status'] = 'failed'
        replace_artifact(files, 'pilot_summary.json', json.dumps(batch).encode('utf-8'))
        with patch.object(collect.dispatch, 'frozen_batch', return_value=(cfg, manifest, frozen, {})):
            with self.assertRaisesRegex(ValueError, 'terminal record is inconsistent'):
                collect.verify(run, files)


if __name__ == '__main__':
    unittest.main()
