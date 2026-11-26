"""Collect a terminal server169 run, verify all bytes and retain small receipts."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile

SSH_OPTIONS=['-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no',
             '-o','NumberOfPasswordPrompts=1','-o','ConnectTimeout=10']


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--batch',type=Path,required=True)
    parser.add_argument('--run-id',required=True)
    parser.add_argument('--allow-failed',action='store_true')
    args=parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',args.run_id):raise ValueError('Invalid run identifier')
    batch=args.batch.resolve()
    config=json.loads((batch/'configs/server169.json').read_text('utf-8'))
    if config['server']!='10.128.131.169':raise ValueError('This collector is configured for server169')
    remote_root=config['remote_root']
    script="""from pathlib import Path
import json,hashlib,tarfile
root=Path(REMOTE_ROOT)
run=root/'runs'/RUN_ID
status=json.loads((run/'status.json').read_text())
allowed=['passed','failed'] if ALLOW_FAILED else ['passed']
assert status['stage'] in allowed, 'Run is not an accepted terminal state: '+str(status)
folder=root/'exports';folder.mkdir(exist_ok=True)
archive=folder/(RUN_ID+'.tar.gz');manifest_path=folder/(RUN_ID+'.manifest.json')
receipt_path=folder/(RUN_ID+'.export.json')
if not (archive.exists() and manifest_path.exists() and receipt_path.exists()):
 files=[]
 with tarfile.open(archive,'w:gz') as tar:
  for path in sorted(run.rglob('*')):
   rel=path.relative_to(run)
   if any(x in ['home','agent'] for x in rel.parts):continue
   if not path.is_file():continue
   assert not path.is_symlink(), 'Unexpected linked file: '+str(path)
   files.append({'path':rel.as_posix(),'bytes':path.stat().st_size,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
   tar.add(path,arcname=rel)
 manifest_path.write_text(json.dumps(files,indent=2))
 receipt={'run_id':RUN_ID,'status':status['stage'],'archive':str(archive),
  'bytes':archive.stat().st_size,'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),
  'manifest':str(manifest_path),'file_count':len(files),'remote_root':str(root)}
 receipt_path.write_text(json.dumps(receipt,indent=2))
receipt=json.loads(receipt_path.read_text())
assert hashlib.sha256(archive.read_bytes()).hexdigest()==receipt['sha256']
print(json.dumps(receipt))
"""
    # Values enter Python source as quoted literals; SSH executes only python3 -.
    header=f'REMOTE_ROOT={remote_root!r}\nRUN_ID={args.run_id!r}\nALLOW_FAILED={args.allow_failed!r}\n'
    result=subprocess.run(['ssh',*SSH_OPTIONS,config['server'],'python3','-'],input=header+script,
                          text=True,encoding='utf-8',capture_output=True,check=True,timeout=600)
    receipt=json.loads(result.stdout)
    transfer=batch/'work/transfers';transfer.mkdir(parents=True,exist_ok=True)
    archive=transfer/(args.run_id+'.tar.gz');manifest_file=transfer/(args.run_id+'.manifest.json')
    for remote,local in [(receipt['archive'],archive),(receipt['manifest'],manifest_file)]:
        if local==archive and local.is_file() and hashlib.sha256(local.read_bytes()).hexdigest()==receipt['sha256']:
            continue
        subprocess.run(['scp',*SSH_OPTIONS,config['server']+':'+remote,str(local)],check=True,timeout=1800)
    if archive.stat().st_size!=receipt['bytes'] or hashlib.sha256(archive.read_bytes()).hexdigest()!=receipt['sha256']:
        raise ValueError('Transferred archive verification failed')
    manifest=json.loads(manifest_file.read_text('utf-8'))
    raw=(batch/'records/raw').resolve();raw.mkdir(parents=True,exist_ok=True)
    destination=raw/args.run_id
    target=destination if destination.exists() else raw/(args.run_id+'.extracting_'+str(os.getpid()))
    if not target.resolve().is_relative_to(raw):raise ValueError('Invalid extraction target')
    if not destination.exists():
        target.mkdir(exist_ok=False)
        with tarfile.open(archive) as tar:
            for member in tar.getmembers():
                if not (target/member.name).resolve().is_relative_to(target.resolve()) or not member.isfile():
                    raise ValueError('Invalid archive member: '+member.name)
            tar.extractall(target,filter='data')
    for item in manifest:
        path=(target/item['path']).resolve()
        if not path.is_relative_to(target.resolve()) or path.stat().st_size!=item['bytes']:
            raise ValueError('Raw file verification failed: '+item['path'])
        if hashlib.sha256(path.read_bytes()).hexdigest()!=item['sha256']:
            raise ValueError('Raw file hash differs: '+item['path'])
    if target!=destination:target.rename(destination)
    records=batch/'records/receipts'/args.run_id;records.mkdir(parents=True,exist_ok=True)
    for name in ['status.json','config.json','source_sha256.json','renderer_gpu_attribution.json',
                 'inference_gpu_attribution.json','runtime_versions.json','route_preflight.json']:
        if (destination/name).is_file():shutil.copy2(destination/name,records/name)
    (records/'raw_manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n','utf-8')
    (records/'export_receipt.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'run_id':args.run_id,'status':receipt['status'],'bytes':receipt['bytes'],
        'sha256':receipt['sha256'],'verified_files':len(manifest),'raw':str(destination)},ensure_ascii=False))


if __name__=='__main__':main()
