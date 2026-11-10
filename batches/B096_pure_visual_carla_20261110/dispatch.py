"""Freeze and supervise one isolated CARLA decision diagnostic on GPU4."""
import argparse
import ast
import base64
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile

BATCH=Path(__file__).resolve().parent;ROOT=BATCH.parents[1]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',required=True);args=parser.parse_args()
    if not args.run_id or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in args.run_id):parser.error('invalid run id')
    cfg=json.loads((BATCH/'configs/server169.json').read_bytes());cfg['remote_root']+='/jobs/'+args.run_id
    files={name:(BATCH/name).read_bytes() for name in cfg['source_files'] if name!='configs/server169.json'}
    files['configs/server169.json']=(json.dumps(cfg,indent=2)+'\n').encode()
    files.update({'trajectory_game/'+p.name:p.read_bytes() for p in (ROOT/'src/trajectory_game').glob('*.py')})
    bundle=io.BytesIO();hashes={}
    with tarfile.open(fileobj=bundle,mode='w:gz') as tar:
        for name,data in sorted(files.items()):
            if name.endswith('.py'):ast.parse(data.decode('utf-8'),filename=name)
            if name.endswith('.json'):json.loads(data)
            hashes[name]=sha256(data).hexdigest();item=tarfile.TarInfo(name);item.size=len(data);tar.addfile(item,io.BytesIO(data))
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    header=f'CFG={cfg!r}\nRUN={args.run_id!r}\nDATA={base64.b64encode(bundle.getvalue()).decode()!r}\nHASHES={hashes!r}\nCOMMIT={commit!r}\n'
    script=header+r'''
import base64,hashlib,io,json,os,signal,subprocess,tarfile,time,traceback
from pathlib import Path
root=Path(CFG['remote_root']);gpu=CFG['gpu_uuid']
assert CFG['server']=='10.128.131.169' and CFG['gpu_index']==4 and gpu=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
assert [i for d in devices for i in d['DeviceIDs']]==[gpu]
root.mkdir(parents=True,exist_ok=False)
with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA))) as tar:
 for item in tar:
  dst=(root/item.name).resolve();assert item.isfile() and dst.is_relative_to(root)
  raw=tar.extractfile(item).read();assert hashlib.sha256(raw).hexdigest()==HASHES[item.name]
  dst.parent.mkdir(parents=True,exist_ok=True);dst.write_bytes(raw)
(root/'source_sha256.json').write_text(json.dumps(HASHES,indent=2)+'\n')
def status(stage,**kw):
 (root/'job_status.json').write_text(json.dumps(dict(stage=stage,updated_unix=time.time(),**kw))+'\n')
status('starting',supervisor_pid=os.getpid());child=None;error=None
try:
 cmd=['python3','-m','trajectory_game.launcher','--config','configs/server169.json','--protocol','configs/protocol.json','--run-id',RUN]
 with (root/'launcher.log').open('xb') as log:
  child=subprocess.Popen(cmd,cwd=root,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
  status('running',supervisor_pid=os.getpid(),launcher_pid=child.pid)
  try:code=child.wait(timeout=10800)
  except subprocess.TimeoutExpired:
   child.send_signal(signal.SIGTERM)
   try:child.wait(timeout=30)
   except subprocess.TimeoutExpired:child.kill();child.wait()
   raise TimeoutError('CARLA diagnostic exceeded three hours')
 if code:raise RuntimeError('CARLA launcher failed: '+(root/'launcher.log').read_text(errors='replace')[-5000:])
 run=root/'runs'/RUN;status('auditing',run=str(run))
 with (root/'audit.log').open('xb') as log:
  subprocess.run(['python3',str(root/'audit.py'),'--run',str(run),'--out',str(root/'audit.json')],cwd=root,stdout=log,stderr=subprocess.STDOUT,check=True,timeout=180)
 audit_hash=hashlib.sha256((root/'audit.json').read_bytes()).hexdigest()
except BaseException:
 error=traceback.format_exc();audit_hash=None
receipt={'status':'failed' if error else 'passed','run_id':RUN,'remote_root':str(root),'source_commit':COMMIT,
         'source_sha256':HASHES,'audit_sha256':audit_hash,'error':error,'training_performed':False}
(root/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');status(receipt['status'],error=error)
print(json.dumps(receipt))
'''
    (BATCH/'work').mkdir(exist_ok=True)
    (BATCH/'work'/f'{args.run_id}_dispatch.py').write_text(script,encoding='utf-8',newline='\n')
    ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
         '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=6',
         '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']
    result=subprocess.run(ssh,input=script.encode(),capture_output=True,timeout=10860)
    if result.returncode:raise RuntimeError(result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout);assert receipt['source_sha256']==hashes
    (BATCH/'records').mkdir(exist_ok=True)
    (BATCH/'records'/f'dispatch_{args.run_id}.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
    if receipt['status']!='passed':raise RuntimeError(receipt['error'])
    print(json.dumps({k:receipt[k] for k in ('status','run_id','remote_root','audit_sha256')}))


if __name__=='__main__':main()
