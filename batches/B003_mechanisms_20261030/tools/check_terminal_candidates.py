"""Check stopping feasibility, unavoidable overshoot and executed first targets."""
from pathlib import Path
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(batch),str(batch/'prototypes')]
import base_planning as base
import terminal_candidates as terminal


def main():
    cfg={**base.DEFAULTS,'ego_goal_s_m':40.,'terminal_stop_offset_m':.25,'terminal_lookahead_s':.2}
    scene=base.Scene('vehicle_merge',30.,6.,45.6,0.,0.,0.,18.)
    candidates=terminal.terminal_candidates(scene,cfg,8.)
    assert [c.name for c in candidates]==['cruise','slow','wait','model_proposal']
    for candidate in candidates:
        for previous,current in zip(candidate.states,candidate.states[1:]):
            assert current[1]>=0 and -4.-1e-9<=current[2]<=2.+1e-9
            assert abs(current[0]-previous[0]-(current[1]+previous[1])*.5*cfg['dt_s'])<1e-9
    cruise=candidates[0];assert cruise.states[-1][0]<=40.25+1e-6 and cruise.states[-1][1]<.05
    _,old=base.choose(scene,'cv',cfg,8.);_,new=terminal.choose(scene,'cv',cfg,8.)
    old_cruise=next(x for x in old if x['candidate'].name=='cruise')
    new_cruise=next(x for x in new if x['candidate'].name=='cruise')
    assert old_cruise['cost']['hypotheses'][0]['collision_exposure_s']>0.
    assert new_cruise['cost']['hypotheses'][0]['collision_exposure_s']==0.
    near=base.Scene('vehicle_merge',39.8,1.,45.6,0.,0.,0.,18.)
    commands=terminal.terminal_candidates(near,cfg,8.)
    assert commands[0].target_speed_mps<6. and commands[-1].target_speed_mps<8.
    # Current momentum remains in the forecast when the state cannot stop by the target.
    too_late=base.Scene('vehicle_merge',40.1,8.,45.6,0.,0.,0.,18.)
    unavoidable=terminal.terminal_candidates(too_late,cfg)[0]
    assert unavoidable.states[1][1]>7. and unavoidable.states[-1][0]>40.25
    far=base.Scene('vehicle_merge',0.,0.,8.,-3.5,0.,0.,18.)
    ordinary=base.candidates(far,cfg)[0];goal_aware=terminal.terminal_candidates(far,cfg)[0]
    assert ordinary.states==goal_aware.states
    result={'status':'passed','checks':['shared candidate names','bounded acceleration and integration',
        'feasible terminal stop','unavoidable overshoot preserved','first control target capped',
        'far-goal cruise unchanged','stationary forward actor risk'],
        'example':{'old_cruise_collision_exposure_s':old_cruise['cost']['hypotheses'][0]['collision_exposure_s'],
            'terminal_cruise_collision_exposure_s':new_cruise['cost']['hypotheses'][0]['collision_exposure_s'],
            'terminal_cruise_end_s_m':cruise.states[-1][0]},
        'source_sha256':{str(p.relative_to(batch)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [Path(__file__),batch/'prototypes/terminal_candidates.py']}}
    (batch/'records/terminal_candidate_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps(result['example']))


if __name__=='__main__':main()
