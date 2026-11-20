
from pathlib import Path
import json,sys
b=Path(__file__).resolve().parents[1]
root=b.parents[1]
sys.path[:0]=[str(b),str(b/'runtime')]
from method_loop import validate
from control_bridge import ControlBridge
from independent_env import IndependentParticipant
from recovery_policy import target_speed
p=json.loads((b/'configs/protocol.json').read_text('utf-8'))
r=validate(p,.05,b/'configs/reference.json')
p={**p,**{k:v for k,v in p['initial_variants'][0].items() if k!='id'}}
run=root/'batches/B067_n08_simlingo_auxiliary_20261103/records/raw'/r['run_id']/r['episode_id']
rows=[json.loads(x) for x in (run/'steps.jsonl').read_text('utf-8').splitlines()]
initial=json.loads((run/'initial_state.json').read_text('utf-8'))
origin,yaw=initial['route_start'],initial['road_yaw_deg']
bridge=ControlBridge(p,.05,'pi_hold')
npc=IndependentParticipant(p,97,p['npc_styles'][0])
worst=0.
for step,row in enumerate(rows):
    states=row['actors']
    speed,_,_=target_speed('replay',step,bridge.handoff,p,r,states,origin,yaw)
    target,cmd,_=bridge.advance(step,row['ego_speed_mps'],speed,row['ego_progress_m'],row['executed_snapshot']['ego_lateral_m'],
                                 states['ego']['rotation_deg'][2],yaw,row['goal_brake_reason'])
    decision,other,_=npc.advance(step,states,origin,yaw)
    assert target==row['ego_target_speed_mps']
    assert decision==row['npc_decision']
    for new,old in [(cmd,row['ego_control']),(other,row['other_control'])]:
        worst=max(worst,max(abs(value-old[key]) for key,value in new.items()))
assert worst<1e-12
step=r['branch_frame']
arms={}
for name in p['methods']:
    x,source,front=target_speed(name,step,bridge.handoff,p,r,rows[step]['actors'],origin,yaw)
    arms[name]={'target_speed_mps':x,'source':source,'leader':front}
assert arms['replay']['target_speed_mps']==arms['slow']['target_speed_mps']==1.5 and arms['cruise']['target_speed_mps']==6.
assert 1.5<arms['gap_limited']['target_speed_mps']<6.
out=b/'results/offline_preflight.json';out.parent.mkdir(exist_ok=True)
out.write_bytes((json.dumps(dict(status='passed',archived_steps=len(rows),controls_recomputed=2*len(rows),max_control_delta=worst,
                                 branch_frame=step,branch_targets=arms,source_steps_sha256=r['steps_sha256']),indent=2)+'\n').encode())
print(out.read_text())
