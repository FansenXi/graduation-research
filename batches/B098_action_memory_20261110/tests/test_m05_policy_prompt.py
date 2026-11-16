"""M05 groups share one role-local prompt and a verified common prefix."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path[:0]=[str(ROOT/'src'),str(BATCH),str(BATCH/'tests'),
              str(ROOT/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from test_supplement import source_sample
import supplement
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState,DecisionContext,ExecutionFeedback,TaskView
from trajectory_game.recording import _payload
from trajectory_game.role_vision import PureVisualDecisionResult,make_pure_visual_request
from trajectory_game.role_vision_adapter import _build_prompt


def replace_request(request,**changes):
    return SimpleNamespace(**dict(vars(request),**changes))


def run_arm(arm,*,enabled=None,unknown=False):
    spec=make_spec();components=assemble(spec)
    actor=next(a for a in spec.scene.actors if a.kind=='pedestrian')
    item=components.participants[actor.actor_id]
    behavior=dict(actor.behavior);config=dict(behavior['pure_visual_model'])
    config.update(memory_mode='m05',m05_arm=arm)
    if enabled is not None:config['enabled_actions']=tuple(enabled)
    behavior['pure_visual_model']=config;actor=replace(actor,behavior=behavior)
    item.policy.reset(actor,SimpleNamespace(episode_seed=1),None)
    requests=[];intents=[];scheduler_records=[]
    item.policy.inference_port=lambda request:(requests.append(request) or
        PureVisualDecisionResult('STOP','{"action":"STOP"}',{}))
    initial=actor.initial_state
    state=ActorState(actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,initial.body_heading_rad,None,())
    previous=None
    for frame in range(46):
        active=item.scheduler.advance(frame);feedback=ExecutionFeedback(actor.actor_id,frame,state)
        plan=item.motion.generate(active,feedback,None,frame)
        ctx=DecisionContext(actor.actor_id,frame,None,None,None,
            TaskView(actor.actor_id,actor.task.final_goal,actor.task.temporary_goals),actor.preferences,
            feedback,active,plan,item.scheduler.snapshot(),previous)
        item.policy.observe_frame(ctx)
        if frame%5==0:
            if unknown:
                missing={'initialization_status':'unknown','initialization':None,'policy_events':()}
                with patch.object(item.policy.action_memory,'m05_history',return_value=missing):
                    try:item.policy.decide(ctx)
                    finally:
                        if requests:raise AssertionError('model queried with unknown F provenance')
                raise AssertionError('unknown F provenance should terminate before inference')
            decision=item.policy.decide(ctx);intents.append(_payload(decision.proposed_intent))
            item.scheduler.submit(decision.proposed_intent,frame)
        scheduler_records.append(_payload(item.scheduler.snapshot()));previous=active.intent.intent_id
    return actor,requests,intents,scheduler_records


class M05PromptTests(unittest.TestCase):
    def test_six_groups_match_fixed_picture_template_for_all_orders(self):
        source=source_sample();histories=supplement.histories(source)
        cases={'A':('empty',False,None),'B':('empty',True,None),'C':('query',True,None),
               'D':('query_dedup',True,None),'E':('event_no_init',True,'completed'),
               'F':('event_with_init',True,'completed')}
        frames=tuple((image['frame'],image['native_frame'],None) for image in source['images'])
        for arm,(condition,with_state,status) in cases.items():
            for order in range(5):
                actions=source['choices'][order:]+source['choices'][:order]
                request=SimpleNamespace(frame=source['frame'],candidates=[SimpleNamespace(action=x) for x in actions],
                    action_contract={'physics_step_s':source['physics_step_s']},m05_arm=arm,
                    m05_history=histories[condition],m05_initialization_status=status,
                    own_action_state=supplement.model_input(source)['own_action_state'] if with_state else None)
                actual,actual_actions=_build_prompt(request,frames,'m05')
                expected=supplement.prompt_for(source,actions,histories[condition],with_state)
                self.assertEqual(actual,expected,(arm,order));self.assertEqual(actual_actions,actions)
                self.assertNotIn('m05_initialization_status',actual)

    def test_common_prefix_uses_actual_query_history_and_completed_events(self):
        results={arm:run_arm(arm) for arm in 'ABCDEF'}
        reference=results['A']
        for arm,(_,requests,intents,schedulers) in results.items():
            self.assertEqual([request.frame for request in requests],[0,20,40])
            self.assertEqual(intents,reference[2]);self.assertEqual(schedulers,reference[3])
            self.assertTrue(all(request.recent_choices==() and request.executed_action_history==() for request in requests))
            self.assertTrue(all(request.m05_arm==arm for request in requests))
        self.assertTrue(all(req.own_action_state is None for req in results['A'][1]))
        for arm in 'BCDEF':
            self.assertEqual([_payload(req.own_action_state) for req in results[arm][1]],
                             [_payload(req.own_action_state) for req in results['B'][1]])
        self.assertEqual(_payload(results['C'][1][-1].m05_history),[
            {'action':'STOP','frame':0,'origin':'query'},{'action':'STOP','frame':20,'origin':'query'}])
        self.assertEqual(_payload(results['D'][1][-1].m05_history),[{'action':'STOP','frame':20,'origin':'query'}])
        self.assertEqual(results['E'][1][-1].m05_history,())
        self.assertEqual(_payload(results['F'][1][-1].m05_history),[{'action':'WAIT','frame':0,'origin':'initialization'}])
        self.assertEqual(results['F'][1][0].m05_initialization_status,'active')
        self.assertEqual(results['F'][1][-1].m05_initialization_status,'completed')

    def test_unknown_initialization_stops_before_model_query(self):
        with self.assertRaisesRegex(ValueError,'M05 F initialization source unknown'):
            run_arm('F',unknown=True)

    def test_enabled_actions_and_goals_determine_actual_candidates(self):
        actor,requests,_,_=run_arm('B',enabled=('PROCEED','STOP'))
        self.assertEqual([[candidate.action for candidate in req.candidates] for req in requests],
                         [['PROCEED','STOP']]*3)
        self.assertEqual(actor.behavior['pure_visual_model']['enabled_actions'],('PROCEED','STOP'))
        self.assertTrue(all(candidate.goal.owner_actor_id==actor.actor_id for req in requests for candidate in req.candidates))
        def check_candidates(actual,enabled,temporary_available):
            expected=tuple(action for action in ('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                           if action in enabled and (action!='RETREAT' or temporary_available))
            if tuple(actual)!=expected:raise ValueError('candidate list differs from frozen role conditions')
        actions=tuple(candidate.action for candidate in requests[0].candidates)
        check_candidates(actions,actor.behavior['pure_visual_model']['enabled_actions'],bool(actor.task.temporary_goals))
        with self.assertRaises(ValueError):check_candidates((*actions,'SIDE_LEFT'),('PROCEED','STOP'),True)
        with self.assertRaises(ValueError):check_candidates(tuple(reversed(actions)),('PROCEED','STOP'),True)
        with self.assertRaises(ValueError):check_candidates(('PROCEED','STOP','RETREAT'),
                                                             ('PROCEED','STOP','RETREAT'),False)

    def test_tampered_history_or_prompt_is_rejected(self):
        source=source_sample();history=supplement.histories(source)['query_dedup'];actions=source['choices']
        frames=tuple((image['frame'],image['native_frame'],None) for image in source['images'])
        request=SimpleNamespace(frame=source['frame'],candidates=[SimpleNamespace(action=x) for x in actions],
            action_contract={'physics_step_s':source['physics_step_s']},m05_arm='D',m05_history=history,
            m05_initialization_status=None,own_action_state=supplement.model_input(source)['own_action_state'])
        actual,_=_build_prompt(request,frames,'m05')
        expected=supplement.prompt_for(source,actions,history,True)
        def verify_prompt(value):
            if value!=expected:raise ValueError('actual prompt differs from frozen template and role inputs')
        verify_prompt(actual)
        with self.assertRaises(ValueError):verify_prompt(actual.replace('STOP: stop and wait','STOP: tampered'))
        with self.assertRaises(ValueError):verify_prompt(actual.replace('"frame":75','"frame":55'))
        with self.assertRaises(ValueError):
            _build_prompt(replace_request(request,m05_history=[{'action':'STOP','frame':95,'origin':'query'}]),frames,'m05')
        with self.assertRaises(ValueError):
            _build_prompt(replace_request(request,m05_history=[{'action':'STOP','frame':75,'origin':'activation'}]),frames,'m05')
        with self.assertRaises(ValueError):
            _build_prompt(replace_request(request,m05_history=[{'action':'STOP','frame':35,'origin':'query'},
                                                               {'action':'STOP','frame':55,'origin':'query'}]),frames,'m05')

    def test_legacy_request_has_no_new_serialized_fields(self):
        spec=make_spec();components=assemble(spec);actor=next(a for a in spec.scene.actors if a.kind=='pedestrian')
        initial=actor.initial_state;state=ActorState(actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,
                                                   initial.body_heading_rad,None,())
        ctx=DecisionContext(actor.actor_id,0,None,None,None,TaskView(actor.actor_id,actor.task.final_goal,
            actor.task.temporary_goals),actor.preferences,ExecutionFeedback(actor.actor_id,0,state),None,None)
        request=make_pure_visual_request(ctx,(),(),actor.behavior['pure_visual_model'])
        self.assertIsNone(request.m05_arm);self.assertEqual(request.m05_history,())
        self.assertFalse({'m05_arm','m05_history','m05_initialization_status'}&set(_payload(request)))

    def test_request_construction_rejects_foreign_future_and_extra_fields(self):
        actor,requests,_,_=run_arm('C');request=requests[1];frame=request.frame
        ctx=DecisionContext(actor.actor_id,frame,None,None,None,
            TaskView(actor.actor_id,actor.task.final_goal,actor.task.temporary_goals),actor.preferences,
            ExecutionFeedback(actor.actor_id,frame,request.own_state),None,None)
        cfg=actor.behavior['pure_visual_model'];state=request.own_action_state
        def construct(*,current=state,history=request.m05_history,candidates=request.candidates,contract=request.action_contract):
            return make_pure_visual_request(ctx,candidates,(),cfg,action_contract=contract,own_action_state=current,
                                            m05_arm='C',m05_history=history)
        construct()
        with self.assertRaises(ValueError):construct(current=replace(state,actor_id='other'))
        with self.assertRaisesRegex(ValueError,'own or pending action'):
            construct(current=replace(state,action='other actor position: 1,2'))
        pending={'actor_id':actor.actor_id,'intent_id':actor.actor_id+'.pending',
                 'action':'STOP','proposed_frame':frame-1,'eligible_frame':frame+1,
                 'remaining_s':request.action_contract['physics_step_s']}
        for action in ('WAIT','PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT'):
            construct(current=replace(state,action=action,pending_intents=(dict(pending,action=action),)))
        with self.assertRaisesRegex(ValueError,'own or pending action'):
            construct(current=replace(state,pending_intents=(dict(pending,action='other actor position: 1,2'),)))
        with self.assertRaises(ValueError):construct(history=({'action':'STOP','frame':frame,'origin':'query'},))
        with self.assertRaises(ValueError):construct(history=({'action':'STOP','frame':1,'origin':'query',
                                                                'other_actor_position':(1.,2.)},))
        bad_goal=replace(request.candidates[0].goal,owner_actor_id='other')
        bad_candidate=replace(request.candidates[0],goal=bad_goal)
        with self.assertRaises(ValueError):construct(candidates=(bad_candidate,*request.candidates[1:]))
        with self.assertRaises(ValueError):construct(contract=dict(request.action_contract,other_actor_position=(1.,2.)))


if __name__=='__main__':unittest.main()
