"""Freeze the actual role request and bind M05 consumption without changing v1."""
from dataclasses import dataclass,replace
from hashlib import sha256
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_role_consumption import add_arrivals,sample
from trajectory_game import role_vision
from trajectory_game.contracts import ActorState,ActionCandidate,GoalSpec,M05RequestCapture
from trajectory_game.recording import EvidenceCaptureRecorder,_freeze_m05_request,_m05_canonical
from trajectory_game.role_memory import OwnActionSnapshot
from trajectory_game.runtime import _SafeCapture

BATCH=Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class M05Request(role_vision.PureVisualDecisionRequest):
    m05_arm:str='A'
    m05_history:tuple=()
    m05_initialization_status:str|None=None


def request(actor='p'):
    state=ActorState(actor,(1.,2.),(0.,0.),0.,None,())
    goal=GoalSpec('终点',actor,{'center_sl_m':(3.,4.),'radius_m':.5},'final')
    candidates=(ActionCandidate('前进','PROCEED',goal,1.),ActionCandidate('停车','STOP',goal,0.))
    contract={'physics_step_s':.05,'next_periodic_query_frame':20,'reaction_delay_frames_range':(1,3),
              'control_application_lag_frames':1,'maximum_speed_mps':2.,'acceleration_limit_mps2':1.,
              'deceleration_limit_mps2':1.,'turn_rate_limit_radps':1.}
    return M05Request(actor,0,state,goal,candidates,(),40,20,0,contract,None,(),'A',(),None)


def role_config(arm='A'):
    return {'memory_mode':'m05','m05_arm':arm,'enabled_actions':('PROCEED','STOP')}


