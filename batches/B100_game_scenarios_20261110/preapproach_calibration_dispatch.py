"""Deploy one committed fourteen-case calibration batch to the isolated GPU4 launcher."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess

import road_probe_dispatch as common

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
PREFIX = 'batches/B100_game_scenarios_20261110/'
SERVER = 'configs/preapproach_calibration_server169.json'
MANIFEST = 'configs/preapproach_calibration_manifest_v3.json'
CLIENT = 'preapproach_calibration_client.py'


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')


def _git_file(commit, name):
    return subprocess.check_output(['git', 'show', f'{commit}:{name}'], cwd=ROOT)


def _runtime_files(commit):
    listed = subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', commit, '--', 'src/trajectory_game/'],
                                     cwd=ROOT).decode('utf-8').splitlines()
    return {name[len('src/trajectory_game/'):]: _git_file(commit, name)
            for name in listed if name.endswith('.py') and '/' not in name[len('src/trajectory_game/'):]}


def frozen_batch(commit, run_id):
    common.checked_run_id(run_id)
    commit = subprocess.check_output(['git', 'rev-parse', '--verify', f'{commit}^{{commit}}'], cwd=ROOT).decode().strip()
    if _git_file(commit, PREFIX + 'preapproach_calibration_dispatch.py') != Path(__file__).read_bytes():
        raise ValueError('dispatcher differs from selected committed source')
    if _git_file(commit, PREFIX + 'road_probe_dispatch.py') != Path(common.__file__).read_bytes():
        raise ValueError('shared dispatch helpers differ from selected committed source')
    cfg_bytes = _git_file(commit, PREFIX + SERVER)
    cfg = json.loads(cfg_bytes)
    if (cfg['server'] != '10.128.131.169' or cfg['remote_root'] != common.REMOTE_BASE
            or cfg['gpu_index'] != 4 or cfg['gpu_uuid'] != common.GPU
            or cfg['client_container'] != 'xfs-grad-trajectory169-gpu4-v2'
            or cfg['gpu_lock'] != '/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock'
            or cfg['rpc_port'] != 22600 or cfg['streaming_port'] != 22601
            or cfg['quality'] != 'Epic' or cfg['client_script'] != CLIENT
            or cfg['source_files'] != [CLIENT, MANIFEST, SERVER]
            or cfg.get('require_renderer_process_identity') is not True
            or cfg.get('capture_inference_gpu') is not False):
        raise ValueError('calibration launcher differs from approved resource scope')
    manifest_bytes = _git_file(commit, PREFIX + MANIFEST)
    manifest = json.loads(manifest_bytes)
    source = manifest['runtime_source']
    if (manifest['schema_version'] != 'b100.preapproach_calibration_manifest.v3'
            or _sha(_canonical(source['files'])) != source['manifest_sha256']):
        raise ValueError('calibration source manifest invalid')
    reference = _runtime_files(source['commit'])
    actual = _runtime_files(commit)
    expected = {name: _sha(raw) for name, raw in actual.items()}
    if (not expected or expected != source['files']
            or {name: _sha(raw) for name, raw in reference.items()} != expected):
        raise ValueError('complete runtime source tree differs from approved calibration manifest')
    runs = manifest['runs']
    if not isinstance(runs, list) or len(runs) != 14:
        raise ValueError('expected fourteen calibration cases')
    files = {CLIENT: _git_file(commit, PREFIX + CLIENT), MANIFEST: manifest_bytes}
    seen = set()
    for item in runs:
        case = common.checked_run_id(item['run_id'])
        path = item['config']
        if (case in seen or path != f'configs/preapproach_calibration_v3/{case}.json'
                or item['batch_output_relative'] != 'cases/' + case or item['audit_input_relative'] != case):
            raise ValueError('case identity or path differs from frozen plan')
        seen.add(case)
        raw = _git_file(commit, PREFIX + path)
        if _sha(raw) != item['config_sha256']:
            raise ValueError('case config digest differs')
        files[path] = raw
    cfg['remote_root'] = common.REMOTE_BASE + '/jobs/' + run_id
    cfg['source_files'] += [item['config'] for item in runs]
    files[SERVER] = (json.dumps(cfg, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
    files.update({'trajectory_game/' + name: raw for name, raw in actual.items()})
    deployed = {name: _sha(raw) for name, raw in sorted(files.items())}
    return cfg, manifest, {'source_commit': commit, 'runtime_source_commit': source['commit'],
                           'runtime_source_manifest_sha256': source['manifest_sha256'],
                           'committed_server_sha256': _sha(cfg_bytes), 'deployed_sha256': deployed}, files


REMOTE = r'''
import base64,hashlib,io,json,os,signal,subprocess,tarfile,time,traceback
from pathlib import Path
root=Path(CFG['remote_root']);run=root/'runs'/RUN
root.mkdir(parents=True,exist_ok=False)
launcher_pid=None
def status(stage,**values):
 data=dict(stage=stage,updated_unix=time.time(),supervisor_pid=os.getpid(),launcher_pid=launcher_pid,**values)
 temp=root/'job_status.tmp';temp.write_text(json.dumps(data)+'\n');temp.replace(root/'job_status.json')
def stop_launcher(child):
 if child.poll() is not None:return False
 try:child.send_signal(signal.SIGTERM)
 except ProcessLookupError:
  child.wait(timeout=30);return False
 try:child.wait(timeout=180);return False
 except subprocess.TimeoutExpired:
  try:child.kill()
  except ProcessLookupError:pass
  child.wait(timeout=30);return True
def wait_launcher(child):
 try:return child.wait(timeout=5400),False,False
 except subprocess.TimeoutExpired:return None,stop_launcher(child),True
def recover_launcher(child,forced,error):
 if child is None:return forced,False,error
 try:return stop_launcher(child) or forced,False,error
 except BaseException:return forced,True,error+'\nsupervisor cleanup failure: '+traceback.format_exc()
status('preparing');error=None;code=None;child=None;artifacts={};missing=[];case_artifacts={};case_missing=[];job_artifacts={};forced_launcher_termination=False;supervisor_cleanup_failed=False
try:
 devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
 if [item for group in devices for item in group.get('DeviceIDs',[])] != [CFG['gpu_uuid']]:raise RuntimeError('container does not exclusively expose GPU4')
 gpu=subprocess.check_output(['nvidia-smi','-i','4','--query-gpu=uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True).strip().split(',')
 if len(gpu)!=3 or gpu[0].strip()!=CFG['gpu_uuid'] or int(gpu[1].strip())!=0 or int(gpu[2].strip())!=0:raise RuntimeError('GPU4 occupied or unexpected')
 apps=subprocess.check_output(['nvidia-smi','--query-compute-apps=gpu_uuid,pid','--format=csv,noheader'],text=True)
 if any(CFG['gpu_uuid'] in line for line in apps.splitlines()):raise RuntimeError('GPU4 has an existing compute process')
 seen=set()
 with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA,validate=True))) as tar:
  for item in tar:
   dest=(root/item.name).resolve()
   if not item.isfile() or not dest.is_relative_to(root) or item.name not in HASHES or item.name in seen:raise ValueError('unexpected archive member')
   raw=tar.extractfile(item).read()
   if hashlib.sha256(raw).hexdigest()!=HASHES[item.name]:raise ValueError('source digest mismatch')
   seen.add(item.name);dest.parent.mkdir(parents=True,exist_ok=True)
   with dest.open('xb') as out:out.write(raw)
 if seen!=set(HASHES):raise ValueError('incomplete source archive')
 (root/'source_sha256.json').write_text(json.dumps(HASHES,indent=2)+'\n')
 cmd=['python3','-m','trajectory_game.launcher','--config','configs/preapproach_calibration_server169.json',
      '--protocol','configs/preapproach_calibration_manifest_v3.json','--run-id',RUN]
 with (root/'launcher.log').open('xb') as log:
  child=subprocess.Popen(cmd,cwd=root,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
  launcher_pid=child.pid;status('running')
  code,forced_launcher_termination,timed_out=wait_launcher(child)
  if timed_out:
   raise TimeoutError('calibration exceeded 90 minutes')
 if code:raise RuntimeError('launcher failed with exit code '+str(code))
 batch=json.loads((run/'pilot_summary.json').read_text())
 if batch['status']!='completed' or len(batch['cases'])!=14:raise RuntimeError('calibration batch did not complete all registered cases')
except BaseException:
 error=traceback.format_exc()
 forced_launcher_termination,supervisor_cleanup_failed,error=recover_launcher(child,forced_launcher_termination,error)
try:
 for relative in ('pilot_summary.json','config.json','renderer_gpu_attribution.json','renderer_process_identity.json','renderer_cleanup.json','status.json','source_sha256.json','client.log','launcher_error.txt','cleanup.log','carla.log','server_pid.txt','gpu_inventory.csv','other_compute_processes.csv'):
  p=run/relative
  if p.is_file():artifacts[relative]={'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'bytes':p.stat().st_size}
  else:missing.append(relative)
 for case in CASES:
  prefix='cases/'+case+'/'
  names=['pilot_summary.json','source/input_config.json']
  names += ['source/trajectory_game/'+name for name in RUNTIME_FILES]
  names += [case+'/'+name for name in ('resolved_run_spec.json','source_manifest.json','episode_summary.json',
              'steps.jsonl','carla_world.json','carla_initial_actor_geometry.json','carla_cleanup.json')]
  for name in names:
   relative=prefix+name;p=run/relative
   if p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(run.resolve()):
    raw=p.read_bytes();case_artifacts[relative]={'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw)}
   else:case_missing.append(relative)
 p=root/'launcher.log'
 if p.is_file() and not p.is_symlink():
  raw=p.read_bytes();job_artifacts['launcher.log']={'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw)}
except BaseException:
 error=(error or '')+'\nartifact inventory: '+traceback.format_exc()
server_pid=None
try:
 p=run/'server_pid.txt'
 if p.is_file():server_pid=int(p.read_text().strip())
except (OSError,ValueError):
 error=(error or '')+'\ninvalid CARLA server launcher PID'
receipt=dict(status='failed' if error else 'passed',run_id=RUN,remote_root=str(root),source_commit=COMMIT,
             deployed_sha256=HASHES,root_artifacts=artifacts,missing_root_artifacts=missing,
             case_artifacts=case_artifacts,missing_case_artifacts=case_missing,job_artifacts=job_artifacts,
             launcher_exit_code=code,error=error,supervisor_pid=os.getpid(),launcher_pid=launcher_pid,
             server_launcher_pid=server_pid,training_performed=False,
             forced_launcher_termination=forced_launcher_termination,
             supervisor_cleanup_failed=supervisor_cleanup_failed,
             cleanup_verified=not forced_launcher_termination and not supervisor_cleanup_failed and code==0)
with (root/'receipt.json').open('x') as out:json.dump(receipt,out,indent=2);out.write('\n')
status(receipt['status']);print(json.dumps(receipt),flush=True)
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-commit', required=True)
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    cfg, manifest, frozen, files = frozen_batch(args.source_commit, args.run_id)
    payload = common.bundle_files(files)
    header = (f"CFG={cfg!r}\nRUN={args.run_id!r}\nCOMMIT={frozen['source_commit']!r}\n"
              f"HASHES={frozen['deployed_sha256']!r}\nCASES={[item['run_id'] for item in manifest['runs']]!r}\n"
              f"RUNTIME_FILES={sorted(manifest['runtime_source']['files'])!r}\nDATA={base64.b64encode(payload).decode('ascii')!r}\n")
    process = subprocess.run(common.ssh_command(), input=(header + REMOTE).encode('utf-8'),
                             capture_output=True, env=common.ssh_environment(), timeout=5700)
    if process.returncode:
        raise RuntimeError('SSH dispatch failed; inspect the unique remote job before any retry: '
                           + process.stderr.decode('utf-8', errors='replace')[-3000:])
    receipt = json.loads(process.stdout)
    if (receipt['run_id'] != args.run_id or receipt['source_commit'] != frozen['source_commit']
            or receipt['deployed_sha256'] != frozen['deployed_sha256']):
        raise ValueError('remote receipt differs from frozen source')
    target = BATCH / 'records' / f'dispatch_{args.run_id}.json'
    target.parent.mkdir(exist_ok=True)
    with target.open('x', encoding='utf-8', newline='\n') as out:
        json.dump({'dispatch_receipt': receipt, 'frozen_manifest': frozen}, out, indent=2); out.write('\n')
    print(json.dumps({key: receipt[key] for key in ('status', 'run_id', 'remote_root', 'source_commit')}))
    if receipt['status'] != 'passed':
        raise RuntimeError(receipt['error'])


if __name__ == '__main__':
    main()
