"""Replay audited learned forecasts through the hybrid selection interface."""
from dataclasses import asdict, replace
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'tools'),str(ROOT/'src')]
from hybrid_planning import Scene,choose
from verify_numbers import assert_payload as equal
from method_loop import validate

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def normalized(value):return json.loads(json.dumps(value,allow_nan=False))


class RecordedModels:
    def __init__(self,record,receipt):self.record=record;self.receipt=receipt
    def forecast_many(self,scene,candidates,public,mode):
        assert mode=='conditional' and asdict(scene)==self.record['scene']
        assert public==self.record['planner_metadata']['public_response_history']
        options=self.record['options']
        equal(normalized([asdict(c) for c in candidates]),[o['candidate'] for o in options])
        raw=np.asarray([o['learned_prediction']['raw_relative_displacement_m'] for o in options],np.float32)
        points=np.asarray([[(s-scene.other_s_m,y-scene.other_lateral_m) for s,y in o['forecasts'][0]['states'][1:]] for o in options],np.float32)
        return raw,points


def main():
    cfg=read(BATCH/'configs/mechanism8.json');validate(cfg,.05)
    integration=read(BATCH/'records/integration_checks.json')
    for name,digest in integration['byte_identical_runtime_files'].items():assert sha(BATCH/name)==sha(ROOT/integration['parent_paths'][name])==digest
    original=ROOT/'batches/B028_learned_game_20261031'
    inputs=[(original/'records/raw/frozen_response_pilot6_v1',original/'results/pilot6_audit_v2/learned_game_audit.json'),
            (original/'records/snapshots/early_small4_v1',original/'results/early_small4_audit_v1/finished_cases_audit.json')]
    checks=[];used={};unchanged=active=0;first={}
    for run,audit_path in inputs:
        audit=read(audit_path);assert audit['status']=='passed';used[str(audit_path.relative_to(ROOT))]=sha(audit_path)
        for episode in audit['episodes']:
            if episode['method']!='mlp_conditional':continue
            folder=run/episode['episode_id'];assert sha(folder/'plans.jsonl')==episode['plans_sha256']
            initial=read(folder/'initial_state.json');receipt=read(folder/'learned_model_receipt.json')
            records=[json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]
            for record in records:
                scene=Scene(**record['scene']);public=record['planner_metadata']['public_response_history'];models=RecordedModels(record,receipt)
                baseline,old=choose(scene,'mlp_conditional',initial['protocol']['planning'],record['model_proposal_speed_mps'],public,models)
                assert baseline['candidate'].name==record['selected'];equal(baseline['metadata'],record['planner_metadata'])
                for a,b in zip(old,record['options']):
                    equal(normalized(asdict(a['candidate'])),b['candidate']);equal(normalized([asdict(f) for f in a['forecasts']]),b['forecasts']);equal(a['cost'],b['cost'])
                selected,options=choose(scene,'mlp_conditional_cv_fallback',initial['protocol']['planning'],record['model_proposal_speed_mps'],public,models)
                gate=selected['metadata']['fallback'];is_active=gate['active']
                if is_active:
                    assert all(h['collision_exposure_s']==0. for h in selected['cost']['hypotheses']);active+=1
                    first.setdefault(episode['episode_id'],{'time_s':record['step']*.05,'original_choice':record['selected'],'fallback_choice':selected['candidate'].name,'target_mps':selected['candidate'].target_speed_mps})
                else:
                    assert selected['candidate']==baseline['candidate'];equal(selected['cost'],baseline['cost']);unchanged+=1
                checks.append({'episode_id':episode['episode_id'],'step':record['step'],'active':is_active,
                               'selected':selected['candidate'].name,'reason':gate['reason']})
    assert len(first)==2 and all(abs(x['time_s']-8.2)<1e-8 and x['target_mps']==0. for x in first.values())
    assert all(not x['active'] for x in checks if 'vearly_small' not in x['episode_id'])
    last_record=record;receipt=receipt
    class StationaryModels:
        def __init__(self):self.receipt=receipt
        def forecast_many(self,scene,candidates,public,mode):
            zero=np.zeros((len(candidates),30,2),np.float32);return zero,zero.copy()
    example=Scene(**last_record['scene']);public=last_record['planner_metadata']['public_response_history'];config=initial['protocol']['planning']
    synthetic=[]
    for s,y,reason in [(example.ego_s_m,0.,'both_predictors_have_no_zero_overlap_action'),(100.,-3.5,'learned_candidate_set_has_zero_overlap_option')]:
        scene=replace(example,other_s_m=s,other_lateral_m=y,other_v_s_mps=0.,other_v_lateral_mps=0.)
        selected,_=choose(scene,'mlp_conditional_cv_fallback',config,6.,public,StationaryModels())
        assert selected['metadata']['fallback']['reason']==reason
        synthetic.append({'s_m':s,'y_m':y,'reason':reason})
    result={'status':'passed','execution':'CPU replay of audited stored forecasts; actual frozen-model runtime check follows.',
            'audited_inputs':used,'original_learned_queries_reproduced':len(checks),'fallback_active_queries':active,
            'unchanged_queries':unchanged,'first_fallbacks':first,'synthetic_boundary_cases':synthetic,'queries':checks,
            'source_sha256':sha(BATCH/'hybrid_planning.py'),'check_source_sha256':sha(Path(__file__))}
    (BATCH/'records/fallback_checks.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({k:result[k] for k in ['status','original_learned_queries_reproduced','fallback_active_queries','unchanged_queries','first_fallbacks']}))


if __name__=='__main__':main()
