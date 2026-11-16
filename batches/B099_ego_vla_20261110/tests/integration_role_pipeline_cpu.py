"""Cross-branch role policy, CARLA dispatch and real collector using model stubs."""
from hashlib import sha256
import json
from pathlib import Path
import unittest

import test_role_model_capture as fixture
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState,AfterDecisionCapture,DecisionContext,ExecutionFeedback,SensorAvailabilityCapture,TaskView
from trajectory_game.recording import EvidenceCaptureRecorder
from trajectory_game.runtime import _SafeCapture


@unittest.skipIf(fixture.torch is None,'CPU torch is required')
class RolePipelineTests(unittest.TestCase):
    def setUp(self):
        self.helper=fixture.AdapterCaptureTests('test_actual_pixels_tensor_tokens_and_outputs_match_without_capture')
        self.helper.setUp();self.addCleanup(self.helper.doCleanups)

    def pipeline(self,name,*,image_count=2,failure=None):
        spec=make_spec();components=assemble(spec)
        actor=next(item for item in spec.scene.actors if item.kind=='pedestrian')
        actor_id=actor.actor_id;policy=components.participants[actor_id].policy;sim=components.simulator
        adapter=self.helper.adapter(name+'_model',fail=failure);adapter.actor_id=actor_id
        tokens={'PROCEED':1,'STOP':2,'RETREAT':3,'SIDE_LEFT':4,'SIDE_RIGHT':5}
        adapter.tokenizer.encode=lambda text,add_special_tokens=False:[tokens[json.loads(text)['action']]]
        sim.frame=0;sim.native=100;sim.first_native=100;sim.specs={actor_id:actor}
        frames=((-20,80,self.helper.images[0]),(0,100,self.helper.images[1]))[-image_count:]
        sim.role_models={actor_id:adapter};sim.role_images={actor_id:{frame:(native,pixels) for frame,native,pixels in frames}}
        sim.role_image_arrivals={actor_id:{frame:frame for frame,_,_ in frames}}
        port=EvidenceCaptureRecorder(self.helper.root/(name+'_capture'));self.addCleanup(port.close)
        for frame,native,pixels in frames:
            port.record_sensor_available(SensorAvailabilityCapture('sensor_availability_capture.v1','episode',actor_id,
                'role_'+actor_id,frame,native,frame,'available','rgb8',sha256(pixels.tobytes()).hexdigest(),None,None))
        safe=_SafeCapture(port);sim.set_evidence_capture(safe,'episode');sim._role_capture_bound={actor_id}
        sim._role_availability_supported={actor_id}
        adapter.set_evidence_capture(safe.for_role(actor_id,'episode'),'episode')
        policy.set_evidence_capture_enabled(True);policy.inference_port=sim.pure_visual_decision
        state=ActorState(actor_id,actor.initial_state.position_sl_m,actor.initial_state.velocity_sl_m,
                         actor.initial_state.body_heading_rad,None,())
        def context(frame,status='active'):
            feedback=ExecutionFeedback(actor_id,frame,state)
            task=TaskView(actor_id,actor.task.final_goal,actor.task.temporary_goals,status)
            return DecisionContext(actor_id,frame,None,None,None,task,actor.preferences,feedback,None,None)
        return actor_id,policy,sim,adapter,port,safe,context

    def test_policy_carla_model_and_collector_share_same_frame(self):
        actor,policy,sim,adapter,port,safe,context=self.pipeline('full')
        decision=policy.decide(context(0));ref=decision.policy_evidence['consumed_evidence_ref']
        self.assertEqual(decision.policy_evidence['model_query_status'],'queried')
        self.assertEqual(dict(ref),safe.role_consumptions[(actor,0)]);self.assertEqual(len(adapter.model.calls),1)
        port.record_after(AfterDecisionCapture('after_decision_capture.v1','episode',actor,0,100,
                            True,decision,None,'queried',ref,None,'not_applicable'))
        sim.frame=5;cached=policy.decide(context(5))
        self.assertEqual(cached.policy_evidence['model_query_status'],'not_queried')
        self.assertIsNone(cached.policy_evidence['consumed_evidence_ref']);self.assertEqual(len(adapter.model.calls),1)
        port.record_after(AfterDecisionCapture('after_decision_capture.v1','episode',actor,5,105,
                            True,cached,None,'not_queried',None,None,'not_applicable'))
        self.assertNotIn((actor,5),safe.role_consumptions)

    def test_insufficient_images_remain_not_queried(self):
        actor,policy,sim,adapter,port,safe,context=self.pipeline('short',image_count=1)
        decision=policy.decide(context(0))
        self.assertEqual(decision.policy_evidence['model_query_status'],'not_queried')
        self.assertIsNone(decision.policy_evidence['consumed_evidence_ref']);self.assertEqual(adapter.model.calls,[])
        self.assertNotIn((actor,0),safe.role_consumptions);self.assertEqual(safe.role_expected,{})

    def test_model_exception_passes_through_carla_and_policy(self):
        failure=RuntimeError('original role model failure')
        actor,policy,sim,adapter,port,safe,context=self.pipeline('failure',failure=failure)
        with self.assertRaises(RuntimeError) as caught:policy.decide(context(0))
        self.assertIs(caught.exception,failure);self.assertEqual(len(adapter.model.calls),1)
        self.assertEqual(port.consumptions[(actor,0)]['status'],'failed')
        self.assertNotIn((actor,0),safe.role_consumptions);self.assertEqual(safe.role_expected,{})


if __name__=='__main__':unittest.main()
