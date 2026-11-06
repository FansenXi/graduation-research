"""Actor assembly containers and the shared synchronous runner."""
from __future__ import annotations
from dataclasses import dataclass,replace
import traceback
from .contracts import ActorSpec, SimulatorPort, BehaviorPolicyPort,TaskView,DecisionContext,FrameRecord
from .observation import ObservationBuilder,FeatureEncoder
from .belief import BeliefTracker
from .behavior import RulePolicy,BeliefPolicy
from .scheduler import IntentScheduler
from .motion import MergeMotionGenerator,MotionGenerator,speed_plan
from .execution import MotionExecutor
from .ego import FixedEgoProvider
from .recording import Recorder
from .evaluation import TaskEvaluator
__all__=['ParticipantComponents','EpisodeComponents','EpisodeRunner']

@dataclass
class ParticipantComponents:
    spec: ActorSpec
    executor: MotionExecutor
    observer: ObservationBuilder | None = None
    encoder: FeatureEncoder | None = None
    belief: BeliefTracker | None = None
    policy: BehaviorPolicyPort | None = None
    scheduler: IntentScheduler | None = None
    motion: MotionGenerator | MergeMotionGenerator | None = None
    ego: FixedEgoProvider | None = None

@dataclass
class EpisodeComponents:
    simulator: SimulatorPort
    participants: dict[str,ParticipantComponents]
    recorder: Recorder
    evaluator: TaskEvaluator

