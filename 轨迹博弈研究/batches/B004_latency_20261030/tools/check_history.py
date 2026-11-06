"""Audit causal observation ages against the 27 completed physical episodes."""
from pathlib import Path
from dataclasses import replace
import hashlib
import json
import math
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1];sys.path.insert(0,str(batch))
from history import History,Snapshot,align_other


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    assert read(run/'status.json')['stage']=='passed'
    queries=0;missing=0;frames=0;maximum_age_rounding=0.;inputs=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        path=run/summary['episode_id'];initial=read(path/'initial_state.json')
        angle=math.radians(initial['ego']['rotation_deg'][2]);c=math.cos(angle);s=math.sin(angle)
        origin=initial['route_start'];history=History()
        for line in (path/'steps.jsonl').read_text('utf-8').splitlines():
            row=json.loads(line);vx,vy,_=row['other']['velocity_mps'];x,y,_=row['ego']['position_m']
            current=Snapshot(row['frame'],row['time_s'],row['ego_progress_m'],
                -(x-origin[0])*s+(y-origin[1])*c,row['ego_speed_mps'],
                row['other_progress_m'],row['other_lateral_m'],vx*c+vy*s,-vx*s+vy*c,row['other_speed_mps'])
            history.push(current);frames+=1
            for delay in [0.,.1,.5,1.]:
                observation=history.observe(current.time_s,delay)
                if observation is None:
                    assert current.time_s<delay+1e-9;missing+=1;continue
                assert observation.sample.time_s<=current.time_s-delay+1e-9
                assert delay-1e-9<=observation.age_s<delay+.05+1e-8
                maximum_age_rounding=max(maximum_age_rounding,abs(observation.age_s-delay))
                if delay==0.:
                    assert observation.sample==current
                    aligned=align_other(observation)
                    assert aligned['s_m']==current.other_s_m and aligned['lateral_m']==current.other_lateral_m
                queries+=1
        inputs.append({'episode_id':summary['episode_id'],'steps_sha256':sha(path/'steps.jsonl'),'initial_sha256':sha(path/'initial_state.json')})
    a=History();b=History()
    example=Snapshot(10,0.,0.,0.,1.,10.,4.,2.,-1.,2.2)
    for i in range(11):
        sample=replace(example,frame=10+i,time_s=i*.05);a.push(sample);b.push(sample)
    expected=a.observe(.5,.2)
    a.push(replace(example,frame=22,time_s=.6,other_s_m=100.))
    b.push(replace(example,frame=22,time_s=.6,other_s_m=-100.))
    assert a.observe(.5,.2)==b.observe(.5,.2)==expected
    assert align_other(a.observe(.5,.2))==align_other(b.observe(.5,.2))
    try:a.push(replace(example,frame=22,time_s=.6))
    except ValueError:pass
    else:raise AssertionError('A repeated observation was accepted')
    result={'status':'passed','source_run':run.name,'episodes':len(inputs),'executed_frames':frames,
        'queries':queries,'missing_prehistory_queries':missing,'maximum_age_rounding_s':maximum_age_rounding,
        'checks':['sampling at or before the requested time','zero-delay identity','actual age recorded',
                  'future observations do not change an earlier query','compensation uses only sampled state and age','time and frame order'],
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'history.py']},'inputs':inputs}
    (batch/'records/history_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['source_sha256','inputs']},ensure_ascii=False))


if __name__=='__main__':main()
