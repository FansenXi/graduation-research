"""Check causal prefixes, responsive forecasts and shared candidate evaluation."""
from pathlib import Path
from dataclasses import replace
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from planning import Scene,Candidate,DEFAULTS,candidates,constant_velocity,response_forecast,choose,rectangle_risk
import math

for family in ['vehicle_merge','pedestrian_cross','bicycle_cross']:
    lateral=-3.5 if family=='vehicle_merge' else 4.2
    scene=Scene(family,5.,5.,8. if family=='vehicle_merge' else 22.,lateral,0.,0.,22.)
    options=candidates(scene,DEFAULTS)
    cruise,slow,wait=options
    assert cruise.states[0]==slow.states[0] and len(cruise.states)==31
    base=constant_velocity(scene,cruise,DEFAULTS)
    assert base==constant_velocity(scene,wait,DEFAULTS)
    a=response_forecast(scene,cruise,DEFAULTS);b=response_forecast(scene,wait,DEFAULTS)
    assert any(x.states!=y.states for x,y in zip(a,b)),family
    prefix_steps=10
    common=cruise.states[:prefix_steps+1]
    tail_scene=replace(scene,ego_s_m=common[-1][0],ego_speed_mps=common[-1][1])
    suffix=candidates(tail_scene,{**DEFAULTS,'horizon_steps':DEFAULTS['horizon_steps']-prefix_steps})[2].states[1:]
    changed=Candidate('changed_later',0.,common+suffix)
    modified=response_forecast(scene,changed,DEFAULTS)
    assert all(x.states[:prefix_steps+2]==y.states[:prefix_steps+2] for x,y in zip(a,modified)),family
    for method in ['cv','response']:
        selected,evaluated=choose(scene,method)
        assert len(evaluated)==3 and selected['candidate'].name in ['cruise','slow','wait']
        assert all(len(item['forecasts'][0].states)==len(item['candidate'].states) for item in evaluated)
blocked=Scene('vehicle_merge',5.,5.,14.,0.,0.,0.,22.)
selected,records=choose(blocked,'cv')
assert selected['candidate'].name=='wait'
assert next(r for r in records if r['candidate'].name=='cruise')['cost']['total']>selected['cost']['total']
assert not rectangle_risk(3.,2.3,(2.45,.92),(2.4,.95),0.)[0]
assert rectangle_risk(3.,2.3,(2.45,.92),(2.4,.95),math.pi/4)[0]
print('passed: shared candidates, constant-velocity invariance, three response directions, causal prefixes, choice records')
