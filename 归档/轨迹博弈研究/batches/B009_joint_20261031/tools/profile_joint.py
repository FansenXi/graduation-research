"""Measure CPU planning cost for the proposed shared eight-candidate library."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import platform
import statistics
import sys
import time


BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from joint_prediction import Actor,Scene,Settings,choose


def main():
    config=BATCH/'configs/prediction.json';v=json.loads(config.read_text())['prediction'];v['gap_margins_s']=tuple(v['gap_margins_s']);settings=Settings(**v)
    scene=Scene((Actor('ego','vehicle',2.5,0.,2.3,0.,2.45,.93),Actor('merger','vehicle',11.6,-3.5,2.1,0.,2.4,1.1),Actor('crosser','pedestrian',26.,4.2,0.,0.,.3,.3)))
    n=settings.horizon_steps;dt=settings.dt_s
    candidates={name:(speed,)*n for name,speed in [('wait',0.),('slow',1.5),('proposal',3.),('cruise',6.)]}
    for name,switch,before,after in [('wait_resume08',.8,0.,6.),('wait_resume16',1.6,0.,6.),('slow_resume12',1.2,1.5,6.),('cruise_yield10',1.,6.,0.)]:
        candidates[name]=tuple(before if i*dt<switch-1e-8 else after for i in range(n))
    result=[]
    for mode in ['cv','independent','joint']:
        for _ in range(3):choose(scene,candidates,mode,settings)
        durations=[];selection=[]
        for _ in range(30):
            started=time.perf_counter();selected,options=choose(scene,candidates,mode,settings);durations.append(1000*(time.perf_counter()-started));selection.append(selected['candidate'])
        assert len(set(selection))==1
        result.append({'mode':mode,'calls':len(durations),'mean_ms':statistics.mean(durations),'median_ms':statistics.median(durations),
            'p95_ms':sorted(durations)[28],'maximum_ms':max(durations),'selected':selection[0],
            'hypotheses_per_candidate':len(options[0]['forecasts']),'candidates':len(candidates),'horizon_steps':n,'samples_ms':durations})
    output={'status':'passed','execution':'CPU; synthetic scene; model inference and rendering excluded','hostname':platform.node(),'platform':platform.platform(),
        'python':sys.version,'scene':asdict(scene),'candidates':candidates,'measurements':result,
        'configuration_sha256':hashlib.sha256(config.read_bytes()).hexdigest(),'prediction_source_sha256':hashlib.sha256((BATCH/'joint_prediction.py').read_bytes()).hexdigest(),
        'profile_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    folder=BATCH/'records';folder.mkdir(exist_ok=True);(folder/'cpu_profile.json').write_text(json.dumps(output,indent=2)+'\n')
    print(json.dumps({k:v for k,v in output.items() if k not in ['scene','candidates','measurements']}|{'measurements':[{k:v for k,v in row.items() if k!='samples_ms'} for row in result]}))


if __name__=='__main__':main()
