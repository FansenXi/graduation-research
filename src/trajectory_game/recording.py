"""Ordered JSONL traces and per-episode manifests."""
from dataclasses import fields,is_dataclass
from collections.abc import Mapping
from pathlib import Path
import hashlib,json
import io
import math
import os
import stat
import sys
import time
import uuid
from contextlib import contextmanager, ExitStack
from .contracts import (PhysicalCapture, BeforeDecisionCapture, AfterDecisionCapture, SensorAvailabilityCapture,
                        ControlReadbackCapture, EvidenceCaptureManifest, SchedulerSubmissionCapture,
                        SchedulerSnapshot, BehaviorIntent, PendingIntent, DecisionRecord, ActionCandidate,
                        ActiveIntent, GoalSpec, DecisionContext, ExecutionFeedback, ActorState,
                        RoleModelImageCapture, RoleModelConsumptionCapture, M05RequestCapture,
                        EvaluationCapture, EpisodeCaptureEnd, TaskResult, FrameSeal, CaptureRunAnchor,
                        CaptureRunBinding, ReplayRunScope, RunSpec)
from .role_memory import OwnActionSnapshot,OwnActionEvent
__all__=['Recorder','EvidenceCaptureRecorder']

def _payload(value):
    if is_dataclass(value):return {f.name:_payload(getattr(value,f.name)) for f in fields(value)}
    if isinstance(value,Mapping):return {str(k):_payload(v) for k,v in value.items()}
    if isinstance(value,(tuple,list)):return [_payload(v) for v in value]
    return value