class M05CaptureTests(unittest.TestCase):
    def setUp(self):
        (BATCH/'work').mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(prefix='m05_capture_',dir=BATCH/'work');self.root=Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.public=patch.object(role_vision,'M05PureVisualDecisionRequest',M05Request,create=True)
        self.public.start();self.addCleanup(self.public.stop)

    def capture(self,name):
        snapshot,frames,arrivals=sample(self.root)
        generation=dict(snapshot.generation,memory_mode='m05',m05_arm='A')
        snapshot=replace(snapshot,schema_version='role_model_consumption_capture.v2',generation=generation)
        port=EvidenceCaptureRecorder(self.root/name);self.addCleanup(port.close);add_arrivals(port,snapshot)
        safe=_SafeCapture(port);safe.begin_role_call('p','fixture',request(),frames,arrivals,role_config=role_config())
        return snapshot,port,safe

    def test_actual_request_is_frozen_in_same_hashed_consumption(self):
        snapshot,port,safe=self.capture('valid')
        ref=safe.for_role('p','fixture').record_role_model_consumption(snapshot)
        self.assertIsNotNone(ref);safe.end_role_call('p',0)
        path=port.output/ref['relative_path'];raw=path.read_bytes();payload=json.loads(raw)
        self.assertEqual(sha256(raw).hexdigest(),ref['sha256']);self.assertEqual(payload['request']['final_goal']['goal_ref'],'终点')
        canonical=_m05_canonical(payload['request'])
        self.assertEqual(sha256(canonical).hexdigest(),payload['request_sha256'])
        self.assertIn('终点'.encode('utf-8'),canonical);self.assertNotIn(b'\\u7ec8',canonical)
        self.assertEqual(payload['generation']['m05_arm'],'A')
        self.assertEqual(payload['generation']['candidate_actions'],['PROCEED','STOP'])

    def test_wrong_configuration_request_actor_time_and_fields_fail_before_dispatch(self):
        value=request();cases=[(value,role_config('B')),
            (replace(value,own_state=replace(value.own_state,actor_id='other')),role_config()),
            (replace(value,frame=1),role_config()),
            (replace(value,candidates=tuple(reversed(value.candidates))),role_config()),
            (replace(value,final_goal=replace(value.final_goal,owner_actor_id='other')),role_config()),
            (replace(value,action_contract=dict(value.action_contract,unexpected='secret')),role_config()),
            (replace(value,action_contract={**dict(value.action_contract),1:'a','1':'b'}),role_config()),
            (replace(value,own_state=replace(value.own_state,body_heading_rad=float('nan'))),role_config()),
            (replace(value,own_state=replace(value.own_state,body_heading_rad=float('inf'))),role_config()),
            (replace(value,m05_history=({'action':'STOP','frame':0,'origin':'query'},)),role_config())]
        for candidate,config in cases:
            with self.subTest(candidate=candidate,config=config),self.assertRaises(ValueError):
                _freeze_m05_request(candidate,'fixture','p',0,config)

    def test_six_group_histories_and_role_owned_action_validation(self):
        current=OwnActionSnapshot(actor_id='p',frame=10,time_s=.5,action='STOP',active_intent_id='p.1',
            proposed_frame=1,activated_frame=2,elapsed_s=.4,status='stopped',motion_phase=None,speed_mps=0.,
            goal_ref='终点',distance_to_goal_m=None,goal_radius_m=None,arrived=None,applied_intent_id=None,
            origin='policy_submission',goal_owner_actor_id='p',active_first_control_readback_frame=None,
            active_first_motion_feedback_frame=None,pending_intents=())
        query={'action':'STOP','frame':3,'origin':'query'}
        activation={'action':'STOP','frame':2,'origin':'activation'}
        initialization={'action':'WAIT','frame':0,'origin':'initialization'}
        cases={'A':(None,(),None),'B':(current,(),None),'C':(current,(query,),None),
               'D':(current,(query,),None),'E':(current,(activation,),'completed'),
               'F':(current,(initialization,activation),'completed')}
        requests={}
        for arm,(own,history,status) in cases.items():
            value=replace(request(),frame=10,own_action_state=own,m05_arm=arm,
                          m05_history=history,m05_initialization_status=status)
            requests[arm]=value
            with self.subTest(arm=arm):
                frozen=_freeze_m05_request(value,'fixture','p',10,role_config(arm))
                self.assertEqual(frozen.request['m05_arm'],arm)
        pending={'actor_id':'p','intent_id':'p.2','action':'other actor is at 3,4',
                 'proposed_frame':9,'eligible_frame':11,'remaining_s':.05}
        invalid=(replace(requests['B'],own_action_state=replace(current,action='other actor is at 3,4')),
                 replace(requests['B'],own_action_state=replace(current,pending_intents=(pending,))),
                 replace(requests['C'],m05_history=({'action':'STOP','frame':10,'origin':'query'},)),
                 replace(requests['D'],m05_history=(query,dict(query,frame=4))),
                 replace(requests['E'],m05_initialization_status='active'),
                 replace(requests['F'],m05_history=(activation,)))
        for value in invalid:
            with self.subTest(value=value),self.assertRaises(ValueError):
                _freeze_m05_request(value,'fixture','p',10,role_config(value.m05_arm))

    def test_v2_arm_candidates_hash_and_identity_mismatches_are_not_registered(self):
        for index,mutator in enumerate(('arm','candidates','hash','actor')):
            with self.subTest(mutator=mutator):
                snapshot,port,safe=self.capture('bad'+str(index));frozen=safe.role_expected[('p',0)][3]
                if mutator=='arm':snapshot=replace(snapshot,generation=dict(snapshot.generation,m05_arm='B'))
                elif mutator=='candidates':snapshot=replace(snapshot,generation=dict(snapshot.generation,candidate_actions=('STOP','PROCEED')))
                elif mutator=='hash':
                    forged=replace(frozen,request_sha256='f'*64)
                    with self.assertRaises(ValueError):port.record_role_model_consumption(snapshot,request=forged)
                    continue
                else:snapshot=replace(snapshot,actor_id='other')
                self.assertIsNone(safe.for_role('p','fixture').record_role_model_consumption(snapshot))
                self.assertNotIn(('p',0),port.consumptions)

    def test_failed_query_keeps_request_diagnostic_and_no_verified_reference(self):
        snapshot,port,safe=self.capture('failed')
        snapshot=replace(snapshot,status='failed',raw_response=None,action=None,error='RuntimeError: original')
        self.assertIsNone(safe.for_role('p','fixture').record_role_model_consumption(snapshot))
        safe.end_role_call('p',0);manifest=port.close()
        entry=next(x for x in manifest.partitions if x.get('kind')=='model_consumption_json')
        payload=json.loads((port.output/entry['relative_path']).read_bytes())
        self.assertEqual((payload['status'],payload['error']),('failed','RuntimeError: original'))
        self.assertEqual(payload['request']['m05_arm'],'A');self.assertEqual(manifest.status,'incomplete')

    def test_v1_does_not_gain_request_fields(self):
        snapshot,frames,arrivals=sample(self.root);port=EvidenceCaptureRecorder(self.root/'v1');self.addCleanup(port.close)
        add_arrivals(port,snapshot);safe=_SafeCapture(port);plain=request()
        safe.begin_role_call('p','fixture',plain,frames,arrivals)
        ref=safe.for_role('p','fixture').record_role_model_consumption(snapshot);self.assertIsNotNone(ref)
        payload=json.loads((port.output/ref['relative_path']).read_bytes())
        self.assertNotIn('request',payload);self.assertNotIn('request_sha256',payload)


if __name__=='__main__':unittest.main()
