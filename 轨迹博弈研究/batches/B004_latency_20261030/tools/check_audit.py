"""Exercise the latency auditor with derived ledgers and reject altered records."""
from pathlib import Path
from dataclasses import asdict,replace
import copy
import hashlib
import json
import math
import sys
import tempfile

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path[:0]=[str(batch),str(batch/'tools'),str(root/'tools'),str(root/'src')]
from history import Snapshot
import history
import planning
from trajectory_game import response_rules as rules
from verify_numbers import assert_payload
from analyze_latency import audit_episode


def read(p):return json.loads(p.read_text('utf-8'))
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]
def write_lines(p,rows):p.write_text(''.join(json.dumps(row)+'\n' for row in rows),'utf-8')
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    summaries=[e for e in read(run/'pilot_summary.json')['episodes'] if e['initial_variant']=='nominal' and e['method']=='cv']
    checked=[];rejections=[]
    work=batch/'work';work.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='audit_fixture_',dir=work) as temp:
        for summary in summaries:
            source=run/summary['episode_id'];folder=Path(temp)/summary['episode_id'];folder.mkdir()
            initial=read(source/'initial_state.json');(folder/'initial_state.json').write_text(json.dumps(initial),'utf-8')
            rows=lines(source/'steps.jsonl');plans=lines(source/'plans.jsonl')
            angle=math.radians(initial['ego']['rotation_deg'][2]);c=math.cos(angle);s=math.sin(angle);origin=initial['route_start']
            for i,row in enumerate(rows):
                x,y,_=row['ego']['position_m'];vx,vy,_=row['other']['velocity_mps']
                sample=Snapshot(row['frame'],row['time_s'],row['ego_progress_m'],
                    -(x-origin[0])*s+(y-origin[1])*c,row['ego_speed_mps'],row['other_progress_m'],row['other_lateral_m'],
                    vx*c+vy*s,-vx*s+vy*c,row['other_speed_mps'])
                row['executed_snapshot']=asdict(sample)
                row['planner_observation']=row['npc_ego_observation']={'frame':row['frame'],'time_s':row['time_s'],'age_s':0.}
                previous=rows[i-1] if i else row
                row['ego_control_at_frame']=copy.deepcopy(previous['ego_control'])
                other=previous['other_control']
                if summary['family']=='pedestrian_cross':
                    # The original pedestrian log saved only speed; use the recorded route's right vector.
                    direction=[math.sin(angle),-math.cos(angle),0.]
                    row['other_control_at_frame']={'speed':other['target_speed_mps'],'direction':direction}
                    row['other_control']['direction']=direction
                else:row['other_control_at_frame']=copy.deepcopy(other)
            first=Snapshot(**rows[0]['executed_snapshot'])
            warmup=[asdict(replace(first,frame=first.frame+k-20,time_s=(k-20)*.05)) for k in range(20)]
            (folder/'warmup_history.json').write_text(json.dumps(warmup),'utf-8')
            for plan in plans:
                plan['scene']['other_observation_age_s']=0.
                selected,options=planning.choose(planning.Scene(**plan['scene']),summary['method'],initial['protocol']['planning'],plan['model_proposal_speed_mps'])
                plan['planner_metadata']=selected['metadata'];plan['observation']=rows[plan['step']]['planner_observation']
            write_lines(folder/'steps.jsonl',rows);write_lines(folder/'plans.jsonl',plans)
            checked.append(audit_episode(folder,summary,history,rules,planning,assert_payload))
            mutations=[('wrong_observation_frame',lambda x:x[10]['planner_observation'].update(frame=-1)),
                ('wrong_previous_control',lambda x:x[10]['ego_control_at_frame'].update(throttle=2.)),
                ('wrong_physical_axis',lambda x:x[10]['executed_snapshot'].update(other_v_s_mps=100.))]
            for label,mutate in mutations:
                altered=copy.deepcopy(rows);mutate(altered);write_lines(folder/'steps.jsonl',altered)
                try:audit_episode(folder,summary,history,rules,planning,assert_payload)
                except AssertionError:rejections.append({'episode_id':summary['episode_id'],'mutation':label})
                else:raise AssertionError('Altered ledger passed: '+label)
            write_lines(folder/'steps.jsonl',rows)
    result={'status':'passed','fixture_type':'Derived software ledgers from actual B002 trajectories; applied-control fields constructed from commands.',
        'physical_latency_run':False,'episodes':len(checked),'frames':sum(c['frames'] for c in checked),
        'decisions_recomputed':sum(c['decisions_recomputed'] for c in checked),'tamper_rejections':rejections,
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'tools/analyze_latency.py']},
        'inputs':[{'episode_id':e['episode_id'],'steps_sha256':sha(run/e['episode_id']/'steps.jsonl')} for e in summaries]}
    (batch/'records/auditor_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['inputs','source_sha256']},ensure_ascii=False))


if __name__=='__main__':main()
