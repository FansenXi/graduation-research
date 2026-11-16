"""Freeze role-only inputs locally and, after scheduling, run on the locked GPU4."""
import argparse
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
from probe import matrix_for_sample, model_input

HOST='desay@10.128.131.169'
GPU='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
CONTAINER='xfs-grad-trajectory169-gpu4-v2'
REMOTE_ROOT='/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches/B098_action_memory_20261110/jobs'
LOCK='/desay200T/ct/dev/uid06604/dev/gpu169_4_operator.lock'
RESOURCES='/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_baseline_20261030'
REVISION='0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
CHECKPOINT=RESOURCES+'/assets/hf-cache/models--OpenGVLab--InternVL2-1B/snapshots/'+REVISION
SSH_OPTIONS=['-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
             '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=6',
             '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no']


def digest(data):return sha256(data).hexdigest()


def safe_id(value):
    if not re.fullmatch('[a-z0-9][a-z0-9_-]{0,79}',value):
        raise ValueError('run and slot identifiers must use lowercase letters, digits, _ or -')
    return value


def add_bytes(archive,name,data):
    entry=tarfile.TarInfo(name);entry.size=len(data);entry.mtime=0;entry.mode=0o644
    archive.addfile(entry,io.BytesIO(data))


def prepare(inputs,matrix,output):
    work=(BATCH/'work').resolve();output=output.resolve()
    if not output.is_relative_to(work):
        raise ValueError('package output must be inside B098 work')
    manifest_path=output.with_suffix('.manifest.json')
    if output.exists() or manifest_path.exists():
        raise FileExistsError('bundle or bundle manifest already exists')
    dataset=json.loads(inputs.read_text(encoding='utf-8'))
    matrix_rows=[json.loads(line) for line in matrix.read_text(encoding='utf-8').splitlines()]
    expected=[row for sample in dataset['samples'] for row in matrix_for_sample(sample)]
    if dataset['missing'] or matrix_rows != expected or len(matrix_rows) != len(dataset['samples'])*45:
        raise ValueError('incomplete or inconsistent paired input matrix')
    if len({sample['sample_id'] for sample in dataset['samples']})!=len(dataset['samples']):
        raise ValueError('duplicate input sample')
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    code=[*sorted((ROOT/'src/trajectory_game').glob('*.py')),*sorted(BATCH.glob('*.py'))]
    rel=[p.relative_to(ROOT).as_posix() for p in code]
    status=subprocess.run(['git','diff','--quiet','HEAD','--',*rel],cwd=ROOT)
    tracked=set(subprocess.check_output(['git','ls-files','-z','--',*rel],cwd=ROOT).decode('utf-8').split('\0'))
    if status.returncode != 0 or not set(rel)<=tracked:
        raise ValueError('freeze requires every packaged source file to be committed and unchanged')
    output.parent.mkdir(parents=True,exist_ok=True)
    files={f'source/{path}':(ROOT/path).read_bytes() for path in rel}
    cleaned=[]
    for sample in dataset['samples']:
        item=model_input(sample)
        item.update({key:sample[key] for key in ('original_prompt','original_prompt_sha256','original_response')})
        cleaned.append(item)
        for image in item['images']:
            path=(inputs.parent/image['path']).resolve()
            if not path.is_relative_to(inputs.parent.resolve()) or not path.is_file():
                raise ValueError('unsafe or missing input image')
            data=path.read_bytes()
            if digest(data)!=image['sha256']:
                raise ValueError('input image hash mismatch')
            name='input/'+image['path']
            if name in files and files[name]!=data:
                raise ValueError('conflicting image path')
            files[name]=data
    clean_data={'schema':dataset['schema'],'source':dataset['source'],'samples':cleaned,
                'missing':dataset['missing'],'candidate_queries':dataset['candidate_queries'],
                'training_performed':False}
    files['input/inputs.json']=(json.dumps(clean_data,ensure_ascii=False,indent=2,allow_nan=False)+'\n').encode()
    files['matrix/matrix.jsonl']=matrix.read_bytes()
    manifest={'schema':'b098.frozen_bundle.v1','source_commit':commit,'samples':len(cleaned),
              'queries':len(matrix_rows),'device_uuid':GPU,'container':CONTAINER,
              'training_performed':False,'files_sha256':{name:digest(data) for name,data in sorted(files.items())}}
    with output.open('xb') as stream:
        with tarfile.open(fileobj=stream,mode='w:gz') as archive:
            for name,data in sorted(files.items()):add_bytes(archive,name,data)
            add_bytes(archive,'manifest.json',(json.dumps(manifest,indent=2)+'\n').encode())
    report={'bundle':str(output),'bundle_sha256':digest(output.read_bytes()),'source_commit':commit,
            'samples':len(cleaned),'queries':len(matrix_rows),'files':len(files),
            'model_input_policy':'pre-decision role-local whitelist; proposal and post-submit queue excluded'}
    with manifest_path.open('x',encoding='utf-8',newline='\n') as stream:
        stream.write(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report))
    return report


