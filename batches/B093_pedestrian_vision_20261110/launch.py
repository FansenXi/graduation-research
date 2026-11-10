"""Freeze and run a B093 CPU or GPU4 stage with isolated input paths."""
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
    p=argparse.ArgumentParser();p.add_argument('--run-id',required=True)
    p.add_argument('--mode',choices=['catalog','visual_language','visual_tracking','evaluate'],required=True)
    p.add_argument('--dataset-run',default='catalog_v1');p.add_argument('--language-run',default='language_v1');p.add_argument('--tracking-run',default='tracking_v1')
    p.add_argument('--detector',choices=['ssdlite','fasterrcnn'],default='ssdlite')
    args=p.parse_args()
    for value in (args.run_id,args.dataset_run,args.language_run,args.tracking_run):
        if not value or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789_-' for c in value):p.error('run identifiers must be lowercase')
    cfg=json.loads((BATCH/'configs/server169.json').read_bytes());experiment=vars(args)
    files={p.name:p for p in BATCH.glob('*.py')};files.update({'configs/'+p.name:p for p in (BATCH/'configs').glob('*.json')})
    files.update({'trajectory_game/'+p.name:p for p in (ROOT/'src/trajectory_game').glob('*.py')})
    assert args.mode+'.py' in files
    archive=io.BytesIO();hashes={}
    with tarfile.open(fileobj=archive,mode='w:gz') as tar:
        for name,path in sorted(files.items()):
            data=path.read_bytes()
            if path.suffix=='.py':ast.parse(data.decode('utf-8'),filename=name)
            elif path.suffix=='.json':json.loads(data)
            hashes[name]=sha256(data).hexdigest();item=tarfile.TarInfo(name);item.size=len(data);tar.addfile(item,io.BytesIO(data))
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    header=f'CFG={cfg!r}\nEXPERIMENT={experiment!r}\nDATA={base64.b64encode(archive.getvalue()).decode()!r}\nHASHES={hashes!r}\nCOMMIT={commit!r}\n'
    remote=header+r'''
import base64,contextlib,fcntl,hashlib,io,json,subprocess,sys,tarfile,time
from pathlib import Path
root=Path(CFG['remote_root']);run=root/'runs'/EXPERIMENT['run_id'];gpu=CFG['gpu_uuid'];mode=EXPERIMENT['mode']
assert gpu=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' and CFG['gpu_index']==4 and CFG['server']=='10.128.131.169'
need_gpu=mode in ['visual_language','visual_tracking']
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
 script=source/(mode+'.py');out=run/'output';dataset=root/'runs'/EXPERIMENT['dataset_run']/'output'
 command=['docker','exec','-w',str(Path(CFG['resources_root'])/'upstream/simlingo'),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python'),str(script)]
 if mode=='catalog':command+=['--config',str(source/'configs/catalog.json')]
 elif mode in ['visual_language','visual_tracking']:
  command+=['--manifest',str(dataset/'visual/manifest.json')]
  if mode=='visual_language':command+=['--resources',CFG['resources_root']]
  else:
   names={'ssdlite':'ssdlite320_mobilenet_v3_large_coco-a79551df.pth','fasterrcnn':'fasterrcnn_mobilenet_v3_large_320_fpn-907ea3f9.pth'}
   command+=['--weights',str(root.parent.parent/'resources/vision_models'/names[EXPERIMENT['detector']]),'--detector',EXPERIMENT['detector']]
 else:
  command+=['--labels',str(dataset/'labels/ground_truth.json'),'--language',str(root/'runs'/EXPERIMENT['language_run']/'output/result.json'),
            '--tracking',str(root/'runs'/EXPERIMENT['tracking_run']/'output/result.json')]
 command+=['--out',str(out)]
 sys.path.insert(0,str(source));from trajectory_game.gpu_evidence import capture_attribution
 proof=None;start=time.time();code=None;error=None
 try:
  with (run/'client.log').open('xb') as log:
   child=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
   while True:
    try:code=child.wait(timeout=.25);break
    except subprocess.TimeoutExpired:
     if time.time()-start>1200:raise TimeoutError('Stage exceeded 20 minutes')
     if need_gpu and proof is None:proof=capture_attribution(CFG['client_container'],str(script),gpu)
  if code!=0:raise RuntimeError((run/'client.log').read_text(errors='replace')[-4000:])
  result=json.loads((out/'result.json').read_bytes());assert result['status']=='passed' and not result['training_performed']
  if need_gpu:assert proof is not None,'No actual inference GPU attribution'
 except Exception as exc:error=str(exc)
 finally:
  stop="import os,signal;from pathlib import Path;script="+repr(str(script))+"\nfor p in Path('/proc').iterdir():\n if not p.name.isdigit():continue\n try:args=(p/'cmdline').read_bytes().split(b'\\0')\n except OSError:continue\n if script.encode() in args:os.kill(int(p.name),signal.SIGTERM)"
  subprocess.run(['docker','exec',CFG['client_container'],'python3','-c',stop],check=True,timeout=20)
 gpu_after=subprocess.check_output(['nvidia-smi','-i',gpu,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader'],text=True).strip()
 receipt={'status':'failed' if error else 'passed','mode':mode,'experiment':EXPERIMENT,'source_sha256':HASHES,'source_commit':COMMIT,
          'inference_gpu':proof,'duration_s':time.time()-start,'remote_run':str(run),'gpu4_after':gpu_after,'error':error,
          'result':None if error else result}
 (run/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
 print(json.dumps(receipt))
'''
    (BATCH/'work').mkdir(exist_ok=True);(BATCH/'work'/f'{args.run_id}_launch.py').write_text(remote,encoding='utf-8',newline='\n')
    ssh=['ssh','-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1','-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']
    result=subprocess.run(ssh,input=remote.encode(),capture_output=True,timeout=1280)
    if result.returncode:raise RuntimeError(result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout);assert receipt['source_sha256']==hashes
    directory=BATCH/'records/receipts'/args.run_id;directory.mkdir(parents=True,exist_ok=True)
    (directory/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8',newline='\n')
    if receipt['status']!='passed':raise RuntimeError(receipt['error'])
    (BATCH/'results').mkdir(exist_ok=True)
    (BATCH/'results'/f'{args.run_id}.json').write_text(json.dumps(receipt['result'],indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':receipt['status'],'mode':args.mode,'duration_s':receipt['duration_s'],'gpu4_after':receipt['gpu4_after']}))


if __name__=='__main__':main()
