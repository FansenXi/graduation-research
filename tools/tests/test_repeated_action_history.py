"""Repeated model queries must not become repeated executed-action events."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest


ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'src'), str(ROOT / 'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import (ActorState, ActiveIntent, BehaviorIntent, DecisionContext,
                                       ExecutionFeedback, MotionPlan, SchedulerSnapshot, TaskView)
from trajectory_game.role_vision import PureVisualDecisionResult


class RepeatedActionHistoryTest(unittest.TestCase):
    def test_three_queries_during_one_stop_produce_one_executed_event(self):
        spec = make_spec()
        components = assemble(spec)
        actor = next(item for item in spec.scene.actors if item.kind == 'pedestrian')
        participant = components.participants[actor.actor_id]
        behavior = dict(actor.behavior)
        model_config = dict(behavior['pure_visual_model'], memory_mode='executed')
        actor = replace(actor, behavior=dict(behavior, pure_visual_model=model_config))
        participant.policy.reset(actor, SimpleNamespace(episode_seed=1), None)
        requests = []
        participant.policy.inference_port = lambda request: (
            requests.append(request) or PureVisualDecisionResult('STOP', '{"action":"STOP"}', {})
        )
        actor_id = actor.actor_id
        goal = actor.task.final_goal.goal_ref
        stop = BehaviorIntent(actor_id, 'stop-1', 1, 'STOP', goal, 0., 0)
        proceed = BehaviorIntent(actor_id, 'proceed-2', 2, 'PROCEED', goal, 1., 60, 'stop-1')
        initial = actor.initial_state
        state = ActorState(actor_id, initial.position_sl_m, initial.velocity_sl_m,
                           initial.body_heading_rad, None, ())

        for frame in range(61):
            intent = stop if frame < 60 else proceed
            active = ActiveIntent(intent, 0 if intent is stop else 60, 0)
            feedback = ExecutionFeedback(actor_id, frame, state, 'control')
            plan = MotionPlan(actor_id, f'plan-{frame}', intent.intent_id, 'road', frame,
                              frame + 1, frame + 1, 'DWELL', ())
            snapshot = SchedulerSnapshot(actor_id, frame, active, ())
            context = DecisionContext(actor_id, frame, None, None, None,
                TaskView(actor_id, actor.task.final_goal, actor.task.temporary_goals), actor.preferences,
                feedback, active, plan, snapshot, intent.intent_id)
            participant.policy.observe_frame(context)
            if frame % 20 == 0:
                participant.policy.decide(context)

        self.assertEqual(len(requests), 4)
        self.assertTrue(all(request.executed_action_history == () for request in requests[:3]))
        self.assertEqual(len(requests[3].executed_action_history), 1)
        self.assertEqual(requests[3].executed_action_history[0].action, 'STOP')


if __name__ == '__main__':
    unittest.main()
