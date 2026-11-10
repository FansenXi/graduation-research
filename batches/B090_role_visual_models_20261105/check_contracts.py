"""Exercise role permissions, causal time, parsing and behavior cadence on CPU."""
from dataclasses import replace
import json
from pathlib import Path
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.configuration import load_run_spec, assemble
from trajectory_game.contracts import (ActorState, ExecutionFeedback, Observation, ObservationSample,
                                       ObservedActor, TaskView, DecisionContext)
from trajectory_game.behavior import VisualRolePolicy
from trajectory_game.role_decision import make_role_request, parse_role_choice, RoleDecisionResult
from trajectory_game.randomness import KeyedRandom
from trajectory_game.recording import _payload
from trajectory_game.role_model_adapter import VisualRoleAdapter, _choice_constraint, _choice_logits_processor

BATCH = Path(__file__).resolve().parent


def check():
    from client import make_case
    launch = json.loads((BATCH/'configs/server169.json').read_bytes())
    protocol_file = BATCH/'configs/protocol_initial.json'
    if not protocol_file.exists():protocol_file=BATCH/'configs/protocol.json'
    protocol = json.loads(protocol_file.read_bytes())
    config = make_case(protocol['scenarios'][1],launch)
    config['carla_quality'] = 'Epic'
    temporary = BATCH/'work/check_config.json'
    temporary.parent.mkdir(exist_ok=True)
    temporary.write_text(json.dumps(config),encoding='utf-8')
    spec = load_run_spec(temporary)
    components = assemble(replace(spec,resources=dict(spec.resources,output=str(BATCH/'work/unused'))))
    assert isinstance(components.participants['ped_01'].policy,VisualRolePolicy)
    actor = spec.scene.actors[1]
    own = ActorState('ped_01',(18.,2.8),(0.,0.),-1.57,None,((17.8,2.6),(18.2,2.6),(18.2,3.),(17.8,3.)))
    other = ObservedActor('ego',(6.,0.),(3.,0.),0.,0.,((4.,-1.),(8.,-1.),(8.,1.),(4.,1.)),34,34)
    sample = ObservationSample('ped_01.obs.34',34,34,own,(other,))
    observation = Observation('ped_01',sample.observation_id,34,34,own,(other,),spec.scene.public_geometry,(sample,))
    task = TaskView('ped_01',actor.task.final_goal,actor.task.temporary_goals)
    context = DecisionContext('ped_01',35,observation,None,None,task,actor.preferences,
                              ExecutionFeedback('ped_01',35,own),None,None)
    calls = []
    def infer(request):
        calls.append(request)
        choice = next(c for c in request.candidates if c.action=='PROCEED')
        return RoleDecisionResult(choice.candidate_id,'{"choice":2}',{'parse_status':'valid'})
    policy = VisualRolePolicy(spec.clock,infer)
    policy.reset(actor,KeyedRandom(90501),None)
    first = policy.decide(context)
    assert first.proposed_intent.action == 'PROCEED' and len(calls)==1
    request = calls[0]
    data = _payload(request)
    assert set(data)=={'actor_id','frame','observed_frame','available_frame','own_state','history',
                       'final_goal','candidates','recent_choices','action_contract'}
    assert data['action_contract']['next_periodic_query_frame']==55
    assert data['action_contract']['reaction_delay_frames_range']==[3,3]
    assert 'belief' not in data and all(c['goal']['owner_actor_id']=='ped_01' for c in data['candidates'])
    adapter=VisualRoleAdapter.__new__(VisualRoleAdapter)
    adapter.cfg=dict(actor.behavior['visual_model'],body_geometry=True)
    prompt=adapter._prompt(request)
    prompt_data=json.loads(prompt[prompt.rfind('\n')+1:])
    assert prompt_data['past_observations'][-1]['neighbors'][0]['occupied_sl_m']=={
        's_bounds_m':[4.,8.],'l_bounds_m':[-1.,1.]}
    assert prompt_data['own_occupied_sl_m']['s_bounds_m']==[17.8,18.2]
    assert parse_role_choice('{"choice":2}',request)==request.candidates[2].candidate_id
    for raw in ('{"choice":true}','{"choice":-1}','{"choice":999}','{"choice":0,"reason":"x"}','go'):
        assert parse_role_choice(raw,request) is None
    policy.decide(replace(context,frame=40,observation=replace(observation,observed_frame=40,available_frame=40,history=())))
    assert len(calls)==1
    policy.decide(replace(context,frame=55,observation=replace(observation,observed_frame=54,available_frame=54,history=())))
    assert len(calls)==2 and calls[-1].recent_choices
    evidence = policy.decide(replace(context,frame=60)).policy_evidence
    assert evidence['reason']=='observation_stale' and len(calls)==2
    for bad in (replace(observation,actor_id='ego'),replace(observation,available_frame=36),
                replace(observation,history=(replace(sample,observed_frame=36),))):
        try:make_role_request(replace(context,observation=bad),request.candidates)
        except ValueError:pass
        else:raise AssertionError('Unauthorized observation accepted')
    policy.reset(actor,KeyedRandom(90501),None)
    assert not policy.recent_choices and policy.last_result is None
    class CharacterTokenizer:
        def encode(self,text,**kwargs):return [ord(c) for c in text]
    class TokenIds(list):
        def tolist(self):return list(self)
    tokenizer=CharacterTokenizer()
    for i in range(len(request.candidates)):
        allowed=_choice_constraint(tokenizer,len(request.candidates),{'eos_token_id':-1})
        tokens=TokenIds([99,100])
        for token in tokenizer.encode(json.dumps({'choice':i},separators=(',',':'))):
            assert token in allowed(0,tokens)
            tokens.append(token)
        assert allowed(0,tokens)==[-1]
    import numpy as np
    class Scores:
        def __init__(self,array):self.array=array;self.shape=array.shape
        def new_full(self,shape,value):return Scores(np.full(shape,value))
        def __getitem__(self,index):return self.array[index]
        def __setitem__(self,index,value):self.array[index]=value
    allowed=_choice_constraint(tokenizer,len(request.candidates),{'eos_token_id':-1})
    scores=Scores(np.zeros((1,128)))
    masked=_choice_logits_processor(allowed)(np.empty((1,0),dtype=int),scores)
    assert np.flatnonzero(np.isfinite(masked.array[0])).tolist()==[ord('{')]
    changed = make_role_request(replace(context,belief=SimpleNamespace(peer_secret='hidden')),request.candidates,action_contract=request.action_contract)
    assert _payload(changed)==data
    previous = json.loads((ROOT/'batches/B078_simlingo_native_baseline_20261104/configs/scenes/walker_first.json').read_bytes())
    previous['resources']={k:launch[k] for k in ('server','gpu_index','gpu_uuid','rpc_port','sensor_timeout_s','carla_root','carla_python','resources_root')}
    previous['resources']['backend']='carla'
    previous['carla_quality']='Epic'
    temporary.write_text(json.dumps(previous),encoding='utf-8')
    old = load_run_spec(temporary)
    assemble(replace(old,resources=dict(old.resources,output=str(BATCH/'work/unused2'))))
    return {'status':'passed','checks':['configuration_and_wiring','registered_model_revision','local_payload_fields',
             'own_goal_ownership','valid_json_selection','invalid_outputs_rejected','query_cadence',
             'independent_memory_reset','stale_observation_fallback','future_and_other_actor_rejected',
             'unrelated_private_state_invariance','previous_simlingo_scene_assembly','finite_choice_decoder',
             'empty_generated_prefix','delivered_body_geometry_in_prompt']}


if __name__=='__main__':
    result=check()
    (BATCH/'records/cpu_contracts.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))
