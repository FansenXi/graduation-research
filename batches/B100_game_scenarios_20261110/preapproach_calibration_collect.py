"""Collect a supervised calibration batch and verify its frozen artifact digests."""
import argparse
import base64
from datetime import datetime
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import posixpath
import re
import subprocess
import tarfile

import preapproach_calibration_dispatch as dispatch
import road_probe_dispatch as common

BATCH = Path(__file__).resolve().parent
ROOT_FILES = ('pilot_summary.json', 'config.json', 'renderer_gpu_attribution.json',
              'renderer_process_identity.json', 'renderer_cleanup.json', 'status.json',
              'source_sha256.json', 'client.log', 'launcher_error.txt', 'cleanup.log', 'carla.log',
              'server_pid.txt', 'gpu_inventory.csv', 'other_compute_processes.csv')
EPISODE_FILES = ('resolved_run_spec.json', 'source_manifest.json', 'episode_summary.json',
                 'steps.jsonl', 'carla_world.json', 'carla_initial_actor_geometry.json',
                 'carla_cleanup.json')


def expected_cases(manifest):
    names = set()
    for item in manifest['runs']:
        case = common.checked_run_id(item['run_id'])
        prefix = 'cases/' + case + '/'
        entries = ['pilot_summary.json', 'source/input_config.json']
        entries += ['source/trajectory_game/' + name for name in sorted(manifest['runtime_source']['files'])]
        entries += [case + '/' + name for name in EPISODE_FILES]
        names.update(prefix + name for name in entries)
    return names


REMOTE = r'''
import base64,hashlib,io,json,tarfile
from pathlib import Path
root=Path(ROOT);run=root/'runs'/RUN
receipt=json.loads((root/'receipt.json').read_bytes())
payload=io.BytesIO()
def add(tar,name,raw):
 info=tarfile.TarInfo(name);info.size=len(raw);info.mode=0o644;info.mtime=0;tar.addfile(info,io.BytesIO(raw))
with tarfile.open(fileobj=payload,mode='w:gz') as tar:
 for name in ('receipt.json','job_status.json','source_sha256.json'):
  p=root/name
  if p.is_file():add(tar,'job/'+name,p.read_bytes())
 for name,metadata in sorted(receipt['job_artifacts'].items()):
  if name!='launcher.log':raise ValueError('unexpected job artifact')
  p=root/name
  if p.is_symlink() or metadata['bytes']>268435456:raise ValueError('invalid job artifact')
  raw=p.read_bytes()
  if len(raw)!=metadata['bytes'] or hashlib.sha256(raw).hexdigest()!=metadata['sha256']:
   raise ValueError('job artifact changed after completion: '+name)
  add(tar,'job/'+name,raw)
 for category in ('root_artifacts','case_artifacts'):
  for name,metadata in sorted(receipt[category].items()):
   p=run/name
   if p.is_symlink() or not p.resolve().is_relative_to(run.resolve()):raise ValueError('artifact path escaped job')
   if metadata['bytes']>268435456:raise ValueError('artifact exceeds transfer limit')
   raw=p.read_bytes()
   if len(raw)!=metadata['bytes'] or hashlib.sha256(raw).hexdigest()!=metadata['sha256']:
    raise ValueError('artifact changed after completion: '+name)
   add(tar,'run/'+name,raw)
print(base64.b64encode(payload.getvalue()).decode('ascii'))
'''


def retrieve(run_id):
    remote = common.REMOTE_BASE + '/jobs/' + common.checked_run_id(run_id)
    code = f'ROOT={remote!r}\nRUN={run_id!r}\n' + REMOTE
    process = subprocess.run(common.ssh_command(), input=code.encode('utf-8'), capture_output=True,
                             env=common.ssh_environment(), timeout=180)
    if process.returncode:
        raise RuntimeError('Could not collect completed job: ' + process.stderr.decode('utf-8', errors='replace')[-3000:])
    raw = base64.b64decode(process.stdout.strip(), validate=True)
    result = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as tar:
        for entry in tar:
            path = PurePosixPath(entry.name)
            if (not entry.isfile() or path.is_absolute() or any(part in ('', '.', '..') for part in path.parts)
                    or entry.name in result or entry.size > 268435456):
                raise ValueError('invalid collection archive member')
            result[entry.name] = tar.extractfile(entry).read()
    return result


