"""Freeze committed road-probe sources and supervise one GPU4 map inspection."""
import argparse
import ast
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
BATCH_PATH = 'batches/B100_game_scenarios_20261110/'
REMOTE_BASE = '/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches/B100_game_scenarios_20261110'
GPU = 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
CONFIG = 'configs/road_probe_server169.json'
PROTOCOL = 'configs/road_probe_protocol_v1.json'


def checked_run_id(value):
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,79}', value):
        raise ValueError('run id must contain only lowercase ASCII letters, numbers, _ and -')
    return value


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def committed_file(commit, path):
    return git('show', f'{commit}:{path}')


def frozen_files(commit, run_id):
    """Return committed source hashes and the exact deployed source bytes."""
    checked_run_id(run_id)
    commit = git('rev-parse', '--verify', f'{commit}^{{commit}}').decode('ascii').strip()
    script = committed_file(commit, BATCH_PATH + 'road_probe_dispatch.py')
    if script != Path(__file__).read_bytes():
        raise ValueError('dispatcher differs from selected committed source')
    original_config = committed_file(commit, BATCH_PATH + CONFIG)
    cfg = json.loads(original_config)
    if (cfg['server'] != '10.128.131.169' or cfg['remote_root'] != REMOTE_BASE
            or cfg['gpu_index'] != 4 or cfg['gpu_uuid'] != GPU
            or cfg['client_container'] != 'xfs-grad-trajectory169-gpu4-v2'
            or cfg['gpu_lock'] != '/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock'
            or cfg['client_script'] != 'road_probe_client.py'
            or cfg['source_files'] != ['road_probe_client.py', PROTOCOL, CONFIG]
            or cfg['capture_inference_gpu'] is not False):
        raise ValueError('server configuration differs from approved resource contract')
    repo_paths = [BATCH_PATH + name for name in cfg['source_files']]
    listed = git('ls-tree', '-r', '--name-only', commit, '--', 'src/trajectory_game/').decode('utf-8').splitlines()
    repo_paths += [name for name in listed if name.endswith('.py')]
    originals = {name: committed_file(commit, name) for name in repo_paths}
    if not any(name.endswith('/launcher.py') for name in originals):
        raise ValueError('committed launcher missing')
    deployed = {}
    for name, data in originals.items():
        if name.startswith(BATCH_PATH):
            destination = name[len(BATCH_PATH):]
        else:
            destination = name[len('src/'):]
        deployed[destination] = data
    cfg['remote_root'] = REMOTE_BASE + '/jobs/' + run_id
    deployed[CONFIG] = (json.dumps(cfg, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
    for name, data in deployed.items():
        if name.endswith('.py'):
            ast.parse(data.decode('utf-8'), filename=name)
        elif name.endswith('.json'):
            json.loads(data)
    sha = lambda data: hashlib.sha256(data).hexdigest()
    manifest = {'source_commit': commit,
                'committed_sha256': {name: sha(data) for name, data in sorted(originals.items())},
                'deployed_sha256': {name: sha(data) for name, data in sorted(deployed.items())}}
    return cfg, manifest, deployed


def bundle_files(files):
    result = io.BytesIO()
    with tarfile.open(fileobj=result, mode='w:gz') as tar:
        for name, data in sorted(files.items()):
            item = tarfile.TarInfo(name)
            item.size = len(data)
            item.mode = 0o644
            item.mtime = 0
            tar.addfile(item, io.BytesIO(data))
    return result.getvalue()


def ssh_command():
    return ['ssh', '-T', '-o', 'ConnectTimeout=24', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'UpdateHostKeys=no', '-o', 'NumberOfPasswordPrompts=1',
            '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6',
            '-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no',
            'desay@10.128.131.169', 'python3', '-B', '-']


def ssh_environment():
    env = dict(os.environ)
    env['SSH_ASKPASS'] = 'C:/Users/UID06604/.ssh/desay-askpass.cmd'
    env['SSH_ASKPASS_REQUIRE'] = 'force'
    env['DISPLAY'] = 'none'
    return env


REMOTE = r'''
import base64,hashlib,io,json,os,signal,subprocess,tarfile,time,traceback
from pathlib import Path
root=Path(CFG['remote_root']); run=root/'runs'/RUN
root.mkdir(parents=True,exist_ok=False)
def status(stage,**values):
 data=dict(stage=stage,updated_unix=time.time(),supervisor_pid=os.getpid(),**values)
 tmp=root/'job_status.tmp';tmp.write_text(json.dumps(data)+'\n');tmp.replace(root/'job_status.json')
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
status('preparing')
error=None;code=None;outputs={}
try:
 devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
 if [item for group in devices for item in group.get('DeviceIDs',[])] != [CFG['gpu_uuid']]:
  raise RuntimeError('container GPU device request differs from GPU4')
 gpu=subprocess.check_output(['nvidia-smi','-i','4','--query-gpu=uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True).strip().split(',')
 if len(gpu)!=3 or gpu[0].strip()!=CFG['gpu_uuid'] or int(gpu[1].strip())!=0 or int(gpu[2].strip())!=0:
  raise RuntimeError('GPU4 is occupied or has an unexpected identity: '+str(gpu))
 apps=subprocess.check_output(['nvidia-smi','--query-compute-apps=gpu_uuid,pid','--format=csv,noheader'],text=True)
 if any(CFG['gpu_uuid'] in line for line in apps.splitlines()):raise RuntimeError('GPU4 has a compute process')
 seen=set()
 with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA,validate=True))) as tar:
  for item in tar:
   dest=(root/item.name).resolve()
   if not item.isfile() or not dest.is_relative_to(root) or item.name not in HASHES or item.name in seen:
    raise ValueError('unexpected archive member')
   raw=tar.extractfile(item).read()
   if hashlib.sha256(raw).hexdigest()!=HASHES[item.name]:raise ValueError('source hash mismatch')
   seen.add(item.name);dest.parent.mkdir(parents=True,exist_ok=True)
   with dest.open('xb') as out:out.write(raw)
 if seen!=set(HASHES):raise ValueError('source archive incomplete')
 (root/'source_sha256.json').write_text(json.dumps(HASHES,indent=2)+'\n')
 cmd=['python3','-m','trajectory_game.launcher','--config','configs/road_probe_server169.json',
      '--protocol','configs/road_probe_protocol_v1.json','--run-id',RUN]
 with (root/'launcher.log').open('xb') as log:
  child=subprocess.Popen(cmd,cwd=root,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
  status('running',launcher_pid=child.pid)
  try:code=child.wait(timeout=900)
  except subprocess.TimeoutExpired:
   child.send_signal(signal.SIGTERM)
   try:child.wait(timeout=40)
   except subprocess.TimeoutExpired:child.kill();child.wait()
   raise TimeoutError('road probe exceeded 15 minutes')
 if code:raise RuntimeError('launcher failed with exit code '+str(code))
 for name in ('pilot_summary.json','renderer_gpu_attribution.json','status.json','source_sha256.json','config.json'):
  outputs[name]=digest(run/name)
except BaseException:
 error=traceback.format_exc()
receipt=dict(status='failed' if error else 'passed',run_id=RUN,remote_root=str(root),source_commit=COMMIT,
             deployed_sha256=HASHES,output_sha256=outputs,launcher_exit_code=code,error=error,
             supervisor_pid=os.getpid(),training_performed=False)
with (root/'receipt.json').open('x') as out:json.dump(receipt,out,indent=2);out.write('\n')
status(receipt['status'])
print(json.dumps(receipt),flush=True)
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--source-commit', required=True)
    args = parser.parse_args()
    cfg, manifest, files = frozen_files(args.source_commit, args.run_id)
    payload = bundle_files(files)
    header = (f"CFG={cfg!r}\nRUN={args.run_id!r}\nCOMMIT={manifest['source_commit']!r}\n"
              f"HASHES={manifest['deployed_sha256']!r}\nDATA={base64.b64encode(payload).decode('ascii')!r}\n")
    command = subprocess.run(ssh_command(), input=(header + REMOTE).encode('utf-8'),
                             capture_output=True, env=ssh_environment(), timeout=1020)
    if command.returncode:
        raise RuntimeError('SSH dispatch failed; inspect the unique remote job before retrying: '
                           + command.stderr.decode('utf-8', errors='replace')[-3000:])
    receipt = json.loads(command.stdout)
    if (receipt['run_id'] != args.run_id or receipt['source_commit'] != manifest['source_commit']
            or receipt['deployed_sha256'] != manifest['deployed_sha256']):
        raise ValueError('remote receipt differs from frozen source')
    record = {'dispatch_receipt': receipt, 'frozen_manifest': manifest}
    target = BATCH / 'records' / f'dispatch_{args.run_id}.json'
    target.parent.mkdir(exist_ok=True)
    with target.open('x', encoding='utf-8', newline='\n') as out:
        json.dump(record, out, indent=2, ensure_ascii=False); out.write('\n')
    print(json.dumps({key: receipt[key] for key in ('status', 'run_id', 'remote_root', 'source_commit')}))
    if receipt['status'] != 'passed':
        raise RuntimeError(receipt['error'])


if __name__ == '__main__':
    main()
