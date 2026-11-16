"""Per-frame evidence never reuses an earlier model consumption reference."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(ROOT/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState,DecisionContext,ExecutionFeedback,TaskView
from trajectory_game.recording import _payload
from trajectory_game.role_vision import PureVisualDecisionResult


class PolicyEvidenceTests(unittest.TestCase):
    def setUp(self):
        spec=make_spec();components=assemble(spec)
        self.actor=next(a for a in spec.scene.actors if a.kind=='pedestrian')
        self.policy=components.participants[self.actor.actor_id].policy
        initial=self.actor.initial_state
        self.state=ActorState(self.actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,
                              initial.body_heading_rad,None,())
        self.calls=[]
        self.ref={'relative_path':'roles/ped/consumption/0.json','sha256':'a'*64}

    def context(self,frame,status='active'):
        feedback=ExecutionFeedback(self.actor.actor_id,frame,self.state)
        task=TaskView(self.actor.actor_id,self.actor.task.final_goal,self.actor.task.temporary_goals,status)
        return DecisionContext(self.actor.actor_id,frame,None,None,None,task,self.actor.preferences,feedback,None,None)

    def answer(self,request):
        self.calls.append(_payload(request))
        return PureVisualDecisionResult('STOP','{"action":"STOP"}',
            {'model_query_status':'queried','consumed_evidence_ref':self.ref})

    def test_success_cache_and_terminal_are_per_frame(self):
        self.policy.inference_port=self.answer;self.policy.set_evidence_capture_enabled(True)
        queried=self.policy.decide(self.context(0));cached=self.policy.decide(self.context(5))
        self.assertEqual(queried.policy_evidence['model_query_status'],'queried')
        self.assertEqual(dict(queried.policy_evidence['consumed_evidence_ref']),self.ref)
        self.assertTrue(queried.policy_evidence['queried'])
        self.assertFalse(cached.policy_evidence['queried'])
        self.assertEqual(cached.policy_evidence['model_query_status'],'not_queried')
        self.assertIsNone(cached.policy_evidence['consumed_evidence_ref'])
        terminal=self.policy.decide(self.context(6,'complete'))
        self.assertEqual(terminal.policy_evidence['model_query_status'],'not_queried')
        self.assertIsNone(terminal.policy_evidence['consumed_evidence_ref'])
        self.assertEqual(len(self.calls),1)

    def test_insufficient_images_and_capture_failure(self):
        self.policy.set_evidence_capture_enabled(True)
        self.policy.inference_port=lambda request:PureVisualDecisionResult(None,'',
            {'reason':'insufficient_image_history','model_query_status':'not_queried','consumed_evidence_ref':None})
        first=self.policy.decide(self.context(0));cached=self.policy.decide(self.context(5))
        self.assertTrue(first.policy_evidence['queried'])
        for result in (first,cached):
            self.assertEqual(result.policy_evidence['model_query_status'],'not_queried')
            self.assertIsNone(result.policy_evidence['consumed_evidence_ref'])
        self.policy.inference_port=lambda request:PureVisualDecisionResult('STOP','{}',{})
        unknown=self.policy.decide(self.context(20))
        self.assertEqual(unknown.policy_evidence['model_query_status'],'unknown')
        self.assertIsNone(unknown.policy_evidence['consumed_evidence_ref'])

    def test_before_start_reset_and_default_preserve_old_evidence(self):
        self.policy.inference_port=lambda request:PureVisualDecisionResult('STOP','{}',{})
        baseline=self.policy.decide(self.context(0))
        self.assertNotIn('model_query_status',baseline.policy_evidence)
        self.policy.set_evidence_capture_enabled(True)
        behavior=dict(self.actor.behavior,decision_start_frame=10)
        self.policy.actor=replace(self.actor,behavior=behavior)
        before=self.policy.decide(self.context(5))
        self.assertEqual(before.policy_evidence['model_query_status'],'not_queried')
        self.policy.reset(self.actor,self.policy.rng,None)
        self.assertFalse(self.policy._evidence_capture_enabled)
        with self.assertRaises(ValueError):self.policy.set_evidence_capture_enabled(1)
        self.assertNotIn('model_query_status',self.policy.decide(self.context(0)).policy_evidence)


if __name__=='__main__':unittest.main()
