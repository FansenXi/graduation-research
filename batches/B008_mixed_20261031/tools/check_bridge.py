"""Verify coordinate invariance, protocol timing and three-goal safety latches."""
from pathlib import Path
from dataclasses import replace
import ast
import copy
import hashlib
import json
import math
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1];sys.path[:0]=[str(batch),str(root/'src')]
from mixed_rules import Actor,Snapshot,parameters
from ledger import snapshot_from_states,intervention_target,Goals,validate_protocol


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def raw_actor(s,y,vs,vy,half_s,half_y,origin,yaw):
    angle=math.radians(yaw);c=math.cos(angle);sine=math.sin(angle)
    def world(along,lateral):return [origin[0]+along*c-lateral*sine,origin[1]+along*sine+lateral*c,.5]
    return {'position_m':world(s,y),'velocity_mps':[vs*c-vy*sine,vs*sine+vy*c,0.],
        'bounding_box_world_vertices_m':[world(s+ds,y+dy) for ds,dy in [(-half_s,-half_y),(-half_s,half_y),(half_s,half_y),(half_s,-half_y)]]}


def snapshot(t,ego_s=0.,merge_s=8.,merge_y=-3.5,cross_y=4.2):
    return Snapshot(t,(Actor('ego','vehicle',ego_s,0.,0.,0.,2.45,.95),Actor('merger','vehicle',merge_s,merge_y,0.,0.,2.4,.95),Actor('crosser','pedestrian',26.,cross_y,0.,0.,.3,.3)))


def main():
    protocol=read(batch/'configs/intervention6.draft.json');validate_protocol(protocol,.05);projection_checks=0
    expected=[('ego',4.,0.,2.,.1,2.45,.95),('merger',11.,-2.,3.,.4,2.4,.95),('crosser',26.,2.,0.,-1.3,.3,.3)]
    for yaw in [0.,30.,90.,179.,-120.]:
        for origin in [[0.,0.],[-28.582,140.536]]:
            raw={r:raw_actor(s,y,vs,vy,hs,hy,origin,yaw) for r,s,y,vs,vy,hs,hy in expected}
            projected=snapshot_from_states(2.,raw,origin,yaw,'pedestrian')
            for role,s,y,vs,vy,hs,hy in expected:
                a=projected.actor(role)
                assert max(abs(x-z) for x,z in zip([a.s_m,a.lateral_m,a.v_s_mps,a.v_lateral_mps,a.half_s_m,a.half_lateral_m],[s,y,vs,vy,hs,hy]))<1e-8
                projection_checks+=1
    goal=Goals(protocol,parameters('pedestrian',101));goal.update(snapshot(0.))
    goal.update(snapshot(1.,ego_s=40.1));assert goal.times['ego']==1. and not goal.ready()
    goal.update(snapshot(2.,ego_s=39.9,merge_s=21.,merge_y=0.));assert goal.times['ego']==1. and goal.times['merger']==2.
    goal.update(snapshot(3.,ego_s=76.,merge_s=20.9,merge_y=0.,cross_y=-6.1));assert goal.times['crosser']==3. and goal.all_time==3. and goal.exit_time==3.
    goal.update(snapshot(4.95,ego_s=75.99,merge_s=20.9,merge_y=0.,cross_y=-5.99));assert not goal.ready() and goal.times['crosser']==3.
    goal.update(snapshot(5.,ego_s=75.99,merge_s=20.9,merge_y=0.,cross_y=-5.99));assert goal.ready() and goal.observed_tail_s()==2.
    targets=0
    for k in range(400):
        t=k*.05
        for action in protocol['actions']:
            speed=intervention_target(t,action,protocol)
            expected_speed=3. if k<40 else (0. if (action=='early_yield' and 40<=k<280) or (action=='late_yield' and 120<=k<280) else 6.)
            assert speed==expected_speed;targets+=1
    rejected=0;bad_protocols=[]
    for key,value in [('expected_episodes',5),('ego_exit_s_m',81.),('cruise_target_speed_mps',6.1),('seeds',[True]),('conditions',['unknown'])]:bad_protocols.append({**protocol,key:value})
    bad=copy.deepcopy(protocol);bad['intervention_windows_s']['early_yield']=[2.02,14.];bad_protocols.append(bad)
    for p in bad_protocols:
        try:validate_protocol(p,.05)
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid protocol accepted')
    try:goal.update(snapshot(5.))
    except ValueError:rejected+=1
    else:raise AssertionError('Duplicate goal clock accepted')
    tree=ast.parse((batch/'mixed_loop.py').read_text('utf-8'))
    loop=next(n for n in ast.walk(tree) if isinstance(n,ast.For) and isinstance(n.target,ast.Name) and n.target.id=='step')
    collision=next(i for i,n in enumerate(loop.body) if isinstance(n,ast.If) and "any(row['collisions'].values())"==ast.unparse(n.test))
    completion=next(i for i,n in enumerate(loop.body) if isinstance(n,ast.If) and ast.unparse(n.test)=='guard_frame is not None and frame > guard_frame')
    assert collision<completion
    result={'status':'passed','coordinate_projection_checks':projection_checks,'target_schedule_checks':targets,
        'three_goal_latches_and_tail':'passed','collision_priority_and_extra_sensor_guard_frame':'passed','invalid_state_rejections':rejected,
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'ledger.py',batch/'mixed_loop.py',batch/'configs/intervention6.draft.json']}}
    (batch/'records/bridge_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
