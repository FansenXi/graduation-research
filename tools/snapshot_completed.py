"""Export immutable completed cases while the remainder of a run continues."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import subprocess
import tarfile
from collect_run import SSH_OPTIONS


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--batch',type=Path,required=True)
    parser.add_argument('--run-id',required=True);parser.add_argument('--label',required=True)
    parser.add_argument('--episode',action='append',required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[1];batch=args.batch.resolve()
    assert batch.is_relative_to(root/'batches')
    assert all(re.fullmatch(r'[A-Za-z0-9_-]{1,100}',s) for s in [args.run_id,args.label,*args.episode])
    cfg=json.loads((batch/'configs/server169.json').read_text('utf-8'))
    assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4
    header=f'ROOT={cfg["remote_root"]!r}\nRUN={args.run_id!r}\nLABEL={args.label!r}\nCASES={args.episode!r}\n'
    script='''from pathlib import Path
import datetime,hashlib,io,json,tarfile
root=Path(ROOT);run=root/'runs'/RUN
pilot=json.loads((run/'pilot_summary.json').read_text());known={e['episode_id']:e for e in pilot['episodes']}
paths=set()
for case in CASES:
 assert case in known
 folder=run/case
 assert json.loads((folder/'summary.json').read_text())==known[case]
 assert json.loads((folder/'progress.json').read_text())['stage'] in ['completed','collision','timeout','offroute','wall_timeout']
 paths|={p for p in folder.iterdir() if p.is_file() and p.suffix in ['.json','.jsonl','.png']}
paths|={p for p in (run/'source').rglob('*') if p.is_file()}
paths|={run/name for name in ['config.json','source_sha256.json','renderer_gpu_attribution.json','inference_gpu_attribution.json','runtime_versions.json']}
captured={'run_id':RUN,'label':LABEL,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'root_stage':json.loads((run/'status.json').read_text())['stage'],'completed':pilot['completed'],'expected':pilot['expected'],
 'episodes':[known[case] for case in CASES]}
exports=root/'exports';exports.mkdir(exist_ok=True)
name=RUN+'_'+LABEL+'_snapshot';archive=exports/(name+'.tar.gz');receipt_path=exports/(name+'.json')
assert not archive.exists() and not receipt_path.exists()
files=[]
with tarfile.open(archive,'w:gz') as tar:
 for path in sorted(paths):
  relative=path.relative_to(run).as_posix();data=path.read_bytes()
  item=tarfile.TarInfo(relative);item.size=len(data);tar.addfile(item,io.BytesIO(data))
  files.append({'path':relative,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
 data=(json.dumps(captured,indent=2)+'\\n').encode();item=tarfile.TarInfo('snapshot_state.json');item.size=len(data);tar.addfile(item,io.BytesIO(data))
 files.append({'path':'snapshot_state.json','bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
receipt={'archive':str(archive),'bytes':archive.stat().st_size,'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),
 'files':files,'state':captured,'remote_root':str(root),'receipt':str(receipt_path)}
receipt_path.write_text(json.dumps(receipt,indent=2));print(json.dumps(receipt))
'''
    response=subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'],input=header+script,text=True,
        encoding='utf-8',capture_output=True,check=True,timeout=90)
    receipt=json.loads(response.stdout);name=args.run_id+'_'+args.label
    transfer=batch/'work/transfers';transfer.mkdir(parents=True,exist_ok=True);archive=transfer/(name+'_snapshot.tar.gz')
    subprocess.run(['scp',*SSH_OPTIONS,cfg['server']+':'+receipt['archive'],str(archive)],check=True,timeout=600)
    assert archive.stat().st_size==receipt['bytes'] and hashlib.sha256(archive.read_bytes()).hexdigest()==receipt['sha256']
    destination=batch/'records/snapshots'/name;destination.mkdir(parents=True,exist_ok=False)
    with tarfile.open(archive) as tar:
        for item in tar.getmembers():
            assert item.isfile() and (destination/item.name).resolve().is_relative_to(destination.resolve())
        tar.extractall(destination,filter='data')
    for item in receipt['files']:
        path=destination/item['path']
        assert path.stat().st_size==item['bytes'] and hashlib.sha256(path.read_bytes()).hexdigest()==item['sha256']
    (destination/'snapshot_receipt.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'destination':str(destination),'verified_files':len(receipt['files']),
        'bytes':receipt['bytes'],'sha256':receipt['sha256'],'root_stage':receipt['state']['root_stage']},ensure_ascii=False))


if __name__=='__main__':main()