def _write(path,value):
    path.write_text(json.dumps(_payload(value),ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')


def _guard_release_issue(exc):
    try:message=str(exc)
    except Exception:message='<exception message unavailable>'
    return {'stage':'release_trace_start_guard','type':type(exc).__name__,'message':message}


class _TraceStartGuard:
    """Hold the actual trace root and match its steps file to the Recorder stream."""
    def __init__(self,recorder,expected_root):
        from .capture_verification import _reader_open_root,_reader_identity
        if (type(recorder) is not Recorder or recorder.stream is None or not isinstance(expected_root,str)
                or str(recorder.output)!=expected_root):raise ValueError('trace start recorder or path invalid')
        self._recorder=recorder;self._path=expected_root;self._pid=os.getpid();self._closed=False
        self._fd=_reader_open_root(expected_root)
        try:
            self._root_identity=_reader_identity(os.fstat(self._fd))
            self._steps_identity=_reader_identity(os.fstat(recorder.stream.fileno()))
            self._spec_bytes=self._verify()
        except BaseException:
            recorder._capture_guard_release_attempted=True
            try:os.close(self._fd)
            except Exception as exc:recorder._capture_guard_release_error=_guard_release_issue(exc)
            finally:self._closed=True
            raise

    def _verify(self):
        from .capture_verification import _reader_open_root,_reader_open_file,_reader_identity,_reader_signature
        if os.getpid()!=self._pid or self._closed:raise ValueError('trace start guard closed or cross-process')
        if (self._recorder.stream is None or _reader_identity(os.fstat(self._recorder.stream.fileno()))!=self._steps_identity
                or _reader_identity(os.fstat(self._fd))!=self._root_identity):
            raise ValueError('trace start held handle changed')
        reopened=_reader_open_root(self._path)
        try:
            if _reader_identity(os.fstat(reopened))!=self._root_identity:raise ValueError('trace start root path changed')
        finally:os.close(reopened)
        steps=_reader_open_file(self._fd,'steps.jsonl')
        try:
            if _reader_identity(os.fstat(steps))!=self._steps_identity:raise ValueError('trace start steps path changed')
        finally:os.close(steps)
        fd=_reader_open_file(self._fd,'resolved_run_spec.json')
        with os.fdopen(fd,'rb') as stream:
            before=os.fstat(stream.fileno());data=stream.read(16*1024*1024+1)
            if (len(data)>16*1024*1024 or len(data)!=before.st_size
                    or _reader_signature(before)!=_reader_signature(os.fstat(stream.fileno()))):
                raise ValueError('trace start RunSpec changed')
        return data

    def attest(self):
        data=self._verify()
        if data!=self._spec_bytes:raise ValueError('trace start RunSpec bytes changed')
        return {'root_path':self._path,'root_identity':dict(self._root_identity),
                'steps_identity':dict(self._steps_identity),'run_spec_bytes':data}

    def close(self):
        if self._closed:return
        if os.getpid()!=self._pid:raise ValueError('trace start guard close is cross-process')
        os.close(self._fd);self._closed=True


class Recorder:
    def __init__(self,output_path):
        self.output=Path(output_path);self.stream=None;self.last_frame=-1;self.count=0;self._frame_seal=None
        self._capture_guard=None
        self._capture_guard_release_attempted=False;self._capture_guard_release_error=None
    @property
    def capture_guard_release_error(self):
        return None if self._capture_guard_release_error is None else dict(self._capture_guard_release_error)
    def release_capture_start_guard(self):
        if self._capture_guard is None or self._capture_guard_release_attempted:return None
        self._capture_guard_release_attempted=True
        try:self._capture_guard.close()
        except Exception as exc:
            self._capture_guard_release_error=_guard_release_issue(exc)
            return dict(self._capture_guard_release_error)
        return None
    def begin(self,run_spec,source_manifest):
        self.output.mkdir(parents=True,exist_ok=False)
        _write(self.output/'resolved_run_spec.json',run_spec);_write(self.output/'source_manifest.json',source_manifest)
        self.stream=(self.output/'steps.jsonl').open('w',encoding='utf-8',newline='\n');self.count=0;self.last_frame=-1
    def prepare_capture_start(self,expected_root):
        if self._capture_guard is not None or self._frame_seal is not None or self._capture_guard_release_attempted:
            raise ValueError('trace start already prepared')
        guard=_TraceStartGuard(self,expected_root)
        self._capture_guard=guard
        return guard
    def write_frame(self,frame):
        if self.stream is None:raise RuntimeError('recorder not started')
        number=frame.world_frame.frame
        if number!=self.last_frame+1:raise ValueError('trace frame gap or duplicate')
        self.stream.write(json.dumps(_payload(frame),ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n')
        self.count+=1;self.last_frame=number
    def seal_frames(self,episode_id):
        """Seal actual Linux trace bytes while matching the recorder's open file."""
        from .capture_verification import (_reader_open_root,_reader_open_file,_reader_signature,
                                            _reader_identity,_json,decode_replay_frame)
        if (not isinstance(episode_id,str) or not episode_id or self.stream is None
                or self._frame_seal is not None or self.count<1):
            raise ValueError('trace cannot be sealed')
        if self._capture_guard is not None:self._capture_guard.attest()
        self.stream.flush();os.fsync(self.stream.fileno())
        writer_before=os.fstat(self.stream.fileno())
        root_fd=_reader_open_root(str(self.output))
        try:
            root_identity=_reader_identity(os.fstat(root_fd))
            steps_fd=_reader_open_file(root_fd,'steps.jsonl')
            with os.fdopen(steps_fd,'rb') as steps:
                before=os.fstat(steps.fileno())
                if _reader_identity(before)!=_reader_identity(writer_before):
                    raise ValueError('trace path and recorder stream differ')
                digest=hashlib.sha256();nbytes=0;rows=0
                while True:
                    line=steps.readline(16*1024*1024+1)
                    if not line:break
                    if len(line)>16*1024*1024 or not line.endswith(b'\n'):
                        raise ValueError('trace row truncated or too large')
                    row=decode_replay_frame(line)
                    if row.world_frame.episode_id!=episode_id or row.world_frame.frame!=rows:
                        raise ValueError('trace episode or frame sequence mismatch')
                    digest.update(line);nbytes+=len(line);rows+=1
                if (_reader_signature(before)!=_reader_signature(os.fstat(steps.fileno()))
                        or _reader_signature(writer_before)!=_reader_signature(os.fstat(self.stream.fileno()))
                        or nbytes!=before.st_size or rows!=self.count or self.last_frame!=rows-1):
                    raise ValueError('trace bytes, identity or frame count changed')
            spec_fd=_reader_open_file(root_fd,'resolved_run_spec.json')
            with os.fdopen(spec_fd,'rb') as source:
                before=os.fstat(source.fileno());spec=source.read(16*1024*1024+1)
                if (len(spec)>16*1024*1024 or len(spec)!=before.st_size
                        or _reader_signature(before)!=_reader_signature(os.fstat(source.fileno()))):
                    raise ValueError('trace RunSpec changed or exceeds size limit')
            resolved=_json(spec)
            if (not isinstance(resolved,dict) or not isinstance(resolved.get('episodes'),list)
                    or len(resolved['episodes'])!=1 or not isinstance(resolved['episodes'][0],dict)
                    or resolved['episodes'][0].get('episode_id')!=episode_id):
                raise ValueError('trace RunSpec episode mismatch')
            reopened=_reader_open_root(str(self.output))
            try:
                if _reader_identity(os.fstat(reopened))!=root_identity:
                    raise ValueError('trace root path changed')
            finally:os.close(reopened)
            seal=FrameSeal('frame_seal.v1',episode_id,'steps.jsonl',digest.hexdigest(),nbytes,rows,0,rows-1,
                           'resolved_run_spec.json',hashlib.sha256(spec).hexdigest())
            if self._capture_guard is not None:self._capture_guard.attest()
            self.stream.close();self.stream=None;self._frame_seal=seal
            return seal
        finally:os.close(root_fd)
    def finish(self,summary):
        try:
            if self.stream is not None:
                stream=self.stream
                try:
                    try:stream.flush()
                    except BaseException as flush_error:
                        try:stream.close()
                        except BaseException as close_error:raise flush_error from close_error
                        raise
                    else:stream.close()
                finally:self.stream=None
            release_error=self.release_capture_start_guard()
            data=_payload(summary);step_path=self.output/'steps.jsonl'
            if release_error is not None:data['artifact_manifest']['capture_guard_release_error']=release_error
            if step_path.is_file():
                digest = hashlib.sha256()
                with step_path.open('rb') as stream:
                    for block in iter(lambda: stream.read(1024 * 1024), b''):
                        digest.update(block)
                data['artifact_manifest'].update(steps_sha256=digest.hexdigest(),steps_rows=self.count)
            _write(self.output/'episode_summary.json',data)
        finally:
            self.release_capture_start_guard()


def _typed_control(value):
    if type(value) is bool:return {'type':'bool','value':value}
    if type(value) is int:return {'type':'int','value':value}
    if type(value) is float and math.isfinite(value):return {'type':'float','value':value}
    if isinstance(value,(tuple,list)):
        return {'type':'vector','length':len(value),'items':[_typed_control(item) for item in value]}
    raise ValueError('unsupported or nonfinite control value')


def _windows_handle_path(handle):
    import ctypes
    from ctypes import wintypes
    function=ctypes.WinDLL('kernel32',use_last_error=True).GetFinalPathNameByHandleW
    function.argtypes=(wintypes.HANDLE,wintypes.LPWSTR,wintypes.DWORD,wintypes.DWORD);function.restype=wintypes.DWORD
    length=function(handle,None,0,0)
    if not length:raise OSError(ctypes.get_last_error(),'capture handle path unavailable')
    buffer=ctypes.create_unicode_buffer(length+1);written=function(handle,buffer,len(buffer),0)
    if not written or written>=len(buffer):raise OSError(ctypes.get_last_error(),'capture handle path unavailable')
    # Keep the extended-length prefix returned by Windows, including for UNC paths.
    return Path(buffer.value)


def _capture_handle_path(stream):
    if os.name=='nt':
        import msvcrt
        return _windows_handle_path(msvcrt.get_osfhandle(stream.fileno()))
    if os.path.isdir('/proc/self/fd'):
        return Path(os.readlink('/proc/self/fd/'+str(stream.fileno()))).resolve(strict=True)
    raise OSError('capture handle path verification unavailable')


def _under(path,root):
    if os.name=='nt':
        import ntpath
        try:
            path=ntpath.normcase(ntpath.normpath(str(path)));root=ntpath.normcase(ntpath.normpath(str(root)))
            return ntpath.commonpath((path,root))==root
        except ValueError:return False
    try:path.relative_to(root);return True
    except ValueError:return False


def _capture_parts(path):
    if (not isinstance(path,str) or not path or '\\' in path or ':' in path or path.startswith('/')
            or any(p in ('','.','..') for p in path.split('/'))):
        raise ValueError('invalid capture relative path')
    return path.split('/')


def _windows_open_directory(path):
    """Lock a real directory against replacement for the duration of a write."""
    import ctypes
    from ctypes import wintypes
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    create=kernel.CreateFileW
    create.argtypes=(wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,
                     wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE);create.restype=wintypes.HANDLE
    # FILE_SHARE_DELETE is deliberately absent, so a locked ancestor cannot be replaced.
    handle=create(str(path),0x80,0x3,None,3,0x02200000,None)
    if handle==wintypes.HANDLE(-1).value:raise OSError(ctypes.get_last_error(),'cannot open capture directory')
    class Info(ctypes.Structure):
        _fields_=[('attributes',wintypes.DWORD),('creation',wintypes.FILETIME),('access',wintypes.FILETIME),
                  ('write',wintypes.FILETIME),('volume',wintypes.DWORD),('size_high',wintypes.DWORD),
                  ('size_low',wintypes.DWORD),('links',wintypes.DWORD),('index_high',wintypes.DWORD),('index_low',wintypes.DWORD)]
    info=Info();getinfo=kernel.GetFileInformationByHandle
    getinfo.argtypes=(wintypes.HANDLE,ctypes.POINTER(Info));getinfo.restype=wintypes.BOOL
    try:
        if not getinfo(handle,ctypes.byref(info)):raise OSError(ctypes.get_last_error(),'cannot inspect capture directory')
        if not info.attributes&0x10 or info.attributes&0x400:raise ValueError('capture directory is a reparse point')
        return handle,_windows_handle_path(handle)
    except Exception:
        _windows_close_handle(handle);raise


def _windows_close_handle(handle):
    import ctypes
    from ctypes import wintypes
    close=ctypes.WinDLL('kernel32',use_last_error=True).CloseHandle
    close.argtypes=(wintypes.HANDLE,);close.restype=wintypes.BOOL
    close(handle)


def _goal_ok(goal,actor):
    if (type(goal) is not GoalSpec or goal.owner_actor_id!=actor or not isinstance(goal.goal_ref,str) or not goal.goal_ref
            or not isinstance(goal.region,Mapping) or set(goal.region)!={'center_sl_m','radius_m'}):return False
    center=goal.region['center_sl_m'];radius=goal.region['radius_m']
    return (isinstance(center,tuple) and len(center)==2 and all(_finite_number(x) for x in center)
            and _finite_number(radius,nonnegative=True) and radius>0)


def _intent_ok(intent,actor,frame):
    try:
        if (type(intent) is not BehaviorIntent or intent.actor_id!=actor or not isinstance(intent.intent_id,str)
                or not intent.intent_id or type(intent.sequence) is not int or intent.sequence<0
                or type(intent.proposed_frame) is not int or intent.proposed_frame<0 or intent.proposed_frame>frame
                or not isinstance(intent.action,str) or not intent.action or not isinstance(intent.goal_ref,str) or not intent.goal_ref
                or not _finite_number(intent.desired_speed_mps,nonnegative=True)):return False
        goal=intent.goal_snapshot
        return goal is None or (_goal_ok(goal,actor) and goal.goal_ref==intent.goal_ref)
    except (TypeError,ValueError,AttributeError,OverflowError):return False


def _validate_scheduler(snapshot,actor,frame,*,before=False):
    if (type(snapshot) is not SchedulerSnapshot or snapshot.actor_id!=actor
            or type(snapshot.frame) is not int or snapshot.frame!=frame):
        raise ValueError('scheduler snapshot actor or frame mismatch')
    active=snapshot.active_intent
    if (type(active) is not ActiveIntent or not _intent_ok(active.intent,actor,frame) or type(active.activated_frame) is not int
            or not active.intent.proposed_frame<=active.activated_frame<=frame
            or (before and active.intent.sequence>0 and active.intent.proposed_frame>=frame)
            or type(active.age_frames) is not int or active.age_frames!=frame-active.activated_frame):
        raise ValueError('active intent actor or timing mismatch')
    seen_ids={active.intent.intent_id};seen_sequences={active.intent.sequence}
    for pending in snapshot.pending_intents:
        intent=pending.intent
        if (type(pending) is not PendingIntent or not _intent_ok(intent,actor,frame)
                or (before and intent.proposed_frame>=frame) or type(pending.eligible_frame) is not int
                or type(pending.delay_frames) is not int or pending.delay_frames<1
                or pending.eligible_frame<=frame or pending.eligible_frame<intent.proposed_frame+pending.delay_frames
                or intent.sequence<=active.intent.sequence or intent.intent_id in seen_ids or intent.sequence in seen_sequences):
            raise ValueError('pending intent actor or timing mismatch')
        seen_ids.add(intent.intent_id);seen_sequences.add(intent.sequence)


def _validate_role_context(context,actor,frame):
    if (type(context) is not DecisionContext or context.actor_id!=actor or type(context.frame) is not int or context.frame!=frame
            or type(context.own_feedback) is not ExecutionFeedback or type(context.own_feedback.own_state) is not ActorState
            or context.own_feedback.actor_id!=actor or type(context.own_feedback.frame) is not int
            or context.own_feedback.frame!=frame or context.own_feedback.own_state.actor_id!=actor
            or context.task.actor_id!=actor
            or any(not _goal_ok(goal,actor) for goal in (context.task.final_goal,*context.task.allowed_temporary_goals))):
        raise ValueError('cross-role or wrong-frame before capture')
    for value in (context.observation,context.features,context.belief):
        if value is not None and value.actor_id!=actor:raise ValueError('cross-role context')
    observation=context.observation
    if observation is not None:
        if (observation.own_state.actor_id!=actor or not observation.observed_frame<=observation.available_frame<=frame
                or any(not item.observed_frame<=item.available_frame<=frame for item in observation.observed_actors)
                or any(sample.own_state.actor_id!=actor or not sample.observed_frame<=sample.available_frame<=frame
                       or any(not item.observed_frame<=item.available_frame<=sample.available_frame
                              for item in sample.observed_actors) for sample in observation.history)):
            raise ValueError('cross-role or future observation')
    if context.features is not None and not context.features.data_frame<=context.features.available_frame<=frame:
        raise ValueError('future features')
    if context.belief is not None and context.belief.filter_frame>frame:raise ValueError('future belief')
    if context.scheduler_snapshot is not None:
        _validate_scheduler(context.scheduler_snapshot,actor,frame,before=True)
        if context.active_intent!=context.scheduler_snapshot.active_intent:raise ValueError('active scheduler state mismatch')
    if context.active_plan is not None and (context.active_plan.actor_id!=actor or context.active_plan.generated_frame>frame):
        raise ValueError('plan snapshot mismatch')


def _validate_decision(decision,actor,frame):
    if (type(decision) is not DecisionRecord or decision.actor_id!=actor or type(decision.frame) is not int
            or decision.frame!=frame or not _intent_ok(decision.proposed_intent,actor,frame)):
        raise ValueError('decision actor, frame or intent mismatch')
    if (not isinstance(decision.candidates,tuple) or not decision.candidates
            or any(type(candidate) is not ActionCandidate or not _goal_ok(candidate.goal,actor)
                   or not isinstance(candidate.candidate_id,str) or not candidate.candidate_id
                   or not _finite_number(candidate.desired_speed_mps,nonnegative=True) for candidate in decision.candidates)):
        raise ValueError('decision candidate or goal owner invalid')
    ids=[candidate.candidate_id for candidate in decision.candidates]
    if len(ids)!=len(set(ids)) or decision.selected_candidate_id not in ids:
        raise ValueError('decision selected candidate mismatch')


def _scheduler_delta(actor,frame,intent,before,after):
    try:
        if not _intent_ok(intent,actor,frame):raise ValueError('submitted intent invalid')
        _validate_scheduler(before,actor,frame,before=True)
        _validate_scheduler(after,actor,frame)
        if before.active_intent!=after.active_intent:raise ValueError('active intent changed during submit')
        maximum=max([before.active_intent.intent.sequence]+[p.intent.sequence for p in before.pending_intents])
        if before==after and intent.sequence<=maximum:return 'no_op',None,None
        if (intent.sequence>maximum and len(after.pending_intents)==len(before.pending_intents)+1
                and after.pending_intents[:-1]==before.pending_intents
                and after.pending_intents[-1].intent==intent):
            added=after.pending_intents[-1]
            if added.eligible_frame==frame+added.delay_frames:return 'accepted',added.eligible_frame,None
        raise ValueError('scheduler delta is ambiguous')
    except (ValueError,TypeError,AttributeError,OverflowError) as exc:
        return 'unknown',None,str(exc)


def _finite_number(value,*,nonnegative=False):
    try:
        return (isinstance(value,(int,float)) and not isinstance(value,bool) and math.isfinite(value)
                and (not nonnegative or value>=0))
    except (OverflowError,ValueError,TypeError):return False


def _readback_pair(first,motion,start,end):
    return ((first is None and motion is None) or
            (type(first) is int and type(motion) is int and start<=first<=motion<=end))


def _validate_role_memory(memory,actor,frame,context,*,episode_end=False):
    if type(episode_end) is not bool:raise ValueError('episode-end flag invalid')
    if (not isinstance(memory,Mapping) or set(memory)!={'schema_version','actor_id','frame','current','history','recent_choices'}
            or memory['schema_version']!='own_action_memory.v1' or memory['actor_id']!=actor
            or type(memory['frame']) is not int or memory['frame']!=frame):
        raise ValueError('role memory wrapper invalid')
    current,history,choices=memory['current'],memory['history'],memory['recent_choices']
    if (type(current) is not OwnActionSnapshot or current.actor_id!=actor or type(current.frame) is not int or current.frame!=frame
            or type(current.proposed_frame) is not int or type(current.activated_frame) is not int
            or not 0<=current.proposed_frame<=current.activated_frame<=frame
            or current.goal_owner_actor_id not in (None,actor) or context.scheduler_snapshot is None):
        raise ValueError('current role memory actor or goal mismatch')
    scheduler=context.scheduler_snapshot
    _validate_scheduler(scheduler,actor,frame,before=True)
    active=scheduler.active_intent
    if (current.active_intent_id!=active.intent.intent_id or current.action!=active.intent.action
            or current.goal_ref!=active.intent.goal_ref or current.proposed_frame!=active.intent.proposed_frame
            or current.activated_frame!=active.activated_frame):raise ValueError('role memory active intent mismatch')
    goal=active.intent.goal_snapshot
    if goal is None:
        goal=next((item for item in (context.task.final_goal,*context.task.allowed_temporary_goals)
                   if item.goal_ref==active.intent.goal_ref),None)
    owner=goal.owner_actor_id if goal is not None else None
    phase=context.active_plan.phase if context.active_plan is not None else None
    velocity=context.own_feedback.own_state.velocity_sl_m
    if (owner not in (None,actor) or current.goal_owner_actor_id!=owner or current.motion_phase!=phase
            or abs(current.speed_mps-math.hypot(*velocity))>1e-5):
        raise ValueError('role memory goal, phase or own speed mismatch')
    if (not _finite_number(current.time_s,nonnegative=True) or not _finite_number(current.elapsed_s,nonnegative=True)
            or not _finite_number(current.speed_mps,nonnegative=True)
            or any(x is not None and not _finite_number(x,nonnegative=True)
                   for x in (current.distance_to_goal_m,current.goal_radius_m))
            or (current.arrived is not None and type(current.arrived) is not bool)
            or current.status not in ('blocked','awaiting_control','stopped','decelerating','arrived','goal_unknown','executing')
            or current.origin not in ('initialization','policy_submission')
            or (current.origin=='initialization' and (current.proposed_frame!=0 or current.activated_frame!=0))
            or (current.origin=='policy_submission' and current.proposed_frame>=current.activated_frame)
            or not _readback_pair(current.active_first_control_readback_frame,current.active_first_motion_feedback_frame,
                                  current.activated_frame,frame)):
        raise ValueError('role memory current fields invalid')
    pending=current.pending_intents
    if not isinstance(pending,tuple) or len(pending)!=len(scheduler.pending_intents):
        raise ValueError('role memory pending count mismatch')
    for value,expected in zip(pending,scheduler.pending_intents):
        if (not isinstance(value,Mapping) or set(value)!={'actor_id','intent_id','action','proposed_frame','eligible_frame','remaining_s'}
                or value['actor_id']!=actor or value['intent_id']!=expected.intent.intent_id
                or value['action']!=expected.intent.action or value['proposed_frame']!=expected.intent.proposed_frame
                or type(value['proposed_frame']) is not int or type(value['eligible_frame']) is not int
                or value['eligible_frame']!=expected.eligible_frame or not _finite_number(value['remaining_s'],nonnegative=True)):
            raise ValueError('role memory pending mismatch')
    if not isinstance(history,tuple) or len(history)>5:raise ValueError('role memory history invalid')
    previous_end=-1;last_seen_activation=-1;all_ids=set()
    activation_keys={'intent_id','origin','proposed_frame','activated_frame','first_control_readback_frame','first_motion_feedback_frame'}
    for event in history:
        if (type(event) is not OwnActionEvent or event.actor_id!=actor or event.goal_owner_actor_id not in (None,actor)
                or type(event.proposed_frame) is not int or type(event.activated_frame) is not int
                or type(event.ended_frame) is not int or not 0<=event.proposed_frame<=event.activated_frame<=event.ended_frame<=frame
                or event.activated_frame<previous_end or event.activated_frame<=last_seen_activation
                or not _finite_number(event.activated_s,nonnegative=True)
                or not _finite_number(event.duration_s,nonnegative=True) or not _finite_number(event.ended_s,nonnegative=True)
                or event.ended_s>current.time_s or not _finite_number(event.desired_speed_mps,nonnegative=True)
                or event.origin not in ('initialization','policy_submission')
                or (event.origin=='initialization' and (event.proposed_frame!=0 or event.activated_frame!=0))
                or (event.origin=='policy_submission' and event.proposed_frame>=event.activated_frame)
                or event.status not in ('blocked','awaiting_control','stopped','decelerating','arrived','goal_unknown','executing')
                or event.end_status not in ('stopped','arrived','blocked','interrupted','episode_end')
                or not _readback_pair(event.first_control_readback_frame,event.first_motion_feedback_frame,
                                      event.activated_frame,event.ended_frame)):
            raise ValueError('role memory history actor or timing invalid')
        previous_end=event.ended_frame
        if (not isinstance(event.intent_ids,tuple) or not event.intent_ids or len(set(event.intent_ids))!=len(event.intent_ids)
                or any(not isinstance(x,str) or not x for x in event.intent_ids)
                or not isinstance(event.intent_activations,tuple) or len(event.intent_activations)!=len(event.intent_ids)):
            raise ValueError('role memory intent history invalid')
        ids=[];last_activation=event.activated_frame-1
        for activation in event.intent_activations:
            if (not isinstance(activation,Mapping) or set(activation)!=activation_keys
                    or activation['origin'] not in ('initialization','policy_submission')
                    or type(activation['proposed_frame']) is not int or type(activation['activated_frame']) is not int
                    or not 0<=activation['proposed_frame']<=activation['activated_frame']<=event.ended_frame
                    or activation['activated_frame']<=last_activation
                    or (activation['origin']=='policy_submission' and activation['proposed_frame']>=activation['activated_frame'])
                    or (activation['origin']=='initialization' and (activation['proposed_frame']!=0 or activation['activated_frame']!=0))
                    or not isinstance(activation['intent_id'],str) or not activation['intent_id'] or activation['intent_id'] in all_ids
                    or not _readback_pair(activation['first_control_readback_frame'],activation['first_motion_feedback_frame'],
                                          activation['activated_frame'],event.ended_frame)):
                raise ValueError('role memory activation invalid')
            ids.append(activation['intent_id']);all_ids.add(activation['intent_id']);last_activation=activation['activated_frame']
        first=event.intent_activations[0]
        if (tuple(ids)!=event.intent_ids or first['origin']!=event.origin or first['proposed_frame']!=event.proposed_frame
                or first['activated_frame']!=event.activated_frame):raise ValueError('role memory activation identity mismatch')
        last_seen_activation=last_activation
    closed_current=False
    if history:
        last=history[-1];activation=last.intent_activations[-1]
        expected_end=current.status if current.status in ('stopped','arrived','blocked') else 'episode_end'
        closed_current=(episode_end and last_seen_activation==current.activated_frame and last.ended_frame==frame
                        and context.task.own_task_status in ('complete','terminated')
                        and last.intent_ids[-1]==current.active_intent_id and last.action==current.action
                        and last.goal_ref==current.goal_ref and last.status==current.status
                        and last.goal_owner_actor_id==current.goal_owner_actor_id and last.end_status==expected_end
                        and activation['proposed_frame']==current.proposed_frame and activation['origin']==current.origin
                        and activation['first_control_readback_frame']==current.active_first_control_readback_frame
                        and activation['first_motion_feedback_frame']==current.active_first_motion_feedback_frame)
        if ((last_seen_activation>=current.activated_frame or last.ended_frame>current.activated_frame)
                and not closed_current):raise ValueError('role memory history overlaps current activation')
    if episode_end and not closed_current:raise ValueError('final role memory lacks the closed current event')
    if not isinstance(choices,tuple) or len(choices)>5:raise ValueError('role memory choices invalid')
    prior=-1
    for choice in choices:
        if (not isinstance(choice,Mapping) or set(choice)!={'frame','action'} or type(choice['frame']) is not int
                or not prior<choice['frame']<frame or not isinstance(choice['action'],str) or not choice['action']):
            raise ValueError('role memory choice timing or structure invalid')
        prior=choice['frame']


def _typed_fields(values):
    if not isinstance(values,Mapping) or any(not isinstance(k,str) or not k for k in values):
        raise ValueError('control fields must be a named mapping')
    return {key:_typed_control(value) for key,value in values.items()}


def _same_control(expected,actual):
    if type(expected) is bool or type(actual) is bool:
        return type(expected) is bool and type(actual) is bool and expected == actual
    if type(expected) is int or type(actual) is int:
        return type(expected) is int and type(actual) is int and expected == actual
    if type(expected) is float or type(actual) is float:
        return (type(expected) is float and type(actual) is float and math.isfinite(expected)
                and math.isfinite(actual) and abs(expected-actual) <= 1e-5)
    if isinstance(expected,(tuple,list)) and isinstance(actual,(tuple,list)):
        return len(expected)==len(actual) and all(_same_control(a,b) for a,b in zip(expected,actual))
    return False


def _compare_control(command,snapshot):
    if snapshot.status == 'not_applicable':
        return {'status':'not_applicable' if command is None and snapshot.frame<=0 else 'mismatch','fields':{}}
    if (snapshot.status != 'available' or command is None or snapshot.command_id_origin == 'unknown'
            or snapshot.control_values is None):
        return {'status':'unavailable','fields':{},'reason':'missing command, source or actual values'}
    if (command.actor_id != snapshot.actor_id or command.command_id != snapshot.attributed_command_id
            or command.issued_frame != snapshot.frame-1 or command.apply_frame != snapshot.frame
            or command.valid_through_frame != snapshot.frame
            or command.control_type != snapshot.control_type):
        return {'status':'mismatch','fields':{},'reason':'command identity, frame or type mismatch'}
    expected,actual = command.control_values,snapshot.control_values
    if not expected:return {'status':'unavailable','fields':{},'reason':'empty command control'}
    origins={}
    if snapshot.control_type=='walker':
        conv=snapshot.conversion;world=actual.get('direction_world_xyz');road=actual.get('direction_sl')
        def vector(value,n):
            return isinstance(value,(tuple,list)) and len(value)==n and all(_finite_number(x) for x in value)
        if (not isinstance(conv,Mapping) or set(conv)!={'frame_id','axis_s_world_xy','axis_l_world_xy'}
                or conv['frame_id']!='road_s_l_right_v1' or not vector(conv['axis_s_world_xy'],2)
                or not vector(conv['axis_l_world_xy'],2) or not vector(world,3) or not vector(road,2)):
            return {'status':'unavailable','fields':{},'reason':'walker raw direction or axes unavailable'}
        s,l=conv['axis_s_world_xy'],conv['axis_l_world_xy']
        if (abs(math.hypot(*s)-1)>1e-6 or abs(math.hypot(*l)-1)>1e-6
                or abs(s[0]*l[0]+s[1]*l[1])>1e-6 or abs(s[0]*l[1]-s[1]*l[0]-1)>1e-6
                or math.dist((world[0]*s[0]+world[1]*s[1],world[0]*l[0]+world[1]*l[1]),road)>1e-5):
            return {'status':'mismatch','fields':{},'reason':'walker direction and recorded axes disagree'}
        origins={'direction_world_xyz':'carla_get_control','direction_sl':'world_axes_projection',
                 'heading_rad':'atan2_direction_sl_periodic'}
    fields = {}
    for name,value in expected.items():
        if name=='heading_rad' and snapshot.control_type=='walker':
            if (not _finite_number(value) or math.hypot(*road)<1e-9):fields[name]='unavailable'
            else:fields[name]='matched_periodic_derived' if abs(math.remainder(value-math.atan2(road[1],road[0]),2*math.pi))<=1e-5 else 'mismatch'
        elif name not in actual:
            fields[name] = 'unavailable'
        elif name == 'gear' and expected.get('manual_gear_shift') is False and actual.get('manual_gear_shift') is False:
            fields[name] = ('matched_auto_gear' if type(value) is int and type(actual[name]) is int
                            and value >= 0 and actual[name] > 0 else 'mismatch')
        else:
            fields[name] = 'matched' if _same_control(value,actual[name]) else 'mismatch'
    status = ('mismatch' if 'mismatch' in fields.values() else
              'unavailable' if 'unavailable' in fields.values() else 'matched')
    return {'status':status,'fields':fields,'field_origins':origins}


def _sha256_value(value):
    return isinstance(value,str) and len(value)==64 and all(c in '0123456789abcdef' for c in value)


def _m05_project(value,allowed_types=()):
    if is_dataclass(value):
        if type(value) not in allowed_types:raise ValueError('unexpected M05 request dataclass')
        return {field.name:_m05_project(getattr(value,field.name),allowed_types) for field in fields(value)}
    if isinstance(value,Mapping):
        if any(not isinstance(key,str) for key in value):raise ValueError('M05 request keys must be strings')
        return {key:_m05_project(child,allowed_types) for key,child in value.items()}
    if isinstance(value,(tuple,list)):return [_m05_project(child,allowed_types) for child in value]
    if value is None or type(value) in (bool,int,str):return value
    if type(value) is float and math.isfinite(value):return value
    raise ValueError('M05 request value is not finite JSON')


def _m05_canonical(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode('utf-8')


def _m05_request_fields(request,actor,frame,*,role_config=None):
    keys={'actor_id','frame','own_state','final_goal','candidates','recent_choices','history_frames','stride_frames',
          'attention_lag_frames','action_contract','own_action_state','executed_action_history',
          'm05_arm','m05_history','m05_initialization_status'}
    if (not isinstance(request,dict) or set(request)!=keys or not isinstance(actor,str) or not actor
            or type(frame) is not int or frame<0 or request['actor_id']!=actor
            or type(request['frame']) is not int or request['frame']!=frame):
        raise ValueError('M05 request identity or fields invalid')
    arm=request['m05_arm']
    if arm not in ('A','B','C','D','E','F'):raise ValueError('M05 arm invalid')
    enabled=None
    if role_config is not None:
        if not isinstance(role_config,Mapping) or set(role_config)!={'memory_mode','m05_arm','enabled_actions'}:
            raise ValueError('M05 role configuration fields invalid')
        enabled=role_config['enabled_actions']
        if (role_config['memory_mode']!='m05' or role_config['m05_arm']!=arm or not isinstance(enabled,(tuple,list))
                or len(enabled)!=len(set(enabled)) or not {'PROCEED','STOP'}<=set(enabled)
                or not set(enabled)<={'PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT'}):
            raise ValueError('M05 role configuration mismatch')
    def vector(value):return isinstance(value,list) and len(value)==2 and all(_finite_number(x) for x in value)
    def goal(value):
        if (not isinstance(value,dict) or set(value)!={'goal_ref','owner_actor_id','region','kind'}
                or value['owner_actor_id']!=actor or not isinstance(value['goal_ref'],str) or not value['goal_ref']
                or value['kind'] not in ('final','temporary') or not isinstance(value['region'],dict)
                or set(value['region'])!={'center_sl_m','radius_m'} or not vector(value['region']['center_sl_m'])
                or not _finite_number(value['region']['radius_m']) or value['region']['radius_m']<=0):
            raise ValueError('M05 goal owner or geometry invalid')
    state=request['own_state']
    if (not isinstance(state,dict) or set(state)!={'actor_id','position_sl_m','velocity_sl_m','body_heading_rad',
            'motion_heading_rad','box_vertices_sl_m','availability'} or state['actor_id']!=actor
            or not vector(state['position_sl_m']) or not vector(state['velocity_sl_m'])
            or not _finite_number(state['body_heading_rad'])
            or (state['motion_heading_rad'] is not None and not _finite_number(state['motion_heading_rad']))
            or not isinstance(state['box_vertices_sl_m'],list) or any(not vector(x) for x in state['box_vertices_sl_m'])
            or not isinstance(state['availability'],str) or not state['availability']):
        raise ValueError('M05 own state invalid')
    goal(request['final_goal'])
    if request['final_goal']['kind']!='final':raise ValueError('M05 final goal kind invalid')
    candidates=request['candidates'];actions=[];ids=[]
    if not isinstance(candidates,list) or not candidates:raise ValueError('M05 candidates missing')
    for item in candidates:
        if (not isinstance(item,dict) or set(item)!={'candidate_id','action','goal','desired_speed_mps'}
                or not isinstance(item['candidate_id'],str) or not item['candidate_id']
                or item['action'] not in ('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                or not _finite_number(item['desired_speed_mps'],nonnegative=True)):
            raise ValueError('M05 candidate fields invalid')
        goal(item['goal']);actions.append(item['action']);ids.append(item['candidate_id'])
        if item['action'] in ('PROCEED','STOP') and item['goal']!=request['final_goal']:
            raise ValueError('M05 final-goal candidate mismatch')
        if item['action'] in ('RETREAT','SIDE_LEFT','SIDE_RIGHT') and item['goal']['kind']!='temporary':
            raise ValueError('M05 temporary-goal candidate mismatch')
    if len(set(actions))!=len(actions) or len(set(ids))!=len(ids):raise ValueError('M05 candidate identity duplicate')
    if enabled is not None:
        expected=[x for x in ('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                  if x in enabled and (x!='RETREAT' or x in actions)]
        if actions!=expected:raise ValueError('M05 candidate order or enabled actions mismatch')
    if (request['recent_choices']!=[] or request['executed_action_history']!=[]
            or any(type(request[key]) is not int for key in ('history_frames','stride_frames','attention_lag_frames'))
            or request['history_frames']<1 or not 1<=request['stride_frames']<=request['history_frames']
            or request['attention_lag_frames']<0):raise ValueError('M05 history window invalid')
    contract=request['action_contract']
    keys={'physics_step_s','next_periodic_query_frame','reaction_delay_frames_range','control_application_lag_frames',
          'maximum_speed_mps','acceleration_limit_mps2','deceleration_limit_mps2','turn_rate_limit_radps'}
    if not isinstance(contract,dict) or set(contract)!=keys:raise ValueError('M05 action contract fields invalid')
    step=contract['physics_step_s'];delay=contract['reaction_delay_frames_range']
    if (not _finite_number(step) or step<=0 or type(contract['next_periodic_query_frame']) is not int
            or contract['next_periodic_query_frame']<=frame or type(contract['control_application_lag_frames']) is not int
            or contract['control_application_lag_frames']<0 or not isinstance(delay,list) or len(delay)!=2
            or any(type(x) is not int or x<1 for x in delay) or delay[0]>delay[1]
            or any(not _finite_number(contract[x],nonnegative=True) for x in
                   ('maximum_speed_mps','acceleration_limit_mps2','deceleration_limit_mps2','turn_rate_limit_radps'))):
        raise ValueError('M05 action contract values invalid')
    own=request['own_action_state']
    if (arm=='A')!=(own is None):raise ValueError('M05 own action state and arm disagree')
    if own is not None:
        own_keys={field.name for field in fields(OwnActionSnapshot)}
        if (not isinstance(own,dict) or set(own)!=own_keys or own['actor_id']!=actor
                or type(own['frame']) is not int or own['frame']!=frame):
            raise ValueError('M05 own action snapshot identity invalid')
        proposed=own['proposed_frame'];activated=own['activated_frame']
        if (type(proposed) is not int or type(activated) is not int or not 0<=proposed<=activated<=frame
                or own['origin'] not in ('initialization','policy_submission')
                or (own['origin']=='initialization' and (proposed!=0 or activated!=0))
                or (own['origin']=='policy_submission' and proposed>=activated)
                or own['goal_owner_actor_id'] not in (None,actor)
                or not _finite_number(own['time_s'],nonnegative=True) or abs(own['time_s']-frame*step)>1e-9
                or not _finite_number(own['elapsed_s'],nonnegative=True) or abs(own['elapsed_s']-(frame-activated)*step)>1e-9
                or not _finite_number(own['speed_mps'],nonnegative=True)
                or abs(own['speed_mps']-math.hypot(*state['velocity_sl_m']))>1e-5
                or any(own[x] is not None and not _finite_number(own[x],nonnegative=True)
                       for x in ('distance_to_goal_m','goal_radius_m'))
                or (own['arrived'] is not None and type(own['arrived']) is not bool)
                or own['status'] not in ('blocked','awaiting_control','stopped','decelerating','arrived','goal_unknown','executing')
                or not _readback_pair(own['active_first_control_readback_frame'],own['active_first_motion_feedback_frame'],activated,frame)
                or own['action'] not in ('WAIT','PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                or any(not isinstance(own[x],str) or not own[x] for x in ('active_intent_id','goal_ref'))
                or (own['motion_phase'] is not None and (not isinstance(own['motion_phase'],str) or not own['motion_phase']))
                or (own['applied_intent_id'] is not None and (not isinstance(own['applied_intent_id'],str) or not own['applied_intent_id']))):
            raise ValueError('M05 own action snapshot fields invalid')
        pending=own['pending_intents'];pending_ids=set()
        if not isinstance(pending,list):raise ValueError('M05 pending intents invalid')
        for item in pending:
            if (not isinstance(item,dict) or set(item)!={'actor_id','intent_id','action','proposed_frame','eligible_frame','remaining_s'}
                    or item['actor_id']!=actor or not isinstance(item['intent_id'],str) or not item['intent_id']
                    or item['intent_id'] in pending_ids
                    or item['action'] not in ('WAIT','PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                    or type(item['proposed_frame']) is not int or not 0<=item['proposed_frame']<frame
                    or type(item['eligible_frame']) is not int or item['eligible_frame']<=frame
                    or not _finite_number(item['remaining_s'],nonnegative=True)
                    or abs(item['remaining_s']-(item['eligible_frame']-frame)*step)>1e-9):
                raise ValueError('M05 pending intent invalid')
            pending_ids.add(item['intent_id'])
    history=request['m05_history'];status=request['m05_initialization_status']
    if (not isinstance(history,list) or len(history)>(6 if arm=='F' else 5) or (arm in ('A','B') and history)
            or (arm in ('A','B','C','D') and status is not None)
            or (arm in ('E','F') and status not in ('active','completed','unknown'))
            or (arm=='F' and status=='unknown') or (arm in ('E','F') and status=='active' and history)):
        raise ValueError('M05 group history or initialization invalid')
    origins={'C':('query',),'D':('query',),'E':('activation',),'F':('activation','initialization')}
    previous=-1;initial=0
    for item in history:
        if (not isinstance(item,dict) or set(item)!={'action','frame','origin'} or item['origin'] not in origins.get(arm,())
                or item['action'] not in ('WAIT','PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                or type(item['frame']) is not int or not previous<item['frame']<frame
                or (item['origin']=='query' and (item['action']=='WAIT' or (enabled is not None and item['action'] not in enabled)))):
            raise ValueError('M05 history item invalid')
        previous=item['frame']
        if item['origin']=='initialization':
            initial+=1
            if item['frame']!=0 or item['action']!='WAIT':raise ValueError('M05 initialization event invalid')
    if arm=='D' and any(a['action']==b['action'] for a,b in zip(history,history[1:])):
        raise ValueError('M05 deduplicated history invalid')
    if arm=='F' and initial!=(1 if status=='completed' else 0):raise ValueError('M05 initialization history mismatch')
    if own is not None and arm in ('E','F') and own['origin']=='initialization' and status!='active':
        raise ValueError('M05 current initialization state mismatch')
    return tuple(actions)


def _freeze_m05_request(request,episode_id,actor,frame,role_config):
    from .role_vision import M05PureVisualDecisionRequest
    if (type(request) is not M05PureVisualDecisionRequest or not is_dataclass(request)
            or not getattr(type(request),'__dataclass_params__').frozen):raise ValueError('M05 request type invalid')
    if not isinstance(episode_id,str) or not episode_id:raise ValueError('M05 episode invalid')
    own=request.own_action_state
    if own is not None and type(own) is not OwnActionSnapshot:raise ValueError('M05 own action type invalid')
    if type(request.own_state) is not ActorState or type(request.final_goal) is not GoalSpec:
        raise ValueError('M05 own state or goal type invalid')
    if not isinstance(request.candidates,tuple) or any(type(x) is not ActionCandidate or type(x.goal) is not GoalSpec for x in request.candidates):
        raise ValueError('M05 candidate type invalid')
    projected=_m05_project(request,(type(request),ActorState,GoalSpec,ActionCandidate,OwnActionSnapshot))
    _m05_request_fields(projected,actor,frame,role_config=role_config)
    return M05RequestCapture('m05_request_capture.v1',episode_id,actor,frame,
                             hashlib.sha256(_m05_canonical(projected)).hexdigest(),projected)


def _role_model_metadata(snapshot):
    """Validate the registered v1 shape; return gaps for evidence known to be absent."""
    resources=snapshot.resources;generation=snapshot.generation;gaps=[]
    expected={'model_id','revision','weight_sha256','weight_sha256_pre','weight_sha256_post','weight_evidence_status',
              'tokenizer_files_sha256','model_code_base',
              'tokenizer_code_base','model_code_sha256','tokenizer_code_sha256','loaded_code_paths',
              'unresolved_code_modules','code_evidence_status','versions'}
    if not isinstance(resources,Mapping) or set(resources)!=expected:raise ValueError('model resource fields invalid')
    for key in ('model_id','revision','model_code_base','tokenizer_code_base'):
        value=resources[key]
        if value is None:gaps.append(key+' unavailable')
        elif not isinstance(value,str) or not value:raise ValueError('model resource value invalid')
        elif key.endswith('_base') and not os.path.isabs(value):raise ValueError('code base must be absolute')
    for key in ('weight_sha256','weight_sha256_pre','weight_sha256_post'):
        if resources[key] is None:gaps.append(key+' unavailable')
        elif not _sha256_value(resources[key]):raise ValueError('model weight hash invalid')
    pre=resources['weight_sha256_pre'];post=resources['weight_sha256_post'];weight=resources['weight_sha256']
    weight_status=resources['weight_evidence_status']
    if weight_status=='pre_post_file_match':
        if pre is None or pre!=post or weight!=pre:raise ValueError('weight pre/post match inconsistent')
    elif weight_status=='changed':
        if pre is None or post is None or pre==post or weight!=pre:raise ValueError('weight change evidence inconsistent')
        gaps.append('weight file changed during model load')
    elif weight_status=='unavailable':gaps.append('weight pre/post evidence unavailable')
    else:raise ValueError('weight evidence status invalid')
    gaps.append('actual loaded weight bytes not directly captured')
    if resources['code_evidence_status'] not in ('post_load_file_only','unresolved','unavailable'):
        raise ValueError('code evidence status invalid')
    gaps.append('actual executed code bytes not directly captured')
    versions=resources['versions']
    if not isinstance(versions,Mapping) or set(versions)!={'python','torch','transformers','Pillow','numpy','torch_cuda'}:
        raise ValueError('model versions invalid')
    for key,value in versions.items():
        if value is None:gaps.append('version '+key+' unavailable')
        elif not isinstance(value,str) or not value:raise ValueError('model version invalid')
    paths=resources['loaded_code_paths'];unresolved=resources['unresolved_code_modules']
    if (not isinstance(paths,Mapping) or set(paths)!={'model','tokenizer'} or not isinstance(unresolved,Mapping)
            or set(unresolved)!={'model','tokenizer'}):raise ValueError('loaded code metadata invalid')
    for key in ('tokenizer_files_sha256','model_code_sha256','tokenizer_code_sha256'):
        values=resources[key]
        if values is None:gaps.append(key+' unavailable');continue
        if not isinstance(values,Mapping):raise ValueError('model file hashes invalid')
        if not values:gaps.append(key+' empty')
        for name,digest in values.items():
            _capture_parts(name)
            if digest is None:gaps.append(key+' '+name+' unavailable')
            elif not _sha256_value(digest):raise ValueError('model file hash invalid')
    for owner in ('model','tokenizer'):
        file_paths=paths[owner];missing=unresolved[owner];hashes=resources[owner+'_code_sha256']
        if not isinstance(file_paths,Mapping) or not isinstance(missing,tuple) or any(not isinstance(x,str) or not x for x in missing):
            raise ValueError('loaded code file metadata invalid')
        if missing:gaps.append(owner+' code modules unresolved')
        if not file_paths:gaps.append(owner+' loaded code paths unavailable')
        if hashes is not None and set(file_paths)!=set(hashes):raise ValueError('loaded code paths and hashes differ')
        base=resources[owner+'_code_base']
        for name,path in file_paths.items():
            _capture_parts(name)
            if path is None:gaps.append(owner+' loaded code path unavailable');continue
            if not isinstance(path,str) or not os.path.isabs(path):raise ValueError('loaded code path must be absolute')
            if base is not None and os.path.normcase(os.path.normpath(path))!=os.path.normcase(os.path.normpath(os.path.join(base,*name.split('/')))):
                raise ValueError('loaded code path does not match its base and relative name')
    expected={'candidate_actions','memory_mode','max_new_tokens','do_sample','grammar','preprocessing','capture_timing_ms'}
    if snapshot.schema_version=='role_model_consumption_capture.v2':expected.add('m05_arm')
    if not isinstance(generation,Mapping) or set(generation)!=expected:raise ValueError('model generation fields invalid')
    actions=generation['candidate_actions']
    mode=generation['memory_mode']
    if (not isinstance(actions,tuple) or not actions or any(not isinstance(x,str) or not x for x in actions)
            or len(actions)!=len(set(actions))
            or (snapshot.schema_version=='role_model_consumption_capture.v1' and mode not in ('none','recent','executed'))
            or (snapshot.schema_version=='role_model_consumption_capture.v2' and
                (mode!='m05' or generation['m05_arm'] not in ('A','B','C','D','E','F')))
            or type(generation['max_new_tokens']) is not int or generation['max_new_tokens']<1
            or generation['do_sample'] is not False or generation['grammar']!='finite_json_actions.v1'):
        raise ValueError('model generation settings invalid')
    if snapshot.action is not None and snapshot.action not in actions:raise ValueError('model action outside candidates')
    preprocessing={'color_mode':'RGB','resize':(448,448),'resampling':'bicubic','layout':'CHW','dtype':'bfloat16',
                   'divisor':255.0,'mean':(.485,.456,.406),'std':(.229,.224,.225)}
    if generation['preprocessing']!=preprocessing:raise ValueError('model preprocessing metadata invalid')
    timing=generation['capture_timing_ms']
    if not isinstance(timing,Mapping) or set(timing)!={'image_encoding','tensor_copy','token_observation'}:
        raise ValueError('model capture timing invalid')
    for key,value in timing.items():
        if value is None:gaps.append('capture timing '+key+' unavailable')
        elif not _finite_number(value,nonnegative=True):raise ValueError('model capture timing invalid')
    if snapshot.token_status=='unknown':
        if snapshot.token_capture is not None:raise ValueError('unknown token evidence must be empty')
        gaps.append('actual model tokens unavailable')
    elif snapshot.token_status=='captured':
        tokens=snapshot.token_capture
        if not isinstance(tokens,Mapping) or set(tokens)!={'input_ids','attention_mask','generated_token_ids'}:
            raise ValueError('model token fields invalid')
        for value in tokens.values():
            if (not isinstance(value,tuple) or len(value)!=1 or not isinstance(value[0],tuple)
                    or not value[0] or any(type(token) is not int or token<0 for token in value[0])):
                raise ValueError('model token batch invalid')
        if len(tokens['input_ids'][0])!=len(tokens['attention_mask'][0]) or any(x not in (0,1) for x in tokens['attention_mask'][0]):
            raise ValueError('model token attention mask invalid')
    else:raise ValueError('model token status invalid')
    return gaps


class EvidenceCaptureRecorder:
    """Optional evidence files, partitioned by role and never used as policy input."""
    def __init__(self,output_path):
        self.output=Path(output_path)
        self.output.mkdir(parents=True,exist_ok=False)
        if os.name=='nt':
            self._anchor,self._root=_windows_open_directory(self.output)
        else:
            flags=os.O_RDONLY|getattr(os,'O_DIRECTORY',0)|getattr(os,'O_NOFOLLOW',0)
            self._anchor=os.open(self.output,flags)
            self._root=Path(os.readlink('/proc/self/fd/'+str(self._anchor))).resolve(strict=True)
        self.episode_id=None;self.streams={};self.counts={};self.errors=[];self.commands={};self.readbacks=set();self.manifest=None
        self.seen={'physical':set(),'before':set(),'submission':set(),'after':set(),'sensor':set(),'consumption':set(),
                   'evaluation':set()}
        self.sensor_events={};self.consumptions={};self.artifacts={}
        self._physical_evaluation={};self._last_evaluation=None;self._first_termination=None;self._episode_end=None
        self._run_binding=None;self._run_scope=None

    def _error(self,stage,exc):
        self.errors.append({'stage':stage,'type':type(exc).__name__,'message':str(exc)})

    def mark_incomplete(self,stage,message):
        self.errors.append({'stage':str(stage),'type':'CaptureGap','message':str(message)})

    def capture_capabilities(self):
        return ('episode_end_before.v1','evaluation_capture.v1','episode_capture_end.v1','run_binding.v2')

    def bind_start_v2(self,anchor,actual,*,scope,trace,evaluator):
        try:
            from .capture_verification import _bind_run_start,_reader_identity
            if (self.manifest is not None or self._run_binding is not None or self.episode_id is not None
                    or self.streams or self.artifacts or type(trace) is not _TraceStartGuard
                    or trace._recorder._capture_guard is not trace or self._anchor is None):
                raise ValueError('capture start is not a fresh held trace')
            identity=_reader_identity(os.fstat(self._anchor))
            binding=_bind_run_start(anchor,actual,scope=scope,trace=trace.attest(),capture_path=str(self.output),
                                    capture_identity=identity,evaluator=evaluator)
            if type(binding) is not CaptureRunBinding:raise ValueError('capture start binding invalid')
            self._run_binding=binding;self._run_scope=scope;self.episode_id=binding.episode_id
            return binding
        except Exception as exc:
            self._error('bind_start_v2',exc);raise

    def _base(self,snapshot):
        if self.manifest is not None:raise ValueError('capture is already closed')
        versions={PhysicalCapture:'physical_capture.v1',BeforeDecisionCapture:'before_decision_capture.v1',
                  SchedulerSubmissionCapture:'scheduler_submission_capture.v1',
                  AfterDecisionCapture:'after_decision_capture.v1',SensorAvailabilityCapture:'sensor_availability_capture.v1',
                  ControlReadbackCapture:'control_readback_capture.v1',EvaluationCapture:'evaluation_capture.v1'}
        if versions.get(type(snapshot))!=snapshot.schema_version:raise ValueError('capture schema version invalid')
        if (not isinstance(snapshot.episode_id,str) or not snapshot.episode_id
                or type(snapshot.native_frame) is not int or snapshot.native_frame < 0):
            raise ValueError('capture episode or native frame invalid')
        if self.episode_id is None:self.episode_id=snapshot.episode_id
        if self.episode_id != snapshot.episode_id:raise ValueError('capture episode mismatch')

    def _role(self,actor_id):
        if not isinstance(actor_id,str) or not actor_id:raise ValueError('capture actor missing')
        return 'roles/'+hashlib.sha256(actor_id.encode('utf-8')).hexdigest()

    def _unique(self,stage,key):
        if key in self.seen[stage]:raise ValueError('duplicate '+stage+' capture')
        self.seen[stage].add(key)

    def _ref(self,ref,actor_id):
        if not isinstance(ref,Mapping) or set(ref)!={'relative_path','sha256'}:raise ValueError('invalid evidence reference')
        path,digest=ref['relative_path'],ref['sha256']
        if (not isinstance(path,str) or not path or '\\' in path or ':' in path or path.startswith('/')
                or any(p in ('','.','..') for p in path.split('/'))
                or not isinstance(digest,str) or len(digest)!=64 or any(c not in '0123456789abcdef' for c in digest)):
            raise ValueError('invalid evidence path or hash')
        data=self._read_owned(path,self._role(actor_id))
        if hashlib.sha256(data).hexdigest()!=digest:
            raise ValueError('evidence bytes do not match reference')
        return data

    @contextmanager
    def _parent(self,path,*,create=False):
        parts=_capture_parts(path)
        if self._anchor is None:raise ValueError('capture root is closed')
        with ExitStack() as stack:
            directory=self._root
            if os.name=='nt':
                parent_handle=self._anchor
                for part in parts[:-1]:
                    candidate=directory/part
                    if create:
                        try:candidate.mkdir()
                        except FileExistsError:pass
                    handle,actual=_windows_open_directory(candidate)
                    stack.callback(_windows_close_handle,handle)
                    if not (_under(actual,candidate) and _under(candidate,actual) and _under(actual,self._root)):
                        raise ValueError('capture directory escapes root')
                    parent_handle=handle;directory=actual
            else:
                parent_handle=self._anchor
                flags=os.O_RDONLY|getattr(os,'O_DIRECTORY',0)|getattr(os,'O_NOFOLLOW',0)
                for part in parts[:-1]:
                    if create:
                        try:os.mkdir(part,dir_fd=parent_handle)
                        except FileExistsError:pass
                    descriptor=os.open(part,flags,dir_fd=parent_handle)
                    stack.callback(os.close,descriptor)
                    parent_handle=descriptor;directory=directory/part
            yield directory,parts[-1],parent_handle

    def _checked_stream(self,stream,path,scope=None):
        info=os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1:raise ValueError('evidence is not a single-link regular file')
        actual=_capture_handle_path(stream);expected=self._root.joinpath(*_capture_parts(path))
        allowed=self._root.joinpath(*_capture_parts(scope)) if scope else self._root
        if not (_under(actual,allowed) and _under(actual,expected) and _under(expected,actual)):
            raise ValueError('opened evidence escapes its capture path')
        return info,actual

    def _create_new(self,path,scope=None):
        flags=os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_BINARY',0)|getattr(os,'O_NOFOLLOW',0)
        with self._parent(path,create=True) as (directory,name,parent):
            fd=(os.open(directory/name,flags,0o600) if os.name=='nt'
                else os.open(name,flags,0o600,dir_fd=parent))
            stream=os.fdopen(fd,'wb')
            try:self._checked_stream(stream,path,scope)
            except Exception:stream.close();raise
            return stream

    def _read_owned(self,path,scope=None):
        flags=os.O_RDONLY|getattr(os,'O_BINARY',0)|getattr(os,'O_NONBLOCK',0)|getattr(os,'O_NOFOLLOW',0)
        with self._parent(path) as (directory,name,parent):
            fd=(os.open(directory/name,flags) if os.name=='nt' else os.open(name,flags,dir_fd=parent))
            with os.fdopen(fd,'rb') as stream:
                metadata,before=self._checked_stream(stream,path,scope)
                data=stream.read()
                final,after=self._checked_stream(stream,path,scope)
                if (before!=after or (metadata.st_dev,metadata.st_ino,metadata.st_nlink,metadata.st_size,
                        metadata.st_mtime_ns,metadata.st_ctime_ns)!=(final.st_dev,final.st_ino,final.st_nlink,final.st_size,
                        final.st_mtime_ns,final.st_ctime_ns)):
                    raise ValueError('evidence file changed during read')
        return data

    def _artifact(self,path,data,actor_id,kind):
        if not isinstance(data,bytes):raise ValueError('artifact content must be immutable bytes')
        scope=self._role(actor_id);digest=hashlib.sha256(data).hexdigest()
        if not path.startswith(scope+'/'):raise ValueError('role artifact path escapes partition')
        if path in self.artifacts:
            if self._read_owned(path,scope)!=data:raise ValueError('existing artifact bytes changed')
            return
        started=time.perf_counter();temporary='.capture-'+uuid.uuid4().hex+'.tmp'
        with self._parent(path,create=True) as (directory,name,parent):
            temp_path='/'.join(_capture_parts(path)[:-1]+[temporary])
            flags=os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_BINARY',0)|getattr(os,'O_NOFOLLOW',0)
            fd=(os.open(directory/temporary,flags,0o600) if os.name=='nt'
                else os.open(temporary,flags,0o600,dir_fd=parent))
            try:
                with os.fdopen(fd,'wb') as stream:
                    self._checked_stream(stream,temp_path,scope)
                    if stream.write(data)!=len(data):raise OSError('short artifact write')
                    stream.flush();os.fsync(stream.fileno())
                if os.name=='nt':os.link(directory/temporary,directory/name)
                else:os.link(temporary,name,src_dir_fd=parent,dst_dir_fd=parent,follow_symlinks=False)
            finally:
                try:
                    if os.name=='nt':os.unlink(directory/temporary)
                    else:os.unlink(temporary,dir_fd=parent)
                except FileNotFoundError:pass
        if self._read_owned(path,scope)!=data:raise ValueError('written artifact bytes changed')
        self.artifacts[path]={'relative_path':path,'permission':'role:'+actor_id,'kind':kind,
                              'nbytes':len(data),'recorded_sha256':digest,
                              'write_duration_ms':(time.perf_counter()-started)*1000}

    def _write(self,stage,path,permission,payload):
        try:
            data=(json.dumps(payload,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode('utf-8')
            if path not in self.streams:
                scope=self._role(permission[5:]) if permission.startswith('role:') else None
                self.streams[path]=(self._create_new(path,scope),hashlib.sha256(),permission)
                self.counts[path]=0
            stream,digest,_=self.streams[path]
            if stream.write(data)!=len(data):raise OSError('short evidence write')
            digest.update(data);self.counts[path]+=1
        except Exception as exc:
            self._error(stage,exc);raise

    def record_physical(self,snapshot):
        try:
            if not isinstance(snapshot,PhysicalCapture):raise ValueError('physical capture type')
            self._base(snapshot)
            if (type(snapshot.frame) is not int or type(snapshot.time_ns) is not int
                    or snapshot.completeness not in ('complete','partial')):raise ValueError('physical capture fields')
            world=snapshot.world_frame
            if snapshot.completeness=='complete' and world is None:raise ValueError('complete physical frame missing')
            if world is not None and (world.episode_id!=snapshot.episode_id
                    or world.frame!=snapshot.frame or world.native_frame!=snapshot.native_frame or world.time_ns!=snapshot.time_ns):
                raise ValueError('physical world and capture mismatch')
            if world is not None:
                for event in world.contact_events:
                    if event.frame>snapshot.frame:raise ValueError('future physical event')
                    available=event.evidence.get('available_native_frame')
                    native=event.evidence.get('native_frame')
                    if available is not None and (type(available) is not int or available>snapshot.native_frame
                            or (native is not None and (type(native) is not int or native>available))):
                        raise ValueError('future or invalid contact arrival')
            payload=_payload(snapshot)
            if world is not None:
                for actor,feedback in world.feedback.items():
                    payload['world_frame']['feedback'][actor]['control_readback']=_typed_fields(feedback.control_readback)
            if snapshot.completeness=='partial':self._error('physical',ValueError(snapshot.reason or 'partial frame'))
            self._unique('physical',snapshot.frame)
            self._write('physical','evaluation/physical.jsonl','evaluation',payload)
            if world is not None and snapshot.completeness=='complete':
                self._physical_evaluation[snapshot.frame]=(snapshot.native_frame,tuple(world.actors),world.contact_events)
        except Exception as exc:
            self._error('physical',exc);raise

    def record_evaluation(self,snapshot):
        try:
            if type(snapshot) is not EvaluationCapture:raise ValueError('evaluation capture type')
            self._base(snapshot)
            result=snapshot.task_result
            if (self._episode_end is not None or type(snapshot.frame) is not int or snapshot.frame<0
                    or type(result) is not TaskResult or type(result.frame) is not int or result.frame!=snapshot.frame):
                raise ValueError('evaluation frame or result invalid')
            previous=self._last_evaluation
            if snapshot.frame!=(0 if previous is None else previous.frame+1):
                raise ValueError('evaluation frame gap or duplicate')
            physical=self._physical_evaluation.get(snapshot.frame)
            if physical is None or physical[0]!=snapshot.native_frame:
                raise ValueError('evaluation does not match physical frame')
            actor_ids=physical[1]
            if (not actor_ids or any(not isinstance(actor,str) or not actor for actor in actor_ids)
                    or len(set(actor_ids))!=len(actor_ids) or set(result.per_actor_status)!=set(actor_ids)
                    or any(status not in ('pending','complete','terminated') for status in result.per_actor_status.values())
                    or result.contact_events!=physical[2]):
                raise ValueError('evaluation actors or contact events differ from physical frame')
            reason=result.termination_reason
            if (reason is not None and reason not in ('contact','overlap','timeout','complete')) or result.joint_status!=(reason or 'running'):
                raise ValueError('evaluation termination invalid')
            if self._first_termination is not None and reason is None:
                raise ValueError('evaluation lost termination state')
            self._unique('evaluation',snapshot.frame)
            self._write('evaluation','evaluation/results.jsonl','evaluation',_payload(snapshot))
            self._last_evaluation=snapshot
            if reason is not None and self._first_termination is None:
                self._first_termination=(snapshot.frame,reason)
        except Exception as exc:
            self._error('evaluation',exc);raise

    def record_episode_end(self,snapshot):
        try:
            if (type(snapshot) is not EpisodeCaptureEnd or snapshot.schema_version!='episode_capture_end.v1'
                    or self.manifest is not None or snapshot.episode_id!=self.episode_id or self._episode_end is not None):
                raise ValueError('episode end type, schema or identity invalid')
            latest=self._last_evaluation;first=self._first_termination
            if (latest is None or first is None or type(snapshot.terminal_frame) is not int
                    or type(snapshot.last_frame) is not int or type(snapshot.tail_frames) is not int
                    or snapshot.tail_frames<0 or (snapshot.terminal_frame,snapshot.terminal_reason)!=first
                    or snapshot.last_frame!=latest.frame or snapshot.last_frame!=snapshot.terminal_frame+snapshot.tail_frames
                    or snapshot.final_reason!=latest.task_result.termination_reason):
                raise ValueError('episode end does not match actual evaluations')
            actor_ids=self._physical_evaluation[latest.frame][1]
            if (not isinstance(snapshot.actor_ids,tuple) or snapshot.actor_ids!=tuple(sorted(actor_ids))
                    or set(snapshot.actor_ids)!=set(latest.task_result.per_actor_status)):
                raise ValueError('episode end actor set mismatch')
            self._write('episode_end','evaluation/episode_end.jsonl','evaluation',_payload(snapshot))
            self._episode_end=snapshot
        except Exception as exc:
            self._error('episode_end',exc);raise

    def record_before(self,snapshot,*,episode_end=False):
        try:
            if not isinstance(snapshot,BeforeDecisionCapture):raise ValueError('before capture type')
            if type(episode_end) is not bool:raise ValueError('episode-end flag invalid')
            self._base(snapshot);context=snapshot.context;actor=snapshot.actor_id
            if type(snapshot.frame) is not int:raise ValueError('before capture frame invalid')
            _validate_role_context(context,actor,snapshot.frame)
            if snapshot.memory_status=='available':
                _validate_role_memory(snapshot.memory_snapshot,actor,snapshot.frame,context,episode_end=episode_end)
            elif snapshot.memory_status not in ('unavailable','not_applicable') or snapshot.memory_snapshot is not None:
                raise ValueError('invalid memory availability')
            elif snapshot.memory_status=='unavailable':self._error('before',ValueError('role memory snapshot unavailable'))
            payload=_payload(snapshot)
            payload['context']['own_feedback']['control_readback']=_typed_fields(context.own_feedback.control_readback)
            self._unique('before',(actor,snapshot.frame))
            self._write('before',self._role(actor)+'/before.jsonl','role:'+actor,payload)
        except Exception as exc:
            self._error('before',exc);raise

    def record_scheduler_submission(self,snapshot):
        try:
            if not isinstance(snapshot,SchedulerSubmissionCapture):raise ValueError('scheduler capture type')
            self._base(snapshot);actor=snapshot.actor_id;frame=snapshot.frame
            if type(frame) is not int or (snapshot.intent is not None and not _intent_ok(snapshot.intent,actor,frame)):
                raise ValueError('scheduler submitted intent invalid')
            if snapshot.scheduler_before is not None:_validate_scheduler(snapshot.scheduler_before,actor,frame,before=True)
            if snapshot.scheduler_after is not None:_validate_scheduler(snapshot.scheduler_after,actor,frame)
            if snapshot.status in ('accepted','no_op'):
                if snapshot.intent is None:raise ValueError('scheduler accepted intent missing')
                status,eligible,_=_scheduler_delta(actor,frame,snapshot.intent,snapshot.scheduler_before,snapshot.scheduler_after)
                if (snapshot.evidence_source!='snapshot_delta' or status!=snapshot.status
                        or eligible!=snapshot.eligible_frame):raise ValueError('scheduler delta does not prove reported status')
            elif snapshot.status in ('unknown','failed'):
                if snapshot.eligible_frame is not None or not snapshot.reason:raise ValueError('scheduler gap details missing')
                if snapshot.status=='failed' and snapshot.evidence_source!='submit_exception':raise ValueError('scheduler failure source invalid')
                if snapshot.status=='unknown' and snapshot.evidence_source!='unknown':raise ValueError('scheduler unknown source invalid')
                self._error('submission',ValueError(snapshot.reason))
            else:raise ValueError('scheduler capture status invalid')
            self._unique('submission',(actor,frame))
            self._write('submission',self._role(actor)+'/scheduler_submissions.jsonl','role:'+actor,_payload(snapshot))
        except Exception as exc:
            self._error('submission',exc);raise

    def record_after(self,snapshot):
        try:
            if not isinstance(snapshot,AfterDecisionCapture):raise ValueError('after capture type')
            self._base(snapshot);actor=snapshot.actor_id
            if type(snapshot.frame) is not int or type(snapshot.policy_called) is not bool:
                raise ValueError('after capture frame or policy state')
            if snapshot.decision is not None:_validate_decision(snapshot.decision,actor,snapshot.frame)
            if snapshot.policy_called != (snapshot.decision is not None):raise ValueError('decision and policy call disagree')
            if snapshot.scheduler_after is not None:_validate_scheduler(snapshot.scheduler_after,actor,snapshot.frame)
            if snapshot.model_query_status=='queried':
                registered=self.consumptions.get((actor,snapshot.frame))
                if (not snapshot.policy_called or registered is None or not registered['verified']
                        or registered['status']!='completed' or registered['reference']!=snapshot.consumed_evidence_ref):
                    raise ValueError('model query was not registered for this actor and frame')
                self._ref(snapshot.consumed_evidence_ref,actor)
            elif snapshot.model_query_status not in ('not_queried','unknown') or snapshot.consumed_evidence_ref is not None:
                raise ValueError('invalid model query evidence')
            if snapshot.model_query_status=='unknown':self._error('after',ValueError('model query status unknown'))
            if snapshot.submission_status not in ('accepted','unknown','not_applicable'):raise ValueError('invalid submission state')
            command=snapshot.issued_command
            if command is not None and (command.actor_id!=actor or command.issued_frame!=snapshot.frame
                                        or command.apply_frame!=snapshot.frame+1):raise ValueError('after command mismatch')
            if (command is None) != (snapshot.submission_status=='not_applicable'):
                raise ValueError('command and submission status disagree')
            payload=_payload(snapshot)
            self._unique('after',(actor,snapshot.frame))
            if command is not None:
                payload['issued_command']['control_values']=_typed_fields(command.control_values)
                if snapshot.submission_status=='accepted':self.commands[(actor,command.apply_frame)]=command
            if snapshot.submission_status=='unknown':self._error('after',ValueError('command submission unknown'))
            self._write('after',self._role(actor)+'/after.jsonl','role:'+actor,payload)
        except Exception as exc:
            self._error('after',exc);raise

    def record_sensor_available(self,snapshot):
        try:
            if not isinstance(snapshot,SensorAvailabilityCapture):raise ValueError('sensor capture type')
            self._base(snapshot)
            if (type(snapshot.capture_frame) is not int or type(snapshot.available_frame) is not int
                    or snapshot.capture_frame>snapshot.available_frame or not isinstance(snapshot.sensor_id,str) or not snapshot.sensor_id
                    or snapshot.availability not in ('available','unavailable')):raise ValueError('sensor frame or state invalid')
            if snapshot.availability=='available':
                if (not isinstance(snapshot.content_sha256,str) or len(snapshot.content_sha256)!=64
                        or any(c not in '0123456789abcdef' for c in snapshot.content_sha256)):
                    raise ValueError('sensor content hash missing')
                key=(snapshot.actor_id,snapshot.sensor_id,snapshot.capture_frame)
                if key in self.sensor_events:raise ValueError('duplicate sensor capture identity')
                if snapshot.relative_path is not None:
                    ref={'relative_path':snapshot.relative_path,'sha256':snapshot.content_sha256}
                    content=self._ref(ref,snapshot.actor_id)
                    prior=self.artifacts.get(snapshot.relative_path)
                    if prior is not None and (prior['permission']!='role:'+snapshot.actor_id
                                              or prior['recorded_sha256']!=snapshot.content_sha256):
                        raise ValueError('sensor artifact registration mismatch')
                    if prior is None:
                        self.artifacts[snapshot.relative_path]={'relative_path':snapshot.relative_path,
                            'permission':'role:'+snapshot.actor_id,'kind':'sensor_original',
                            'nbytes':len(content),'recorded_sha256':snapshot.content_sha256,'write_duration_ms':None}
            else:self._error('sensor',ValueError(snapshot.reason or 'sensor unavailable'))
            self._unique('sensor',(snapshot.actor_id,snapshot.sensor_id,snapshot.capture_frame,snapshot.available_frame))
            self._write('sensor',self._role(snapshot.actor_id)+'/sensors.jsonl','role:'+snapshot.actor_id,_payload(snapshot))
            if snapshot.availability=='available':
                self.sensor_events[key]=snapshot
        except Exception as exc:
            self._error('sensor',exc);raise

    def record_role_model_consumption(self,snapshot,*,request=None):
        try:
            if type(snapshot) is not RoleModelConsumptionCapture or snapshot.schema_version not in ('role_model_consumption_capture.v1','role_model_consumption_capture.v2'):
                raise ValueError('role model consumption type or version')
            if (self.manifest is not None or not isinstance(snapshot.episode_id,str) or not snapshot.episode_id
                    or not isinstance(snapshot.actor_id,str) or not snapshot.actor_id or type(snapshot.frame) is not int
                    or snapshot.frame<0 or type(snapshot.attention_cutoff_frame) is not int
                    or snapshot.attention_cutoff_frame>snapshot.frame or snapshot.status not in ('completed','failed')):
                raise ValueError('role model consumption identity or timing')
            if self.episode_id is None:self.episode_id=snapshot.episode_id
            if snapshot.episode_id!=self.episode_id:raise ValueError('role model episode mismatch')
            request_payload=None
            if snapshot.schema_version=='role_model_consumption_capture.v1':
                if request is not None:raise ValueError('v1 role model consumption must not contain an M05 request')
            else:
                if (type(request) is not M05RequestCapture or request.schema_version!='m05_request_capture.v1'
                        or request.episode_id!=snapshot.episode_id or request.actor_id!=snapshot.actor_id
                        or type(request.frame) is not int or request.frame!=snapshot.frame):
                    raise ValueError('M05 request capture identity invalid')
                request_payload=_m05_project(request.request)
                actions=_m05_request_fields(request_payload,snapshot.actor_id,snapshot.frame)
                if (not _sha256_value(request.request_sha256)
                        or hashlib.sha256(_m05_canonical(request_payload)).hexdigest()!=request.request_sha256
                        or not isinstance(snapshot.generation,Mapping) or snapshot.generation.get('memory_mode')!='m05'
                        or snapshot.generation.get('m05_arm')!=request_payload['m05_arm']
                        or tuple(snapshot.generation.get('candidate_actions',()))!=actions):
                    raise ValueError('M05 request hash, arm or candidate mismatch')
            if snapshot.status=='completed' and (not isinstance(snapshot.prompt,str)
                    or hashlib.sha256(snapshot.prompt.encode('utf-8')).hexdigest()!=snapshot.prompt_sha256
                    or not isinstance(snapshot.raw_response,str)):
                raise ValueError('completed model prompt or response invalid')
            if snapshot.status=='failed' and not snapshot.error:raise ValueError('failed model call lacks error')
            if not isinstance(snapshot.images,tuple) or (snapshot.status=='completed' and not snapshot.images):
                raise ValueError('model input images missing')
            if snapshot.status=='completed':gaps=_role_model_metadata(snapshot)
            else:
                try:gaps=_role_model_metadata(snapshot)
                except (TypeError,ValueError,KeyError) as exc:gaps=['failed query metadata unavailable: '+str(exc)]
            binding_gaps=[];last_frame=None;image_files=[]
            from PIL import Image
            for item in snapshot.images:
                if (type(item) is not RoleModelImageCapture or item.sensor_id!='role_'+snapshot.actor_id
                        or type(item.capture_frame) is not int or type(item.native_frame) is not int or item.native_frame<0
                        or type(item.width) is not int or item.width<1 or type(item.height) is not int or item.height<1
                        or item.capture_frame>snapshot.attention_cutoff_frame or (last_frame is not None and item.capture_frame<=last_frame)
                        or not isinstance(item.rgb8,bytes) or len(item.rgb8)!=item.width*item.height*3
                        or not isinstance(item.png_bytes,bytes) or hashlib.sha256(item.rgb8).hexdigest()!=item.rgb_sha256
                        or hashlib.sha256(item.png_bytes).hexdigest()!=item.png_sha256):
                    raise ValueError('model image bytes or timing invalid')
                last_frame=item.capture_frame
                with Image.open(io.BytesIO(item.png_bytes)) as image:
                    if image.format!='PNG' or image.mode!='RGB' or image.size!=(item.width,item.height) or getattr(image,'n_frames',1)!=1:
                        raise ValueError('model PNG format or dimensions mismatch')
                    image.load()
                    if image.tobytes()!=item.rgb8:raise ValueError('model PNG differs from input RGB bytes')
                arrival=self.sensor_events.get((snapshot.actor_id,item.sensor_id,item.capture_frame))
                if (type(item.available_frame) is not int or not item.capture_frame<=item.available_frame<=snapshot.frame
                        or arrival is None or arrival.encoding!='rgb8' or arrival.native_frame!=item.native_frame
                        or arrival.available_frame!=item.available_frame or arrival.content_sha256!=item.rgb_sha256):
                    binding_gaps.append('image arrival is missing or mismatched')
                path=self._role(snapshot.actor_id)+'/images/'+str(item.capture_frame)+'_'+item.png_sha256[:24]+'.png'
                image_files.append((path,item.png_bytes))
            tensor_file=None;tensor=snapshot.image_tensor
            if tensor is not None:
                if not isinstance(tensor,Mapping) or set(tensor)!={'sha256','shape','dtype','byte_order','nbytes','raw_bytes'}:
                    raise ValueError('model tensor metadata invalid')
                raw=tensor['raw_bytes'];shape=tensor['shape'];dtype=tensor['dtype']
                if (not isinstance(raw,bytes) or not isinstance(shape,tuple) or len(shape)!=4
                        or any(type(x) is not int or x<1 for x in shape) or shape[0]!=len(snapshot.images)
                        or shape[1:]!=(3,448,448) or dtype!='bfloat16' or tensor['byte_order']!=sys.byteorder
                        or type(tensor['nbytes']) is not int or tensor['nbytes']!=len(raw)
                        or math.prod(shape)*2!=len(raw) or hashlib.sha256(raw).hexdigest()!=tensor['sha256']):
                    raise ValueError('model tensor bytes or shape invalid')
                tensor_file=(self._role(snapshot.actor_id)+'/tensors/'+tensor['sha256'][:32]+'.bin',raw)
            elif snapshot.status=='completed':
                binding_gaps.append('actual model input tensor unavailable')
            if snapshot.status=='failed':binding_gaps.append('model call failed')
            gaps.extend(binding_gaps)
            key=(snapshot.actor_id,snapshot.frame);self._unique('consumption',key)
            payload=_payload(snapshot)
            if request_payload is not None:
                payload['request']=request_payload;payload['request_sha256']=request.request_sha256
            for index,(path,data) in enumerate(image_files):
                self._artifact(path,data,snapshot.actor_id,'model_image_png')
                payload['images'][index].pop('rgb8');payload['images'][index].pop('png_bytes')
                payload['images'][index]['relative_path']=path
            if tensor_file is not None:
                path,data=tensor_file;self._artifact(path,data,snapshot.actor_id,'model_input_tensor')
                payload['image_tensor'].pop('raw_bytes');payload['image_tensor']['relative_path']=path
            payload['capture_gaps']=gaps
            path=self._role(snapshot.actor_id)+'/consumption/'+str(snapshot.frame)+'.json'
            data=(json.dumps(payload,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode('utf-8')
            self._artifact(path,data,snapshot.actor_id,'model_consumption_json')
            ref={'relative_path':path,'sha256':hashlib.sha256(data).hexdigest()}
            self.consumptions[key]={'status':snapshot.status,'reference':ref,'verified':not binding_gaps}
            for gap in gaps:self._error('model_consumption',ValueError(gap))
            return ref if not binding_gaps and snapshot.status=='completed' else None
        except Exception as exc:
            self._error('model_consumption',exc);raise

    def record_control_readback(self,snapshot):
        try:
            if not isinstance(snapshot,ControlReadbackCapture):raise ValueError('control capture type')
            self._base(snapshot)
            if (type(snapshot.frame) is not int or not isinstance(snapshot.actor_id,str) or not snapshot.actor_id
                    or snapshot.status not in ('available','unavailable','not_applicable')
                    or snapshot.command_id_origin not in ('adapter_pending_attribution','backend_independent_id','unknown')):
                raise ValueError('control capture fields')
            if snapshot.status=='not_applicable' and (snapshot.control_values is not None or snapshot.attributed_command_id is not None):
                raise ValueError('initial control readback must be empty')
            key=(snapshot.actor_id,snapshot.frame)
            if key in self.readbacks:raise ValueError('duplicate control readback')
            self.readbacks.add(key)
            command=self.commands.get(key)
            comparison=_compare_control(command,snapshot)
            payload=_payload(snapshot)
            if snapshot.control_values is not None:payload['control_values']=_typed_fields(snapshot.control_values)
            payload={'capture':payload,'comparison':comparison}
            if comparison['status'] in ('mismatch','unavailable'):self._error('control',ValueError(comparison['status']))
            self._write('control','control/readbacks.jsonl','control_audit',payload)
        except Exception as exc:
            self._error('control',exc);raise

    def close(self):
        if self.manifest is not None:return self.manifest
        # Until a trusted RunSpec and the evaluator/trace termination are bound,
        # no capture can establish complete episode coverage.
        EvidenceCaptureRecorder.mark_incomplete(self,'episode_end','trusted episode termination and coverage not yet verified')
        for key in self.commands.keys()-self.readbacks:
            self._error('control',ValueError('missing readback: '+str(key)))
        partitions=[]
        for path,(stream,digest,permission) in sorted(self.streams.items()):
            try:stream.flush()
            except Exception as exc:self._error('close',exc)
            try:stream.close()
            except Exception as exc:self._error('close',exc)
            recorded=digest.hexdigest();actual=None
            try:
                scope=self._role(permission[5:]) if permission.startswith('role:') else None
                actual=hashlib.sha256(self._read_owned(path,scope)).hexdigest()
                if actual!=recorded:self._error('integrity',ValueError('capture file changed: '+path))
            except Exception as exc:self._error('integrity',exc)
            item={'relative_path':path,'permission':permission,'count':self.counts[path],'sha256':actual}
            if actual!=recorded:item['recorded_sha256']=recorded
            partitions.append(item)
        for path,item in sorted(self.artifacts.items()):
            actual=None
            try:
                data=self._read_owned(path,self._role(item['permission'][5:]));actual=hashlib.sha256(data).hexdigest()
                if actual!=item['recorded_sha256'] or len(data)!=item['nbytes']:
                    self._error('integrity',ValueError('capture artifact changed: '+path))
            except Exception as exc:self._error('integrity',exc)
            entry=dict(item,sha256=actual,count=1)
            if actual==item['recorded_sha256']:entry.pop('recorded_sha256')
            partitions.append(entry)
        self.manifest=EvidenceCaptureManifest('evidence_capture_manifest.v1',self.episode_id or '',
                    'incomplete' if self.errors else 'complete',tuple(partitions),dict(self.counts),tuple(self.errors))
        try:
            data=(json.dumps(_payload(self.manifest),ensure_ascii=False,sort_keys=True,indent=2,allow_nan=False)+'\n').encode('utf-8')
            with self._create_new('manifest.json') as stream:
                if stream.write(data)!=len(data):raise OSError('short manifest write')
        except Exception as exc:
            self._error('manifest',exc)
            self.manifest=EvidenceCaptureManifest('evidence_capture_manifest.v1',self.episode_id or '',
                            'incomplete',tuple(partitions),dict(self.counts),tuple(self.errors))
        finally:
            if self._anchor is not None:
                if os.name=='nt':_windows_close_handle(self._anchor)
                else:os.close(self._anchor)
                self._anchor=None
        return self.manifest
