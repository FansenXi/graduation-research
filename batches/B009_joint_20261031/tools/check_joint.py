"""Software contract checks; synthetic fixtures provide no physical performance claim."""
from dataclasses import asdict, replace
import hashlib
import itertools
import json
from pathlib import Path
import sys


BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from joint_prediction import Actor,Scene,Settings,predict,choose,pair_risk


def main():
    config=BATCH/'configs/prediction.json';values=json.loads(config.read_text('utf-8'))['prediction']
    values['gap_margins_s']=tuple(values['gap_margins_s']);settings=Settings(**values);dt=settings.dt_s;n=settings.horizon_steps
    candidates={'cruise':(6.,)*n,'wait':(0.,)*n,'wait_resume':(0.,)*8+(6.,)*(n-8)}
    source=BATCH/'joint_prediction.py';counts={'synthetic_scenes':0,'causal_prefix_pairs':0,'finite_rollout_transitions':0,'cv_exact_checks':0,'permutation_checks':0}
    coupling_witness=None;action_witness=None;choice_witness=None
    for ego_s,ego_v,car_s,cross_y in itertools.product([2.5,10.,18.],[0.,3.],[8.,18.,30.],[4.2,1.]):
        scene=Scene((Actor('ego','vehicle',ego_s,0.,ego_v,0.,2.45,.93),
            Actor('merger','vehicle',car_s,-3.5,2.,0.,2.4,1.1),Actor('crosser','pedestrian',26.,cross_y,0.,0.,.3,.3)))
        counts['synthetic_scenes']+=1
        for mode in ['cv','independent','joint']:
            selected,options=choose(scene,candidates,mode,settings)
            assert selected in options and selected['cost']==min(o['cost'] for o in options)
            for option in options:
                branches=option['forecasts'];assert abs(sum(b['weight'] for b in branches)-1.)<1e-12
                assert len(branches)==(1 if mode=='cv' else 9)
                for branch in branches:
                    previous={a.role:a for a in scene.actors}
                    for i,row in enumerate(branch['trajectory']):
                        assert abs(row['time_s']-(i+1)*dt)<1e-8
                        for actor in row['actors']:
                            old=previous[actor.role]
                            assert abs(actor.s_m-old.s_m-actor.v_s_mps*dt)<1e-8
                            assert abs(actor.lateral_m-old.lateral_m-actor.v_lateral_mps*dt)<1e-8
                            if actor.role=='ego' or mode!='cv':
                                axis=actor.v_s_mps if actor.role!='crosser' else -actor.v_lateral_mps
                                old_axis=old.v_s_mps if actor.role!='crosser' else -old.v_lateral_mps
                                assert 0<=axis<=6. and -settings.braking_mps2*dt-1e-8<=axis-old_axis<=settings.acceleration_mps2*dt+1e-8
                            if mode=='cv' and actor.role!='ego':
                                initial=scene.actor(actor.role)
                                assert abs(actor.s_m-initial.s_m-(i+1)*dt*initial.v_s_mps)<1e-8
                                assert abs(actor.lateral_m-initial.lateral_m-(i+1)*dt*initial.v_lateral_mps)<1e-8
                                counts['cv_exact_checks']+=1
                            counts['finite_rollout_transitions']+=1
                        previous={a.role:a for a in row['actors']}
            for a,b in zip(options[1]['forecasts'],options[2]['forecasts']):
                assert a['trajectory'][:8]==b['trajectory'][:8]
                # At the first differing ego command, NPC commands still see identical executed states.
                assert a['trajectory'][8]['actors'][1:]==b['trajectory'][8]['actors'][1:]
                counts['causal_prefix_pairs']+=1
            if counts['synthetic_scenes']<=6:
                reordered=replace(scene,actors=tuple(reversed(scene.actors)))
                again,_=choose(reordered,candidates,mode,settings)
                assert again==selected;counts['permutation_checks']+=1
        joint=predict(scene,candidates['wait'],'joint',settings)
        independent=predict(scene,candidates['wait'],'independent',settings)
        cruise=predict(scene,candidates['cruise'],'joint',settings)
        for i,(a,b,c) in enumerate(zip(joint,independent,cruise)):
            for step,(x,y,z) in enumerate(zip(a['trajectory'],b['trajectory'],c['trajectory'])):
                if coupling_witness is None and x['actors'][2]!=y['actors'][2]:
                    coupling_witness={'scene':asdict(scene),'hypothesis_index':i,'first_difference_s':x['time_s'],
                        'joint_crosser':asdict(x['actors'][2]),'independent_crosser':asdict(y['actors'][2]),
                        'joint_merger':asdict(x['actors'][1]),'independent_merger':asdict(y['actors'][1])}
                if action_witness is None and x['actors'][1:]!=z['actors'][1:]:
                    action_witness={'scene':asdict(scene),'hypothesis_index':i,'first_difference_s':x['time_s'],'wait_NPCs':[asdict(a) for a in x['actors'][1:]],'cruise_NPCs':[asdict(a) for a in z['actors'][1:]]}
        a,_=choose(scene,candidates,'independent',settings);b,_=choose(scene,candidates,'joint',settings)
        if choice_witness is None and a['candidate']!=b['candidate']:
            choice_witness={'scene':asdict(scene),'independent':a['candidate'],'joint':b['candidate'],'independent_cost':a['cost'],'joint_cost':b['cost']}
    assert coupling_witness and action_witness,'Constructed fixtures must expose both coupling and candidate dependence'
    a=Actor('ego','vehicle',0.,0.,0.,0.,2.,1.);b=Actor('merger','vehicle',0.,0.,0.,0.,2.,1.)
    assert pair_risk(a,b)=={'clearance_m':0.,'intersection_area_m2':8.}
    assert pair_risk(a,replace(b,s_m=7.,lateral_m=6.))=={'clearance_m':5.,'intersection_area_m2':0.}
    rejected=0;scene=Scene((a,b,Actor('crosser','bicycle',26.,4.2,0.,0.,.9,.35)))
    invalid=[lambda:Settings(dt_s=0.),lambda:Settings(horizon_steps=True),lambda:Settings(gap_margins_s=(1.,1.,1.)),
        lambda:Settings(merger_speed_prior_mps=8.),lambda:Settings(collision_weight=-1.),lambda:replace(a,s_m=float('nan')),
        lambda:Scene((a,b,b)),lambda:replace(scene,actors=list(scene.actors)),lambda:replace(scene,cross_conflict_s_m=5.),
        lambda:predict(scene,(0.,)*n,'unknown'),lambda:predict(scene,[0.]*n,'joint'),lambda:predict(scene,(7.,)*n,'joint'),
        lambda:predict(scene,(0.,)*(n-1),'joint'),lambda:predict(scene,(float('nan'),)*n,'joint'),lambda:choose(scene,{},'joint')]
    for run in invalid:
        try:run()
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid input accepted')
    result={'status':'passed','execution':'local CPU; constructed states only',**counts,'geometry_checks':2,'invalid_inputs_rejected':rejected,
        'direct_action_witness':action_witness,'peer_coupling_witness':coupling_witness,'choice_difference_witness':choice_witness,
        'model_initialization':'Current pose and velocity infer motion stage; gap hypotheses are fixed software priors.',
        'prediction_source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'configuration_sha256':hashlib.sha256(config.read_bytes()).hexdigest(),
        'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    out=BATCH/'records';out.mkdir(exist_ok=True);(out/'joint_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if 'witness' not in k}))


if __name__=='__main__':main()
