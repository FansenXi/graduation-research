"""Verify explicitly selected finished cases using CPU while the full run continues."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from collect_run import SSH_OPTIONS
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--snapshot-tag',required=True);parser.add_argument('--out-tag',required=True);args=parser.parse_args()
    assert all(re.fullmatch('[A-Za-z0-9_-]{1,80}',v) for v in [args.snapshot_tag,args.out_tag])
    cfg=read(BATCH/'configs/server169.json');receipt=read(BATCH/'records/finished_snapshots'/args.snapshot_tag/'export_receipt.json')
    assert receipt['status']=='finished_case_snapshot' and not receipt['run_fully_audited']
    target=BATCH/'results'/args.out_tag;assert not target.exists()
    remote=cfg['remote_root'];file=BATCH/'tools/audit_learned_game.py'
    subprocess.run(['scp',*SSH_OPTIONS,str(file),cfg['server']+':'+remote+'/tools/audit_learned_game.py'],check=True,timeout=30)
    header='CFG='+repr(cfg)+'\nRECEIPT='+repr(receipt)+'\nTAG='+repr(args.out_tag)+'\nSCRIPT_SHA='+repr(sha(file))+'\n'
    script=header+'''from pathlib import Path
import hashlib,json,subprocess,time
r=Path(CFG['remote_root']);out=r/'analysis'/TAG;assert not out.exists()
assert hashlib.sha256((r/'tools/audit_learned_game.py').read_bytes()).hexdigest()==SCRIPT_SHA
for key in ['manifest','pilot_snapshot']:
 assert hashlib.sha256(Path(RECEIPT[key]).read_bytes()).hexdigest()==RECEIPT[key+'_sha256']
command=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1','-e','OMP_NUM_THREADS='+str(CFG['cpu_threads']),CFG['client_container'],str(Path(CFG['resources_root'])/'env/bin/python'),str(r/'tools/audit_learned_game.py'),'--run',str(r/'runs'/RECEIPT['run_id']),'--out',str(out),'--case-manifest',RECEIPT['manifest'],'--pilot-snapshot',RECEIPT['pilot_snapshot']]
for name in RECEIPT['episode_ids']: command+=['--episode',name]
started=time.time();result=subprocess.run(command,capture_output=True,text=True,timeout=180)
proof={'status':'passed' if result.returncode==0 else 'failed','CPU_only':True,'command':command,'analysis_script_sha256':SCRIPT_SHA,'snapshot_archive_sha256':RECEIPT['sha256'],'started_unix':started,'ended_unix':time.time(),'returncode':result.returncode,'stdout':result.stdout,'stderr':result.stderr}
(r/'analysis'/(TAG+'.execution.json')).write_text(json.dumps(proof,indent=2));print(result.stdout);assert result.returncode==0,result.stderr
'''
    subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'],input=script,text=True,check=True,timeout=210)
    target.mkdir()
    for remote_name,name in [(remote+'/analysis/'+args.out_tag+'/finished_cases_audit.json','finished_cases_audit.json'),(remote+'/analysis/'+args.out_tag+'.execution.json','execution.json')]:
        subprocess.run(['scp',*SSH_OPTIONS,cfg['server']+':'+remote_name,str(target/name)],check=True,timeout=30)
    audit=read(target/'finished_cases_audit.json');assert audit['status']=='passed' and audit['scope']=='finished_case_snapshot' and audit['run_fully_audited'] is False
    assert set(audit['audited_episode_ids'])==set(receipt['episode_ids']) and audit['analysis_script_sha256']==sha(file)
    assert audit['raw_manifest_sha256']==receipt['manifest_sha256']
    print(json.dumps({'status':'selected_cases_audited','episodes':len(audit['episodes']),'frames':audit['frames_verified'],'plans':audit['full_plans_recomputed']}))


if __name__=='__main__':main()
