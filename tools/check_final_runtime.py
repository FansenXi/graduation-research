"""Read-only check of the two final runs, GPU4 container and model asset."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import subprocess

from collect_run import SSH_OPTIONS

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    assert not args.out.exists() and args.out.resolve().is_relative_to(ROOT/'progress')
    cfg_path = ROOT/'batches/B038_action_value_20261101/configs/server169.json'
    cfg = json.loads(cfg_path.read_text('utf8'))
    assert cfg['server'] == '10.128.131.169' and cfg['gpu_index'] == 4
    assert cfg['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    runs = [('B037_independent_transfer_20261031','independent_NPC_blind30_v1',30),
            ('B038_action_value_20261101','independent_action_value24_v1',24)]
    header = 'CFG='+repr(cfg)+'\nRUNS='+repr(runs)+'\n'
    source = r'''from pathlib import Path
import hashlib,json,subprocess,time
r=Path(CFG['remote_root']).parent
def read(p):return json.loads(p.read_text())
def matches(pid,root,run):
 p=Path('/proc')/str(pid)/'cmdline'
 argv=p.read_bytes().split(bytes([0])) if p.exists() else []
 return run.encode() in argv and any(str(root).encode() in a for a in argv)
result=[]
for batch,run,count in RUNS:
 root=r/batch;job=read(root/'records/jobs'/(run+'.json'));status=read(root/'runs'/run/'status.json');pilot=read(root/'runs'/run/'pilot_summary.json')
 assert status['stage']=='passed' and pilot['completed']==pilot['expected']==count
 live={key:matches(job.get(key),root,run) for key in ['supervisor_pid','queue_pid']}
 assert not any(live.values()),live
 result.append({'batch':batch,'run_id':run,'stage':status['stage'],'episodes':count,'registered_processes_live':live})
devices=json.loads(subprocess.check_output(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',CFG['client_container']],text=True,timeout=20))
ids=[device for item in devices for device in item.get('DeviceIDs',[])]
assert ids==[CFG['gpu_uuid']],ids
gpu=subprocess.check_output(['nvidia-smi','-i',CFG['gpu_uuid'],'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True,timeout=20).strip().split(', ')
assert int(gpu[0])==4 and gpu[1]==CFG['gpu_uuid']
processes=subprocess.check_output(['docker','top',CFG['client_container'],'-eo','pid,comm'],text=True,timeout=20)
assert 'CarlaUE4' not in processes,processes
weights=Path(CFG['resources_root'])/'assets/simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt'
start=time.time();digest=hashlib.sha256()
with weights.open('rb') as stream:
 for block in iter(lambda:stream.read(8*1024*1024),b''):digest.update(block)
assert digest.hexdigest()=='ec8943723d266ee9f5f56f45d153a163b22616960bfccb741965ea5daa700d28'
print(json.dumps({'status':'passed','server':CFG['server'],'runs':result,'container_device_ids':ids,
 'gpu4':{'index':int(gpu[0]),'uuid':gpu[1],'memory_used_MiB':int(gpu[2]),'utilization_percent':int(gpu[3])},
 'container_processes':processes,'weights_path':str(weights),'weights_bytes':weights.stat().st_size,
 'weights_sha256':digest.hexdigest(),'hash_duration_s':time.time()-start}))
'''
    result = subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'], input=header+source,
                            text=True,encoding='utf8',capture_output=True,check=True,timeout=90)
    proof = json.loads(result.stdout)
    proof.update(checked_at=datetime.now(timezone.utc).isoformat(),
                 config_sha256=hashlib.sha256(cfg_path.read_bytes()).hexdigest(),
                 analysis_source_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                 verification='Read-only remote terminal/process, container DeviceRequests and full checkpoint hash')
    args.out.parent.mkdir(parents=True,exist_ok=True)
    args.out.write_text(json.dumps(proof,indent=2)+'\n','utf8')
    print(json.dumps(proof,ensure_ascii=False))


if __name__ == '__main__':
    main()
