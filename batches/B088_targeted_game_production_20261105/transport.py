"""Dispatch and collect one immutable round on the verified GPU4 runner."""

import base64
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile

from targets import BATCH, ROOT, read_json, write_json

BASE = ROOT/'batches/B083_av2_crossings_20261105'
SSH = ['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes',
       '-o','NumberOfPasswordPrompts=1','-o','PreferredAuthentications=password',
       '-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']

DISPATCH = r'''
import base64,fcntl,hashlib,io,json,socket,subprocess,tarfile
from pathlib import Path
root=Path(CFG['remote_root'])
receipt=root/'dispatch.json'
if receipt.is_file():
 info=json.loads(receipt.read_bytes())
 assert info['bundle_sha256']==DIGEST and info['run_id']==RUN
 print(json.dumps(info))
 raise SystemExit()
gpu=CFG['gpu_uuid']
assert (CFG['server'],CFG['gpu_index'],gpu)==('10.128.131.169',4,'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487')
devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
assert [device for item in devices for device in item.get('DeviceIDs',[])]==[gpu],devices
with open(CFG['gpu_lock'],'rb') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 card=[v.strip() for v in subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used','--format=csv,noheader,nounits'],text=True).split(',')]
 assert card==['4',gpu,'0'],card
 for port in range(CFG['rpc_port'],CFG['rpc_port']+3):
  with socket.socket() as sock:sock.bind(('127.0.0.1',port))
 data=base64.b64decode(DATA)
 assert hashlib.sha256(data).hexdigest()==DIGEST
 root.mkdir(parents=True,exist_ok=False)
 with tarfile.open(fileobj=io.BytesIO(data)) as tar:
  assert {member.name for member in tar.getmembers()}==HASHES.keys()
  for member in tar.getmembers():
   target=(root/member.name).resolve()
   assert member.isfile() and target.is_relative_to(root)
   content=tar.extractfile(member).read()
   assert hashlib.sha256(content).hexdigest()==HASHES[member.name]
   target.parent.mkdir(parents=True,exist_ok=True)
   target.write_bytes(content)
 (root/'source.tar.gz').write_bytes(data)
command=['python3','-m','trajectory_game.launcher','--config','configs/server169.json',
         '--protocol','configs/physical_protocol.json','--run-id',RUN]
with (root/'supervisor.log').open('xb') as out:
 child=subprocess.Popen(command,cwd=root,stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
info={'run_id':RUN,'remote_root':str(root),'supervisor_pid':child.pid,'bundle_sha256':DIGEST,
      'gpu_uuid':gpu,'gpu_index':4,'gpu_at_dispatch':card}
tmp=root/'dispatch.tmp'
tmp.write_text(json.dumps(info,indent=2))
tmp.replace(receipt)
print(json.dumps(info))
'''

WAIT = r'''
import json,time
from pathlib import Path
root=Path(JOB['remote_root'])
run=root/'runs'/JOB['run_id']
status=run/'status.json'
pid=Path('/proc')/str(JOB['supervisor_pid'])/'cmdline'
for _ in range(240):
 if status.is_file() and json.loads(status.read_bytes())['stage'] in ('passed','failed'):
  if not pid.exists() or JOB['run_id'].encode() not in pid.read_bytes():
   break
 time.sleep(2)
else:
 raise RuntimeError('Round still running; rerun locally to resume collection')
print(status.read_text())
'''

COLLECT = r'''
import json,subprocess,sys
from pathlib import Path
run=Path(JOB['remote_root'])/'runs'/JOB['run_id']
assert json.loads((run/'status.json').read_bytes())['stage'] in ('passed','failed')
files=[p for p in ('status.json','pilot_summary.json','renderer_gpu_attribution.json',
                   'source_sha256.json','cleanup.log','launcher_error.txt') if (run/p).is_file()]
for name in EPISODES:
 for filename in ('steps.jsonl','episode_summary.json','resolved_run_spec.json'):
  path=f'cases/{name}/{filename}'
  if (run/path).is_file():
   files.append(path)
subprocess.run(['tar','-czf','-','-C',str(run),'--',*files],stdout=sys.stdout.buffer,check=True)
'''


def remote(source, stdout=subprocess.PIPE, timeout=55):
    proc = subprocess.run(SSH,input=source.encode(),stdout=stdout,stderr=subprocess.PIPE,timeout=timeout)
    if proc.returncode:
        raise RuntimeError(proc.stderr.decode('utf-8',errors='replace'))
    return proc.stdout