REMOTE_SCRIPT=r'''
import fcntl,hashlib,json,os,re,signal,subprocess,sys,tarfile,time,traceback
from pathlib import Path
cfg=json.loads(CONFIG)
run=Path(cfg['run_dir']);uuid=cfg['gpu'];container=cfg['container'];slot=cfg['slot']
def sha(path):
 h=hashlib.sha256()
 with path.open('rb') as f:
  for block in iter(lambda:f.read(1048576),b''):h.update(block)
 return h.hexdigest()
def command(args):return subprocess.check_output(args,text=True,timeout=25).strip()
def capture():
 card=command(['nvidia-smi','-i',uuid,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'])
 processes=command(['nvidia-smi','-i',uuid,'--query-compute-apps=gpu_uuid,pid,process_name,used_memory','--format=csv,noheader,nounits'])
 sockets=command(['ss','-ltnpH'])
 ports=[line for line in sockets.splitlines() if re.search(r':(22600|22601|22602)(?:\s|$)',line)]
 return {'card':card,'compute_processes':processes.splitlines() if processes else [],'carla_ports':ports,'unix_time':time.time()}
receipt={'status':'failed','slot_id':slot,'run_dir':str(run),'gpu_uuid':uuid,'container':container,
         'bundle_sha256':cfg['bundle_sha256'],'training_performed':False}
child=None;proof=None;error=None;before=None;after=None
try:
 bundle=run/'bundle.tar.gz'
 if sha(bundle)!=cfg['bundle_sha256']:raise ValueError('transferred package hash mismatch')
 with tarfile.open(bundle,'r:gz') as tar:
  members=tar.getmembers();named={m.name:m for m in members}
  if len(named)!=len(members) or 'manifest.json' not in named:raise ValueError('invalid package members')
  manifest=json.load(tar.extractfile(named['manifest.json']))
  if set(named)!=set(manifest['files_sha256'])|{'manifest.json'}:raise ValueError('package file list mismatch')
  if manifest['device_uuid']!=uuid or manifest['container']!=container or manifest['training_performed']:raise ValueError('package resource mismatch')
  for name,expected in manifest['files_sha256'].items():
   item=named[name];target=(run/name).resolve()
   if not item.isfile() or not target.is_relative_to(run.resolve()):raise ValueError('unsafe package member')
   data=tar.extractfile(item).read()
   if hashlib.sha256(data).hexdigest()!=expected:raise ValueError('package content mismatch')
   target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data)
 (run/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
 with open(cfg['lock'],'rb') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  receipt['lock']=cfg['lock'];receipt['lock_held_during_run']=True
  before=capture();(run/'resource_before.json').write_text(json.dumps(before,indent=2)+'\n')
  fields=[x.strip() for x in before['card'].split(',')]
  if len(fields)!=4 or fields[:2]!=['4',uuid] or int(fields[2])!=0 or int(fields[3])!=0:raise RuntimeError('GPU4 preflight is not idle')
  if before['compute_processes'] or before['carla_ports']:raise RuntimeError('GPU process or CARLA port occupied')
  devices=json.loads(command(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',container]))
  if [x for d in devices for x in (d.get('DeviceIDs') or [])]!=[uuid]:raise RuntimeError('container device binding mismatch')
  if command(['docker','inspect','--format','{{.State.Status}}',container])!='running':raise RuntimeError('container not running')
  visible=command(['docker','exec',container,'nvidia-smi','--query-gpu=uuid','--format=csv,noheader']).splitlines()
  if [x.strip() for x in visible]!=[uuid]:raise RuntimeError('container sees an unexpected GPU')
  script=run/'source/batches/B098_action_memory_20261110/probe.py'
  cmd=['docker','exec','-e','B098_GPU_LOCK_HELD='+uuid,'-w',cfg['resources']+'/upstream/simlingo',container,
       cfg['resources']+'/env/bin/python',str(script),'--inputs',str(run/'input/inputs.json'),
       '--matrix',str(run/'matrix/matrix.jsonl'),'--out',str(run/'output'),'--checkpoint',cfg['checkpoint'],
       '--slot-id',slot,'--infer']
  sys.path.insert(0,str(run/'source/src'))
  from trajectory_game.gpu_evidence import capture_attribution
  started=time.time()
  try:
   with (run/'client.log').open('xb') as log:
    child=subprocess.Popen(cmd,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
    while child.poll() is None:
     if time.time()-started>1800:raise TimeoutError('GPU run exceeded 30 minutes')
     if proof is None:proof=capture_attribution(container,str(script),uuid)
     time.sleep(1)
    if child.returncode:raise RuntimeError('inference failed; see client.log')
   if proof is None:raise RuntimeError('no GPU attribution captured')
   result=json.loads((run/'output/inference.json').read_text())
   if result['results_sha256']!=sha(run/'output/results.jsonl') or result['queries']!=manifest['queries']:raise RuntimeError('incomplete result')
   receipt.update(inference_gpu=proof,inference=result,source_commit=manifest['source_commit'],duration_s=time.time()-started)
  finally:
   if child is not None and child.poll() is None:child.terminate()
   killer="import os,signal;from pathlib import Path;target="+repr(str(script))+"\nfor p in Path('/proc').iterdir():\n if not p.name.isdigit():continue\n try:a=(p/'cmdline').read_bytes().split(bytes([0]))\n except OSError:continue\n if target.encode() in a:os.kill(int(p.name),signal.SIGTERM)"
   subprocess.run(['docker','exec',container,'python3','-c',killer],timeout=20,check=True)
   for _ in range(10):
    after=capture()
    fields=[x.strip() for x in after['card'].split(',')]
    if len(fields)==4 and fields[:2]==['4',uuid] and fields[2:] == ['0','0'] and not after['compute_processes']:break
    time.sleep(1)
   (run/'resource_after.json').write_text(json.dumps(after,indent=2)+'\n')
   if len(fields)!=4 or fields[:2]!=['4',uuid] or fields[2:]!=['0','0'] or after['compute_processes']:
    raise RuntimeError('GPU4 did not return to idle after run')
  receipt['status']='passed'
except Exception as exc:
 error=str(exc);receipt['error']=error;receipt['traceback']=traceback.format_exc()
receipt['resource_before']=before;receipt['resource_after']=after
(run/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
print(json.dumps(receipt))
'''


