"""Freeze and run the fixed-observation probe on server169 physical GPU4."""
import ast
import argparse
import base64
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile

BATCH=Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument('--run-id',required=True)
parser.add_argument('--source-run',default='layers_fixed_two_v1')
parser.add_argument('--case',default='clear_route_fixed')
parser.add_argument('--frame',type=int,default=250)
args=parser.parse_args()
for value in (args.run_id,args.source_run,args.case):
    if not value or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in value):
        parser.error('run and case names must be simple lowercase identifiers')
if args.frame<0:parser.error('frame must be nonnegative')
experiment=vars(args)
config=json.loads((BATCH/'configs/server169.json').read_bytes())
paths={'replay_network.py':BATCH/'replay_network.py'}
paths.update({'trajectory_game/'+p.name:p for p in (BATCH.parents[1]/'src/trajectory_game').glob('*.py')})
archive=io.BytesIO();hashes={}
with tarfile.open(fileobj=archive,mode='w:gz') as tar:
    for name,path in sorted(paths.items()):
        raw=path.read_bytes();ast.parse(raw.decode('utf-8'));hashes[name]=sha256(raw).hexdigest()
        member=tarfile.TarInfo(name);member.size=len(raw);tar.addfile(member,io.BytesIO(raw))
remote=f'CFG={config!r}\nEXPERIMENT={experiment!r}\nDATA={base64.b64encode(archive.getvalue()).decode()!r}\nHASHES={hashes!r}\n'+r'''
import base64,fcntl,hashlib,io,json,os,signal,subprocess,sys,tarfile,time
from pathlib import Path
root=Path(CFG['remote_root']);run=root/'runs'/EXPERIMENT['run_id'];gpu=CFG['gpu_uuid']
assert gpu=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' and CFG['gpu_index']==4
with open(CFG['gpu_lock'],'rb') as lock:
 fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 card=subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True)
 assert [x.strip() for x in card.split(',')]==['4',gpu,'0','0'],card
 devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
 assert [i for d in devices for i in d['DeviceIDs']]==[gpu]
 run.mkdir(parents=True,exist_ok=False);source=run/'source';source.mkdir()
 with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA))) as tar:
  for item in tar:
   dst=(source/item.name).resolve();assert item.isfile() and dst.is_relative_to(source)
   raw=tar.extractfile(item).read();assert hashlib.sha256(raw).hexdigest()==HASHES[item.name]
   dst.parent.mkdir(parents=True,exist_ok=True);dst.write_bytes(raw)
 (run/'source_sha256.json').write_text(json.dumps(HASHES,indent=2))
 episode=root/'runs'/EXPERIMENT['source_run']/'cases'/EXPERIMENT['case']/EXPERIMENT['case']
 script=source/'replay_network.py'
 command=['docker','exec','-w',str(Path(CFG['resources_root'])/'upstream/simlingo'),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python'),
          str(script),'--episode',str(episode),'--frame',str(EXPERIMENT['frame']),'--out',str(run/'output')]
 sys.path.insert(0,str(source))
 from trajectory_game.gpu_evidence import capture_attribution
 proof=None;started=time.time()
 try:
  with (run/'client.log').open('xb') as log:
   child=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
   while True:
    try:code=child.wait(timeout=.25);break
    except subprocess.TimeoutExpired:
     if time.time()-started>180:raise TimeoutError('Prompt probe exceeded three minutes')
     if proof is None:proof=capture_attribution(CFG['client_container'],str(script),gpu)
  assert code==0,(run/'client.log').read_text()[-3000:]
  result=json.loads((run/'output/result.json').read_bytes())
  assert proof is not None or (result['gpu_runtime']['cuda_device_count']==1
          and gpu in result['gpu_runtime']['compute_apps']),'Actual inference GPU attribution missing'
  receipt={'status':'passed','experiment':EXPERIMENT,'source_sha256':HASHES,'inference_gpu':proof,'result':result,
           'duration_s':time.time()-started,'remote_run':str(run)}
 finally:
  stop="import os,signal;from pathlib import Path;script="+repr(str(script))+"\nfor p in Path('/proc').iterdir():\n if not p.name.isdigit():continue\n try:args=(p/'cmdline').read_bytes().split(b'\\0')\n except OSError:continue\n if script.encode() in args:os.kill(int(p.name),signal.SIGTERM)"
  subprocess.run(['docker','exec',CFG['client_container'],'python3','-c',stop],check=True,timeout=20)
 receipt['gpu4_after']=subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader'],text=True)
 (run/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
 print(json.dumps(receipt))
'''
(BATCH/'work/replay_network_launcher.py').write_text(remote,encoding='utf-8',newline='\n')
ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
     '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']
result=subprocess.run(ssh,input=remote.encode(),capture_output=True,timeout=240)
if result.returncode:raise RuntimeError(result.stderr.decode(errors='replace'))
receipt=json.loads(result.stdout)
assert receipt['source_sha256']==hashes
(BATCH/'records/replay_network_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
record_dir=BATCH/'records/receipts'/args.run_id;record_dir.mkdir(parents=True,exist_ok=True)
(record_dir/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
(BATCH/'results'/f'{args.run_id}.json').write_text(json.dumps(receipt['result'],indent=2)+'\n',encoding='utf-8',newline='\n')
print(json.dumps({'status':receipt['status'],'conditions':{r['condition']:r['speed_proposal_mps'] for r in receipt['result']['results']},'gpu4_after':receipt['gpu4_after']}))
