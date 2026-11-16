"""Physical-frame activation, own feedback and control-readback checks."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'src'))

from trajectory_game.contracts import (ActorState, ActiveIntent, BehaviorIntent, ClockSpec,
    DecisionContext, DelaySpec, ExecutionFeedback, GoalSpec, MotionPlan, PreferenceSpec,
    SchedulerSnapshot, TaskView)
from trajectory_game.role_memory import ActionMemory
from trajectory_game.scheduler import IntentScheduler


ACTOR = 'ped'
CLOCK = ClockSpec()
GOAL = GoalSpec('ped.final', ACTOR, {'center_sl_m': (10., 0.), 'radius_m': .2}, 'final')
TASK = TaskView(ACTOR, GOAL, ())


def intent(seq, action, frame, goal=GOAL, speed=0.):
    dynamic = goal if action.startswith('SIDE_') else None
    return BehaviorIntent(ACTOR, f'ped.{seq}', seq, action, goal.goal_ref, speed, frame,
                          None if seq == 0 else f'ped.{seq-1}', dynamic)


def context(frame, active, pending=(), applied=None, pos=(0., 0.), speed=0., phase='MOVE', task=TASK):
    state = ActorState(ACTOR, pos, (speed, 0.), 0., 0., ())
    feedback = ExecutionFeedback(ACTOR, frame, state, 'control' if applied else None)
    plan = MotionPlan(ACTOR, f'plan.{frame}', active.intent.intent_id, 'road', frame,
                      frame + 1, frame + 1, phase, ())
    snapshot = SchedulerSnapshot(ACTOR, frame, active, tuple(pending))
    return DecisionContext(ACTOR, frame, None, None, None, task, PreferenceSpec(), feedback,
                           active, plan, snapshot, applied)


class ChoiceRng:
    def uniform(self, actor, frame, purpose, sequence):
        return {1: .1, 2: .9}[sequence]


class ActionMemoryTests(unittest.TestCase):
    def test_merged_initialization_wait_enters_history_only_after_event_ends(self):
        initial=intent(0,'WAIT',0);same=intent(1,'WAIT',0);stop=intent(2,'STOP',1)
        memory=ActionMemory(ACTOR,CLOCK,.1)
        memory.observe(context(0,ActiveIntent(initial,0,0)))
        memory.observe(context(1,ActiveIntent(same,1,0),applied=initial.intent_id))
        state,history=memory.snapshot(1)
        self.assertEqual(state.active_intent_id,same.intent_id)
        self.assertEqual(history,())
        self.assertEqual([item['origin'] for item in memory.events[0].intent_activations],
                         ['initialization','policy_submission'])
        memory.observe(context(2,ActiveIntent(stop,2,0),applied=same.intent_id))
        state,history=memory.snapshot(2)
        self.assertEqual(state.active_intent_id,stop.intent_id)
        self.assertEqual(len(history),1)
        self.assertEqual(history[0].ended_frame,2)
        self.assertEqual([(item['origin'],item['activated_frame']) for item in history[0].intent_activations],
                         [('initialization',0),('policy_submission',1)])

    def test_two_activations_between_behavior_calls(self):
        scheduler = IntentScheduler(CLOCK)
        scheduler.reset(intent(0, 'WAIT', 0), DelaySpec('discrete', values=(11, 7),
                        probabilities=(.5, .5)), ChoiceRng())
        memory = ActionMemory(ACTOR, CLOCK, .1)
        previous = None
        for frame in range(16):
            active = scheduler.advance(frame)
            memory.observe(context(frame, active, scheduler.snapshot().pending_intents, previous))
            if frame == 0:
                scheduler.submit(intent(1, 'PROCEED', frame, speed=1.), frame)
            if frame == 5:
                scheduler.submit(intent(2, 'STOP', frame), frame)
            previous = active.intent.intent_id
        state, history = memory.snapshot(15)
        self.assertEqual([e.action for e in history], ['WAIT', 'PROCEED'])
        self.assertEqual([e.activated_frame for e in history], [0, 11])
        self.assertEqual(history[1].ended_frame, 12)
        self.assertEqual(history[1].first_control_readback_frame, 12)
        self.assertEqual(history[1].first_motion_feedback_frame, 12)
        self.assertEqual(history[1].end_status, 'interrupted')
        self.assertEqual(state.action, 'STOP')
        self.assertEqual(state.activated_frame, 12)
        self.assertEqual(memory.events[-1].first_control_readback_frame, 13)

    def test_fixed_delay_and_control_lag(self):
        scheduler = IntentScheduler(CLOCK)
        scheduler.reset(intent(0, 'WAIT', 0), DelaySpec('fixed', frames=3), ChoiceRng())
        memory = ActionMemory(ACTOR, CLOCK, .1)
        old = None
        snapshots = {}
        for frame in range(6):
            active = scheduler.advance(frame)
            memory.observe(context(frame, active, scheduler.snapshot().pending_intents, old))
            snapshots[frame] = memory.snapshot(frame)[0]
            if frame == 0:
                scheduler.submit(intent(1, 'STOP', frame), frame)
            if frame == 5:
                scheduler.submit(intent(1, 'STOP', 0), frame)
            old = active.intent.intent_id
        self.assertEqual(snapshots[0].pending_intents, ())
        self.assertEqual(snapshots[1].pending_intents[0]['eligible_frame'], 3)
        self.assertEqual(snapshots[2].action, 'WAIT')
        self.assertEqual(snapshots[3].action, 'STOP')
        self.assertEqual(snapshots[3].status, 'awaiting_control')
        self.assertEqual(snapshots[4].status, 'stopped')
        self.assertEqual(memory.events[-1].first_control_readback_frame, 4)
        self.assertEqual(len(memory.events), 2)
        self.assertEqual(scheduler.snapshot().pending_intents, ())

    def test_actual_goal_not_action_name_distinguishes_side_steps(self):
        a = GoalSpec('ped.left.a', ACTOR, {'center_sl_m': (1., 0.), 'radius_m': .2}, 'temporary')
        b = GoalSpec('ped.left.b', ACTOR, {'center_sl_m': (2., 0.), 'radius_m': .2}, 'temporary')
        move1 = intent(1, 'SIDE_LEFT', 0, a, 1.)
        same = intent(2, 'SIDE_LEFT', 2, a, 1.)
        move2 = intent(3, 'SIDE_LEFT', 4, b, 1.)
        stop = intent(4, 'STOP', 6)
        memory = ActionMemory(ACTOR, CLOCK, .1)
        rows = [
            context(0, ActiveIntent(move1, 0, 0)),
            context(1, ActiveIntent(move1, 0, 1), applied=move1.intent_id, speed=.3),
            context(2, ActiveIntent(same, 2, 0), applied=move1.intent_id, speed=.3),
            context(3, ActiveIntent(same, 2, 1), applied=same.intent_id, pos=(1., 0.)),
            context(4, ActiveIntent(move2, 4, 0), applied=same.intent_id, pos=(1., 0.)),
            context(5, ActiveIntent(move2, 4, 1), applied=move2.intent_id, pos=(1., 0.), phase='BLOCKED'),
            context(6, ActiveIntent(stop, 6, 0), applied=move2.intent_id, pos=(1., 0.), phase='DWELL'),
            context(7, ActiveIntent(stop, 6, 1), applied=stop.intent_id, pos=(1., 0.)),
        ]
        for row in rows:
            memory.observe(row, episode_end=row.frame == 7)
        _, events = memory.snapshot(7)
        self.assertEqual([e.action for e in events], ['SIDE_LEFT', 'SIDE_LEFT', 'STOP'])
        self.assertEqual(events[0].intent_ids, ('ped.1', 'ped.2'))
        self.assertEqual(events[0].intent_activations[0]['first_control_readback_frame'], 1)
        self.assertEqual(events[0].intent_activations[1]['first_control_readback_frame'], 3)
        self.assertEqual(events[0].end_status, 'arrived')
        self.assertEqual(events[1].end_status, 'blocked')
        self.assertEqual(events[2].end_status, 'stopped')
        self.assertEqual(events[2].ended_frame, 7)

    def test_same_action_new_intent_does_not_inherit_old_readback(self):
        old = intent(1, 'STOP', 0)
        later = intent(3, 'STOP', 1)
        memory = ActionMemory(ACTOR, CLOCK, .1)
        memory.observe(context(0, ActiveIntent(old, 0, 0)))
        memory.observe(context(1, ActiveIntent(old, 0, 1), applied=old.intent_id))
        memory.observe(context(2, ActiveIntent(later, 2, 0), applied=old.intent_id))
        state, history = memory.snapshot(2)
        self.assertEqual(state.status, 'awaiting_control')
        self.assertIsNone(state.active_first_control_readback_frame)
        self.assertEqual(history, ())
        memory.observe(context(3, ActiveIntent(later, 2, 1), applied=later.intent_id))
        state, _ = memory.snapshot(3)
        self.assertEqual(state.status, 'stopped')
        self.assertEqual(state.active_first_control_readback_frame, 3)
        self.assertEqual(memory.events[-1].intent_activations[0]['first_control_readback_frame'], 1)
        self.assertEqual(memory.events[-1].intent_activations[1]['first_control_readback_frame'], 3)

    def test_unknown_own_goal_and_information_boundaries(self):
        unknown = replace(intent(1, 'PROCEED', 0, speed=1.), goal_ref='ped.unknown')
        memory = ActionMemory(ACTOR, CLOCK, .1)
        memory.observe(context(0, ActiveIntent(unknown, 0, 0)))
        memory.observe(context(1, ActiveIntent(unknown, 0, 1), applied=unknown.intent_id))
        state, history = memory.snapshot(1)
        self.assertEqual(state.status, 'goal_unknown')
        self.assertIsNone(state.distance_to_goal_m)
        self.assertEqual(history, ())
        with self.assertRaises(ValueError):
            memory.observe(replace(context(2, ActiveIntent(unknown, 0, 2)), observation=object()))
        with self.assertRaises(ValueError):
            memory.observe(context(3, ActiveIntent(unknown, 0, 3)))
        with self.assertRaises(ValueError):
            memory.snapshot(99)


if __name__ == '__main__':
    unittest.main()