def ssh_environment():
    env=os.environ.copy()
    if not env.get('SSH_ASKPASS'):
        askpass=Path(env['USERPROFILE'])/'.ssh/desay-askpass.cmd'
        if not askpass.is_file():raise ValueError('local SSH askpass entry is unavailable')
        env['SSH_ASKPASS']=str(askpass)
    env['SSH_ASKPASS_REQUIRE']='force'
    return env


def run(bundle,run_id,slot_id):
    run_id=safe_id(run_id);slot_id=safe_id(slot_id)
    bundle=bundle.resolve()
    if not bundle.is_relative_to((BATCH/'work').resolve()) or not bundle.is_file():
        raise ValueError('frozen package must be inside B098 work')
    local=BATCH/'work'/'gpu_runs'/run_id
    if local.exists():
        raise FileExistsError('local GPU run directory already exists')
    local.mkdir(parents=True,exist_ok=False)
    remote=REMOTE_ROOT+'/'+run_id
    env=ssh_environment()
    # Run directory is unique; a failed or partial attempt never overwrites a prior run.
    subprocess.run(['ssh',*SSH_OPTIONS,HOST,'mkdir','-p',REMOTE_ROOT],check=True,env=env,timeout=40)
    subprocess.run(['ssh',*SSH_OPTIONS,HOST,'mkdir',remote],check=True,env=env,timeout=40)
    subprocess.run(['scp',*SSH_OPTIONS,str(bundle),f'{HOST}:{remote}/bundle.tar.gz'],check=True,env=env,timeout=600)
    cfg={'run_dir':remote,'gpu':GPU,'container':CONTAINER,'slot':slot_id,'lock':LOCK,
         'resources':RESOURCES,'checkpoint':CHECKPOINT,'bundle_sha256':digest(bundle.read_bytes())}
    script='CONFIG='+repr(json.dumps(cfg))+'\n'+REMOTE_SCRIPT
    result=subprocess.run(['ssh',*SSH_OPTIONS,HOST,'python3','-'],input=script.encode(),capture_output=True,env=env,timeout=1950)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout)
    (local/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')
    if receipt['status']!='passed':raise RuntimeError(receipt.get('error','GPU run failed'))
    for name in ('results.jsonl','inference.json'):
        subprocess.run(['scp',*SSH_OPTIONS,f'{HOST}:{remote}/output/{name}',str(local/name)],check=True,env=env,timeout=600)
    if digest((local/'results.jsonl').read_bytes())!=receipt['inference']['results_sha256']:
        raise ValueError('downloaded result hash mismatch')
    print(json.dumps({'status':'passed','run_id':run_id,'slot_id':slot_id,'queries':receipt['inference']['queries'],
                      'results':str(local/'results.jsonl'),'receipt':str(local/'receipt.json')}))


def main():
    parser=argparse.ArgumentParser()
    action=parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--prepare',action='store_true')
    action.add_argument('--run',action='store_true')
    parser.add_argument('--inputs',type=Path);parser.add_argument('--matrix',type=Path)
    parser.add_argument('--bundle',type=Path,required=True)
    parser.add_argument('--run-id');parser.add_argument('--slot-id')
    args=parser.parse_args()
    if args.prepare:
        if not args.inputs or not args.matrix:parser.error('--prepare requires --inputs and --matrix')
        prepare(args.inputs,args.matrix,args.bundle)
    else:
        if not args.run_id or not args.slot_id:parser.error('--run requires --run-id and centrally scheduled --slot-id')
        run(args.bundle,args.run_id,args.slot_id)


if __name__=='__main__':main()