class EpisodeRunner:
    def run(self,spec,components):
        if len(spec.episodes)!=1:raise ValueError('Runner executes a single assembled episode')
        episode=spec.episodes[0]['episode_id'];actors=components.participants;sim=components.simulator;recorder=components.recorder;evaluator=components.evaluator
        if set(actors)!={a.actor_id for a in spec.scene.actors}:raise ValueError('assembled actor set differs from scene')
        observations={k:None for k in actors};features={k:None for k in actors};beliefs={k:None for k in actors}
        previous_commands={};previous_active={};statuses={k:'pending' for k in actors}
        world=None;begun=False;fault=None;cleanup=None;terminal_frame=None;stage='begin_recording'
        try:
            recorder.begin(spec,spec.source_manifest);begun=True
            stage='world_reset';world=replace(sim.reset(spec.scene),episode_id=episode)
            while world.frame<0:
                for key,item in actors.items():
                    if item.observer:
                        observed=item.observer.update(world)
                        if observed is not None:
                            observations[key]=observed
                            if item.encoder:features[key]=item.encoder.encode(observed,item.spec.feature_spec)
                old=world.frame;world=replace(sim.tick(),episode_id=episode)
                if world.frame!=old+1:raise RuntimeError('warmup frame gap')
            if world.frame!=0:raise RuntimeError('formal episode must begin at frame zero')
            while True:
                frame=world.frame;stage='read_feedback'
                if set(world.actors)!=set(actors) or set(world.feedback)!=set(actors):raise RuntimeError('participant missing from feedback')
                if world.time_ns!=frame*spec.clock.physics_step_ns:raise RuntimeError('world clock mismatch')
                for key,state in world.actors.items():
                    if state.availability!='live':raise RuntimeError('participant unavailable: '+key)
                applied={}
                for key,command in previous_commands.items():
                    if world.feedback[key].applied_command_id!=command.command_id:raise RuntimeError('control readback ID mismatch: '+key)
                    if key in previous_active and previous_active[key].intent.intent_id==command.intent_id:applied[key]=previous_active[key]
                stage='evaluate';result=evaluator.update(world,applied)
                if result.termination_reason and terminal_frame is None:terminal_frame=frame
                final=terminal_frame is not None and frame>=terminal_frame+spec.scene.tail_frames
                stage='observation_and_belief'
                for key,item in actors.items():
                    if item.observer:
                        observed=item.observer.update(world)
                        if observed is not None:
                            observations[key]=observed
                            if item.encoder:features[key]=item.encoder.encode(observed,item.spec.feature_spec)
                        if item.belief and (frame%spec.clock.observation_period_frames==0 or observed is not None):
                            beliefs[key]=item.belief.update(observed,frame)
                decisions={};active={};plans={};pending={};commands=[];ego_evidence={};direct_controls={}
                stage='activate_and_plan'
                for key,item in actors.items():
                    if item.scheduler:
                        active[key]=item.scheduler.advance(frame)
                        plans[key]=item.motion.generate(active[key],world.feedback[key],observations[key],frame)
                if not final:
                    for key,item in actors.items():
                        own_status=result.per_actor_status[key]
                        task=TaskView(key,item.spec.task.final_goal,item.spec.task.temporary_goals,own_status)
                        context=DecisionContext(key,frame,observations[key],features[key],beliefs[key],task,item.spec.preferences,world.feedback[key],active.get(key),plans.get(key))
                        stage='behavior.'+key
                        if item.policy and (frame%spec.clock.behavior_period_frames==0 or own_status!=statuses[key]):
                            decision=item.policy.decide(context);decisions[key]=decision;item.scheduler.submit(decision.proposed_intent,frame)
                        if item.ego:
                            actor_command=item.ego.command(context)
                            if actor_command.control_mode=='trajectory' and actor_command.plan is not None and actor_command.direct_control is None:
                                plans[key]=actor_command.plan
                            elif actor_command.control_mode=='vehicle_control' and actor_command.direct_control is not None and actor_command.plan is None:
                                direct_controls[key]=actor_command.direct_control
                            else:
                                raise RuntimeError('invalid ego execution mode or payload')
                            if actor_command.evidence:ego_evidence[key]=actor_command.evidence
                    stage='control'
                    commands=[direct_controls[key] if key in direct_controls else
                              item.executor.command(plans[key],world.feedback[key],frame) for key,item in actors.items()]
                    sim.apply_batch(tuple(commands))
                for key,item in actors.items():
                    if item.scheduler:pending[key]=item.scheduler.snapshot()
                stage='record'
                recorder.write_frame(FrameRecord(world,observations,features,beliefs,decisions,pending,active,plans,tuple(commands),result,ego_evidence))
                statuses=dict(result.per_actor_status)
                if final:break
                previous_commands={c.actor_id:c for c in commands};previous_active=dict(active)
                stage='tick';old=frame;world=replace(sim.tick(),episode_id=episode)
                if world.frame!=old+1:raise RuntimeError('formal frame gap')
        except Exception as exc:
            fault={'stage':stage,'type':type(exc).__name__,'message':str(exc),'traceback':traceback.format_exc()}
            if world is not None:
                stop={'issued':False,'read_back':False,'world_tick_requested':False}
                try:
                    commands=[]
                    for key,item in actors.items():
                        plan=speed_plan(key,world.feedback[key],0.,item.spec.task.final_goal,world.frame,item.spec.motion,spec.clock)
                        plan=replace(plan,intent_id=key+'.fault_stop',plan_id=key+f'.fault_plan.{world.frame}')
                        commands.append(item.executor.command(plan,world.feedback[key],world.frame))
                    sim.apply_batch(tuple(commands));stop.update(issued=True,commands=tuple(commands))
                except Exception as stop_error:stop['error']=str(stop_error)
                fault['stop_attempt']=stop
        finally:
            try:
                cleanup=sim.close()
                if cleanup.errors and fault is None:
                    fault={'stage':'cleanup','type':'CleanupError','message':'; '.join(cleanup.errors)}
            except Exception as exc:
                if fault is None:fault={'stage':'cleanup','type':type(exc).__name__,'message':str(exc)}
                else:fault['cleanup_error']=str(exc)
        summary=evaluator.finish()
        summary=replace(summary,episode_id=episode,fault=fault,frame_count=recorder.count,architecture_id=spec.architecture_id,
            artifact_manifest=dict(summary.artifact_manifest,cleanup=cleanup,last_world_frame=world.frame if world else None,steps='steps.jsonl',backend=spec.resources['backend']))
        if begun:
            try:recorder.finish(summary)
            except Exception as exc:summary=replace(summary,fault={'stage':'finish_recording','type':type(exc).__name__,'message':str(exc)})
        return summary
