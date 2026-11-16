"""Final-frame role snapshots include the just-closed current event exactly once."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(Path(__file__).resolve().parent)]
from trajectory_game.behavior import PureVisualRolePolicy
from trajectory_game.contracts import DelaySpec
from trajectory_game.role_memory import ActionMemory
from trajectory_game.scheduler import IntentScheduler
from test_action_memory import ACTOR,CLOCK,ChoiceRng,context,intent


def terminal_fixture(action='STOP',*,phase='MOVE',position=(0.,0.),speed=0.,final=True):
    scheduler=IntentScheduler(CLOCK)
    scheduler.reset(intent(0,'WAIT',0),DelaySpec('fixed',frames=1),ChoiceRng())
    policy=PureVisualRolePolicy(CLOCK,lambda request:None);policy.actor=SimpleNamespace(actor_id=ACTOR)
    policy.action_memory=ActionMemory(ACTOR,CLOCK,.1);policy.recent_choices=[];previous=None
    for frame in range(4):
        active=scheduler.advance(frame)
        row=context(frame,active,scheduler.snapshot().pending_intents,previous,
                    pos=position,speed=speed,phase=phase)
        policy.observe_frame(row,episode_end=final and frame==3)
        if frame==0:scheduler.submit(intent(1,action,0,speed=1. if action=='PROCEED' else 0.),frame)
        previous=active.intent.intent_id
    return policy,scheduler,previous


class TerminalMemoryTests(unittest.TestCase):
    def test_actual_policy_hook_accepts_stopped_arrived_blocked_and_episode_end(self):
        cases=(('STOP','MOVE',(0.,0.),0.,'stopped'),('PROCEED','MOVE',(10.,0.),0.,'arrived'),
               ('STOP','BLOCKED',(0.,0.),0.,'blocked'),('PROCEED','MOVE',(0.,0.),.3,'episode_end'))
        for action,phase,position,speed,status in cases:
            with self.subTest(status=status):
                policy,_,_=terminal_fixture(action,phase=phase,position=position,speed=speed)
                snapshot=policy.evidence_memory_snapshot(3)
                self.assertTrue(policy.action_memory.episode_ended)
                self.assertEqual(snapshot['history'][-1].end_status,status)
                self.assertEqual(snapshot['history'][-1].ended_frame,3)
                self.assertEqual(snapshot['history'][-1].intent_ids[-1],snapshot['current'].active_intent_id)
                self.assertEqual(snapshot['history'][-1].intent_activations[-1]['activated_frame'],
                                 snapshot['current'].activated_frame)

    def test_initialization_can_close_on_first_and_final_frame(self):
        scheduler=IntentScheduler(CLOCK);scheduler.reset(intent(0,'WAIT',0),DelaySpec('fixed',frames=1),ChoiceRng())
        policy=PureVisualRolePolicy(CLOCK,lambda request:None);policy.actor=SimpleNamespace(actor_id=ACTOR)
        policy.action_memory=ActionMemory(ACTOR,CLOCK,.1);policy.recent_choices=[]
        active=scheduler.advance(0);policy.observe_frame(context(0,active),episode_end=True)
        result=policy.evidence_memory_snapshot(0)
        self.assertEqual(result['history'][-1].ended_frame,0)
        self.assertEqual(result['history'][-1].intent_ids[-1],result['current'].active_intent_id)

    def test_nonfinal_forgery_wrong_identity_and_later_observation_are_rejected(self):
        policy,_,_=terminal_fixture(final=False);event=policy.action_memory.events[-1]
        policy.action_memory.events[-1]=replace(event,ended_frame=3,ended_s=3*policy.action_memory.dt,end_status='stopped')
        with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)
        policy,scheduler,previous=terminal_fixture();current=policy.action_memory.current_snapshot
        for modified in (replace(current,active_intent_id='other'),replace(current,action='RETREAT'),
                         replace(current,goal_ref='other')):
            policy.action_memory.current_snapshot=modified
            with self.assertRaises(ValueError):policy.evidence_memory_snapshot(3)
        policy.action_memory.current_snapshot=current
        active=scheduler.advance(4)
        with self.assertRaises(ValueError):policy.observe_frame(context(4,active,applied=previous))


if __name__=='__main__':unittest.main()
