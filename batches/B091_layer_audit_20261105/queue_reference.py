"""Freeze a reference run now, then wait for its isolated runtime and GPU4."""
import ast
import argparse
import base64
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile
from acquire_reference import SSH,HOST,ROOT as RUNTIME_ROOT

BATCH=Path(__file__).resolve().parent

SUPERVISOR=r'''
import fcntl,json,socket,subprocess,time,traceback
from pathlib import Path
ROOT=Path(__file__).resolve().parent
CFG=json.loads((ROOT/'configs/server169.json').read_bytes())
ACQUISITION=Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/resources/carla_0.9.15')
GPU='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
def status(stage,**kw):
 value=dict(stage=stage,updated_unix=time.time(),training_allowed=False,**kw)
 p=ROOT/'queue_status.tmp';p.write_text(json.dumps(value,indent=2)+'\n');p.replace(ROOT/'queue_status.json')
 print(json.dumps(value),flush=True)
try:
 deadline=time.monotonic()+24*3600
 while True:
  if time.monotonic()>deadline:raise TimeoutError('Reference queue exceeded 24 hours')
  acquisition=json.loads((ACQUISITION/'status.json').read_bytes())
  if acquisition['stage']=='failed':raise RuntimeError('Runtime acquisition failed; see acquisition status')
  if acquisition['stage']!='ready':
   status('waiting_runtime',acquisition=acquisition);time.sleep(30);continue
  with open(CFG['gpu_lock'],'rb') as lock:
   try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
   except BlockingIOError:status('waiting_gpu_lock');time.sleep(30);continue
   card=subprocess.check_output(['nvidia-smi','-i',GPU,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True)
   if [v.strip() for v in card.split(',')]!=['4',GPU,'0','0']:
    fcntl.flock(lock,fcntl.LOCK_UN)
    status('waiting_gpu4',card=card);time.sleep(30);continue
   for port in range(CFG['rpc_port'],CFG['rpc_port']+3):
    with socket.socket() as s:s.bind(('127.0.0.1',port))
  break
 status('running_reference')
 command=['python3','-m','trajectory_game.launcher','--config','configs/server169.json','--protocol','configs/protocol.json','--run-id',ROOT.name]
 with (ROOT/'reference_launcher.log').open('xb') as log:subprocess.run(command,cwd=ROOT,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,check=True)
 run=ROOT/'runs'/ROOT.name
 with (ROOT/'reference_audit.log').open('xb') as log:subprocess.run(['python3',str(ROOT/'audit_reference.py'),'--run',str(run)],cwd=ROOT,stdout=log,stderr=subprocess.STDOUT,check=True,timeout=180)
 status('reference_complete',result=str(run/'reference_audit.json'))
except BaseException:
 status('failed',error=traceback.format_exc());raise
'''


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',default='official_reference_v1')
    args=parser.parse_args();run=args.run_id
    if not run or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in run):
        parser.error('run-id must be a simple lowercase identifier')
    commit=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
    config=json.loads((BATCH/'configs/server169_reference.json').read_bytes())
    config['remote_root']+='/reference_jobs/'+run
    protocol=json.loads((BATCH/'configs/protocol_reference.json').read_bytes())
    pedestrian=json.loads((BATCH/'configs/protocol_pedestrian_epic.json').read_bytes())
    protocol['scenarios']+=pedestrian['scenarios']
    config['source_files']+=['audit_reference.py']
    files={name:(BATCH/name).read_bytes() for name in config['source_files']}
    files['configs/server169.json']=(json.dumps(config,indent=2)+'\n').encode()
    files['configs/protocol.json']=(json.dumps(protocol,indent=2)+'\n').encode()
    files.update({'trajectory_game/'+p.name:p.read_bytes() for p in (BATCH.parents[1]/'src/trajectory_game').glob('*.py')})
    data=io.BytesIO();hashes={}
    with tarfile.open(fileobj=data,mode='w:gz') as tar:
        for name,raw in files.items():
            if name.endswith('.py'):ast.parse(raw.decode())
            hashes[name]=sha256(raw).hexdigest();member=tarfile.TarInfo(name);member.size=len(raw)
            tar.addfile(member,io.BytesIO(raw))
    code='COMMIT='+repr(commit)+'\nBUNDLE_SHA256='+repr(sha256(data.getvalue()).hexdigest())+'\nCFG='+repr(config)+'\nDATA='+repr(base64.b64encode(data.getvalue()).decode())+'\nHASHES='+repr(hashes)+'\nSUPERVISOR='+repr(SUPERVISOR)+'\n'+r'''
from pathlib import Path
import base64,hashlib,io,json,subprocess,tarfile,time
root=Path(CFG['remote_root']);root.mkdir(parents=True,exist_ok=False)
with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA))) as archive:
 for item in archive:
  dst=(root/item.name).resolve();assert item.isfile() and dst.is_relative_to(root)
  raw=archive.extractfile(item).read();assert hashlib.sha256(raw).hexdigest()==HASHES[item.name]
  dst.parent.mkdir(parents=True,exist_ok=True);dst.write_bytes(raw)
(root/'queued_source_sha256.json').write_text(json.dumps(HASHES,indent=2)+'\n')
script=root/'reference_supervisor.py';script.write_text(SUPERVISOR)
with (root/'reference_supervisor.log').open('xb') as log:child=subprocess.Popen(['python3',str(script)],cwd=root,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
print(json.dumps(dict(server=CFG['server'],run_id=root.name,supervisor_pid=child.pid,remote_root=str(root),gpu_index=4,gpu_uuid=CFG['gpu_uuid'],source_commit=COMMIT,source_sha256=BUNDLE_SHA256,file_hashes=HASHES,supervisor_sha256=hashlib.sha256(SUPERVISOR.encode()).hexdigest(),dispatched_at_unix=time.time(),training_allowed=False)))
'''
    result=subprocess.run(SSH+[HOST,'python3','-'],input=code.encode(),capture_output=True,timeout=60)
    if result.returncode:raise RuntimeError(result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout)
    (BATCH/'records'/f'dispatch_{run}.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
    (BATCH/'records/reference_queue_dispatch.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({k:receipt[k] for k in ('run_id','supervisor_pid','remote_root','training_allowed')}))


if __name__=='__main__':main()
