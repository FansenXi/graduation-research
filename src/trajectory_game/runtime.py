"""Actor assembly containers and the shared synchronous runner."""
from __future__ import annotations
from dataclasses import dataclass,replace
import hashlib
import traceback
from .contracts import (ActorSpec, SimulatorPort, BehaviorPolicyPort,TaskView,DecisionContext,FrameRecord,
                        EvidenceCapturePort,PhysicalCapture,BeforeDecisionCapture,AfterDecisionCapture,
                        ControlReadbackCapture,EvidenceCaptureManifest,SchedulerSubmissionCapture,RoleModelConsumptionCapture,
                        CaptureRunAnchor,CaptureRunBinding,ReplayRunScope,EvaluationCapture,EpisodeCaptureEnd,
                        RecoveryBatchEntry,RecoveryBatchAnchor,
                        _recovery_canonical_sha256,_validate_recovery_batch_anchor)
from .observation import ObservationBuilder,FeatureEncoder
from .belief import BeliefTracker
from .behavior import RulePolicy,BeliefPolicy
from .scheduler import IntentScheduler
from .motion import MergeMotionGenerator,MotionGenerator,speed_plan
from .execution import MotionExecutor
from .ego import FixedEgoProvider,SimLingoEgoProvider,SimLingoRecoveryProvider
from .recording import (Recorder,EvidenceCaptureRecorder,_scheduler_delta,_validate_scheduler,_validate_role_memory,_intent_ok,
                        _validate_role_context,_validate_decision,_freeze_m05_request)
from .evaluation import TaskEvaluator
__all__=['ParticipantComponents','EpisodeComponents','EpisodeRunner']
_FROZEN_SCHEDULER_SUBMIT=IntentScheduler.submit
_FROZEN_SCHEDULER_SNAPSHOT=IntentScheduler.snapshot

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
    evidence_capture: EvidenceCapturePort | None = None
    capture_anchor: CaptureRunAnchor | None = None
    capture_scope: ReplayRunScope | None = None