def download_traces(round_dir, job, episodes):
    remote(f'JOB={job!r}\n'+WAIT,timeout=510)
    archive = round_dir/'traces.tar.gz'
    request = f'JOB={job!r}\nEPISODES={episodes!r}\n'+COLLECT
    for attempt in range(2):
        try:
            with archive.open('wb') as stream:
                remote(request,stdout=stream,timeout=180)
            with tarfile.open(archive) as tar:
                tar.getmembers()
            return archive
        except (subprocess.TimeoutExpired,RuntimeError,tarfile.TarError,EOFError):
            if attempt == 1:
                raise


def bundle_round(round_dir, run, cases):
    cfg = read_json(BASE/'configs/server169.json')
    cfg['remote_root'] = cfg['remote_root'].rsplit('/',1)[0]+'/'+BATCH.name+'/'+run
    configs = {'configs/physical_cases.json':{'cases':cases},
               'configs/physical_protocol.json':{'carla_quality':'Low','cases':'configs/physical_cases.json',
                                                 'lane_width_tolerance_m':.75}}
    inputs = {name:(BASE/name).read_bytes() for name in ('physical_client.py','prepare_cases.py','acquire.py')}
    cfg['source_files'] = sorted([*inputs,*configs,'configs/server169.json'])
    configs['configs/server169.json'] = cfg
    inputs.update({name:(json.dumps(config,indent=2,allow_nan=False)+'\n').encode()
                   for name,config in configs.items()})
    inputs.update({'trajectory_game/'+p.name:p.read_bytes() for p in (ROOT/'src/trajectory_game').glob('*.py')})
    hashes = {name:sha256(content).hexdigest() for name,content in sorted(inputs.items())}
    manifest_path = round_dir/'source_manifest.json'
    bundle_path = round_dir/'source.tar.gz'
    if manifest_path.exists():
        old = read_json(manifest_path)
        bundle = bundle_path.read_bytes()
        if old != {'bundle_sha256':sha256(bundle).hexdigest(),'files':hashes}:
            raise ValueError('Resume requires the frozen source and configuration')
    else:
        data = io.BytesIO()
        with tarfile.open(fileobj=data,mode='w:gz') as tar:
            for name in hashes:
                member = tarfile.TarInfo(name)
                member.size = len(inputs[name])
                tar.addfile(member,io.BytesIO(inputs[name]))
        bundle = data.getvalue()
        bundle_path.write_bytes(bundle)
        write_json(manifest_path,{'bundle_sha256':sha256(bundle).hexdigest(),'files':hashes})
    return cfg,bundle,hashes


def run_round(round_dir, run, cases):
    cfg,bundle,hashes = bundle_round(round_dir,run,cases)
    raw = round_dir/'raw'
    receipt_path = round_dir/'dispatch.json'
    if receipt_path.exists():
        job = read_json(receipt_path)
        if job['run_id']!=run or job['bundle_sha256']!=sha256(bundle).hexdigest():
            raise ValueError('Round receipt differs from the frozen bundle')
    else:
        header = (f'CFG={cfg!r}\nRUN={run!r}\nHASHES={hashes!r}\nDIGEST={sha256(bundle).hexdigest()!r}\n'
                  f'DATA={base64.b64encode(bundle).decode()!r}\n')
        job = json.loads(remote(header+DISPATCH))
        write_json(receipt_path,job)
    print(f"{run}: GPU4 supervisor {job['supervisor_pid']}",flush=True)
    if not raw.exists():
        episodes = [cfg['episodes'][0]['episode_id'] for case in cases for cfg in case['arms'].values()]
        archive = download_traces(round_dir,job,episodes)
        temporary = round_dir/'raw.download'
        with tarfile.open(archive) as tar:
            for item in tar.getmembers():
                if not item.isfile() or not (temporary/item.name).resolve().is_relative_to(temporary.resolve()):
                    raise ValueError('Unexpected file in CARLA trace export')
            temporary.mkdir(exist_ok=True)
            tar.extractall(temporary,filter='data')
        temporary.rename(raw)
    status = read_json(raw/'status.json')['stage']
    if (raw/'source_sha256.json').is_file() and read_json(raw/'source_sha256.json')!=hashes:
        raise ValueError('Remote frozen source differs from the dispatched bundle')
    attribution = raw/'renderer_gpu_attribution.json'
    if attribution.is_file() and {p['gpu_uuid'] for p in read_json(attribution)}!={job['gpu_uuid']}:
        raise ValueError('Renderer did not use the registered GPU4')
    if status=='passed' and not all((raw/name).is_file() for name in ('source_sha256.json',
                                                   'renderer_gpu_attribution.json','cleanup.log')):
        raise ValueError('Successful physical round is missing execution evidence')
    if (raw/'cleanup.log').is_file() and read_json(raw/'cleanup.log')['remaining']:
        raise ValueError('Physical round has remaining processes')
    return raw,status
