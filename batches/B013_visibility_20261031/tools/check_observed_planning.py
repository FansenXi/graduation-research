"""Check image-gated measurement, cached shape, compensation and planning clocks."""
from pathlib import Path
from dataclasses import replace
import ast
import copy
import hashlib
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];sys.path[:0]=[str(BATCH),str(ROOT/'tools'),str(ROOT/'src')]
from verify_numbers import assert_payload
from visibility import VisibleTrack
from observer import ShapeMeasurement,measure_visible
from pair_model import Controller,Scene,predict,encode
from joint_prediction import Actor
from closed_loop import validate
from goals import Checkpoint,GoalSpec


def main():
    protocol=json.loads((BATCH/'configs/pilot8.draft.json').read_text('utf-8'));validate(protocol,.05)
    calibration=json.loads((BATCH/'configs/moving_calibration3.draft.json').read_text('utf-8'));validate(calibration,.05)
    projection_checks=0
    for yaw in [0.,30.,90.,179.,-120.]:
        for origin in [[0.,0.],[-28.582,140.536]]:
            a=math.radians(yaw);c,s=math.cos(a),math.sin(a)
            def world(along,lateral,z):return [origin[0]+along*c-lateral*s,origin[1]+along*s+lateral*c,z]
            raw={'position_m':world(22.,3.1,.7),'velocity_mps':[-s*(-1.3),c*(-1.3),0.],
                'bounding_box_world_vertices_m':[world(22.+x,3.1+y,.7+z) for x in [-.4,.4] for y in [-.3,.3] for z in [-.6,.6]]}
            m=measure_visible(raw,101,1.,origin,yaw,'pedestrian')
            assert_payload([m.s_m,m.lateral_m,m.v_s_mps,m.v_lateral_mps,m.half_s_m,m.half_lateral_m],[22.,3.1,0.,-1.3,.4,.3]);projection_checks+=1
    own=Actor('ego','vehicle',2.,0.,2.,0.,2.4,1.);controllers={m:Controller(protocol['planning'],m,.05,2.,3.,6.) for m in protocol['methods']};track=VisibleTrack(4,2.);calls=0;checks=0;compensation_checks=0;zero_age=0;hidden=0
    for step in range(66):
        frame=100+step;t=step*.05;visible=6<=step<44 or step>=60
        def read():
            nonlocal calls
            assert visible;calls+=1
            return ShapeMeasurement(frame,t,22.,4.2-1.3*t,0.,-1.3,.3,.35,'pedestrian')
        obs=track.update(frame,t,10 if visible else 0,read)
        if not visible:hidden+=1
        results={method:c.advance(own,obs,step,frame) for method,c in controllers.items()}
        for method,(target,plan,phase) in results.items():
            checks+=1
            if step<40:assert target==3. and plan is None and phase=='prefix'
            if plan is not None:
                saved=plan['scene']['other'];sample=obs.sample;age=obs.age_s if method.endswith('_compensated') else 0.
                assert abs(saved['lateral_m']-(sample.lateral_m+sample.v_lateral_mps*age))<1e-9
                assert saved['half_s_m']==.3 and saved['half_lateral_m']==.35
        for left,right in [('cv','cv_compensated'),('response','response_compensated')]:
            x,y=results[left],results[right]
            if x[1] is not None and y[1] is not None:
                if obs.age_s==0:
                    assert x[0]==y[0];assert_payload(encode(x[1]['options']),encode(y[1]['options']));zero_age+=1
                else:
                    actual=4.2-1.3*t;uncomp=x[1]['scene']['other']['lateral_m'];comp=y[1]['scene']['other']['lateral_m']
                    assert abs(comp-actual)<1e-9 and abs(uncomp-actual)>.01;compensation_checks+=1
    assert calls==sum(6<=s<44 or s>=60 for s in range(66)) and hidden>0 and compensation_checks>0 and zero_age>0
    # A cached moving actor's dimensions remain fixed even when an unseen state reader would return a different body.
    cached=track.last
    def forbidden():raise AssertionError('Hidden reader called')
    stale=track.update(166,3.3,0,forbidden);assert stale.sample==cached and stale.sample.half_s_m==.3
    expired_track=VisibleTrack(4,.1);controller=Controller(protocol['planning'],'cv',.05,0.,3.,6.)
    phases=[]
    for step in range(7):
        t=step*.05;frame=200+step;visible=step in [1,6]
        obs=expired_track.update(frame,t,10 if visible else 0,lambda:ShapeMeasurement(frame,t,22.,3.,0.,-1.3,.3,.3,'pedestrian'))
        value,plan,phase=controller.advance(own,obs,step,frame);phases.append(phase)
        if step in [0,4,5]:assert value==6. and plan is None
    assert phases[0]=='cold_start' and phases[4]=='track_expired' and phases[6]=='planned'
    goal=Checkpoint(GoalSpec('pass_through',40.,75.,2.));goal.update(1.,3.,None);goal.advance_unavailable(1.05)
    assert goal.last_time_s==1.05 and goal.ego_goal_time_s is None and goal.both_goals_time_s is None
    c=Controller(protocol['planning'],'response',.05,0.,3.,6.);settings=c.settings;scene=Scene(own,Actor('crosser','pedestrian',22.,4.2,0.,-1.3,.3,.3),22.,40.,-6.)
    trajectories=predict(scene,(3.,)*settings.horizon_steps,'cv',settings)
    for i,row in enumerate(trajectories[0]['trajectory']):assert abs(row['other'].lateral_m-(4.2-1.3*(i+1)*settings.dt_s))<1e-9
    prefix=(3.,)*10;left=predict(scene,prefix+(0.,)*(settings.horizon_steps-10),'response',settings);right=predict(scene,prefix+(6.,)*(settings.horizon_steps-10),'response',settings)
    for a,b in zip(left,right):assert a['trajectory'][:10]==b['trajectory'][:10]
    waiting=Scene(replace(own,s_m=8.,v_s_mps=3.),replace(scene.other,lateral_m=4.2,v_lateral_mps=0.),22.,40.,-6.)
    yielding=predict(waiting,(0.,)*settings.horizon_steps,'response',settings);passing=predict(waiting,(6.,)*settings.horizon_steps,'response',settings)
    assert any(a['other'].lateral_m!=b['other'].lateral_m for left,right in zip(yielding,passing) for a,b in zip(left['trajectory'],right['trajectory']))
    rejected=0
    for field,value in [('expected_episodes',9),('mode','unknown'),('occluder_settle_frames',100),('prefix_duration_s',2.03)]:
        bad=copy.deepcopy(protocol);bad[field]=value
        try:validate(bad,.05)
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid protocol accepted')
    bad=copy.deepcopy(protocol);bad['planning']['npc_private']={}
    try:validate(bad,.05)
    except ValueError:rejected+=1
    else:raise AssertionError('Private planning input accepted')
    tree=ast.parse((BATCH/'closed_loop.py').read_text('utf-8'));calls_ast=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and isinstance(n.func.value,ast.Name) and n.func.value.id=='planner' and n.func.attr=='advance']
    assert len(calls_ast)==1 and [ast.unparse(x) for x in calls_ast[0].args]==['ego_state','observation','step','frame']
    result={'status':'passed','execution':'CPU software fixtures','coordinate_projection_checks':projection_checks,'planner_clock_steps':checks,'gated_measurement_calls':calls,'hidden_frames_without_reader':hidden+1,'zero_age_equivalent_plan_pairs':zero_age,'hidden_motion_compensation_checks':compensation_checks,
        'cached_shape_and_age_expiry':'passed','unavailable_goal_clock_preserves_latches':'passed','cv_exact_motion_and_response_prefix_causality':'passed','candidate_conditioned_crossing_response_witness':'passed','planner_call_has_odometry_and_gated_observation_only':'passed','invalid_protocol_rejections':rejected,
        'source_sha256':{str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [BATCH/'observer.py',BATCH/'pair_model.py',BATCH/'closed_loop.py',BATCH/'goals.py',Path(__file__)]}}
    (BATCH/'records/observer_planning_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
