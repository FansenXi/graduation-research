"""Verify replay horizons, action boundaries, censoring and mixture error definitions."""
from dataclasses import replace
import hashlib
import json
import math
from pathlib import Path
import sys


BATCH=Path(__file__).resolve().parents[1];sys.path[:0]=[str(BATCH),str(BATCH/'tools')]
from joint_prediction import Actor,Scene,Settings,predict
from replay_mixed import schedule,risk_boundary,errors,phase_label


def main():
    protocol=json.loads((BATCH.parent/'B008_mixed_20261031/configs/intervention6.json').read_text('utf-8'))
    checks=0
    for t,action,expected in [(0.,'hold',3.),(1.95,'early_yield',3.),(2.,'early_yield',0.),(5.95,'late_yield',6.),(6.,'late_yield',0.),(13.95,'early_yield',0.),(14.,'early_yield',6.)]:
        assert schedule(t,action,protocol)==expected;checks+=1
    rows=[{'frame':100+i,'executed_snapshot':{'actors':[]},'footprint_intersection_area_m2':0.,'ego_exit_time_s':None,'collisions':{'ego':[],'merger':[],'crosser':[]}} for i in range(20)]
    assert risk_boundary(rows)==20;checks+=1
    rows[10]['collisions']['ego']=[{'frame':108}]
    assert risk_boundary(rows)==8;checks+=1
    rows[6]['footprint_intersection_area_m2']=.01
    assert risk_boundary(rows)==6;checks+=1
    rows[4]['ego_exit_time_s']=.2
    assert risk_boundary(rows)==4;checks+=1
    rows[2]['executed_snapshot']=None;rows[2]['footprint_intersection_area_m2']=None
    assert risk_boundary(rows)==2;checks+=1
    phase_rows=[{'NPC_decisions':{'merger':{'mode':'wait'}}} for _ in range(5)]
    phase_rows[3]['NPC_decisions']['merger']['mode']='merge'
    assert phase_label(phase_rows,0,2,'merger')=='steady' and phase_label(phase_rows,0,3,'merger')=='decision_change';checks+=2
    truth=Actor('crosser','pedestrian',26.,0.,0.,0.,.3,.3)
    branches=[{'weight':.5,'trajectory':[{'actors':[replace(truth,s_m=25.,v_lateral_mps=-1.)]}]},
        {'weight':.5,'trajectory':[{'actors':[replace(truth,s_m=27.)]}]}]
    e=errors(branches,'crosser',0,truth,.2)
    assert e['expected_distance_m']==e['minimum_hypothesis_error_m']==1. and e['mean_position_error_m']==0.
    assert e['moving_probability']==.5 and e['moving_label']==0. and e['moving_brier']==.25;checks+=2
    scene=Scene((Actor('ego','vehicle',2.5,0.,2.,0.,2.4,1.),Actor('merger','vehicle',8.,-3.5,2.,0.,2.4,1.),replace(truth,lateral_m=4.2,v_lateral_mps=-1.)))
    settings=Settings(horizon_steps=5);forecasts=predict(scene,(3.,)*5,'cv',settings)
    horizons=json.loads((BATCH/'configs/replay.json').read_text('utf-8'))['horizons_s']
    for h in horizons:
        physics_offset=round(h/.05);index=physics_offset//4-1
        expected=replace(scene.actor('crosser'),lateral_m=4.2-h)
        e=errors(forecasts,'crosser',index,expected,.2)
        assert e['mean_position_error_m']<1e-12 and e['expected_distance_m']<1e-12 and e['moving_brier']==0.;checks+=1
    result={'status':'passed','execution':'CPU software fixtures','checks':checks,'semantics':['known intervention boundaries','event-frame censoring despite callback delay','overlap and exit censoring','unavailable actor censoring','mean error separated from expected error','moving Brier score','20Hz truth aligned to5Hz forecast horizons'],
        'replay_source_sha256':hashlib.sha256((BATCH/'tools/replay_mixed.py').read_bytes()).hexdigest(),'replay_config_sha256':hashlib.sha256((BATCH/'configs/replay.json').read_bytes()).hexdigest(),
        'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH/'records/replay_contract_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result))


if __name__=='__main__':main()
