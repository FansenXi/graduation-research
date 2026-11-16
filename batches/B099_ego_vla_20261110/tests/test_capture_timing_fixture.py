"""Establish a delayed-intent fixture before the optional capture port is wired."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.contracts import (ActorState, ActuatorCommand, BehaviorIntent, CleanupReceipt, ClockSpec,
    DelaySpec, EpisodeSummary, ExecutionFeedback, GoalSpec, MotionPlan, PreferenceSpec, TaskResult, WorldFrame,
    DecisionRecord,ControlReadbackCapture,ActionCandidate)
from trajectory_game.recording import _payload
from trajectory_game.runtime import EpisodeComponents, EpisodeRunner, ParticipantComponents
from trajectory_game.scheduler import IntentScheduler
from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.role_memory import ActionMemory


def run_delayed_fixture(capture=None, mismatch_frame=None, *, submit_mode='accepted', fail_apply=False,
                        fail_capture_snapshot=False, memory_mutator=None, readback_mutator=None,
                        untrusted_scheduler=False, decision_mutator=None, model_query=None, fail_capture_switch=False,
                        use_actual_role_audit=False):
    clock = replace(ClockSpec(),behavior_period_frames=5)
    actors = {}
    for actor_id in ('p','other'):
        goal = GoalSpec(actor_id+'.final',actor_id,{'center_sl_m':(5.,0.),'radius_m':.2},'final')
        actors[actor_id] = SimpleNamespace(actor_id=actor_id,task=SimpleNamespace(final_goal=goal,temporary_goals=()),
                                           preferences=PreferenceSpec())
    states = {
        'p': ActorState('p',(0.,0.),(0.,0.),0.,None,((-1.,-.5),(0.,-.7),(1.,-.5),(1.,.5),(0.,.7),(-1.,.5))),
        'other': ActorState('other',(10.,2.),(0.,0.),0.,None,((9.,1.),(11.,1.),(11.,3.),(9.,3.))),
    }
    class Simulator:
        def __init__(self):
            self.frame = 0
            self.commands = {}
            self.capture = None
            self.episode_id = None
            self.scheduler_to_break = None
        def set_evidence_capture(self,capture,episode_id):
            self.capture,self.episode_id = capture,episode_id
        def world(self):
            if self.capture is not None and self.frame>0:
                for key,command in self.commands.items():
                    actual = dict(command.control_values)
                    if self.frame == mismatch_frame and key=='p':actual['speed_mps'] = .75
                    actual['direction_world_xyz']=(actual['direction_sl'][0],actual['direction_sl'][1],0.)
                    if readback_mutator:actual=readback_mutator(key,self.frame,actual)
                    conversion={'frame_id':'road_s_l_right_v1','axis_s_world_xy':(1.,0.),'axis_l_world_xy':(0.,1.)}
                    self.capture.record_control_readback(ControlReadbackCapture('control_readback_capture.v1',
                        self.episode_id,key,self.frame,500+self.frame,command.command_id,'adapter_pending_attribution',
                        command.control_type,actual,'available',None,conversion))
                    if self.frame == mismatch_frame and key=='p':raise RuntimeError('synthetic physical control mismatch')
            feedback = {key:ExecutionFeedback(key,self.frame,state,
                        self.commands[key].command_id if key in self.commands else None,
                        self.commands[key].control_values if key in self.commands else {}) for key,state in states.items()}
            return WorldFrame('fixture',self.frame,500+self.frame,self.frame*clock.physics_step_ns,states,feedback)
        def reset(self,scene): return self.world()
        def tick(self): self.frame += 1; return self.world()
        def apply_batch(self,commands):
            self.commands = {command.actor_id:command for command in commands}
            if fail_apply:
                if fail_capture_snapshot:
                    def broken_snapshot():raise RuntimeError('capture snapshot failure')
                    self.scheduler_to_break.snapshot=broken_snapshot
                raise RuntimeError('apply_batch original failure')
        def close(self): return CleanupReceipt((),(),(),0)
    class Motion:
        def generate(self,active,feedback,observation,frame):
            return MotionPlan(active.intent.actor_id,f'{active.intent.actor_id}.plan.{frame}',active.intent.intent_id,
                              'road',frame,frame+1,frame+1,'DWELL',())
    class Executor:
        def __init__(self,actor_id): self.actor_id = actor_id
        def command(self,plan,feedback,frame):
            return ActuatorCommand(self.actor_id,f'{self.actor_id}.command.{frame}',plan.plan_id,plan.intent_id,
                                   frame,frame+1,frame+1,'walker',
                                   {'speed_mps':0.,'direction_sl':(1.,0.),'jump':False})
    class Policy:
        def __init__(self): self.before = []; self.calls = []; self.switch_calls=[]; self.memory=ActionMemory('p',clock,.1);self.recent=[]
        def set_evidence_capture_enabled(self,enabled):
            self.switch_calls.append(enabled)
            if enabled and fail_capture_switch:raise RuntimeError('synthetic policy capture binding failure')
        def observe_frame(self,context,*,episode_end=False):
            self.memory.observe(context,episode_end=episode_end)
            snapshot = context.scheduler_snapshot
            self.before.append((context.frame,context.actor_id,context.observation,
                                context.own_feedback.own_state.actor_id,snapshot.active_intent.intent.intent_id,
                                tuple(p.intent.intent_id for p in snapshot.pending_intents),episode_end))
        def decide(self,context):
            self.calls.append(context.frame)
            self.recent.append({'frame':context.frame,'action':'PROCEED'})
            if submit_mode=='no_op':intent=BehaviorIntent('p','p.intent.0',0,'WAIT','p.final',0.,0)
            elif submit_mode=='exception':intent=BehaviorIntent('other','other.intent.1',1,'PROCEED','other.final',1.,context.frame)
            else:intent=BehaviorIntent('p','p.intent.1',1,'PROCEED','p.final',1.,context.frame)
            candidate=ActionCandidate('p.candidate.1',intent.action,context.task.final_goal,intent.desired_speed_mps)
            result=DecisionRecord('p',context.frame,(candidate,),None,(),'p.candidate.1',intent,(),'capture-fixture',
                                  {'queried':True,'query_frame':context.frame,'fallback':'none'})
            if model_query:result=model_query(simulator,context,result)
            return decision_mutator(result) if decision_mutator else result
        def evidence_memory_snapshot(self,frame):
            if use_actual_role_audit:
                from trajectory_game.behavior import PureVisualRolePolicy
                policy=object.__new__(PureVisualRolePolicy)
                policy.actor=SimpleNamespace(actor_id='p');policy.action_memory=self.memory;policy.recent_choices=self.recent
                return policy.evidence_memory_snapshot(frame)
            current,history=self.memory.snapshot(frame)
            result={'schema_version':'own_action_memory.v1','actor_id':'p','frame':frame,
                    'current':current,'history':history,'recent_choices':tuple(self.recent[-5:])}
            return memory_mutator(result) if memory_mutator else result
    class Recorder:
        def __init__(self): self.count = 0; self.rows = []
        def begin(self,spec,source): pass
        def write_frame(self,row): self.count += 1; self.rows.append(row)
        def finish(self,summary): pass
    class Evaluator:
        def update(self,world,applied):
            reason='timeout' if world.frame>=3 else None
            return TaskResult(world.frame,{key:'terminated' if reason else 'pending' for key in actors},(),(),
                              reason or 'running',reason)
        def finish(self): return EpisodeSummary('fixture',{},'timeout',None,0,clock,{},'capture-fixture')
    policy, recorder = Policy(), Recorder()
    participants = {}
    class AlternateScheduler(IntentScheduler):
        def __init__(self,clock):super().__init__(clock);self.submit_calls=0
        def submit(self,intent,frame):self.submit_calls+=1;return super().submit(intent,frame)
    for key, actor in actors.items():
        scheduler = AlternateScheduler(clock) if key=='p' and untrusted_scheduler else IntentScheduler(clock)
        scheduler.reset(BehaviorIntent(key,key+'.intent.0',0,'WAIT',key+'.final',0.,0),DelaySpec('fixed',frames=3),None)
        participants[key] = ParticipantComponents(actor,Executor(key),policy=policy if key=='p' else None,
                                                  scheduler=scheduler,motion=Motion())
    simulator=Simulator();simulator.scheduler_to_break=participants['p'].scheduler;recorder.simulator=simulator
    components = EpisodeComponents(simulator,participants,recorder,Evaluator(),evidence_capture=capture)
    spec = SimpleNamespace(episodes=({'episode_id':'fixture'},),scene=SimpleNamespace(actors=list(actors.values()),tail_frames=0),
                           clock=clock,resources={'backend':'synthetic'},source_manifest={},architecture_id='capture-fixture')
    summary = EpisodeRunner().run(spec,components)
    return summary,policy,recorder


class CaptureTimingFixtureTests(unittest.TestCase):
    def test_delayed_intent_exists_only_after_submission_then_activates(self):
        summary,policy,recorder = run_delayed_fixture()
        self.assertIsNone(summary.fault)
        self.assertEqual(policy.calls,[0])
        self.assertEqual([(x[0],x[4],x[5]) for x in policy.before],
                         [(0,'p.intent.0',()),(1,'p.intent.0',('p.intent.1',)),
                          (2,'p.intent.0',('p.intent.1',)),(3,'p.intent.1',())])
        self.assertEqual(tuple(p.intent.intent_id for p in recorder.rows[0].pending_intents['p'].pending_intents),('p.intent.1',))
        self.assertEqual(recorder.rows[0].pending_intents['p'].pending_intents[0].eligible_frame,3)
        self.assertTrue(policy.before[-1][-1])

    def test_role_context_stays_private_and_polygon_is_complete(self):
        summary,policy,recorder = run_delayed_fixture()
        self.assertIsNone(summary.fault)
        self.assertTrue(all(frame[1:4]==('p',None,'p') for frame in policy.before))
        self.assertEqual(len(_payload(recorder.rows[0].world_frame)['actors']['p']['box_vertices_sl_m']),6)
        command = recorder.rows[0].issued_commands[0]
        self.assertEqual((command.issued_frame,command.apply_frame),(0,1))
        self.assertEqual(recorder.rows[1].world_frame.feedback[command.actor_id].applied_command_id,command.command_id)
        self.assertIs(type(command.control_values['jump']),bool)
        self.assertIs(type(command.control_values['speed_mps']),float)
        self.assertEqual(len(command.control_values['direction_sl']),2)

    def test_carla_control_values_are_read_from_actor_and_auto_gear_is_not_copied(self):
        class Actor:
            def __init__(self): self.reads = 0
            def get_control(self):
                self.reads += 1
                return SimpleNamespace(throttle=.2,brake=.0,steer=.1,hand_brake=False,reverse=False,
                                       manual_gear_shift=False,gear=1)
        actor = Actor()
        adapter = object.__new__(CarlaAdapter)
        adapter.actors = {'ego':actor}
        adapter.frame = 42
        values = {'throttle':.2,'brake':0.,'steer':.1,'hand_brake':False,'reverse':False,
                  'manual_gear_shift':False,'gear':0}
        result = adapter._read_control('ego',SimpleNamespace(control_type='vehicle',control_values=values))
        self.assertEqual(result['gear'],1)
        self.assertEqual(values['gear'],0)
        self.assertEqual(actor.reads,1)

    def test_carla_control_mismatch_occurs_after_actual_read(self):
        class Actor:
            def __init__(self): self.reads = 0
            def get_control(self):
                self.reads += 1
                return SimpleNamespace(throttle=0.,brake=.2,steer=0.)
        actor = Actor()
        adapter = object.__new__(CarlaAdapter)
        adapter.actors = {'ego':actor}
        adapter.frame = 42
        command = SimpleNamespace(control_type='vehicle',control_values={'throttle':0.,'brake':1.,'steer':0.})
        with self.assertRaisesRegex(RuntimeError,'readback frame 42'):
            adapter._read_control('ego',command)
        self.assertEqual(actor.reads,1)


if __name__ == '__main__':
    unittest.main()
