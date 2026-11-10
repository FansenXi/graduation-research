"""Verify real-state projection, shared planning and held-control clocks."""
from pathlib import Path
from dataclasses import replace,asdict
import ast
import copy
import hashlib
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];BASE=BATCH.parent/'B008_mixed_20261031'
sys.path[:0]=[str(BATCH),str(ROOT/'src'),str(ROOT/'tools')]
from verify_numbers import assert_payload
from ledger import snapshot_from_states
from planning_bridge import Controller,validate_planning_protocol,encode
from joint_prediction import choose


def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    protocol=json.loads((BATCH/'configs/planning_pilot3.json').read_text('utf-8'));validate_planning_protocol(protocol,.05)
    run=BASE/'records/raw/mixed_intervention6_v2';audit=json.loads((BASE/'results/intervention6/mixed_response_audit.json').read_text('utf-8'));assert audit['checks']['status']=='passed'
    counters={'physical_snapshots':0,'clock_steps':0,'plan_calls':0,'full_candidate_forecast_reconstructions':0,'permuted_actor_input_checks':0}
    for episode in audit['episodes'][:3]:
        folder=run/episode['episode_id'];initial=json.loads((folder/'initial_state.json').read_text('utf-8'));assert sha(folder/'steps.jsonl')==episode['steps_sha256']
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        snapshots=[snapshot_from_states(r['time_s'],r['actors'],initial['route_start'],initial['road_yaw_deg'],'pedestrian') for r in rows[:48]]
        for method in protocol['methods']:
            controller=Controller(protocol['planning'],method,.05,2.,3.);previous=None;plan_steps=[]
            for step,snapshot in enumerate(snapshots):
                target,plan,phase=controller.advance(snapshot,step,100+step);counters['clock_steps']+=1
                if step<40:assert target==3. and plan is None and phase=='prefix'
                elif step%4==0:
                    assert plan is not None and phase=='planned' and plan['step']==step and plan['action_applies_from_frame']==101+step
                    assert set(plan['candidates'])=={'wait','slow','moderate','cruise'}
                    selected,options=choose(__import__('joint_prediction').Scene(**{**plan['scene'],'actors':tuple(__import__('joint_prediction').Actor(**a) for a in plan['scene']['actors'])}),controller.candidates,method,controller.settings)
                    assert selected['candidate']==plan['selected'];assert_payload(encode(options),encode(plan['options']));counters['full_candidate_forecast_reconstructions']+=1
                    plan_steps.append(step);counters['plan_calls']+=1
                else:assert target==previous and plan is None and phase=='held'
                previous=target
            assert plan_steps==[40,44]
            sample=snapshots[40];a=Controller(protocol['planning'],method,.05,0.,3.);b=Controller(protocol['planning'],method,.05,0.,3.)
            x=a.advance(replace(sample,time_s=0.),0,1)[1];y=b.advance(replace(sample,time_s=0.,actors=tuple(reversed(sample.actors))),0,1)[1]
            assert x['selected']==y['selected'];assert_payload(encode(x['options']),encode(y['options']));counters['permuted_actor_input_checks']+=1
        counters['physical_snapshots']+=len(snapshots)
    invalid=[]
    for key,value in [('expected_episodes',4),('methods',['cv','unknown']),('prefix_duration_s',2.05)]:invalid.append({**protocol,key:value})
    for key,value in [('candidate_speeds_mps',{'cruise':7.}),('road_geometry',{**protocol['planning']['road_geometry'],'ego_goal_s_m':39.})]:
        p=copy.deepcopy(protocol);p['planning'][key]=value;invalid.append(p)
    p=copy.deepcopy(protocol);p['planning']['NPC_private_settings']={};invalid.append(p)
    rejected=0
    for p in invalid:
        try:validate_planning_protocol(p,.05)
        except (ValueError,TypeError):rejected+=1
        else:raise AssertionError('Invalid planning protocol accepted')
    c=Controller(protocol['planning'],'cv',.05,2.,3.)
    try:c.advance(snapshots[1],1,101)
    except ValueError:rejected+=1
    else:raise AssertionError('Planner allowed omitted prefix frames')
    for name in ['mixed_rules.py','ledger.py','physical.py']:assert sha(BATCH/name)==sha(BASE/name)
    tree=ast.parse((BATCH/'closed_loop.py').read_text('utf-8'));original=ast.parse((BASE/'mixed_loop.py').read_text('utf-8'))
    def helper(t):return next(n for n in ast.walk(t) if isinstance(n,ast.FunctionDef) and n.name=='command_vehicle')
    assert ast.dump(helper(tree),include_attributes=False)==ast.dump(helper(original),include_attributes=False)
    calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and isinstance(n.func.value,ast.Name) and n.func.value.id=='planner' and n.func.attr=='advance']
    assert len(calls)==1 and [ast.unparse(n) for n in calls[0].args]==['snapshot','step','frame'] and not calls[0].keywords
    result={'status':'passed',**counters,'rejected_invalid_protocols_and_clocks':rejected,'common_candidates_and_physical_control':'passed','NPC_rules_projection_and_actor_setup_unchanged':'passed','planner_call_has_current_state_step_and_frame_only':'passed',
        'source_sha256':{str(p.relative_to(ROOT)):sha(p) for p in [BATCH/'planning_bridge.py',BATCH/'closed_loop.py',BATCH/'configs/planning_pilot3.json',Path(__file__)]}}
    (BATCH/'records/planning_bridge_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
