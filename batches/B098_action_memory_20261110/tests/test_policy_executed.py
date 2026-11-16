"""Executed mode receives the role's own pre-decision state and completed events."""
from dataclasses import replace
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(ROOT/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from trajectory_game.configuration import assemble
from trajectory_game.contracts import ActorState, DecisionContext, ExecutionFeedback, TaskView
from trajectory_game.role_vision import PureVisualDecisionResult
from trajectory_game.role_vision_adapter import PureVisualModelAdapter, _build_prompt


class ExecutedPolicyTests(unittest.TestCase):
    def test_executed_prompt_and_legacy_modes(self):
        spec=make_spec();components=assemble(spec)
        actor=next(a for a in spec.scene.actors if a.kind=='pedestrian')
        item=components.participants[actor.actor_id]
        behavior=dict(actor.behavior);cfg=dict(behavior['pure_visual_model']);cfg['memory_mode']='executed'
        behavior['pure_visual_model']=cfg;actor=replace(actor,behavior=behavior)
        requests=[]
        item.policy.reset(actor,SimpleNamespace(episode_seed=1),None)
        item.policy.inference_port=lambda request:(requests.append(request) or PureVisualDecisionResult('STOP','{"action":"STOP"}',{}))
        initial=actor.initial_state
        state=ActorState(actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,initial.body_heading_rad,None,())
        feedback=ExecutionFeedback(actor.actor_id,0,state)
        active=item.scheduler.advance(0);plan=item.motion.generate(active,feedback,None,0)
        context=DecisionContext(actor.actor_id,0,None,None,None,TaskView(actor.actor_id,actor.task.final_goal,actor.task.temporary_goals),
                                actor.preferences,feedback,active,plan,item.scheduler.snapshot(),None)
        item.policy.observe_frame(context);decision=item.policy.decide(context)
        request=requests[0]
        self.assertEqual(decision.proposed_intent.action,'STOP')
        self.assertEqual(request.own_action_state.actor_id,actor.actor_id)
        self.assertEqual(request.own_action_state.status,'awaiting_control')
        self.assertEqual(request.executed_action_history,())
        frames=[(-20,100,None),(0,120,None)]
        prompt,_=_build_prompt(request,frames,'executed')
        self.assertIn('Your current action and execution state:',prompt)
        self.assertIn('Your recently active actions: []',prompt)
        self.assertIn('Repeating the same side step maintains its target',prompt)
        request=replace(request,recent_choices=({'frame':-20,'action':'PROCEED'},))
        none,_=_build_prompt(request,frames,'none')
        recent,_=_build_prompt(request,frames,'recent')
        self.assertIn('Your recent decisions: []\n',none)
        self.assertIn('Your recent decisions: [{"frame":-20,"action":"PROCEED"}]\n',recent)
        self.assertNotIn('execution state',none)
        self.assertNotIn('execution state',recent)
        self.assertNotIn('Repeating the same side step',recent)
        legacy_keys={'actor_id','frame','own_state','final_goal','candidates','recent_choices',
                     'history_frames','stride_frames','attention_lag_frames','action_contract'}
        with tempfile.TemporaryDirectory() as directory:
            adapter=PureVisualModelAdapter.__new__(PureVisualModelAdapter)
            adapter.root=Path(directory);(adapter.root/'decisions').mkdir()
            for mode in ('none','recent','executed'):
                adapter.cfg={'memory_mode':mode}
                adapter._record(request,'prompt','raw',{},[])
                recorded=json.loads((adapter.root/'decisions/000000.json').read_text(encoding='utf-8'))
                expected=legacy_keys if mode!='executed' else legacy_keys|{'own_action_state','executed_action_history'}
                self.assertEqual(set(recorded['request']),expected)


if __name__=='__main__':unittest.main()
