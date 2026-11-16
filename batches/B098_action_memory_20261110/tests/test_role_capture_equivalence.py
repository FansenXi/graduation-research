"""The optional memory snapshot cannot change role requests or scheduled intents."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(ROOT/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState,DecisionContext,ExecutionFeedback,TaskView
from trajectory_game.recording import _payload
from trajectory_game.role_vision import PureVisualDecisionResult


def run_fixture(with_capture,with_m05_history=False):
    spec=make_spec();components=assemble(spec)
    actor=next(value for value in spec.scene.actors if value.kind=='pedestrian')
    item=components.participants[actor.actor_id]
    behavior=dict(actor.behavior);config=dict(behavior['pure_visual_model']);config['memory_mode']='executed'
    behavior['pure_visual_model']=config;actor=replace(actor,behavior=behavior)
    requests=[];item.policy.reset(actor,SimpleNamespace(episode_seed=1),None)
    item.policy.inference_port=lambda request:(requests.append(_payload(request)) or
                                               PureVisualDecisionResult('STOP','{"action":"STOP"}',{}))
    initial=actor.initial_state
    state=ActorState(actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,initial.body_heading_rad,None,())
    previous=None;decisions=[];schedulers=[];audit_count=0
    for frame in range(26):
        active=item.scheduler.advance(frame)
        feedback=ExecutionFeedback(actor.actor_id,frame,state)
        plan=item.motion.generate(active,feedback,None,frame)
        ctx=DecisionContext(actor.actor_id,frame,None,None,None,
            TaskView(actor.actor_id,actor.task.final_goal,actor.task.temporary_goals),actor.preferences,
            feedback,active,plan,item.scheduler.snapshot(),previous)
        item.policy.observe_frame(ctx)
        if with_capture:
            audit=item.policy.evidence_memory_snapshot(frame)
            if audit['frame']!=frame:raise AssertionError('wrong audit frame')
            audit_count+=1
        if with_m05_history:
            if item.policy.action_memory.m05_history(frame)['frame']!=frame:
                raise AssertionError('wrong M05 history frame')
        if frame%5==0:
            decision=item.policy.decide(ctx);decisions.append(_payload(decision))
            item.scheduler.submit(decision.proposed_intent,frame)
        schedulers.append(_payload(item.scheduler.snapshot()));previous=active.intent.intent_id
    return {'requests':requests,'decisions':decisions,'schedulers':schedulers,'audit_count':audit_count}


class RoleCaptureEquivalenceTests(unittest.TestCase):
    def test_memory_capture_does_not_change_policy_queries_or_scheduler(self):
        baseline=run_fixture(False);captured=run_fixture(True)
        self.assertEqual(len(baseline['requests']),2)
        self.assertEqual(captured['audit_count'],26)
        for key in ('requests','decisions','schedulers'):self.assertEqual(baseline[key],captured[key])

    def test_m05_history_does_not_change_policy_queries_or_scheduler(self):
        baseline=run_fixture(False);captured=run_fixture(False,with_m05_history=True)
        for key in ('requests','decisions','schedulers'):self.assertEqual(baseline[key],captured[key])


if __name__=='__main__':unittest.main()
