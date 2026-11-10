"""Check schedule causality, matched forecasts and unchanged control on real states."""
from pathlib import Path
from dataclasses import asdict
import ast
import hashlib
import importlib.util
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path[:0]=[str(batch),str(root/'tools'),str(root/'src')]
from handoff import Handoff,participant_settings
from planning import Scene,choose
import base_planning as base
from verify_numbers import assert_payload
from trajectory_game.response_rules import parameters,Participant,Observation


def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def read(p):return json.loads(p.read_text('utf-8'))
def options_payload(options):
    return [{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],'cost':o['cost']} for o in options]


def main():
    protocol=read(batch/'configs/pilot3.draft.json');handoff=Handoff.from_protocol(protocol,.05)
    assert handoff.frame==40
    assert [k for k in range(53) if handoff.should_plan(k,4)]==[40,44,48,52]
    assert all(handoff.uses_prefix(k) for k in range(40)) and not handoff.uses_prefix(40)
    rejected=0
    operations=[lambda:Handoff(0,3.),lambda:Handoff(40,float('nan')),lambda:Handoff(40,6.1),
        lambda:Handoff(True,3.),lambda:Handoff.from_protocol({**protocol,'ego_prefix_duration_s':2.02},.05),
        lambda:Handoff.from_protocol(protocol,0.),lambda:Handoff.from_protocol(protocol,float('nan')),
        lambda:handoff.should_plan(40,0),lambda:handoff.uses_prefix(-1),
        lambda:participant_settings({}, {'decision_start_s':float('inf')}),
        lambda:participant_settings({}, {'time_margin_s':0.}),
        lambda:participant_settings({}, {'desired_speed_mps':True}),
        lambda:participant_settings({}, {'commit_time':3.})]
    for operation in operations:
        try:operation()
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid configuration accepted')
    defaults=parameters('vehicle_merge',97);settings=participant_settings(defaults,{'decision_start_s':3.})
    assert defaults['decision_start_s']==2.
    npc=Participant('vehicle_merge','responsive',16.,settings)
    for t in [0.,1.,2.,2.95]:
        npc.decide(Observation(t,4.,.5,11.,-3.5,0.));assert not npc.committed
    npc.decide(Observation(3.,4.,.5,11.,-3.5,0.));assert npc.committed
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    old_planner_path=root/'batches/B005_scenario_contract_20261030/planning.py'
    spec=importlib.util.spec_from_file_location('handoff_parent_planner',old_planner_path)
    parent=importlib.util.module_from_spec(spec);sys.modules[spec.name]=parent;spec.loader.exec_module(parent)
    decisions=0;hypotheses=0;inputs=[]
    for file in sorted(run.glob('*/plans.jsonl')):
        if not file.parent.name.endswith('_response'):continue
        for line in file.read_text('utf-8').splitlines():
            plan=json.loads(line);scene=Scene(**plan['scene']);proposal=plan['model_proposal_speed_mps'];cfg=protocol['planning']
            for method in ['cv','response']:
                selected,options=choose(scene,method,cfg,proposal)
                old,old_options=parent.choose(scene,method,cfg,proposal)
                assert_payload(options_payload(options),options_payload(old_options))
                assert selected['candidate'].name==old['candidate'].name
            selected,options=choose(scene,'response_unconditioned',cfg,proposal)
            reference=base.Candidate('observed_ego_velocity',scene.ego_speed_mps,
                tuple((scene.ego_s_m+scene.ego_speed_mps*k*cfg['dt_s'],scene.ego_speed_mps,0.) for k in range(cfg['horizon_steps']+1)))
            expected=base.response_forecast(scene,reference,cfg)
            for option in options:
                assert_payload([asdict(f) for f in option['forecasts']],[asdict(f) for f in expected])
                assert len(option['forecasts'])==3;hypotheses+=3
            assert all(len(o['candidate'].states)==31 for o in options)
            decisions+=1
        inputs.append({'path':file.relative_to(root).as_posix(),'sha256':sha(file)})
    def control_ast(path):
        tree=ast.parse(path.read_text('utf-8'))
        return ast.dump(next(n for n in ast.walk(tree) if isinstance(n,ast.FunctionDef) and n.name=='control'),include_attributes=False)
    assert control_ast(batch/'method_loop.py')==control_ast(root/'batches/B005_scenario_contract_20261030/method_loop.py')
    tree=ast.parse((batch/'method_loop.py').read_text('utf-8'))
    scene_calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='Scene']
    assert len(scene_calls)==1 and not any(isinstance(n,ast.Name) and n.id in ['settings','npc','decision'] for n in ast.walk(scene_calls[0]))
    result={'status':'passed','handoff_frame':40,'planning_frames':[40,44,48,52],
        'matched_real_decision_states':decisions,'unconditioned_hypotheses_checked':hypotheses,
        'invalid_configuration_rejections':rejected,'control_function_ast':'unchanged',
        'private_NPC_parameters_in_scene':'absent','inputs':inputs,
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'handoff.py',batch/'method_loop.py',batch/'planning.py',old_planner_path]}}
    (batch/'records/handoff_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['inputs','source_sha256']}))


if __name__=='__main__':main()
