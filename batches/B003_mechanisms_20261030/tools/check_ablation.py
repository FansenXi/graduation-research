"""Validate the single-factor ablation on recorded observed states."""
from pathlib import Path
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path.insert(0,str(batch))
import planning
import base_planning


def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    lineage=json.loads((batch/'records/source_lineage.json').read_text('utf-8'))
    for item in lineage['files']:
        assert digest(root/item['source'])==item['source_sha256']
        assert digest(root/item['destination'])==item['destination_sha256']
    source=(root/'batches/B002_methods_20261030/method_loop.py').read_bytes()
    shared=(root/'src/trajectory_game/method_loop.py').read_bytes()
    assert shared==source.replace(b'from model_adapter import SimLingoAdapter',b'from trajectory_game.model_adapter import SimLingoAdapter')
    run=root/'batches/B002_methods_20261030/records/raw/method_pilot_v1'
    assert digest(batch/'base_planning.py')==digest(run/'source/planning.py')
    protocol=json.loads((run/'config.json').read_text())['baseline_protocol']
    count=0;candidate_dependent=0;selection_changes=0;witnesses=[]
    for file in sorted(run.glob('*/plans.jsonl')):
        for line in file.read_text().splitlines():
            record=json.loads(line);scene=planning.Scene(**record['scene']);proposal=record['model_proposal_speed_mps']
            unchanged=base_planning.choose(scene,'response',protocol['planning'],proposal)
            conditioned=planning.choose(scene,'response',protocol['planning'],proposal)
            assert unchanged==conditioned
            unconditioned=planning.choose(scene,'response_unconditioned',protocol['planning'],proposal)
            assert [x['candidate'] for x in conditioned[1]]==[x['candidate'] for x in unconditioned[1]]
            common=unconditioned[1][0]['forecasts']
            assert len(common)==3 and abs(sum(x.weight for x in common)-1.)<1e-12
            assert all(option['forecasts']==common for option in unconditioned[1])
            expected=base_planning.response_forecast(scene,planning.constant_ego_reference(scene,{**planning.DEFAULTS,**protocol['planning']}),{**planning.DEFAULTS,**protocol['planning']})
            assert expected==common
            dependent=any(x['forecasts']!=conditioned[1][0]['forecasts'] for x in conditioned[1][1:])
            candidate_dependent+=dependent
            changed=conditioned[0]['candidate'].name!=unconditioned[0]['candidate'].name
            selection_changes+=changed
            if changed and len(witnesses)<6:
                witnesses.append({'episode':file.parent.name,'step':record['step'],'scene':record['scene'],
                    'conditioned':conditioned[0]['candidate'].name,'unconditioned':unconditioned[0]['candidate'].name,
                    'conditioned_cost':conditioned[0]['cost']['total'],'unconditioned_cost':unconditioned[0]['cost']['total']})
            count+=1
    assert count>100 and candidate_dependent>0 and selection_changes>0
    config={**planning.DEFAULTS,'horizon_steps':4}
    scene=planning.Scene('pedestrian_cross',3.,4.,22.,4.2,0.,0.,22.)
    reference=planning.constant_ego_reference(scene,config)
    assert reference.states[0]==(3.,4.,0.) and reference.states[-1]==(6.2,4.,0.)
    result={'status':'passed','recorded_states':count,'candidate_dependent_original_states':candidate_dependent,
        'same_state_selection_changes':selection_changes,'three_hypotheses_preserved':True,
        'common_candidates_and_cost':True,'original_response_passthrough':'exact equality at all recorded states',
        'shared_harness_change':'adapter import path only','witnesses':witnesses,
        'source_sha256':{p.relative_to(root).as_posix():digest(p) for p in [batch/'planning.py',batch/'base_planning.py',Path(__file__),root/'src/trajectory_game/method_loop.py',root/'src/trajectory_game/model_adapter.py']}}
    (batch/'records/software_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['source_sha256','witnesses']},ensure_ascii=False))


if __name__=='__main__':main()
