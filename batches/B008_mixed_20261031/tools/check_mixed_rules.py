"""Check direct and indirect response, snapshot causality and fixed-action controls."""
from pathlib import Path
from dataclasses import asdict,replace,FrozenInstanceError
import hashlib
import json
import math
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path[:0]=[str(batch),str(root/'src')]
from mixed_rules import Actor,Snapshot,MixedPolicy,parameters


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def fixture(t=3.,ego_speed=.5,merger_s=11.,merger_speed=2.,merger_y=-3.5,ego_s=4.):
    return Snapshot(t,(Actor('ego','vehicle',ego_s,0.,ego_speed,0.,2.45,.95),
        Actor('merger','vehicle',merger_s,merger_y,merger_speed,0.,2.4,.95),
        Actor('crosser','pedestrian',26.,4.2,0.,0.,.3,.3)))


def main():
    p=parameters('pedestrian',89)
    slow=MixedPolicy('responsive',p).decide(fixture())
    fast=MixedPolicy('responsive',p).decide(fixture(ego_speed=6.))
    assert slow[0].mode=='merge' and fast[0].mode=='wait'
    approaching=MixedPolicy('responsive',p).decide(fixture(t=6.,ego_speed=0.,merger_s=16.,merger_speed=3.,merger_y=0.))
    passed=MixedPolicy('responsive',p).decide(fixture(t=6.,ego_speed=0.,merger_s=32.,merger_speed=3.,merger_y=0.))
    assert approaching[1].mode=='wait' and passed[1].mode=='cross'
    assert approaching[1].gaps[0]==passed[1].gaps[0]
    following=MixedPolicy('responsive',p);following.decide(fixture())
    limited=following.decide(fixture(t=5.,ego_s=25.,ego_speed=0.,merger_s=20.,merger_speed=3.,merger_y=0.))[0]
    assert limited.target_speed_mps==0. and any(g.role=='ego' and g.target_cap_mps==0. for g in limited.limits)
    copied=parameters('pedestrian',89);one=MixedPolicy('responsive',copied);copied['merge']['desired_speed_mps']=100.
    assert one.decide(fixture())[0].target_speed_mps<=6.
    frozen=fixture()
    try:frozen.actor('ego').s_m=20.
    except FrozenInstanceError:pass
    else:raise AssertionError('Actor state is mutable')
    fixed_a=MixedPolicy('fixed',p);fixed_b=MixedPolicy('fixed',p);fixed_checks=0
    for k in range(81):
        a=fixed_a.decide(fixture(t=k*.25,ego_s=4.,ego_speed=.5))
        b=fixed_b.decide(fixture(t=k*.25,ego_s=35.,ego_speed=6.))
        assert (a[0].mode,a[0].target_speed_mps,a[0].target_lateral_m,a[1].mode,a[1].target_speed_mps)==(b[0].mode,b[0].target_speed_mps,b[0].target_lateral_m,b[1].mode,b[1].target_speed_mps)
        fixed_checks+=1
    rejected=0
    operations=[lambda:replace(frozen,time_s=float('nan')),lambda:replace(frozen,actors=list(frozen.actors)),
        lambda:replace(frozen,actors=(frozen.actors[0],frozen.actors[0],frozen.actors[2])),
        lambda:replace(frozen.actors[0],half_s_m=0.),lambda:replace(frozen.actors[0],v_s_mps=float('inf')),
        lambda:one.decide(fixture()),lambda:MixedPolicy('unknown',p)]
    for operation in operations:
        try:operation()
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid observation or policy accepted')
    run=root/'batches/B005_scenario_contract_20261030/records/raw/npc_exit4_v1'
    frames=0;order_checks=0;inputs=[]
    for path in sorted(run.glob('*/steps.jsonl')):
        initial=read(path.parent/'initial_state.json');angle=math.radians(initial['ego']['rotation_deg'][2]);c,s=math.cos(angle),math.sin(angle)
        for kind in ['pedestrian','bicycle']:
            policy=MixedPolicy('responsive',parameters(kind,initial['seed']))
            reverse=MixedPolicy('responsive',parameters(kind,initial['seed']))
            for line in path.read_text('utf-8').splitlines():
                row=json.loads(line);state=row['executed_snapshot'];vx,vy,_=row['ego']['velocity_mps']
                actors=(Actor('ego','vehicle',state['ego_s_m'],state['ego_lateral_m'],vx*c+vy*s,-vx*s+vy*c,2.45,.95),
                    Actor('merger','vehicle',state['other_s_m'],state['other_lateral_m'],state['other_v_s_mps'],state['other_v_lateral_mps'],2.4,.95),
                    Actor('crosser',kind,26.,4.2,0.,0.,.3,.3 if kind=='pedestrian' else .83))
                snap=Snapshot(row['time_s'],actors);before=asdict(snap)
                actual=policy.decide(snap)
                cross=reverse.cross.decide(snap);merge=reverse.merge.decide(snap)
                assert actual==(merge,cross) and asdict(snap)==before
                assert 0<=actual[0].target_speed_mps<=6. and 0<=actual[1].target_speed_mps<=6.
                assert all(math.isfinite(v) for v in [actual[0].ego_eta_s,actual[0].required_gap_s,actual[0].target_lateral_m])
                frames+=1;order_checks+=1
        inputs.append({'path':path.relative_to(root).as_posix(),'sha256':sha(path)})
    result={'status':'passed','study_type':'Software exercise with saved two-vehicle states and a constructed third actor',
        'physical_three_party_results':False,'saved_state_snapshots':frames,'simultaneous_decision_order_checks':order_checks,
        'fixed_action_invariance_checks':fixed_checks,'invalid_input_rejections':rejected,
        'direct_response_witness':{'ego_yielding_merger_mode':slow[0].mode,'ego_approaching_merger_mode':fast[0].mode},
        'third_party_response_witness':{'merger_approaching_cross_mode':approaching[1].mode,'merger_passed_cross_mode':passed[1].mode},
        'observed_front_vehicle_limiter':asdict(limited),'checks':['immutable executed state','separate private setting copies',
            'same-snapshot order independence','ego and peer response','fixed action control','finite bounded speed targets'],
        'inputs':inputs,'source_sha256':{x.relative_to(root).as_posix():sha(x) for x in [Path(__file__),batch/'mixed_rules.py',root/'src/trajectory_game/response_rules.py']}}
    (batch/'records').mkdir(exist_ok=True)
    (batch/'records/rule_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['inputs','source_sha256','observed_front_vehicle_limiter']}))


if __name__=='__main__':main()