class _SafeCapture:
    def __init__(self,port):
        self.port=port;self.errors=[];self.role_consumptions={};self.role_expected={};self.role_attempts=set()
        self._capabilities=None;self._missing_capabilities=set()
    def note(self,stage,message):
        issue={'stage':str(stage),'type':'CaptureGap','message':str(message)}
        self.errors.append(issue)
        try:
            marker=getattr(self.port,'mark_incomplete',None)
            if callable(marker):marker(stage,message)
        except Exception as exc:
            try:detail=str(exc)
            except Exception:detail='<exception message unavailable>'
            marker_issue={'stage':'mark_incomplete','type':type(exc).__name__,'message':detail}
            self.errors.append(marker_issue)
            try:
                if isinstance(self.port,EvidenceCaptureRecorder) and isinstance(self.port.errors,list):
                    self.port.errors.extend((dict(issue),dict(marker_issue)))
            except Exception:pass
    def emit(self,name,snapshot):
        try:getattr(self.port,name)(snapshot)
        except Exception as exc:self.note(name,type(exc).__name__+': '+str(exc))
    def record_physical(self,snapshot):self.emit('record_physical',snapshot)
    def record_before(self,snapshot,*,episode_end=False):
        if not episode_end:
            self.emit('record_before',snapshot);return
        supported=False
        try:
            capability=getattr(self.port,'capture_capabilities',None)
            values=capability() if callable(capability) else ()
            if not isinstance(values,tuple) or any(not isinstance(x,str) for x in values):
                raise ValueError('capture capabilities invalid')
            supported='episode_end_before.v1' in values
        except Exception as exc:self.note('capture_capabilities',type(exc).__name__+': '+str(exc))
        if supported:
            try:self.port.record_before(snapshot,episode_end=True)
            except Exception as exc:self.note('record_before',type(exc).__name__+': '+str(exc))
        else:
            if snapshot.memory_status=='available':
                self.note('record_before','capture port cannot verify final role memory')
                snapshot=replace(snapshot,memory_status='unavailable',memory_snapshot=None)
            self.emit('record_before',snapshot)
    def record_scheduler_submission(self,snapshot):self.emit('record_scheduler_submission',snapshot)
    def record_after(self,snapshot):self.emit('record_after',snapshot)
    def record_sensor_available(self,snapshot):self.emit('record_sensor_available',snapshot)
    def record_control_readback(self,snapshot):self.emit('record_control_readback',snapshot)
    def _supports(self,capability):
        if self._capabilities is None:
            try:
                method=getattr(self.port,'capture_capabilities',None)
                values=method() if callable(method) else ()
                if not isinstance(values,tuple) or any(not isinstance(value,str) for value in values):
                    raise ValueError('capture capabilities invalid')
                self._capabilities=frozenset(values)
            except Exception as exc:
                self._capabilities=frozenset()
                self.note('capture_capabilities',type(exc).__name__+': '+str(exc))
        if capability not in self._capabilities:
            if capability not in self._missing_capabilities:
                self._missing_capabilities.add(capability)
                self.note('capture_capabilities','capture port lacks '+capability)
            return False
        return True
    def record_evaluation(self,snapshot):
        if self._supports('evaluation_capture.v1'):self.emit('record_evaluation',snapshot)
    def record_episode_end(self,snapshot):
        if self._supports('episode_capture_end.v1'):self.emit('record_episode_end',snapshot)
    def for_role(self,actor_id,episode_id):return _RoleCapture(self,actor_id,episode_id)
    def begin_role_call(self,actor_id,episode_id,request,frames,arrivals,*,role_config=None):
        if request.actor_id!=actor_id or type(request.frame) is not int or type(request.attention_lag_frames) is not int:
            raise ValueError('role request identity or cutoff invalid')
        key=(actor_id,request.frame)
        if key in self.role_expected or key in self.role_attempts:raise ValueError('duplicate role model request')
        actual=tuple((frame,native,arrivals.get(frame),hashlib.sha256(pixels.tobytes()).hexdigest())
                     for frame,native,pixels in frames)
        frozen=(_freeze_m05_request(request,episode_id,actor_id,request.frame,role_config)
                if role_config is not None else None)
        self.role_expected[key]=(episode_id,request.frame-request.attention_lag_frames,actual,frozen)
    def end_role_call(self,actor_id,frame):self.role_expected.pop((actor_id,frame),None)
    def _record_role_model_consumption(self,snapshot,actor_id,episode_id):
        try:
            if (type(snapshot) is not RoleModelConsumptionCapture or snapshot.actor_id!=actor_id
                    or snapshot.episode_id!=episode_id):raise ValueError('role capture identity mismatch')
            key=(actor_id,snapshot.frame)
            if key in self.role_attempts:raise ValueError('duplicate role model query')
            self.role_attempts.add(key)
            expected=self.role_expected.get(key)
            if expected is None or expected[0]!=episode_id or expected[1]!=snapshot.attention_cutoff_frame:
                raise ValueError('role model query does not match actual request cutoff')
            reported=tuple((item.capture_frame,item.native_frame,item.available_frame,item.rgb_sha256)
                           for item in snapshot.images)
            if snapshot.status=='completed' and reported!=expected[2]:
                raise ValueError('role model images do not match actual request frames')
            request=expected[3]
            if snapshot.schema_version=='role_model_consumption_capture.v2':
                if request is None:raise ValueError('M05 model query lacks a frozen request')
                ref=self.port.record_role_model_consumption(snapshot,request=request)
            else:
                if request is not None:raise ValueError('M05 request cannot use a v1 consumption record')
                ref=self.port.record_role_model_consumption(snapshot)
            if ref is not None:
                if snapshot.status!='completed' or not isinstance(ref,dict) or set(ref)!={'relative_path','sha256'}:
                    raise ValueError('collector returned invalid role reference')
                self.role_consumptions[key]=dict(ref)
            return ref
        except Exception as exc:
            self.note('record_role_model_consumption',type(exc).__name__+': '+str(exc));return None
    def close(self):
        try:
            manifest=self.port.close()
            if self.errors and isinstance(manifest,EvidenceCaptureManifest) and manifest.status!='incomplete':
                manifest=replace(manifest,status='incomplete',errors=tuple(manifest.errors)+tuple(self.errors))
            return manifest
        except Exception as exc:self.note('close',type(exc).__name__+': '+str(exc));return None


