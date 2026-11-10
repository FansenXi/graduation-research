"""Verify dynamics and causal forecast prefixes on saved physical decision states."""
from pathlib import Path
from dataclasses import asdict
import copy
import hashlib
import importlib.util
import json
import math
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path[:0]=[str(batch),str(root/'tools')]
import base_planning as base
from planning import Scene,choose
from segment_candidates import candidates
from verify_numbers import assert_payload


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def payload(options):return [{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],'cost':o['cost']} for o in options]


def main():
    protocol=read(batch/'configs/pilot4.draft.json');cfg={**protocol['planning'],'candidate_library':'segmented'}
    source=root/'batches/B006_critical_handoff_20261031/planning.py'
    spec=importlib.util.spec_from_file_location('segment_parent_planner',source);parent=importlib.util.module_from_spec(spec)
    sys.modules[spec.name]=parent;spec.loader.exec_module(parent)
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    states=0;constant_checks=0;dynamics=0;prefix_checks=0;changed={m:0 for m in ['cv','response']};improvements={m:0 for m in changed};inputs=[]
    first_target_changes={m:0 for m in changed};witnesses=[]
    for path in sorted(run.glob('*/plans.jsonl')):
        if not path.parent.name.endswith('_response'):continue
        for line in path.read_text('utf-8').splitlines():
            p=json.loads(line);scene=Scene(**p['scene']);proposal=p['model_proposal_speed_mps']
            clipped=None if proposal is None else max(0.,min(cfg['maximum_candidate_speed_mps'],proposal))
            pool=candidates(scene,cfg,clipped)
            original=base.candidates(scene,cfg,clipped)
            assert [asdict(c) for c in pool[:len(original)]]==[asdict(c) for c in original]
            by_name={c.name:c for c in pool};a=by_name['wait_resume_08'];b=by_name['wait_resume_16']
            assert a.states[:5]==b.states[:5] and a.target_speed_mps==b.target_speed_mps==0.
            forecasts_a=base.response_forecast(scene,a,cfg);forecasts_b=base.response_forecast(scene,b,cfg)
            assert [f.states[:5] for f in forecasts_a]==[f.states[:5] for f in forecasts_b];prefix_checks+=1
            for c in pool:
                assert len(c.states)==cfg['horizon_steps']+1 and c.states[0]==(scene.ego_s_m,scene.ego_speed_mps,0.)
                for previous,current in zip(c.states,c.states[1:]):
                    s,v,acc=current;old_s,old_v,_=previous;dt=cfg['dt_s']
                    assert -cfg['maximum_braking_mps2']-1e-8<=acc<=cfg['maximum_acceleration_mps2']+1e-8
                    assert 0<=v<=max(scene.ego_speed_mps,cfg['maximum_candidate_speed_mps'])+1e-8
                    assert abs((v-old_v)/dt-acc)<1e-8 and abs(s-old_s-(v+old_v)*.5*dt)<1e-8
                    dynamics+=1
            for method in changed:
                old,old_options=parent.choose(scene,method,cfg,proposal)
                same,same_options=choose(scene,method,{**cfg,'candidate_library':'constant'},proposal)
                assert same['candidate'].name==old['candidate'].name;assert_payload(payload(same_options),payload(old_options));constant_checks+=1
                selected,options=choose(scene,method,cfg,proposal)
                assert_payload(payload(options[:len(old_options)]),payload(old_options))
                assert selected['cost']['total']<=old['cost']['total']+1e-8
                changed[method]+=selected['candidate'].name!=old['candidate'].name
                first_changed=abs(selected['candidate'].target_speed_mps-old['candidate'].target_speed_mps)>1e-8
                first_target_changes[method]+=first_changed
                improvements[method]+=selected['cost']['total']<old['cost']['total']-1e-6
                assert selected['candidate'].target_speed_mps==next(c.target_speed_mps for c in pool if c.name==selected['candidate'].name)
                if first_changed and len([w for w in witnesses if w['method']==method and w['scene']['family']==scene.family])<3:
                    witnesses.append({'episode_id':path.parent.name,'step':p['step'],'method':method,'scene':asdict(scene),
                        'constant_choice':old['candidate'].name,'segmented_choice':selected['candidate'].name,
                        'constant_first_target_mps':old['candidate'].target_speed_mps,
                        'segmented_first_target_mps':selected['candidate'].target_speed_mps})
            states+=1
        inputs.append({'path':path.relative_to(root).as_posix(),'sha256':sha(path)})
    rejected=0;template=Scene('vehicle_merge',4.,2.5,11.,-3.5,0.,0.,16.)
    invalid=[]
    for key,value in [('dt_s',0.),('dt_s',float('nan')),('horizon_steps',True),('maximum_braking_mps2',-1.)]:invalid.append({**cfg,key:value})
    for update in [{'switch_time_s':.9},{'switch_time_s':6.},{'before_speed_mps':6.1},{'after_speed_mps':float('nan')},{'name':'cruise'},{'before_speed_mps':True}]:
        value=copy.deepcopy(cfg);value['segment_profiles'][0].update(update);invalid.append(value)
    for value in invalid:
        try:candidates(template,value,3.)
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid segmented candidate accepted')
    spec=importlib.util.spec_from_file_location('segments_deferral_auditor',batch/'tools/analyze_segments.py')
    evaluator=importlib.util.module_from_spec(spec);spec.loader.exec_module(evaluator)
    recorded=[{'step':40+4*k,'selected':'wait_resume_08','scene':{'ego_s_m':4.+.1*k}} for k in range(5)]
    recorded.append({'step':60,'selected':'cruise','scene':{'ego_s_m':5.}})
    streaks=evaluator.deferral_streaks(recorded,protocol,.05,None)
    assert len(streaks)==1 and streaks[0]['plans']==5
    assert abs(streaks[0]['first_promised_release_time_s']-2.8)<1e-8
    assert abs(streaks[0]['last_promised_release_time_s']-3.6)<1e-8
    cutoff=evaluator.deferral_streaks(recorded,protocol,.05,2.4)
    assert len(cutoff)==1 and cutoff[0]['plans']==2
    result={'status':'passed','actual_saved_states':states,'constant_library_equivalence_checks':constant_checks,
        'dynamics_transitions_checked':dynamics,'causal_forecast_prefix_checks':prefix_checks,
        'invalid_configuration_rejections':rejected,'same_state_choice_changes':changed,'lower_predicted_cost_states':improvements,
        'same_state_first_target_changes':first_target_changes,'witnesses':witnesses,
        'resumption_deferral_and_goal_cutoff_checks':'passed',
        'evaluation_scope':'Saved-state candidate and forecast checks; physical performance awaits a new run.',
        'inputs':inputs,'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),source,batch/'planning.py',batch/'segment_candidates.py',batch/'configs/pilot4.draft.json']}}
    (batch/'records/segment_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['inputs','source_sha256','witnesses']}))


if __name__=='__main__':main()
