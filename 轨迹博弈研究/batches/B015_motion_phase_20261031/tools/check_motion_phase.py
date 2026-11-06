"""Check online timing, joint fallback, shared costs and action-conditioned triggers."""
from dataclasses import asdict, replace
from pathlib import Path
import ast
import hashlib
import itertools
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'tools')]
import joint_prediction as base
from joint_prediction import Actor,Scene,Settings
from motion_phase import MotionHistory,PhaseSettings
from phase_prediction import predict,evaluate,choose
from verify_numbers import assert_payload


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def trajectory(branches):return [[{'time_s':r['time_s'],'actors':[asdict(a) for a in r['actors']],'pair_risks':r['pair_risks']} for r in b['trajectory']] for b in branches]


def history_at(scene,phase_settings,steps=12):
    memory=MotionHistory(phase_settings)
    for i in range(steps+1):
        delta=(steps-i)*phase_settings.physics_dt_s
        actors=tuple(replace(a,s_m=a.s_m-a.v_s_mps*delta,lateral_m=a.lateral_m-a.v_lateral_mps*delta) for a in scene.actors)
        decision=memory.observe(100+i,i*phase_settings.physics_dt_s,actors)
    return memory,decision


def main():
    design_path=BATCH/'configs/motion_phase.json';phase_settings=PhaseSettings.from_config(read(design_path))
    settings=Settings();targets=(3.,)*settings.horizon_steps
    scene=Scene((Actor('ego','vehicle',-50.,0.,2.,0.,2.4,.9),
                 Actor('merger','vehicle',-10.,0.,2.4,0.,2.4,.9),
                 Actor('crosser','pedestrian',26.,3.2,0.,-1.1,.3,.3)),cross_goal_lateral_m=-100.)
    memory,decision=history_at(scene,phase_settings)
    assert all(p.label=='stable_motion' for p in decision.phases)
    baseline=base.predict(scene,targets,'cv',settings)
    goal_cv=predict(scene,targets,'goal_cv',settings)
    assert_payload(trajectory(goal_cv),trajectory(baseline))
    hybrid=predict(scene,targets,'phase_joint',settings,decision,phase_settings)
    for branch in hybrid:assert_payload(trajectory([branch]),trajectory(baseline))
    assert math.isclose(sum(b['weight'] for b in hybrid),1.)
    frozen=asdict(decision)
    candidates={'wait':(0.,)*30,'moderate':(3.,)*30,'cruise':(6.,)*30}
    for mode in ['cv','independent','joint']:
        a,_=base.choose(scene,candidates,mode,settings);b,_=choose(scene,candidates,mode,settings)
        assert a['candidate']==b['candidate']
    assert asdict(decision)==frozen
    permutations=0
    for actors in itertools.permutations(scene.actors):
        other=replace(scene,actors=actors);_,gate=history_at(other,phase_settings)
        assert_payload(asdict(gate),asdict(decision));assert_payload(trajectory(predict(other,targets,'phase_joint',settings,gate,phase_settings)),trajectory(hybrid));permutations+=1
    prefix_checks=0
    for prefix in [1,4,10]:
        left=(3.,)*prefix+(0.,)*(30-prefix);right=(3.,)*prefix+(6.,)*(30-prefix)
        x=predict(scene,left,'phase_joint',settings,decision,phase_settings);y=predict(scene,right,'phase_joint',settings,decision,phase_settings)
        for a,b in zip(x,y):assert_payload(trajectory([{'trajectory':a['trajectory'][:prefix]}]),trajectory([{'trajectory':b['trajectory'][:prefix]}]));prefix_checks+=1
    following=Scene((Actor('ego','vehicle',18.,0.,0.,0.,2.4,.9),Actor('merger','vehicle',10.,0.,3.,0.,2.4,.9),Actor('crosser','pedestrian',26.,-10.,0.,-1.,.3,.3)),cross_goal_lateral_m=-100.)
    _,following_gate=history_at(following,phase_settings)
    brakes=predict(following,(0.,)*30,'phase_joint',settings,following_gate,phase_settings)
    opens=predict(following,(6.,)*30,'phase_joint',settings,following_gate,phase_settings)
    assert any(t['merger']=='response_following' for b in brakes for t in b['motion_triggers'])
    assert brakes[0]['trajectory'][-1]['actors'][1].s_m<opens[0]['trajectory'][-1]['actors'][1].s_m
    hurry=Scene((Actor('ego','vehicle',24.,0.,5.,0.,2.4,.9),Actor('merger','vehicle',-30.,0.,2.4,0.,2.4,.9),Actor('crosser','pedestrian',26.,1.4,0.,-1.,.3,.3)))
    _,hurry_gate=history_at(hurry,phase_settings)
    hurry_forecast=predict(hurry,targets,'phase_joint',settings,hurry_gate,phase_settings)
    assert any(t['crosser']=='response_hurry' for b in hurry_forecast for t in b['motion_triggers'])
    at_goal=replace(scene,actors=tuple(replace(a,lateral_m=-6.1) if a.role=='crosser' else a for a in scene.actors),cross_goal_lateral_m=-6.)
    stopped=predict(at_goal,targets,'goal_cv',settings)
    assert stopped[0]['trajectory'][-1]['actors'][2].speed_mps==0.
    cost_cases=0
    for current in [scene,following,hurry,at_goal]:
        for mode in ['cv','independent','joint']:
            assert_payload(asdict_payload(base.evaluate(current,targets,mode,settings)),asdict_payload(evaluate(current,targets,mode,settings)));cost_cases+=1
    bike=replace(hurry,actors=tuple(replace(a,kind='bicycle',v_lateral_mps=-3.,half_s_m=.83) if a.role=='crosser' else a for a in hurry.actors))
    _,bike_gate=history_at(bike,phase_settings)
    assert any(t['crosser']=='response_hurry' for b in predict(bike,targets,'phase_joint',settings,bike_gate,phase_settings) for t in b['motion_triggers'])
    # A missing observation remains missing; one new sample cannot certify stability.
    gap=MotionHistory(phase_settings)
    for i in range(13):gap.observe(100+i,.05*i,scene.actors)
    gap_phase=gap.observe(114,.7,scene.actors)
    assert all(p.label=='insufficient_history' for p in gap_phase.phases)
    private_names={'NPC_decisions','private_NPC_settings','npc_parameters','commit_time','decision_start_s'}
    for name in ['motion_phase.py','phase_prediction.py']:
        tree=ast.parse((BATCH/name).read_text('utf-8'))
        assert not any(isinstance(n,ast.Attribute) and n.attr in private_names or isinstance(n,ast.Constant) and isinstance(n.value,str) and n.value in private_names for n in ast.walk(tree))
    rejected=0
    operations=[lambda:memory.observe(decision.frame,decision.time_s,decision.actors),
                lambda:memory.observe(decision.frame+1,decision.time_s+.1,decision.actors),
                lambda:memory.observe(decision.frame+1,decision.time_s+.05,[asdict(a) for a in decision.actors]),
                lambda:PhaseSettings(history_window_s=.2),lambda:PhaseSettings(moving_threshold_mps=True),
                lambda:PhaseSettings.from_config({'NPC_decisions':'wait'}),
                lambda:predict(scene,targets,'phase_joint',settings,None,phase_settings),
                lambda:predict(following,targets,'phase_joint',settings,decision,phase_settings),
                lambda:predict(scene,(7.,)*30,'phase_joint',settings,decision,phase_settings)]
    for operation in operations:
        try:operation()
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid history or planner input accepted')
    raw=ROOT/'batches/B008_mixed_20261031/records/raw/mixed_intervention6_v2'
    audit_path=ROOT/'batches/B008_mixed_20261031/results/intervention6/mixed_response_audit.json';audit=read(audit_path)
    assert audit['checks']['status']=='passed';proof={e['episode_id']:e for e in audit['episodes']};matched=0;input_hashes={}
    geometry=read(BATCH/'configs/replay.json')['road_geometry']
    for file in sorted(raw.glob('*/steps.jsonl')):
        assert sha(file)==proof[file.parent.name]['steps_sha256'];rows=[json.loads(v) for v in file.read_text('utf-8').splitlines()];history=MotionHistory(phase_settings)
        for i,row in enumerate(rows[:13]):
            actors=tuple(Actor(**v) for v in row['executed_snapshot']['actors']);gate=history.observe(row['frame'],row['time_s'],actors);current=Scene(actors,**geometry)
            if i in [0,4,8]:
                assert all(p.label!='stable_motion' for p in gate.phases)
                new=predict(current,targets,'phase_joint',settings,gate,phase_settings);old=base.predict(current,targets,'joint',settings)
                assert_payload(trajectory(new),trajectory(old));matched+=1
        input_hashes[file.relative_to(ROOT).as_posix()]=sha(file)
    result={'status':'passed','physical_status':'not_dispatched','stable_motion_cv_equivalence':'passed','goal_control_cv_equivalence_before_boundary':'passed',
            'original_prediction_cost_and_selection_modes':3,'actor_permutations':permutations,'causal_prefix_branches':prefix_checks,
            'shared_risk_cost_cases':cost_cases,'pedestrian_and_bicycle_hurry':'passed',
            'response_following_and_hurry_witnesses':'passed','public_goal_stopping':'passed','missing_frame_handling':'passed',
            'invalid_input_rejections':rejected,'real_joint_fallback_states':matched,'private_fields_in_predictor':'absent',
            'input_sha256':input_hashes,'physical_audit_sha256':sha(audit_path),'configuration_sha256':sha(design_path),
            'source_sha256':{p.relative_to(ROOT).as_posix():sha(p) for p in [Path(__file__),BATCH/'motion_phase.py',BATCH/'phase_prediction.py',BATCH/'joint_prediction.py']}}
    (BATCH/'records/motion_phase_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['input_sha256','source_sha256']}))


def asdict_payload(value):
    if isinstance(value,Actor):return asdict(value)
    if isinstance(value,dict):return {k:asdict_payload(v) for k,v in value.items()}
    if isinstance(value,(tuple,list)):return [asdict_payload(v) for v in value]
    return value


if __name__=='__main__':main()
