"""Exercise pure-visual assembly, causal frames and dynamic side-step intents."""
from dataclasses import replace
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.configuration import assemble,load_run_spec
from trajectory_game.contracts import ActorState,ActiveIntent,BehaviorIntent,DecisionContext,ExecutionFeedback,TaskView
from trajectory_game.evaluation import TaskEvaluator
from trajectory_game.role_vision import PureVisualDecisionResult,_select_frame_indices,make_pure_visual_request


def make_spec():
    path=ROOT/'batches/B091_layer_audit_20261105/configs/scenes/crossing_action_contract.json'
    raw=json.loads(path.read_text(encoding='utf-8'))
    raw['carla_quality']='Epic'
    raw['resources']={'backend':'carla','server':'10.128.131.169','gpu_index':4,
                      'gpu_uuid':'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487','rpc_port':22600,
                      'resources_root':'/unused','carla_root':'/unused','carla_python':'/unused','output':'/unused'}
    actor=next(a for a in raw['scene']['actors'] if a['kind']=='pedestrian')
    camera=actor['behavior']['visual_model']['camera']
    actor['behavior']['kind']='pure_visual_role';actor['behavior'].pop('visual_model')
    actor['behavior']['decision_start_frame']=0
    actor['observation']['supported_visibility']='camera_only';actor['observation']['delay_frames']=0
    revision='0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
    actor['behavior']['pure_visual_model']={'model':'InternVL2-1B','revision':revision,'checkpoint_path':'/unused/'+revision,
        'camera':camera,'query_period_frames':20,'history_frames':40,'stride_frames':20,'attention_lag_frames':0,
        'max_attention_lag_frames':20,'min_images':2,'max_new_tokens':64,'memory_mode':'recent',
        'enabled_actions':['PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT'],
        'side_step_distance_m':0.8,'side_step_radius_m':0.15}
    with tempfile.TemporaryDirectory() as directory:
        file=Path(directory)/'spec.json';file.write_text(json.dumps(raw),encoding='utf-8')
        return load_run_spec(file)


class PureVisualRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.spec=make_spec();self.components=assemble(self.spec)
        self.actor=next(a for a in self.spec.scene.actors if a.kind=='pedestrian')
        self.item=self.components.participants[self.actor.actor_id]
        state=self.actor.initial_state
        self.state=ActorState(self.actor.actor_id,state.position_sl_m,state.velocity_sl_m,state.body_heading_rad,None,
                              ((0,0),(0,1),(1,1),(1,0)))

    def context(self,frame,state=None,observation=None):
        feedback=ExecutionFeedback(self.actor.actor_id,frame,state or self.state)
        task=TaskView(self.actor.actor_id,self.actor.task.final_goal,self.actor.task.temporary_goals)
        return DecisionContext(self.actor.actor_id,frame,observation,None,None,task,self.actor.preferences,feedback,None,None)

    def test_assembly_has_no_world_observer(self):
        self.assertIsNone(self.item.observer);self.assertIsNone(self.item.encoder);self.assertIsNone(self.item.belief)
        with self.assertRaises(ValueError):
            make_pure_visual_request(self.context(0,observation=object()),(),[],self.actor.behavior['pure_visual_model'])

    def test_causal_frame_selection_and_actor_ownership(self):
        context=self.context(40)
        request=make_pure_visual_request(context,(),[],self.actor.behavior['pure_visual_model'])
        request=replace(request,attention_lag_frames=20,stride_frames=10)
        self.assertEqual(_select_frame_indices(request,range(41)),(0,10,20))
        other=replace(self.state,actor_id='somebody_else')
        with self.assertRaises(ValueError):
            make_pure_visual_request(self.context(40,other),(),[],self.actor.behavior['pure_visual_model'])

    def test_carla_port_dispatches_only_visible_history(self):
        request=make_pure_visual_request(self.context(40),(),[],self.actor.behavior['pure_visual_model'])
        request=replace(request,attention_lag_frames=20,stride_frames=10)
        simulator=self.components.simulator;simulator.frame=40;simulator.first_native=1000
        simulator.specs={self.actor.actor_id:self.actor}
        simulator.role_images={self.actor.actor_id:{frame:(1000+frame,f'pixels_{frame}') for frame in range(41)}}
        class Recorder:
            def decide(self,role_request,frames):
                return role_request,frames
        simulator.role_models={self.actor.actor_id:Recorder()}
        _,frames=simulator.pure_visual_decision(request)
        self.assertEqual([frame for frame,_,_ in frames],[0,10,20])
        with self.assertRaises(RuntimeError):
            simulator.pure_visual_decision(replace(request,actor_id='other'))

    def test_side_step_snapshot_persists_through_delay_and_motion(self):
        requests=[]
        def decide(request):
            requests.append(request);return PureVisualDecisionResult('SIDE_LEFT','{}',{})
        self.item.policy.inference_port=decide
        first=self.item.policy.decide(self.context(0))
        intent=first.proposed_intent;goal=intent.goal_snapshot
        self.assertEqual(intent.action,'SIDE_LEFT');self.assertIsNotNone(goal)
        self.assertEqual(goal.owner_actor_id,self.actor.actor_id)
        self.item.scheduler.submit(intent,0)
        self.assertEqual(self.item.scheduler.advance(2).intent.action,'WAIT')
        active=self.item.scheduler.advance(3)
        self.assertEqual(active.intent.goal_snapshot,goal)
        plan=self.item.motion.generate(active,ExecutionFeedback(self.actor.actor_id,3,self.state),None,3)
        self.assertEqual(plan.intent_id,intent.intent_id)
        again=self.item.policy.decide(self.context(5))
        self.assertEqual(again.proposed_intent.goal_snapshot,goal)
        later=self.item.policy.decide(self.context(20))
        self.assertEqual(later.proposed_intent.goal_snapshot,goal)
        self.assertEqual(len(requests),2)
        bad=replace(goal,owner_actor_id='other')
        with self.assertRaises(ValueError):
            self.item.motion.generate(ActiveIntent(replace(intent,goal_snapshot=bad),3,0),
                                      ExecutionFeedback(self.actor.actor_id,3,self.state),None,3)

    def test_evaluator_records_dynamic_goal(self):
        self.item.policy.inference_port=lambda request:PureVisualDecisionResult('SIDE_LEFT','{}',{})
        intent=self.item.policy.decide(self.context(0)).proposed_intent
        position=intent.goal_snapshot.region['center_sl_m']
        ped=replace(self.state,position_sl_m=position)
        ego_spec=next(a for a in self.spec.scene.actors if a.role=='ego')
        init=ego_spec.initial_state
        ego=ActorState(ego_spec.actor_id,init.position_sl_m,init.velocity_sl_m,init.body_heading_rad,None,
                       ((0,0),(0,1),(1,1),(1,0)))
        evaluator=TaskEvaluator(self.spec.clock,{'architecture_id':self.spec.architecture_id});evaluator.reset(self.spec.scene)
        from types import SimpleNamespace
        seen=[]
        for frame in range(self.actor.task.dwell_frames):
            world=SimpleNamespace(frame=frame,episode_id='test',actors={self.actor.actor_id:ped,ego_spec.actor_id:ego},contact_events=())
            result=evaluator.update(world,{self.actor.actor_id:ActiveIntent(intent,0,frame)})
            seen.extend(result.goal_events)
        self.assertTrue(any(event['goal_ref']==intent.goal_ref and event['intent_id']==intent.intent_id for event in seen))

    def test_repeated_side_action_holds_goal_after_arrival(self):
        choice={'action':'SIDE_LEFT'}
        self.item.policy.inference_port=lambda request:PureVisualDecisionResult(choice['action'],'{}',{})
        first=self.item.policy.decide(self.context(0)).proposed_intent
        arrived=replace(self.state,position_sl_m=first.goal_snapshot.region['center_sl_m'])
        repeated=self.item.policy.decide(self.context(20,arrived)).proposed_intent
        self.assertEqual(repeated.intent_id,first.intent_id)
        self.assertEqual(repeated.goal_snapshot,first.goal_snapshot)
        choice['action']='STOP'
        stopped=self.item.policy.decide(self.context(40,arrived)).proposed_intent
        self.assertEqual(stopped.action,'STOP')
        choice['action']='SIDE_LEFT'
        next_step=self.item.policy.decide(self.context(60,arrived)).proposed_intent
        self.assertNotEqual(next_step.goal_ref,first.goal_ref)


if __name__=='__main__':unittest.main()
