"""M05 role policy, model adapter and shared recorder in a CPU-only fixture."""
from dataclasses import replace
from hashlib import sha256
import json
import unittest

import test_role_model_capture as fixture
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState, DecisionContext, ExecutionFeedback, SensorAvailabilityCapture, TaskView
from trajectory_game.recording import EvidenceCaptureRecorder, _m05_canonical
from trajectory_game.runtime import _SafeCapture


@unittest.skipIf(fixture.torch is None, 'CPU torch is required')
class M05PipelineTests(unittest.TestCase):
    def setUp(self):
        self.helper = fixture.AdapterCaptureTests('test_actual_pixels_tensor_tokens_and_outputs_match_without_capture')
        self.helper.setUp()
        self.addCleanup(self.helper.doCleanups)

    def pipeline(self, name, arm, *, capture=True, wrong_capture_arm=None, failure=None):
        spec = make_spec()
        original = next(actor for actor in spec.scene.actors if actor.kind == 'pedestrian')
        behavior = dict(original.behavior)
        cfg = dict(behavior['pure_visual_model'], memory_mode='m05', m05_arm=arm)
        behavior['pure_visual_model'] = cfg
        actor = replace(original, behavior=behavior)
        scene = replace(spec.scene, actors=tuple(actor if x.actor_id == actor.actor_id else x for x in spec.scene.actors))
        components = assemble(replace(spec, scene=scene))
        item = components.participants[actor.actor_id]
        policy, sim = item.policy, components.simulator
        model = self.helper.adapter(name + '_model', fail=failure)
        model.actor_id = actor.actor_id
        model.cfg.update(memory_mode='m05', m05_arm=arm, enabled_actions=cfg['enabled_actions'],
                         max_new_tokens=cfg['max_new_tokens'])
        tokens = {'PROCEED': 1, 'STOP': 2, 'RETREAT': 3, 'SIDE_LEFT': 4, 'SIDE_RIGHT': 5}
        model.tokenizer.encode = lambda text, add_special_tokens=False: [tokens[json.loads(text)['action']]]
        chat = model.model.chat
        def varied_chat(*args, **kwargs):
            chat(*args, **kwargs)
            action = ('STOP', 'PROCEED', 'STOP', 'STOP', 'STOP')[min(len(model.model.calls) - 1, 4)]
            return json.dumps({'action': action})
        model.model.chat = varied_chat
        sim.frame = 0
        sim.native = sim.first_native = 100
        if wrong_capture_arm is not None:
            changed = dict(behavior)
            changed['pure_visual_model'] = dict(cfg, m05_arm=wrong_capture_arm)
            sim_actor = replace(actor, behavior=changed)
        else:
            sim_actor = actor
        sim.specs = {actor.actor_id: sim_actor}
        sim.role_models = {actor.actor_id: model}
        sim.role_images = {actor.actor_id: {}}
        sim.role_image_arrivals = {actor.actor_id: {}}
        sim._role_capture_bound = set()
        sim._role_availability_supported = {actor.actor_id}
        port = safe = None
        if capture:
            port = EvidenceCaptureRecorder(self.helper.root / (name + '_capture'))
            self.addCleanup(port.close)
            safe = _SafeCapture(port)
            sim.set_evidence_capture(safe, 'episode')
            sim._role_capture_bound = {actor.actor_id}
            model.set_evidence_capture(safe.for_role(actor.actor_id, 'episode'), 'episode')
        policy.set_evidence_capture_enabled(capture)
        policy.inference_port = sim.pure_visual_decision
        state = ActorState(actor.actor_id, actor.initial_state.position_sl_m, actor.initial_state.velocity_sl_m,
                           actor.initial_state.body_heading_rad, None, ())

        def add_image(frame):
            pixels = self.helper.images[0 if frame < 0 else 1]
            native = 100 + frame
            sim.role_images[actor.actor_id][frame] = (native, pixels)
            sim.role_image_arrivals[actor.actor_id][frame] = frame
            if port is not None:
                port.record_sensor_available(SensorAvailabilityCapture(
                    'sensor_availability_capture.v1', 'episode', actor.actor_id, 'role_' + actor.actor_id,
                    frame, native, frame, 'available', 'rgb8', sha256(pixels.tobytes()).hexdigest(), None, None))

        def step(frame):
            sim.frame = frame
            sim.native = 100 + frame
            active = item.scheduler.advance(frame)
            feedback = ExecutionFeedback(actor.actor_id, frame, state)
            task = TaskView(actor.actor_id, actor.task.final_goal, actor.task.temporary_goals, 'active')
            context = DecisionContext(actor.actor_id, frame, None, None, None, task, actor.preferences, feedback,
                                      active, None, item.scheduler.snapshot(), None)
            policy.observe_frame(context)
            if frame % 20:
                return None
            decision = policy.decide(context)
            item.scheduler.submit(decision.proposed_intent, frame)
            return decision

        return actor.actor_id, policy, sim, model, port, safe, add_image, step

    def run_sequence(self, name, arm, capture):
        actor, policy, sim, model, port, safe, add_image, step = self.pipeline(name, arm, capture=capture)
        add_image(-20)
        decisions, records = [], []
        for frame in range(81):
            if frame % 20 == 0:
                add_image(frame)
            decision = step(frame)
            if decision is None:
                continue
            decisions.append(decision)
            if capture:
                self.assertEqual(decision.policy_evidence['model_query_status'], 'queried', safe.errors)
                ref = decision.policy_evidence['consumed_evidence_ref']
                self.assertEqual(dict(ref), safe.role_consumptions[(actor, frame)])
                raw = (port.output / ref['relative_path']).read_bytes()
                self.assertEqual(sha256(raw).hexdigest(), ref['sha256'])
                record = json.loads(raw)
                self.assertEqual(sha256(_m05_canonical(record['request'])).hexdigest(), record['request_sha256'])
                self.assertEqual((record['request']['actor_id'], record['request']['frame']), (actor, frame))
                self.assertEqual((record['request']['m05_arm'], record['generation']['m05_arm']), (arm, arm))
                self.assertEqual([candidate['action'] for candidate in record['request']['candidates']],
                                 record['generation']['candidate_actions'])
                self.assertEqual(record['prompt'], model.model.calls[-1][1])
                records.append(record)
        self.assertEqual(len(model.model.calls), 5)
        self.assertEqual(len(decisions), 5)
        return decisions, records, model

    def test_all_arms_capture_actual_request_without_changing_model_decisions(self):
        by_arm = {}
        for arm in 'ABCDEF':
            with self.subTest(arm=arm):
                captured, records, model = self.run_sequence('capture_' + arm, arm, True)
                plain, _, plain_model = self.run_sequence('plain_' + arm, arm, False)
                self.assertEqual([x.proposed_intent.action for x in captured],
                                 [x.proposed_intent.action for x in plain])
                self.assertEqual([call[1] for call in model.model.calls],
                                 [call[1] for call in plain_model.model.calls])
                final = records[-1]
                self.assertIn('Your previous action records:', final['prompt'])
                self.assertEqual('Your current action and execution state:' in final['prompt'], arm != 'A')
                self.assertEqual(final['request']['own_action_state'] is None, arm == 'A')
                by_arm[arm] = final['request']['m05_history']
        self.assertEqual(by_arm['A'], [])
        self.assertEqual(by_arm['B'], [])
        self.assertEqual([item['action'] for item in by_arm['C']], ['STOP', 'PROCEED', 'STOP', 'STOP'])
        self.assertEqual([item['action'] for item in by_arm['D']], ['STOP', 'PROCEED', 'STOP'])
        self.assertEqual([item['origin'] for item in by_arm['E']], ['activation', 'activation'])
        self.assertEqual([item['origin'] for item in by_arm['F']], ['initialization', 'activation', 'activation'])

    def test_shared_configuration_mismatch_loses_evidence_but_preserves_query(self):
        actor, _, _, model, port, safe, add_image, step = self.pipeline('mismatch', 'A', wrong_capture_arm='B')
        add_image(-20)
        add_image(0)
        decision = step(0)
        self.assertEqual(decision.proposed_intent.action, 'STOP')
        self.assertEqual(decision.policy_evidence['model_query_status'], 'unknown')
        self.assertIsNone(decision.policy_evidence['consumed_evidence_ref'])
        self.assertEqual(len(model.model.calls), 1)
        self.assertNotIn((actor, 0), port.consumptions)
        self.assertTrue(safe.errors)

    def test_model_exception_remains_original_and_saves_failed_request(self):
        failure = RuntimeError('original model error')
        actor, _, _, model, port, safe, add_image, step = self.pipeline('exception', 'A', failure=failure)
        add_image(-20)
        add_image(0)
        with self.assertRaises(RuntimeError) as caught:
            step(0)
        self.assertIs(caught.exception, failure)
        self.assertEqual(len(model.model.calls), 1)
        self.assertEqual(port.consumptions[(actor, 0)]['status'], 'failed')
        self.assertNotIn((actor, 0), safe.role_consumptions)
        manifest = port.close()
        entry = next(x for x in manifest.partitions if x.get('kind') == 'model_consumption_json')
        saved = json.loads((port.output / entry['relative_path']).read_bytes())
        self.assertEqual(saved['request']['m05_arm'], 'A')
        self.assertEqual(saved['error'], 'RuntimeError: original model error')


if __name__ == '__main__':
    unittest.main()