def verify(run_id, files):
    receipt = json.loads(files['job/receipt.json'])
    if receipt['run_id'] != run_id or receipt['remote_root'] != common.REMOTE_BASE + '/jobs/' + run_id:
        raise ValueError('receipt belongs to another job')
    cfg, manifest, frozen, _ = dispatch.frozen_batch(receipt['source_commit'], run_id)
    if receipt['deployed_sha256'] != frozen['deployed_sha256']:
        raise ValueError('deployed files differ from committed sources')
    if ('job/source_sha256.json' in files
            and json.loads(files['job/source_sha256.json']) != frozen['deployed_sha256']):
        raise ValueError('remote source inventory differs from committed sources')
    roots, cases, jobs = receipt['root_artifacts'], receipt['case_artifacts'], receipt['job_artifacts']
    if not isinstance(jobs, dict) or not set(jobs).issubset({'launcher.log'}):
        raise ValueError('job artifact inventory differs')
    if (set(roots) | set(receipt['missing_root_artifacts']) != set(ROOT_FILES)
            or set(roots) & set(receipt['missing_root_artifacts'])
            or set(cases) | set(receipt['missing_case_artifacts']) != expected_cases(manifest)
            or set(cases) & set(receipt['missing_case_artifacts'])):
        raise ValueError('artifact inventory does not match the frozen case list')
    expected_archive = {'job/receipt.json', 'job/job_status.json'}
    if 'job/source_sha256.json' in files:
        expected_archive.add('job/source_sha256.json')
    expected_archive.update('run/' + name for name in roots)
    expected_archive.update('run/' + name for name in cases)
    expected_archive.update('job/' + name for name in jobs)
    if set(files) != expected_archive:
        raise ValueError('collection archive differs from receipt inventory')
    for entries in (roots, cases):
        for name, metadata in entries.items():
            raw = files['run/' + name]
            if len(raw) != metadata['bytes'] or hashlib.sha256(raw).hexdigest() != metadata['sha256']:
                raise ValueError('artifact digest differs: ' + name)
    for name, metadata in jobs.items():
        raw = files['job/' + name]
        if len(raw) != metadata['bytes'] or hashlib.sha256(raw).hexdigest() != metadata['sha256']:
            raise ValueError('job artifact digest differs: ' + name)
    if receipt['status'] == 'passed':
        if 'job/source_sha256.json' not in files:
            raise ValueError('successful job lacks remote source inventory')
        required = {'pilot_summary.json', 'config.json', 'renderer_gpu_attribution.json',
                    'renderer_process_identity.json', 'renderer_cleanup.json', 'status.json', 'source_sha256.json',
                    'server_pid.txt', 'gpu_inventory.csv', 'other_compute_processes.csv', 'client.log', 'carla.log'}
        if (not required.issubset(roots) or 'launcher.log' not in jobs or receipt['launcher_exit_code'] != 0
                or receipt.get('cleanup_verified') is not True or receipt.get('forced_launcher_termination') is not False
                or receipt.get('supervisor_cleanup_failed') is not False
                or any(type(receipt.get(key)) is not int or receipt[key] <= 0
                       for key in ('supervisor_pid', 'launcher_pid', 'server_launcher_pid'))):
            raise ValueError('successful job lacks required launcher evidence')
        launcher_status = json.loads(files['run/status.json'])
        job_status = json.loads(files['job/job_status.json'])
        if (job_status['stage'] != 'passed'
                or job_status.get('supervisor_pid') != receipt['supervisor_pid']
                or job_status.get('launcher_pid') != receipt['launcher_pid']
                or int(files['run/server_pid.txt'].strip()) != receipt['server_launcher_pid']
                or launcher_status['stage'] != 'passed'
                or any(launcher_status.get(key) is not None for key in ('error', 'cleanup_error'))
                or json.loads(files['run/source_sha256.json']) != frozen['deployed_sha256']):
            raise ValueError('launcher status or source manifest differs')
        config = json.loads(files['run/config.json'])
        if (config['baseline_protocol'] != manifest or config['gpu_uuid'] != common.GPU
                or config['remote_root'] != cfg['remote_root'] or config['rpc_port'] != 22600
                or config.get('carla_root') != cfg['carla_root']
                or config.get('require_renderer_process_identity') is not True):
            raise ValueError('launcher configuration differs')
        gpu = json.loads(files['run/renderer_process_identity.json'])
        attribution = json.loads(files['run/renderer_gpu_attribution.json'])
        cleanup = json.loads(files['run/renderer_cleanup.json'])
        records = gpu['records']
        if (not isinstance(records, list) or not records or gpu['required_gpu_uuid'] != common.GPU or gpu['rpc_port'] != 22600
                or cleanup.get('success') is not True
                or any(cleanup.get(key) is not None for key in ('error', 'cleanup_error'))):
            raise ValueError('renderer identity or cleanup not confirmed')
        try:
            timestamp = datetime.fromisoformat(gpu['captured_at'])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError('renderer identity timestamp invalid') from exc
        if timestamp.tzinfo is None or not isinstance(attribution, list) or not attribution:
            raise ValueError('renderer GPU attribution is missing')
        attributed = {}
        for item in attribution:
            if (not isinstance(item, dict) or type(item.get('pid')) is not int or item['pid'] <= 0
                    or item['pid'] in attributed or item.get('gpu_uuid') != common.GPU
                    or not isinstance(item.get('process_type'), str) or not item['process_type']):
                raise ValueError('renderer GPU attribution differs')
            attributed[item['pid']] = item['process_type']
        executable = posixpath.join(cfg['carla_root'], 'CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping')
        renderer_pids = set()
        for item in records:
            if not isinstance(item, dict):
                raise ValueError('renderer identity differs')
            pid, ppid, command, identity = item.get('pid'), item.get('ppid'), item.get('command'), item.get('os_identity')
            parts = command.split() if isinstance(command, str) else []
            ports = [value for value in parts[1:] if value.startswith('-carla-rpc-port=')]
            if (type(pid) is not int or pid <= 0 or pid in renderer_pids or type(ppid) is not int or ppid < 0
                    or item.get('executable') != posixpath.basename(executable) or not parts or parts[0] != executable
                    or ports != ['-carla-rpc-port=22600'] or item.get('gpu_uuid') != common.GPU
                    or pid not in attributed or item.get('process_type') != attributed[pid]
                    or not isinstance(identity, dict) or identity.get('executable_path') != executable
                    or type(identity.get('minimum_start_ticks')) is not int or identity['minimum_start_ticks'] < 0
                    or type(identity.get('process_start_ticks')) is not int
                    or identity['process_start_ticks'] < identity['minimum_start_ticks']
                    or type(identity.get('executable_device')) is not int or identity['executable_device'] < 0
                    or type(identity.get('executable_inode')) is not int or identity['executable_inode'] <= 0
                    or not isinstance(identity.get('rpc_listening_socket_inodes'), list)
                    or not identity['rpc_listening_socket_inodes']
                    or any(not isinstance(value, str) or not value.isascii() or not value.isdigit() or int(value) <= 0
                           for value in identity['rpc_listening_socket_inodes'])):
                raise ValueError('renderer identity differs')
            renderer_pids.add(pid)
        targets = cleanup.get('targets')
        if not isinstance(targets, list) or not targets:
            raise ValueError('renderer cleanup targets are missing')
        cleaned = set()
        for target in targets:
            if (not isinstance(target, dict) or type(target.get('pid')) is not int or target['pid'] <= 0
                    or target['pid'] in cleaned or target.get('status') not in ('exited', 'already_exited')
                    or type(target.get('forced')) is not bool or target.get('error') is not None):
                raise ValueError('renderer cleanup target is not confirmed exited')
            cleaned.add(target['pid'])
        if not renderer_pids.issubset(cleaned):
            raise ValueError('renderer cleanup does not cover recorded processes')
        summary = json.loads(files['run/pilot_summary.json'])
        if summary['status'] != 'completed' or [row['run_id'] for row in summary['cases']] != [
                row['run_id'] for row in manifest['runs']]:
            raise ValueError('batch completion does not cover the frozen case list')
        for item, row in zip(manifest['runs'], summary['cases']):
            prefix = 'cases/' + item['run_id'] + '/'
            required_case = {prefix + 'pilot_summary.json', prefix + 'source/input_config.json'}
            required_case.update(prefix + 'source/trajectory_game/' + name for name in manifest['runtime_source']['files'])
            if not required_case.issubset(cases):
                raise ValueError('completed case lacks terminal or frozen source: ' + item['run_id'])
            if cases[prefix + 'source/input_config.json']['sha256'] != item['config_sha256']:
                raise ValueError('completed case config differs from frozen manifest')
            for name, digest in manifest['runtime_source']['files'].items():
                if cases[prefix + 'source/trajectory_game/' + name]['sha256'] != digest:
                    raise ValueError('completed case source differs from frozen manifest: ' + name)
            pilot = json.loads(files['run/' + prefix + 'pilot_summary.json'])
            episodes = pilot.get('episodes')
            if (pilot.get('status') not in ('passed', 'failed')
                    or not isinstance(episodes, list) or len(episodes) != 1
                    or not isinstance(episodes[0], dict)
                    or episodes[0].get('episode_id') != item['run_id']
                    or type(episodes[0].get('frame_count')) is not int or episodes[0]['frame_count'] < 0
                    or not isinstance(episodes[0].get('task_outcome'), str) or not episodes[0]['task_outcome']
                    or 'fault' not in pilot or 'fault' not in episodes[0]
                    or episodes[0]['fault'] != pilot['fault']
                    or row.get('status') != pilot['status'] or row.get('fault') != pilot['fault']
                    or row.get('config_sha256') != item['config_sha256']
                    or row.get('cli_exit_code') != (0 if pilot['status'] == 'passed' else 1)):
                raise ValueError('case terminal record is inconsistent: ' + item['run_id'])
            if pilot['status'] == 'passed':
                if pilot['fault'] is not None or episodes[0]['frame_count'] < 1:
                    raise ValueError('successful case has a fault or no frames: ' + item['run_id'])
                episode_files = {prefix + item['run_id'] + '/' + name for name in EPISODE_FILES}
                if not episode_files.issubset(cases):
                    raise ValueError('successful case lacks episode evidence: ' + item['run_id'])
            else:
                fault = pilot['fault']
                if (not isinstance(fault, dict) or fault.get('stage') != 'world_reset'
                        or 'spawn failed because of collision' not in str(fault.get('message', '')).lower()):
                    raise ValueError('completed batch contains an unexpected case failure: ' + item['run_id'])
    return receipt, manifest, frozen


