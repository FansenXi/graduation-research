"""The runner must observe action memory even between behavior decisions."""
from dataclasses import replace
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'src'))
from trajectory_game.contracts import (ActorState, ActuatorCommand, BehaviorIntent, CleanupReceipt,
    ClockSpec, DelaySpec, EpisodeSummary, ExecutionFeedback, GoalSpec, MotionPlan,
    PreferenceSpec, TaskResult, WorldFrame)
from trajectory_game.runtime import EpisodeComponents, EpisodeRunner, ParticipantComponents
from trajectory_game.scheduler import IntentScheduler


class RunnerClockTest(unittest.TestCase):
    def test_observes_every_frame_and_closes_on_final_frame(self):
        clock=replace(ClockSpec(),behavior_period_frames=5)
        goal=GoalSpec('p.final','p',{'center_sl_m':(5.,0.),'radius_m':.2},'final')
        actor=SimpleNamespace(actor_id='p', task=SimpleNamespace(final_goal=goal,temporary_goals=()),
                              preferences=PreferenceSpec())
        initial=BehaviorIntent('p','p.intent.0',0,'WAIT','p.final',0.,0)
        scheduler=IntentScheduler(clock)
        scheduler.reset(initial,DelaySpec('fixed',frames=3),None)
        state=ActorState('p',(0.,0.),(0.,0.),0.,None,())
        class Simulator:
            def __init__(self):self.frame=0;self.command=None
            def world(self):
                feedback=ExecutionFeedback('p',self.frame,state,None if self.command is None else self.command.command_id)
                return WorldFrame('ep',self.frame,self.frame,self.frame*clock.physics_step_ns,{'p':state},{'p':feedback})
            def reset(self,scene):return self.world()
            def tick(self):self.frame+=1;return self.world()
            def apply_batch(self,commands):self.command=commands[0]
            def close(self):return CleanupReceipt((),(),(),0)
        class Motion:
            def generate(self,active,feedback,observation,frame):
                return MotionPlan('p',f'p.plan.{frame}',active.intent.intent_id,'road',frame,frame+1,frame+1,'DWELL',())
        class Executor:
            def command(self,plan,feedback,frame):
                return ActuatorCommand('p',f'p.command.{frame}',plan.plan_id,plan.intent_id,frame,frame+1,frame+1,'walker',{})
        class Policy:
            def __init__(self):self.observed=[];self.decisions=[]
            def observe_frame(self,context,*,episode_end=False):
                self.observed.append((context.frame,context.scheduler_snapshot.frame,context.applied_intent_id,episode_end))
            def decide(self,context):
                self.decisions.append(context.frame)
                return SimpleNamespace(proposed_intent=initial)
        class Recorder:
            count=0
            def begin(self,spec,source):pass
            def write_frame(self,row):self.count+=1
            def finish(self,summary):pass
        class Evaluator:
            def update(self,world,applied):
                return TaskResult(world.frame,{'p':'pending'},(),(),'running','timeout' if world.frame>=2 else None)
            def finish(self):return EpisodeSummary('ep',{},'timeout',None,0,clock,{},'test')
        policy=Policy(); recorder=Recorder()
        components=EpisodeComponents(Simulator(),{'p':ParticipantComponents(actor,Executor(),policy=policy,
                                        scheduler=scheduler,motion=Motion())},recorder,Evaluator())
        spec=SimpleNamespace(episodes=({'episode_id':'ep'},),scene=SimpleNamespace(actors=[actor],tail_frames=1),
                             clock=clock,resources={'backend':'point'},source_manifest={},architecture_id='test')
        summary=EpisodeRunner().run(spec,components)
        self.assertIsNone(summary.fault)
        self.assertEqual(policy.decisions,[0])
        self.assertEqual(policy.observed,[(0,0,None,False),(1,1,'p.intent.0',False),
                                           (2,2,'p.intent.0',False),(3,3,'p.intent.0',True)])


if __name__=='__main__':unittest.main()
