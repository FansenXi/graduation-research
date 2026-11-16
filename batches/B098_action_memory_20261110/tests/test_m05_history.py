"""Causal M05 history keeps completed initialization outside the five-event window."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(Path(__file__).resolve().parent)]
from trajectory_game.contracts import ActiveIntent,DelaySpec
from trajectory_game.recording import _payload
from trajectory_game.role_memory import ActionMemory,_audit_snapshot
from trajectory_game.scheduler import IntentScheduler
from test_action_memory import ACTOR,CLOCK,ChoiceRng,context,intent


class M05HistoryTests(unittest.TestCase):
    def test_initialization_and_same_action_remain_active_until_event_ends(self):
        initial=intent(0,'WAIT',0);same=intent(1,'WAIT',0);stop=intent(2,'STOP',1)
        memory=ActionMemory(ACTOR,CLOCK,.1)
        memory.observe(context(0,ActiveIntent(initial,0,0)))
        first=memory.m05_history(0)
        self.assertEqual(first['initialization_status'],'active')
        self.assertIsNone(first['initialization']);self.assertEqual(first['policy_events'],())
        memory.observe(context(1,ActiveIntent(same,1,0),applied=initial.intent_id))
        active=memory.m05_history(1)
        self.assertEqual(active['initialization_status'],'active')
        self.assertIsNone(active['initialization']);self.assertEqual(active['policy_events'],())
        memory.observe(context(2,ActiveIntent(stop,2,0),applied=same.intent_id))
        ended=memory.m05_history(2)
        self.assertEqual(memory.events[0].ended_frame,2)
        self.assertEqual(ended['initialization_status'],'completed')
        self.assertEqual(dict(ended['initialization']),{'action':'WAIT','frame':0,'origin':'initialization'})
        self.assertEqual([dict(item) for item in ended['policy_events']],
                         [{'action':'WAIT','frame':1,'origin':'activation'}])
        self.assertEqual(active['initialization_status'],'active')
        self.assertEqual(active['policy_events'],())

    def test_initialization_is_preserved_beyond_five_policy_events(self):
        memory=ActionMemory(ACTOR,CLOCK,.1);previous=None
        for frame in range(9):
            action='WAIT' if frame%2==0 else 'STOP'
            current=intent(frame,action,max(0,frame-1))
            memory.observe(context(frame,ActiveIntent(current,frame,0),applied=previous))
            previous=current.intent_id
        before=_payload(memory.events);_,ordinary=memory.snapshot(8)
        result=memory.m05_history(8)
        self.assertNotIn('initialization',[event.origin for event in ordinary])
        self.assertEqual(result['initialization_status'],'completed')
        self.assertEqual(dict(result['initialization']),{'action':'WAIT','frame':0,'origin':'initialization'})
        self.assertEqual([item['frame'] for item in result['policy_events']],[3,4,5,6,7])
        combined=(result['initialization'],*result['policy_events'])
        self.assertEqual(len(combined),6);self.assertEqual(_payload(memory.events),before)
        with self.assertRaises(TypeError):result['frame']=0
        with self.assertRaises(TypeError):result['initialization']['frame']=1
        with self.assertRaises(TypeError):result['policy_events'][0]['action']='PROCEED'
        self.assertEqual(_payload(memory.events),before)

    def test_missing_initialization_source_is_unknown(self):
        memory=ActionMemory(ACTOR,CLOCK,.1);first=intent(1,'STOP',0);later=intent(2,'WAIT',1)
        memory.observe(context(1,ActiveIntent(first,1,0)))
        memory.observe(context(2,ActiveIntent(later,2,0),applied=first.intent_id))
        result=memory.m05_history(2)
        self.assertEqual(result['initialization_status'],'unknown');self.assertIsNone(result['initialization'])
        self.assertEqual([dict(item) for item in result['policy_events']],
                         [{'action':'STOP','frame':1,'origin':'activation'}])

    def test_rejects_unobserved_frame_foreign_or_noncausal_events(self):
        memory=ActionMemory(ACTOR,CLOCK,.1);first=intent(0,'WAIT',0);later=intent(1,'STOP',0)
        memory.observe(context(0,ActiveIntent(first,0,0)))
        memory.observe(context(1,ActiveIntent(later,1,0),applied=first.intent_id))
        with self.assertRaises(ValueError):memory.m05_history(2)
        event=memory.events[0]
        for changed in (replace(event,actor_id='other'),replace(event,goal_owner_actor_id='other'),
                        replace(event,ended_frame=2)):
            memory.events[0]=changed
            with self.assertRaises(ValueError):memory.m05_history(1)
        memory.events[0]=event
        active=memory.events[1];bad=dict(active.intent_activations[0],proposed_frame=1)
        memory.events[1]=replace(active,proposed_frame=1,intent_activations=(bad,))
        with self.assertRaises(ValueError):memory.m05_history(1)
        memory.events[1]=active
        self.assertEqual(memory.m05_history(1)['initialization_status'],'completed')

    def test_completed_event_with_future_activation_is_rejected(self):
        memory=ActionMemory(ACTOR,CLOCK,.1);first=intent(0,'WAIT',0);later=intent(1,'STOP',0)
        memory.observe(context(0,ActiveIntent(first,0,0)))
        memory.observe(context(1,ActiveIntent(later,1,0),applied=first.intent_id))
        event=memory.events[0];bad=dict(event.intent_activations[0],activated_frame=2)
        memory.events[0]=replace(event,intent_activations=(bad,))
        with self.assertRaises(ValueError):memory.m05_history(1)

    def test_later_merged_activation_may_have_earlier_proposal_frame(self):
        scheduler=IntentScheduler(CLOCK)
        scheduler.reset(intent(0,'WAIT',0),DelaySpec('fixed',frames=1),ChoiceRng())
        memory=ActionMemory(ACTOR,CLOCK,.1);previous=None
        for frame in range(5):
            active=scheduler.advance(frame)
            memory.observe(context(frame,active,scheduler.snapshot().pending_intents,previous))
            if frame==1:scheduler.submit(intent(1,'STOP',1),frame)
            if frame==2:scheduler.submit(intent(2,'STOP',0),frame)
            if frame==3:scheduler.submit(intent(3,'WAIT',3),frame)
            previous=active.intent.intent_id
        merged=memory.events[1]
        self.assertEqual([(x['proposed_frame'],x['activated_frame']) for x in merged.intent_activations],[(1,2),(0,3)])
        self.assertEqual([dict(x) for x in memory.m05_history(4)['policy_events']],
                         [{'action':'STOP','frame':2,'origin':'activation'}])
        self.assertEqual(len(_audit_snapshot(memory,4,())['history']),2)

    def test_previous_and_new_semantic_event_cannot_activate_on_same_frame(self):
        scheduler=IntentScheduler(CLOCK)
        scheduler.reset(intent(0,'WAIT',0),DelaySpec('fixed',frames=1),ChoiceRng())
        memory=ActionMemory(ACTOR,CLOCK,.1);previous=None
        for frame in range(5):
            active=scheduler.advance(frame)
            memory.observe(context(frame,active,scheduler.snapshot().pending_intents,previous))
            if frame==1:scheduler.submit(intent(1,'STOP',1),frame)
            if frame==2:scheduler.submit(intent(2,'STOP',0),frame)
            if frame==3:scheduler.submit(intent(3,'WAIT',3),frame)
            previous=active.intent.intent_id
        self.assertEqual(memory.events[1].ended_frame,4)
        self.assertEqual(memory.current_snapshot.activated_frame,4)
        self.assertEqual(len(memory.m05_history(4)['policy_events']),1)
        _audit_snapshot(memory,4,())
        event=memory.events[1];last=dict(event.intent_activations[-1],activated_frame=4,
                                        first_control_readback_frame=None,first_motion_feedback_frame=None)
        memory.events[1]=replace(event,intent_activations=(*event.intent_activations[:-1],last))
        with self.assertRaises(ValueError):memory.m05_history(4)
        with self.assertRaises(ValueError):_audit_snapshot(memory,4,())


if __name__=='__main__':unittest.main()