class _RoleCapture:
    """The model adapter receives only its own episode's consumption writer."""
    __slots__=('__safe','__actor_id','__episode_id')
    def __init__(self,safe,actor_id,episode_id):
        self.__safe=safe;self.__actor_id=actor_id;self.__episode_id=episode_id
    def record_role_model_consumption(self,snapshot):
        return self.__safe._record_role_model_consumption(snapshot,self.__actor_id,self.__episode_id)

class EpisodeRunner:
    def run(self,spec,components):
        if len(spec.episodes)!=1:raise ValueError('Runner executes a single assembled episode')
        episode=spec.episodes[0]['episode_id'];actors=components.participants;sim=components.simulator;recorder=components.recorder;evaluator=components.evaluator
        if set(actors)!={a.actor_id for a in spec.scene.actors}:raise ValueError('assembled actor set differs from scene')
        observations={k:None for k in actors};features={k:None for k in actors};beliefs={k:None for k in actors}
        previous_commands={};previous_active={};statuses={k:'pending' for k in actors}
        previous_batch_anchor=None;recovery_bindings=None;recovery_batch_sequence=0
        recovery_binding_errors={}
        world=None;begun=False;fault=None;cleanup=None;terminal_frame=None;terminal_reason=None;stage='begin_recording'
        capture=_SafeCapture(components.evidence_capture) if components.evidence_capture is not None else None
        capture_bound=False;capture_binder=None;capture_manifest=None;policy_capture_bindings=[]
        guard=None;guard_requested=False;guard_release_attempted=False
        def release_trace_guard():
            nonlocal guard_release_attempted
            if not guard_requested or guard_release_attempted:return
            guard_release_attempted=True
            try:
                release=getattr(recorder,'release_capture_start_guard',None)
                if callable(release):issue=release()
                elif guard is not None:guard.close();issue=None
                else:issue=None
                if issue is None:issue=getattr(recorder,'capture_guard_release_error',None)
                if issue is not None:capture.note('release_trace_start_guard',issue['type']+': '+issue['message'])
            except Exception as exc:
                try:detail=str(exc)
                except Exception:detail='<exception message unavailable>'
                capture.note('release_trace_start_guard',type(exc).__name__+': '+detail)
        def capture_world(current):
            if capture is None:return
            try:
                capture.record_physical(PhysicalCapture('physical_capture.v1',episode,current.frame,current.native_frame,
                                        current.time_ns,current,'complete',None))
                if current.frame<=0 or not capture_bound:
                    for key in actors:
                        initial=current.frame<=0
                        capture.record_control_readback(ControlReadbackCapture('control_readback_capture.v1',episode,key,
                            current.frame,current.native_frame,None,'unknown',None,None,
                            'not_applicable' if initial else 'unavailable',None if initial else 'backend capture unavailable'))
            except Exception as exc:capture.note('physical_snapshot',type(exc).__name__+': '+str(exc))
        def capture_evaluation(current,result):
            if capture is None:return
            try:
                capture.record_evaluation(EvaluationCapture('evaluation_capture.v1',episode,current.frame,
                                                           current.native_frame,result))
            except Exception as exc:capture.note('evaluation_snapshot',type(exc).__name__+': '+str(exc))
        def capture_end(current,result,first_frame,first_reason):
            if capture is None:return
            try:
                capture.record_episode_end(EpisodeCaptureEnd('episode_capture_end.v1',episode,first_frame,first_reason,
                    current.frame,result.termination_reason,spec.scene.tail_frames,tuple(sorted(actors))))
            except Exception as exc:capture.note('episode_end_snapshot',type(exc).__name__+': '+str(exc))
        def capture_before(key,item,context,current,episode_end=False):
            if capture is None:return
            try:
                _validate_role_context(context,key,current.frame)
                memory=None;memory_status='not_applicable' if item.policy is None else 'unavailable'
                hook=getattr(item.policy,'evidence_memory_snapshot',None)
                if callable(hook):
                    try:
                        proposed=hook(current.frame)
                        candidate=BeforeDecisionCapture('before_decision_capture.v1',episode,key,current.frame,
                                                       current.native_frame,context,'available',proposed)
                        _validate_role_memory(candidate.memory_snapshot,key,current.frame,context,episode_end=episode_end)
                        memory=candidate.memory_snapshot;memory_status='available'
                    except Exception as exc:capture.note('memory.'+key,type(exc).__name__+': '+str(exc))
                capture.record_before(BeforeDecisionCapture('before_decision_capture.v1',episode,key,current.frame,
                                      current.native_frame,context,memory_status,memory),episode_end=episode_end)
            except Exception as exc:capture.note('before_snapshot',type(exc).__name__+': '+str(exc))
        def submit_intent(key,item,intent,current):
            scheduler=item.scheduler
            if capture is None:
                scheduler.submit(intent,current.frame);return
            before=None;after=None;prior_counter=None;failure=None
            trusted=(type(scheduler) is IntentScheduler and getattr(scheduler.submit,'__func__',None) is _FROZEN_SCHEDULER_SUBMIT
                     and getattr(scheduler.snapshot,'__func__',None) is _FROZEN_SCHEDULER_SNAPSHOT)
            valid_intent=_intent_ok(intent,key,current.frame)
            if trusted:
                try:
                    before=scheduler.snapshot();_validate_scheduler(before,key,current.frame,before=True)
                    prior_counter=scheduler.last_submitted
                except Exception as exc:
                    before=None;capture.note('scheduler_before.'+key,type(exc).__name__+': '+str(exc))
            try:
                scheduler.submit(intent,current.frame)
            except Exception as exc:
                failure=exc
                raise
            finally:
                try:
                    if trusted:
                        try:
                            after=scheduler.snapshot();_validate_scheduler(after,key,current.frame)
                        except Exception as exc:
                            after=None;capture.note('scheduler_after.'+key,type(exc).__name__+': '+str(exc))
                    status='failed' if failure is not None else 'unknown';eligible=None
                    source='submit_exception' if failure is not None else 'unknown'
                    reason=(type(failure).__name__+': '+str(failure) if failure is not None else 'scheduler submission cannot be verified')
                    if failure is None and trusted and valid_intent and before is not None and after is not None:
                        status,eligible,reason=_scheduler_delta(key,current.frame,intent,before,after)
                        maximum=max([before.active_intent.intent.sequence]+[p.intent.sequence for p in before.pending_intents])
                        if (status in ('accepted','no_op') and type(prior_counter) is int and prior_counter==maximum
                                and scheduler.last_submitted==(intent.sequence if status=='accepted' else prior_counter)):
                            source='snapshot_delta'
                        else:
                            status='unknown';eligible=None;source='unknown';reason=reason or 'scheduler counter mismatch'
                    capture.record_scheduler_submission(SchedulerSubmissionCapture(
                        'scheduler_submission_capture.v1',episode,key,current.frame,current.native_frame,
                        intent if valid_intent else None,before,after,status,eligible,source,reason))
                except Exception as exc:capture.note('scheduler_submission.'+key,type(exc).__name__+': '+str(exc))
        def capture_after(current,decisions,called,pending,commands,submission):
            if capture is None:return
            try:
                by_actor={command.actor_id:command for command in commands}
                for key,item in actors.items():
                    try:
                        command=by_actor.get(key);decision=decisions.get(key);scheduler=pending.get(key)
                        if decision is not None:_validate_decision(decision,key,current.frame)
                        if scheduler is not None:_validate_scheduler(scheduler,key,current.frame)
                        query='unknown' if key in called or (item.ego is not None and command is not None) else 'not_queried'
                        ref=None;registered=capture.role_consumptions.get((key,current.frame))
                        attempted=(key,current.frame) in capture.role_attempts
                        evidence=decision.policy_evidence if decision is not None else {}
                        claimed=evidence.get('model_query_status');claimed_ref=evidence.get('consumed_evidence_ref')
                        if key in called:
                            if claimed=='queried' and registered is not None and claimed_ref==registered:
                                query='queried';ref=registered
                            elif claimed=='not_queried' and not attempted and registered is None and claimed_ref is None:
                                query='not_queried'
                            elif claimed in ('queried','not_queried') or attempted:
                                capture.note('model_query.'+key,'policy evidence and collector registration disagree')
                        elif attempted:
                            query='unknown';capture.note('model_query.'+key,'query recorded without policy decision')
                        capture.record_after(AfterDecisionCapture('after_decision_capture.v1',episode,key,current.frame,
                            current.native_frame,key in called,decision,scheduler,query,ref,command,
                            submission if command is not None else 'not_applicable'))
                    except Exception as exc:capture.note('after_snapshot.'+key,type(exc).__name__+': '+str(exc))
            except Exception as exc:capture.note('after_snapshot',type(exc).__name__+': '+str(exc))
        try:
            recorder.begin(spec,spec.source_manifest);begun=True
            if capture is not None:
                if components.capture_anchor is None or components.capture_scope is None:
                    capture.note('bind_start_v2','independent run anchor or scope unavailable')
                elif capture._supports('run_binding.v2'):
                    try:
                        prepare=getattr(recorder,'prepare_capture_start',None)
                        if not callable(prepare):raise ValueError('trace start guard unavailable')
                        guard_requested=True
                        guard=prepare(spec.resources.get('output'))
                        binding=capture.port.bind_start_v2(components.capture_anchor,spec,
                            scope=components.capture_scope,trace=guard,evaluator=evaluator)
                        if type(binding) is not CaptureRunBinding:raise ValueError('capture start binding unavailable')
                    except Exception as exc:
                        capture.note('bind_start_v2',type(exc).__name__+': '+str(exc))
                        release_trace_guard()
            recovery_actors = [(key,item) for key,item in actors.items()
                               if isinstance(item.ego,SimLingoRecoveryProvider)]
            if len(recovery_actors) > 1:
                raise ValueError('recovery control port currently binds one ego per episode')
            if recovery_actors and spec.resources.get('backend') != 'synthetic':
                raise ValueError('recovery provider is restricted to the synthetic CPU fixture')
            capture_actors = list(recovery_actors)
            if not capture_actors and spec.resources.get('backend') == 'synthetic':
                try:
                    supports_recovery=all(callable(getattr(sim,name,None)) for name in
                        ('_bind_recovery_control','recovery_actor_bindings','prepare_recovery_batch'))
                except Exception as exc:
                    supports_recovery=False
                    if capture is not None:capture.note('recovery_port_discovery',type(exc).__name__+': '+str(exc))
                if supports_recovery:
                    capture_actors = [(key,item) for key,item in actors.items() if type(item.ego) is SimLingoEgoProvider]
            if len(capture_actors) > 1:
                if capture is not None:
                    capture.note('bind_recovery_control','native recovery evidence unavailable for multiple providers')
                capture_actors = []
            recovery_binding_failed = False
            for key,item in capture_actors:
                if isinstance(item.ego,SimLingoRecoveryProvider):
                    item.ego.bind_recovery_episode(episode)
                try:
                    bind_recovery = getattr(sim,'_bind_recovery_control',None)
                    if not callable(bind_recovery):
                        raise ValueError('recovery control binder unavailable')
                    bind_recovery(episode,key)
                except Exception as exc:
                    recovery_binding_failed = True
                    try:message=str(exc)
                    except Exception:message='<exception message unavailable>'
                    issue={'stage':'bind_recovery_control','actor_id':key,'type':type(exc).__name__,'message':message}
                    recovery_binding_errors[key]=issue
                    try:
                        errors=getattr(sim,'_recovery_control_errors',None)
                        if isinstance(errors,list):errors.append((issue['stage'],issue['type'],issue['message']))
                    except Exception:pass
                    if capture is not None:
                        try:capture.note(issue['stage']+'.'+key,issue['type']+': '+issue['message'])
                        except Exception:pass
            if capture is not None:
                for key,item in actors.items():
                    if item.policy is None:continue
                    try:
                        setter=getattr(item.policy,'set_evidence_capture_enabled',None)
                        if callable(setter):
                            policy_capture_bindings.append((key,setter));setter(True)
                        elif getattr(item.spec,'behavior',{}).get('kind')=='pure_visual_role':
                            capture.note('bind_policy_capture.'+key,'role policy lacks capture switch')
                    except Exception as exc:capture.note('bind_policy_capture.'+key,type(exc).__name__+': '+str(exc))
                try:
                    capture_binder=getattr(sim,'set_evidence_capture',None)
                    if callable(capture_binder):capture_binder(capture,episode);capture_bound=True
                    else:capture.note('bind_control_capture','backend does not expose control capture')
                except Exception as exc:capture.note('bind_control_capture',type(exc).__name__+': '+str(exc))
            stage='world_reset';world=replace(sim.reset(spec.scene),episode_id=episode)
            if capture_actors and not recovery_binding_failed:
                try:
                    port=getattr(sim,'recovery_actor_bindings')
                    bindings=tuple(port())
                    if (len(bindings)!=len(actors) or any(not isinstance(row,tuple) or len(row)!=2
                            or not isinstance(row[0],str) or type(row[1]) is not int or row[1]<0 for row in bindings)
                            or {row[0] for row in bindings}!=set(actors)
                            or len({row[1] for row in bindings})!=len(bindings)):
                        raise ValueError('recovery actor bindings do not match episode')
                    recovery_bindings=bindings
                except Exception as exc:
                    recovery_bindings=None
                    if capture is not None:capture.note('recovery_actor_bindings',type(exc).__name__+': '+str(exc))
            while world.frame<0:
                capture_world(world)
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
                capture_world(world)
                if set(world.actors)!=set(actors) or set(world.feedback)!=set(actors):raise RuntimeError('participant missing from feedback')
                if world.time_ns!=frame*spec.clock.physics_step_ns:raise RuntimeError('world clock mismatch')
                for key,state in world.actors.items():
                    if state.availability!='live':raise RuntimeError('participant unavailable: '+key)
                applied={}
                for key,command in previous_commands.items():
                    if world.feedback[key].applied_command_id!=command.command_id:raise RuntimeError('control readback ID mismatch: '+key)
                    if key in previous_active and previous_active[key].intent.intent_id==command.intent_id:applied[key]=previous_active[key]
                stage='evaluate';result=evaluator.update(world,applied)
                capture_evaluation(world,result)
                if result.termination_reason and terminal_frame is None:
                    terminal_frame=frame;terminal_reason=result.termination_reason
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
                contexts={}
                for key,item in actors.items():
                    own_status=result.per_actor_status[key]
                    task=TaskView(key,item.spec.task.final_goal,item.spec.task.temporary_goals,own_status)
                    previous=previous_commands.get(key)
                    applied_intent_id=previous.intent_id if previous is not None else None
                    context=DecisionContext(key,frame,observations[key],features[key],beliefs[key],task,item.spec.preferences,
                                            world.feedback[key],active.get(key),plans.get(key),
                                            item.scheduler.snapshot() if item.scheduler else None,applied_intent_id)
                    contexts[key]=context
                    observe=getattr(item.policy,'observe_frame',None)
                    if observe is not None:
                        stage='action_memory.'+key
                        observe(context,episode_end=final)
                    capture_before(key,item,context,world,episode_end=final)
                called=set()
                if not final:
                    for key,item in actors.items():
                        own_status=result.per_actor_status[key]
                        context=contexts[key]
                        stage='behavior.'+key
                        if item.policy and (frame%spec.clock.behavior_period_frames==0 or own_status!=statuses[key]):
                            called.add(key)
                            decision=item.policy.decide(context);decisions[key]=decision;submit_intent(key,item,decision.proposed_intent,world)
                        if item.ego:
                            if isinstance(item.ego,SimLingoRecoveryProvider):
                                try:
                                    port=getattr(sim,'recovery_control_evidence',None)
                                    control_evidence=port(key,frame) if callable(port) else None
                                except Exception as exc:
                                    control_evidence=None
                                    if capture is not None:
                                        capture.note('recovery_control_evidence.'+key,type(exc).__name__+': '+str(exc))
                                actor_command=item.ego.command(context,expected_episode=episode,
                                                               previous_command=previous_commands.get(key),
                                                               control_evidence=control_evidence,
                                                               expected_batch_anchor=previous_batch_anchor)
                            else:
                                actor_command=item.ego.command(context)
                            if actor_command.control_mode=='trajectory' and actor_command.plan is not None and actor_command.direct_control is None:
                                plans[key]=actor_command.plan
                            elif actor_command.control_mode=='vehicle_control' and actor_command.direct_control is not None and actor_command.plan is None:
                                direct_controls[key]=actor_command.direct_control
                            else:
                                raise RuntimeError('invalid ego execution mode or payload')
                            if actor_command.evidence:ego_evidence[key]=actor_command.evidence
                            if key in recovery_binding_errors:
                                ego_evidence[key]=dict(actor_command.evidence,
                                                       recovery_control_binding_error=recovery_binding_errors[key])
                    stage='control'
                    commands=[direct_controls[key] if key in direct_controls else
                              item.executor.command(plans[key],world.feedback[key],frame) for key,item in actors.items()]
                    current_batch_anchor=None
                    if capture_actors and recovery_bindings is not None:
                        try:
                            recovery_batch_sequence+=1
                            native_ids=dict(recovery_bindings)
                            entries=tuple(RecoveryBatchEntry(index,command.actor_id,native_ids[command.actor_id],
                                              _recovery_canonical_sha256(command)) for index,command in enumerate(commands))
                            anchor=RecoveryBatchAnchor('recovery_batch_anchor.v1',episode,
                                f'{episode}:batch:{frame}:{recovery_batch_sequence}',frame,frame+1,entries)
                            _validate_recovery_batch_anchor(anchor,episode_id=episode,issued_frame=frame,
                                                            commands=tuple(commands),bindings=recovery_bindings)
                            sim.prepare_recovery_batch(anchor)
                            current_batch_anchor=anchor
                        except Exception as exc:
                            current_batch_anchor=None
                            if capture is not None:capture.note('prepare_recovery_batch',type(exc).__name__+': '+str(exc))
                    submission='unknown'
                    try:
                        sim.apply_batch(tuple(commands));submission='accepted'
                    finally:
                        if capture is not None:
                            for key,item in actors.items():
                                if item.scheduler:
                                    try:pending[key]=item.scheduler.snapshot()
                                    except Exception as exc:capture.note('after_scheduler.'+key,type(exc).__name__+': '+str(exc))
                            capture_after(world,decisions,called,pending,commands,submission)
                for key,item in actors.items():
                    if item.scheduler:pending[key]=item.scheduler.snapshot()
                if final:capture_after(world,decisions,called,pending,commands,'not_applicable')
                stage='record'
                recorder.write_frame(FrameRecord(world,observations,features,beliefs,decisions,pending,active,plans,tuple(commands),result,ego_evidence))
                statuses=dict(result.per_actor_status)
                if final:
                    capture_end(world,result,terminal_frame,terminal_reason)
                    break
                previous_commands={c.actor_id:c for c in commands};previous_active=dict(active)
                previous_batch_anchor=current_batch_anchor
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
            if capture is not None:
                for key,setter in policy_capture_bindings:
                    try:setter(False)
                    except Exception as exc:capture.note('unbind_policy_capture.'+key,type(exc).__name__+': '+str(exc))
            try:
                cleanup=sim.close()
                if cleanup.errors and fault is None:
                    fault={'stage':'cleanup','type':'CleanupError','message':'; '.join(cleanup.errors)}
            except Exception as exc:
                if fault is None:fault={'stage':'cleanup','type':type(exc).__name__,'message':str(exc)}
                else:fault['cleanup_error']=str(exc)
            if capture is not None:
                if fault is not None:capture.note('runtime_fault',fault.get('stage','unknown'))
                try:adapter_errors=iter(getattr(sim,'_evidence_capture_errors',()))
                except Exception as exc:
                    adapter_errors=iter(())
                    capture.note('read_adapter_capture_errors',type(exc).__name__+': '+str(exc))
                while True:
                    try:error=next(adapter_errors)
                    except StopIteration:break
                    except Exception as exc:
                        capture.note('read_adapter_capture_errors',type(exc).__name__+': '+str(exc))
                        break
                    try:capture.note(error.get('stage','adapter'),error.get('message','capture error'))
                    except Exception as exc:capture.note('read_adapter_capture_error',type(exc).__name__+': '+str(exc))
                if callable(capture_binder):
                    try:capture_binder(None,None)
                    except Exception as exc:capture.note('unbind_control_capture',type(exc).__name__+': '+str(exc))
                release_trace_guard()
                capture_manifest=capture.close()
        summary=evaluator.finish()
        artifacts=dict(summary.artifact_manifest,cleanup=cleanup,last_world_frame=world.frame if world else None,
                       steps='steps.jsonl',backend=spec.resources['backend'])
        if recovery_binding_errors:artifacts['recovery_control_binding_errors']=dict(recovery_binding_errors)
        if capture is not None:artifacts['evidence_capture']={'manifest':capture_manifest,'errors':tuple(capture.errors)}
        summary=replace(summary,episode_id=episode,fault=fault,frame_count=recorder.count,architecture_id=spec.architecture_id,
                        artifact_manifest=artifacts)
        if begun:
            try:recorder.finish(summary)
            except Exception as exc:
                finish_error={'stage':'finish_recording','type':type(exc).__name__,'message':str(exc)}
                if exc.__cause__ is not None:
                    finish_error['cause']={'type':type(exc.__cause__).__name__,'message':str(exc.__cause__)}
                try:guard_issue=getattr(recorder,'capture_guard_release_error',None)
                except Exception as guard_error:
                    guard_issue=None
                    try:guard_message=str(guard_error)
                    except Exception:guard_message='<exception message unavailable>'
                    finish_error['guard_release_error_read']={'type':type(guard_error).__name__,'message':guard_message}
                if guard_issue is not None:finish_error['guard_release_error']=guard_issue
                if summary.fault is None:summary=replace(summary,fault=finish_error)
                else:summary=replace(summary,fault=dict(summary.fault,finish_recording_error=finish_error))
        return summary
