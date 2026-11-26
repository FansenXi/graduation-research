"""Copy named finished cases while the registered full run keeps executing."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from collect_run import SSH_OPTIONS

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',required=True);parser.add_argument('--tag',required=True)
    parser.add_argument('--episode',action='append',required=True);args=parser.parse_args()
    assert all(re.fullmatch('[A-Za-z0-9_-]{1,160}',v) for v in [args.run_id,args.tag,*args.episode])
    assert len(set(args.episode))==len(args.episode)
    cfg=read(BATCH/'configs/server169.json');assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4
    header='ROOT='+repr(cfg['remote_root'])+'\nRUN='+repr(args.run_id)+'\nTAG='+repr(args.tag)+'\nCASES='+repr(args.episode)+'\n'
    script=header+'''from pathlib import Path
import json,hashlib,tarfile,time
r=Path(ROOT);run=r/'runs'/RUN;folder=r/'exports/finished_cases'/TAG
assert not folder.exists();folder.mkdir(parents=True)
pilot=json.loads((run/'pilot_summary.json').read_text());registered={e['episode_id']:e for e in pilot['episodes']}
assert set(CASES)<=set(registered)
assert all(registered[e]['status'] in ['completed','timeout','collision','offroute','wall_timeout'] for e in CASES)
for name in CASES:assert json.loads((run/name/'summary.json').read_text())==registered[name]
snapshot=folder/'pilot_snapshot.json';snapshot.write_text(json.dumps(pilot,indent=2))
names=['config.json','source_sha256.json','renderer_gpu_attribution.json','inference_gpu_attribution.json','runtime_versions.json']
files=[run/name for name in names]
files+=sorted((run/'source').rglob('*'))
for name in CASES:
 files+=sorted((run/name).glob('*'))
files=[p for p in files if p.is_file()]
manifest=[];archive=folder/'finished_cases.tar.gz'
with tarfile.open(archive,'w:gz') as tar:
 for path in files:
  assert not path.is_symlink() and path.resolve().is_relative_to(run)
  before=hashlib.sha256(path.read_bytes()).hexdigest();size=path.stat().st_size
  manifest.append({'path':path.relative_to(run).as_posix(),'bytes':size,'sha256':before});tar.add(path,arcname=path.relative_to(run))
  assert hashlib.sha256(path.read_bytes()).hexdigest()==before and path.stat().st_size==size
manifest_path=folder/'raw_manifest.json';manifest_path.write_text(json.dumps(manifest,indent=2))
receipt={'status':'finished_case_snapshot','run_fully_audited':False,'run_id':RUN,'tag':TAG,'episode_ids':CASES,
 'created_unix':time.time(),'source_run_stage':json.loads((run/'status.json').read_text())['stage'],
 'archive':str(archive),'bytes':archive.stat().st_size,'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),
 'manifest':str(manifest_path),'manifest_sha256':hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
 'pilot_snapshot':str(snapshot),'pilot_snapshot_sha256':hashlib.sha256(snapshot.read_bytes()).hexdigest(),'file_count':len(manifest)}
(folder/'export_receipt.json').write_text(json.dumps(receipt,indent=2));print(json.dumps(receipt))
'''
    response=subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'],input=script,text=True,capture_output=True,check=True,timeout=120)
    receipt=json.loads(response.stdout);transfer=BATCH/'work/transfers'/args.tag;transfer.mkdir(exist_ok=False)
    records=BATCH/'records/finished_snapshots'/args.tag;records.mkdir(parents=True,exist_ok=False)
    for remote,local in [(receipt['archive'],transfer/'finished_cases.tar.gz'),(receipt['manifest'],records/'raw_manifest.json'),(receipt['pilot_snapshot'],records/'pilot_snapshot.json')]:
        subprocess.run(['scp',*SSH_OPTIONS,cfg['server']+':'+remote,str(local)],check=True,timeout=180)
    archive=transfer/'finished_cases.tar.gz'
    assert sha(archive)==receipt['sha256'] and archive.stat().st_size==receipt['bytes']
    assert sha(records/'raw_manifest.json')==receipt['manifest_sha256'] and sha(records/'pilot_snapshot.json')==receipt['pilot_snapshot_sha256']
    target=BATCH/'records/snapshots'/args.tag;target.mkdir(parents=True,exist_ok=False)
    with tarfile.open(archive) as tar:
        for member in tar.getmembers(): assert member.isfile() and (target/member.name).resolve().is_relative_to(target.resolve())
        tar.extractall(target,filter='data')
    for item in read(records/'raw_manifest.json'):
        path=target/item['path'];assert path.stat().st_size==item['bytes'] and sha(path)==item['sha256']
    receipt['local_snapshot']=str(target.resolve());(records/'export_receipt.json').write_text(json.dumps(receipt,indent=2)+'\n','utf-8')
    print(json.dumps({'status':'snapshot_bytes_verified','cases':len(args.episode),'files':receipt['file_count'],'bytes':receipt['bytes'],'sha256':receipt['sha256']}))


if __name__=='__main__':main()
