"""Inspect an exact CPU-fit supervisor without changing or restarting its worker."""
import argparse
import datetime
import json
from pathlib import Path
import re
import subprocess
from collect_run import SSH_OPTIONS


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--batch',type=Path,required=True);parser.add_argument('--run-id',required=True)
    parser.add_argument('--supervisor-pid',type=int,required=True);parser.add_argument('--update-state',action='store_true');args=parser.parse_args()
    root=Path(__file__).resolve().parents[1];batch=args.batch.resolve();assert batch.is_relative_to(root/'batches')
    assert re.fullmatch(r'[A-Za-z0-9_-]{1,80}',args.run_id) and args.supervisor_pid>0
    cfg=json.loads((batch/'configs/server169.json').read_text('utf-8'));assert cfg['server']=='10.128.131.169'
    script='ROOT='+repr(cfg['remote_root'])+'\nRUN='+repr(args.run_id)+'\nPID='+repr(args.supervisor_pid)+'\n'+'''from pathlib import Path
import datetime,json
root=Path(ROOT);run=root/'runs'/RUN
def read(path):return json.loads(path.read_text()) if path.is_file() else None
p=Path('/proc')/str(PID)/'cmdline';arguments=p.read_bytes().split(bytes([0])) if p.exists() else []
matched=str(root/'cpu_launch.py').encode() in arguments and RUN.encode() in arguments
summary=read(run/'training_summary.json');runtime=read(run/'runtime.json')
result={'run_id':RUN,'checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'supervisor_pid':PID,
        'supervisor_exists':p.exists(),'supervisor_matches':matched,'status':read(run/'status.json'),'progress':read(run/'progress.json'),
        'runtime':runtime,'summary':summary,'job':read(root/'records/jobs'/(RUN+'.json'))}
if result['status'] and result['status']['stage']=='failed':
 for name in ['client.log','launcher_error.txt','training_error.json']:
  path=run/name
  if path.is_file():result[name]=path.read_text()[-3000:]
print(json.dumps(result))
'''
    response=subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'],input=script,text=True,encoding='utf-8',capture_output=True,check=True)
    value=json.loads(response.stdout);jobs=batch/'records/jobs';jobs.mkdir(exist_ok=True)
    (jobs/(args.run_id+'.latest.json')).write_text(json.dumps(value,indent=2)+'\n','utf-8')
    if args.update_state:
        state_path=root/'progress/goal_state.json';state=json.loads(state_path.read_text('utf-8'));entries=state.get('active_cpu_experiment_processes',[])
        entry=next(e for e in entries if e['run_id']==args.run_id and e['supervisor_pid']==args.supervisor_pid)
        entry.update(observed_stage=(value['status'] or {}).get('stage'),last_checked_at=value['checked_at'],supervisor_matches=value['supervisor_matches'])
        stage=(value['status'] or {}).get('stage')
        if stage in ['passed','failed'] and not value['supervisor_matches']:
            state['active_cpu_experiment_processes']=[e for e in entries if e is not entry]
            key='completed_cpu_experiment_processes' if stage=='passed' else 'failed_cpu_experiment_processes'
            state[key]=[e for e in state.get(key,[]) if e['run_id']!=args.run_id]+[entry]
        state['updated_at']=value['checked_at'];state_path.write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n','utf-8')
    display={k:value[k] for k in ['run_id','checked_at','supervisor_pid','supervisor_matches','status','progress']}
    if value['runtime']:display['device']={k:value['runtime'][k] for k in ['device','CUDA_device_count','threads']}
    if value['summary']:display['metrics']=value['summary']['test_family_macro_metrics']
    for key in ['client.log','launcher_error.txt','training_error.json']:
        if key in value:display[key]=value[key]
    print(json.dumps(display,ensure_ascii=False))


if __name__=='__main__':main()