def save(run_id, files, manifest):
    runs = BATCH / 'runs'
    runs.mkdir(exist_ok=True)
    if runs.is_symlink() or (hasattr(runs, 'is_junction') and runs.is_junction()) or not runs.resolve().is_relative_to(BATCH.resolve()):
        raise ValueError('local collection root is not the batch runs directory')
    target = runs / ('collected_' + run_id)
    target.mkdir(exist_ok=False)
    for name, raw in files.items():
        if name.startswith('job/'):
            dest = target / 'job' / name[len('job/'):]
        elif name.startswith('run/cases/'):
            parts = PurePosixPath(name).parts
            dest = target / parts[2] / Path(*parts[3:])
        elif name.startswith('run/'):
            dest = target / 'launcher' / name[len('run/'):]
        else:
            raise ValueError('unexpected collection member')
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb') as stream:
            stream.write(raw)
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    common.checked_run_id(args.run_id)
    files = retrieve(args.run_id)
    receipt, manifest, frozen = verify(args.run_id, files)
    target = save(args.run_id, files, manifest)
    record = {'status': receipt['status'], 'run_id': args.run_id, 'input_root': str(target),
              'source_commit': frozen['source_commit'], 'collected_files': len(files),
              'missing_case_artifacts': receipt['missing_case_artifacts']}
    print(json.dumps(record, ensure_ascii=False))
    if receipt['status'] != 'passed':
        raise RuntimeError('Batch did not pass; available evidence preserved at ' + str(target))


if __name__ == '__main__':
    main()
