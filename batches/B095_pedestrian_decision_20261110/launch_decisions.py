"""Freeze and run a decision stage under the cooperative GPU4 lock."""
import argparse
import ast
import base64
from hashlib import sha256
import io
import json
from pathlib import Path
import subprocess
import tarfile

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--run-id',required=True)
    p.add_argument('--mode',choices=['inputs','vlm','evaluate','ablate','compare'],required=True)
    p.add_argument('--input-run',default='inputs_v1')
    p.add_argument('--vlm-run',default='vlm_v1')
    p.add_argument('--model',choices=['internvl2_1b','internvl2_2b'],default='internvl2_1b')
    p.add_argument('--first-run',default='memory_ablation_v1')
    p.add_argument('--second-run',default='memory_ablation_2b_v1')
    args=p.parse_args()
    for value in (args.run_id,args.input_run,args.vlm_run,args.first_run,args.second_run):
        if not value or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in value):
            p.error('run identifiers must contain only lowercase letters, numbers, _ or -')
    cfg=json.loads((BATCH/'configs/server169.json').read_bytes())
    files={path.name:path for path in BATCH.glob('*.py')}
    files.update({'configs/'+path.name:path for path in (BATCH/'configs').glob('*.json')})
    files.update({'trajectory_game/'+path.name:path for path in (ROOT/'src/trajectory_game').glob('*.py')})
    archive=io.BytesIO();hashes={}
    with tarfile.open(fileobj=archive,mode='w:gz') as tar:
        for name,path in sorted(files.items()):
            data=path.read_bytes()
            if path.suffix=='.py':ast.parse(data.decode('utf-8'),filename=name)
            elif path.suffix=='.json':json.loads(data)
            hashes[name]=sha256(data).hexdigest()
            item=tarfile.TarInfo(name);item.size=len(data);tar.addfile(item,io.BytesIO(data))
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    remote=(f'CFG={cfg!r}\nEXPERIMENT={vars(args)!r}\nDATA={base64.b64encode(archive.getvalue()).decode()!r}\n'
            f'HASHES={hashes!r}\nCOMMIT={commit!r}\n')+r'''
import base64,contextlib,fcntl,hashlib,io,json,os,subprocess,sys,tarfile,time
from pathlib import Path
root=Path(CFG['remote_root']);run=root/'runs'/EXPERIMENT['run_id'];gpu=CFG['gpu_uuid'];mode=EXPERIMENT['mode']
assert gpu=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' and CFG['gpu_index']==4 and CFG['server']=='10.128.131.169'
need_gpu=mode in ('vlm','ablate')
with contextlib.ExitStack() as stack:
 if need_gpu:
  lock=stack.enter_context(open(CFG['gpu_lock'],'rb'));fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  card=[x.strip() for x in subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True).split(',')]
  assert card==['4',gpu,'0','0'],card
 devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True))
 assert [x for d in devices for x in d['DeviceIDs']]==[gpu]
 assert subprocess.check_output(['docker','inspect','--format','{{.State.Status}}',CFG['client_container']],text=True).strip()=='running'
 run.mkdir(parents=True,exist_ok=False);source=run/'source';source.mkdir()
 with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA))) as tar:
  assert {item.name for item in tar}==set(HASHES)
 with tarfile.open(fileobj=io.BytesIO(base64.b64decode(DATA))) as tar:
  for item in tar:
   dst=(source/item.name).resolve();assert item.isfile() and dst.is_relative_to(source)
   data=tar.extractfile(item).read();assert hashlib.sha256(data).hexdigest()==HASHES[item.name]
   dst.parent.mkdir(parents=True,exist_ok=True);dst.write_bytes(data)
 (run/'source_sha256.json').write_text(json.dumps(HASHES,indent=2)+'\n')
 script=source/('compare_models.py' if mode=='compare' else 'decision_'+mode+'.py');out=run/'output';vision=Path(CFG['vision_root'])/'runs'
 command=['docker','exec','-w',str(Path(CFG['resources_root'])/'upstream/simlingo'),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python'),str(script)]
 if mode=='inputs':command+=['--manifest',str(vision/'catalog_v1/output/visual/manifest.json'),
                             '--tracks',str(vision/'tracking_multi_frcnn_v1/output/result.json'),'--structure',str(source/'configs/catalog_structure.json')]
 elif mode=='vlm':command+=['--manifest',str(root/'runs'/EXPERIMENT['input_run']/'output/manifest.json'),'--resources',CFG['resources_root']]
 elif mode=='ablate':command+=['--manifest',str(root/'runs'/EXPERIMENT['input_run']/'output/manifest.json'),
                               '--prior',str(root/'runs'/EXPERIMENT['vlm_run']/'output/result.json'),'--resources',CFG['resources_root'],
                               '--model',EXPERIMENT['model'],'--role-models-root',str(root.parent.parent/'resources/role_models')]
 elif mode=='compare':command+=['--first',str(root/'runs'/EXPERIMENT['first_run']/'output/result.json'),
                                '--second',str(root/'runs'/EXPERIMENT['second_run']/'output/result.json')]
 else:command+=['--result',str(root/'runs'/EXPERIMENT['vlm_run']/'output/result.json')]
 command+=['--out',str(out)]
 sys.path.insert(0,str(source));from trajectory_game.gpu_evidence import capture_attribution
 proof=None;start=time.time();code=None;error=None;result=None
 try:
  with (run/'client.log').open('xb') as log:
   child=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
   (run/'status.json').write_text(json.dumps({'status':'running','supervisor_pid':os.getpid(),'child_pid':child.pid,'mode':mode,'started_unix':start})+'\n')
   while True:
    try:code=child.wait(timeout=.5);break
    except subprocess.TimeoutExpired:
     if time.time()-start>3600:raise TimeoutError('Stage exceeded one hour')
     if need_gpu and proof is None:proof=capture_attribution(CFG['client_container'],str(script),gpu)
  if code!=0:raise RuntimeError((run/'client.log').read_text(errors='replace')[-6000:])
  result=json.loads((out/'result.json').read_bytes());assert result['status']=='passed' and not result['training_performed']
  if need_gpu:assert proof is not None,'No actual inference GPU attribution'
 except Exception as exc:error=str(exc)
 finally:
  stop="import os,signal;from pathlib import Path;script="+repr(str(script))+"\nfor p in Path('/proc').iterdir():\n if not p.name.isdigit():continue\n try:args=(p/'cmdline').read_bytes().split(b'\\0')\n except OSError:continue\n if script.encode() in args:os.kill(int(p.name),signal.SIGTERM)"
  subprocess.run(['docker','exec',CFG['client_container'],'python3','-c',stop],check=True,timeout=20)
 gpu_after=subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader'],text=True).strip()
 receipt={'status':'failed' if error else 'passed','mode':mode,'experiment':EXPERIMENT,'source_sha256':HASHES,'source_commit':COMMIT,
          'inference_gpu':proof,'duration_s':time.time()-start,'remote_run':str(run),'gpu4_after':gpu_after,'error':error,
          'result_sha256':None if error else hashlib.sha256((out/('summary.json' if mode=='ablate' else 'result.json')).read_bytes()).hexdigest(),
          'result_summary':None if error else {k:result.get(k) for k in ['status','clips','sequences','training_performed']}}
 (run/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
 (run/'status.json').write_text(json.dumps({'status':receipt['status'],'finished_unix':time.time(),'error':error})+'\n')
 print(json.dumps(receipt))
'''
    (BATCH/'work').mkdir(exist_ok=True)
    (BATCH/'work'/f'{args.run_id}_launch.py').write_text(remote,encoding='utf-8',newline='\n')
    ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
         '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=6',
         '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169']
    result=subprocess.run(ssh+['python3','-'],input=remote.encode(),capture_output=True,timeout=3660)
    if result.returncode:raise RuntimeError(result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout);assert receipt['source_sha256']==hashes
    directory=BATCH/'records/receipts'/args.run_id;directory.mkdir(parents=True,exist_ok=True)
    (directory/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
    if receipt['status']!='passed':raise RuntimeError(receipt['error'])
    if args.mode in ('inputs','evaluate','ablate','compare'):
        remote_result=receipt['remote_run']+'/output/'+('summary.json' if args.mode=='ablate' else 'result.json')
        copy=subprocess.run(ssh+['cat',remote_result],capture_output=True,check=True,timeout=60).stdout
        assert sha256(copy).hexdigest()==receipt['result_sha256']
        (BATCH/'results').mkdir(exist_ok=True)
        (BATCH/'results'/f'{args.run_id}.json').write_bytes(copy)
    print(json.dumps({'status':receipt['status'],'mode':args.mode,'duration_s':receipt['duration_s'],
                      'gpu4_after':receipt['gpu4_after'],'result_sha256':receipt['result_sha256']}))


if __name__=='__main__':main()
