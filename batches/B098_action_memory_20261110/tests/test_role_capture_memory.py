"""Pre-decision audit snapshots expose only a detached, causal role memory."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(Path(__file__).resolve().parent)]
from trajectory_game.behavior import PureVisualRolePolicy
from trajectory_game.contracts import ActiveIntent,DelaySpec
from trajectory_game.role_memory import ActionMemory
from trajectory_game.scheduler import IntentScheduler
from test_action_memory import ACTOR, CLOCK, ChoiceRng, context, intent


def fixture(last_frame):
    scheduler=IntentScheduler(CLOCK)
    scheduler.reset(intent(0,'WAIT',0),DelaySpec('fixed',frames=3),ChoiceRng())
    policy=PureVisualRolePolicy(CLOCK,lambda request:None)
    policy.actor=SimpleNamespace(actor_id=ACTOR)
    policy.action_memory=ActionMemory(ACTOR,CLOCK,.1);policy.recent_choices=[]
    previous=None
    for frame in range(last_frame+1):
        active=scheduler.advance(frame)
        policy.observe_frame(context(frame,active,scheduler.snapshot().pending_intents,previous))
        if frame==0:
            scheduler.submit(intent(1,'STOP',frame),frame)
            policy.recent_choices.append({'frame':0,'action':'STOP'})
        previous=active.intent.intent_id
    return policy


class RoleMemoryCaptureTests(unittest.TestCase):
    def test_snapshot_is_causal_and_detaches_nested_pending_and_choices(self):
        policy=fixture(1)
        audit=policy.evidence_memory_snapshot(1)
        self.assertEqual(set(audit),{'schema_version','actor_id','frame','current','history','recent_choices'})
        self.assertEqual(audit['schema_version'],'own_action_memory.v1')
        self.assertEqual(audit['current'].pending_intents[0]['eligible_frame'],3)
        self.assertEqual(audit['recent_choices'],({'frame':0,'action':'STOP'},))
        with self.assertRaises(TypeError):audit['current'].pending_intents[0]['action']='CHANGED'
        with self.assertRaises(TypeError):audit['recent_choices'][0]['action']='CHANGED'
        policy.recent_choices[0]['action']='PROCEED'
        self.assertEqual(audit['recent_choices'][0]['action'],'STOP')
        self.assertEqual(policy.action_memory.current_snapshot.pending_intents[0]['action'],'STOP')

    def test_completed_activation_history_is_detached(self):
        policy=fixture(3);audit=policy.evidence_memory_snapshot(3)
        self.assertEqual([event.action for event in audit['history']],['WAIT'])
        self.assertEqual(audit['history'][0].intent_activations[0]['origin'],'initialization')
        with self.assertRaises(TypeError):audit['history'][0].intent_activations[0]['intent_id']='CHANGED'
        original=audit['history'][0]
        policy.action_memory.events[0]=replace(policy.action_memory.events[0],status='blocked')
        self.assertNotEqual(policy.action_memory.events[0].status,original.status)

    def test_rejects_wrong_frame_foreign_or_future_nested_fields(self):
        policy=fixture(1)
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(2)
        current=policy.action_memory.current_snapshot
        bad=dict(current.pending_intents[0],actor_id='other')
        policy.action_memory.current_snapshot=replace(current,pending_intents=(bad,))
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(1)
        policy.action_memory.current_snapshot=current
        policy.recent_choices=[{'frame':1,'action':'STOP'}]
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(1)
        policy.recent_choices=[{'frame':0,'action':'STOP','other_object_position':[1,2]}]
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(1)

    def test_rejects_foreign_goal_and_extra_activation_content(self):
        policy=fixture(3);event=policy.action_memory.events[0]
        policy.action_memory.events[0]=replace(event,goal_owner_actor_id='other')
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)
        extra=dict(event.intent_activations[0],other_actor_position=[3,4])
        policy.action_memory.events[0]=replace(event,intent_activations=(extra,))
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)

    def test_rejects_foreign_nested_values_and_freezes_wrapper(self):
        for field in ('goal_ref','motion_phase','applied_intent_id'):
            with self.subTest(field=field):
                policy=fixture(1);old=policy.action_memory.current_snapshot
                policy.action_memory.current_snapshot=replace(old,**{field:{'other_actor_position':[1,2]}})
                with self.assertRaises(ValueError):policy.evidence_memory_snapshot(1)
        policy=fixture(3);event=policy.action_memory.events[0]
        policy.action_memory.events[0]=replace(event,goal_ref={'other_actor_position':[1,2]})
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)
        audit=fixture(1).evidence_memory_snapshot(1)
        with self.assertRaises(TypeError):audit['actor_id']='other'
        with self.assertRaises(TypeError):audit['frame']=999
        with self.assertRaises(TypeError):audit['current']=None

    def test_rejects_same_frame_proposal_and_overlapping_history(self):
        policy=PureVisualRolePolicy(CLOCK,lambda request:None);policy.actor=SimpleNamespace(actor_id=ACTOR)
        policy.action_memory=ActionMemory(ACTOR,CLOCK,.1);policy.recent_choices=[]
        proposed=intent(1,'STOP',1)
        policy.action_memory.observe(context(1,ActiveIntent(proposed,1,0)))
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(1)
        policy=fixture(3);current=policy.action_memory.current_snapshot
        policy.action_memory.current_snapshot=replace(current,activated_frame=1,elapsed_s=2*policy.action_memory.dt)
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)

    def test_rejects_same_frame_historical_and_merged_policy_activation(self):
        policy=fixture(3);event=policy.action_memory.events[0]
        first=dict(event.intent_activations[0],origin='policy_submission',proposed_frame=1,activated_frame=1)
        policy.action_memory.events[0]=replace(event,origin='policy_submission',proposed_frame=1,activated_frame=1,
            activated_s=policy.action_memory.dt,duration_s=2*policy.action_memory.dt,intent_activations=(first,))
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)
        policy=fixture(3);event=policy.action_memory.events[0]
        second={'intent_id':'ped.extra','origin':'policy_submission','proposed_frame':1,'activated_frame':1,
                'first_control_readback_frame':None,'first_motion_feedback_frame':None}
        policy.action_memory.events[0]=replace(event,intent_ids=(*event.intent_ids,'ped.extra'),
                                               intent_activations=(*event.intent_activations,second))
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)

    def test_rejects_two_merged_policy_intents_activated_in_same_frame(self):
        policy=fixture(3);event=policy.action_memory.events[0]
        second={'intent_id':'ped.second','origin':'policy_submission','proposed_frame':0,'activated_frame':1,
                'first_control_readback_frame':None,'first_motion_feedback_frame':None}
        third=dict(second,intent_id='ped.third')
        policy.action_memory.events[0]=replace(event,intent_ids=(*event.intent_ids,'ped.second','ped.third'),
                                               intent_activations=(*event.intent_activations,second,third))
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)


if __name__=='__main__':unittest.main()
