"""Behavior checks for response direction, negative controls and intervention timing."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from response_rules import Observation,Participant,parameters,intervention_speed

for family in ['pedestrian_cross','bicycle_cross','vehicle_merge']:
    p=parameters(family,11)
    fast=Observation(2.,5.,6.,8. if family=='vehicle_merge' else 22.,-3.5 if family=='vehicle_merge' else 4.2,0.)
    slow=Observation(2.,5.,1.5,fast.other_s_m,fast.other_lateral_m,0.)
    a=Participant(family,'responsive',22.,p)
    b=Participant(family,'responsive',22.,p)
    a.decide(fast);b.decide(slow)
    assert not a.committed and b.committed,(family,a.committed,b.committed)
    fixed_a=Participant(family,'fixed',22.,p)
    fixed_b=Participant(family,'fixed',22.,p)
    da=fixed_a.decide(fast);db=fixed_b.decide(slow)
    assert (da.mode,da.target_speed_mps,da.target_lateral_m)==(db.mode,db.target_speed_mps,db.target_lateral_m)
    for t in [8.,9.,10.]:
        late_fast=Observation(t,fast.ego_s_m,fast.ego_speed_mps,fast.other_s_m,fast.other_lateral_m,0.)
        late_slow=Observation(t,slow.ego_s_m,slow.ego_speed_mps,slow.other_s_m,slow.other_lateral_m,0.)
        da=fixed_a.decide(late_fast);db=fixed_b.decide(late_slow)
        assert (da.mode,da.target_speed_mps,da.target_lateral_m)==(db.mode,db.target_speed_mps,db.target_lateral_m)
    low=Participant(family,'responsive',-8.,p)
    low.decide(fast)
    assert low.committed
    if family=='vehicle_merge':
        parallel=Participant(family,'low_conflict',18.,p).decide(fast)
        assert parallel.mode=='parallel' and parallel.target_lateral_m==-3.5
settings={'intervention_start_s':1.,'intervention_end_s':9.,'yield_speed_mps':1.5,'cruise_speed_mps':6.}
assert intervention_speed(.95,'yield',settings)==6.
assert intervention_speed(1.,'yield',settings)==1.5
assert intervention_speed(9.,'yield',settings)==6.
assert intervention_speed(5.,'hold',settings)==6.
print('passed: three response directions, fixed controls, low-conflict behavior, intervention boundaries')
