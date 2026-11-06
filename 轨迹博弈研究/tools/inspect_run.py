"""Inspect an exact server169 run and persist a timestamped continuation checkpoint."""
from pathlib import Path
import argparse
import json
import re
import subprocess
from collect_run import SSH_OPTIONS


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--batch',type=Path,required=True)
    parser.add_argument('--run-id',required=True);parser.add_argument('--supervisor-pid',type=int,required=True)
    parser.add_argument('--update-state',action='store_true');args=parser.parse_args()
    root=Path(__file__).resolve().parents[1];batch=args.batch.resolve()
    assert batch.is_relative_to(root/'batches') and args.supervisor_pid>0
    assert re.fullmatch(r'[A-Za-z0-9_-]{1,80}',args.run_id)
    cfg=json.loads((batch/'configs/server169.json').read_text('utf-8'))
    assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4
    assert cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    source='''from pathlib import Path
import datetime,json,subprocess
root=Path(REMOTE_ROOT);run=root/'runs'/RUN_ID
def read(path):return json.loads(path.read_text()) if path.is_file() else None
process=Path('/proc')/str(PID)/'cmdline'
arguments=process.read_bytes().split(b'\\0') if process.exists() else []
matched=RUN_ID.encode() in arguments and str(root/'launch.py').encode() in arguments
summary=read(run/'pilot_summary.json') or {}
fields=['episode_id','family','initial_variant','method','status','ego_completion','other_completion','collision','ego_progress_m','ego_goal_time_s']
episodes=[{k:e.get(k) for k in fields} for e in summary.get('episodes',[])]
unfinished=[];completed_ids={e['episode_id'] for e in summary.get('episodes',[])}
for path in run.glob('*/progress.json'):
 if path.parent.name in completed_ids:continue
 value=read(path)
 if value.get('stage') in ['running','loading_model']:unfinished.append({'episode_id':path.parent.name,**value})
active=unfinished if matched else []
gpu=subprocess.check_output(['nvidia-smi','-i',UUID,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'],text=True,timeout=20).strip().split(', ')
assert int(gpu[0])==4 and gpu[1]==UUID
result={'run_id':RUN_ID,'server':'10.128.131.169','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'supervisor_pid':PID,'supervisor_pid_exists':process.exists(),'supervisor_matches':matched,
 'status':read(run/'status.json'),'completed':summary.get('completed'),'expected':summary.get('expected'),
 'episodes':episodes,'active_episodes':active,'unfinished_episode_records':unfinished,'source_manifest_present':(run/'source_sha256.json').is_file(),
 'inference_gpu_receipt':read(run/'inference_gpu_attribution.json'),
 'gpu':{'gpu_index':4,'gpu_uuid':UUID,'memory_used_mib':int(gpu[2]),'utilization_percent':int(gpu[3])}}
print(json.dumps(result))
'''
    header=f'REMOTE_ROOT={cfg["remote_root"]!r}\nRUN_ID={args.run_id!r}\nPID={args.supervisor_pid!r}\nUUID={cfg["gpu_uuid"]!r}\n'
    observed=subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'],input=header+source,text=True,
                            encoding='utf-8',capture_output=True,check=True,timeout=90)
    value=json.loads(observed.stdout)
    target=batch/'records/jobs'/(args.run_id+'.latest.json');target.parent.mkdir(parents=True,exist_ok=True)
    temporary=target.with_suffix('.tmp');temporary.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n','utf-8');temporary.replace(target)
    if args.update_state:
        path=root/'progress/goal_state.json';state=json.loads(path.read_text('utf-8'))
        matches=[x for x in state['active_experiment_processes'] if x['run_id']==args.run_id and x['supervisor_pid']==args.supervisor_pid]
        assert len(matches)==1
        matches[0].update(last_checked_at=value['checked_at'],completed=value['completed'],expected=value['expected'],
            current_episode=value['active_episodes'][0]['episode_id'] if value['active_episodes'] else None,
            observed_stage=(value['status'] or {}).get('stage'),supervisor_matches=value['supervisor_matches'])
        state['latest_resource_check']={'server':cfg['server'],**value['gpu'],'checked_at':value['checked_at']}
        state['updated_at']=value['checked_at']
        if state.get('current_batch')==batch.name:
            stage=(value['status'] or {}).get('stage')
            state['note']=f"{args.run_id}已核对，阶段{stage}，完成{value['completed']}/{value['expected']}；监督进程匹配={value['supervisor_matches']}。"
        temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n','utf-8');temporary.replace(path)
    print(json.dumps({k:v for k,v in value.items() if k not in ['episodes','inference_gpu_receipt']}|
        {'last_results':value['episodes'][-3:],'checkpoint':str(target)},ensure_ascii=False))


if __name__=='__main__':main()
