"""Frozen capture binding and strict, causality-preserving replay inputs."""
from dataclasses import dataclass, fields, is_dataclass
from collections.abc import Mapping
from contextlib import ExitStack
import hashlib
import json
import math
import os
from pathlib import PurePosixPath
import stat

from .contracts import (ActiveIntent, ActorState, ActuatorCommand, BehaviorIntent, CaptureCompletionReport,
                        CaptureRunAnchor, CaptureRunBinding, ContactEvent, ExecutionFeedback, GoalSpec,
                        ReplayFrame, RunSpec, TaskResult, WorldFrame, ActorSpec, SceneSpec, ClockSpec,
                        MotionSpec, TaskSpec, ReplayRunScope)

__all__=['decode_replay_frame','CaptureCompletionVerifier']

# The controller extracts this literal from the verified source bytes without
# importing this module.  It loads registered project files only after the
# controller confirms the worker's operating-system identity.
_ISOLATED_BOOTSTRAP = r'''
import hashlib
import importlib.abc
import importlib.util
import json
import os
import stat
import sys

def send(value):
    data=(json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode('utf-8')
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()

challenge=sys.argv[1]
send({'kind':'hello','challenge':challenge,'pid':os.getpid(),'parent_pid':os.getppid(),
      'sys_executable':sys.executable,'implementation':sys.implementation.name,
      'python_version':sys.version.split()[0],
      'flags':{'isolated':sys.flags.isolated,'no_site':sys.flags.no_site,
               'dont_write_bytecode':sys.flags.dont_write_bytecode}})

try:
    raw=sys.stdin.buffer.readline(16*1024*1024+1)
    if not raw.endswith(b'\n') or len(raw)>16*1024*1024:
        raise ValueError('worker request is not a bounded line')
    command=json.loads(raw)
    if (set(command)!={'kind','challenge','source_root','source_root_identity','replay_dependencies','reader_context'}
            or command['kind']!='proceed' or command['challenge']!=challenge):
        raise ValueError('worker request does not match handshake')
    if any(name=='trajectory_game' or name.startswith('trajectory_game.') for name in sys.modules):
        raise ValueError('project module preloaded before controlled import')
    def deny_process_creation(event,args):
        if event in ('os.fork','os.forkpty','os.posix_spawn','os.exec','os.spawn','os.system','subprocess.Popen'):
            raise RuntimeError('process creation is disabled during trusted replay')
    sys.addaudithook(deny_process_creation)
    root=command['source_root']
    if not isinstance(root,str) or not root.startswith('/') or root.startswith('//') or root=='/' or os.path.normpath(root)!=root:
        raise ValueError('source root invalid')
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
    root_fd=os.open('/',flags)
    try:
        for part in root.strip('/').split('/'):
            following=os.open(part,flags,dir_fd=root_fd)
            os.close(root_fd)
            root_fd=following
        identity=command['source_root_identity']
        root_stat=os.fstat(root_fd)
        if (not isinstance(identity,dict) or set(identity)!={'kind','device','file'}
                or identity['kind']!='posix_dev_ino'
                or (root_stat.st_dev,root_stat.st_ino)!=(identity['device'],identity['file'])):
            raise ValueError('source root identity changed')

        class Loader(importlib.abc.MetaPathFinder,importlib.abc.Loader):
            def __init__(self,entries):
                self.entries={item['module']:item for item in entries}
                self.events=[]
                if len(self.entries)!=len(entries):
                    raise ValueError('duplicate module')
            def find_spec(self,fullname,path=None,target=None):
                if fullname!='trajectory_game' and not fullname.startswith('trajectory_game.'):
                    return None
                if fullname not in self.entries:
                    raise ModuleNotFoundError('unregistered project module: '+fullname)
                return importlib.util.spec_from_loader(fullname,self,is_package=self.entries[fullname]['is_package'])
            def create_module(self,spec):
                return None
            def exec_module(self,module):
                item=self.entries[module.__name__]
                relative=item['relative_path']
                if (not isinstance(relative,str) or not relative or relative.startswith('/')
                        or '\\' in relative or ':' in relative
                        or any(part in ('','.','..') for part in relative.split('/'))):
                    raise ValueError('project source path invalid')
                parent=os.dup(root_fd)
                try:
                    parts=relative.split('/')
                    for part in parts[:-1]:
                        following=os.open(part,flags,dir_fd=parent)
                        os.close(parent)
                        parent=following
                    fd=os.open(parts[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK,dir_fd=parent)
                    try:
                        before=os.fstat(fd)
                        if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or before.st_size>16*1024*1024:
                            raise ValueError('project source file invalid')
                        chunks=[]
                        total=0
                        while True:
                            chunk=os.read(fd,1024*1024)
                            if not chunk:
                                break
                            total+=len(chunk)
                            if total>16*1024*1024:
                                raise ValueError('project source exceeds size limit')
                            chunks.append(chunk)
                        after=os.fstat(fd)
                    finally:
                        os.close(fd)
                finally:
                    os.close(parent)
                data=b''.join(chunks)
                signature=lambda value:(value.st_dev,value.st_ino,value.st_size,value.st_mtime_ns,value.st_ctime_ns)
                actual=hashlib.sha256(data).hexdigest()
                if (signature(before)!=signature(after) or len(data)!=before.st_size or actual!=item['sha256']):
                    raise ValueError('project source changed or hash mismatch')
                event={'index':len(self.events),'module':module.__name__,'relative_path':relative,
                       'is_package':item['is_package'],
                       'file_identity':{'kind':'posix_dev_ino','device':before.st_dev,'file':before.st_ino},
                       'nbytes':len(data),'sha256':actual,'execution_method':'read_hash_compile_same_bytes'}
                self.events.append(event)
                exec(compile(data,'<registered:'+relative+'>','exec',dont_inherit=True),module.__dict__)

        loader=Loader(command['replay_dependencies'])
        sys.meta_path.insert(0,loader)
        for name in ('trajectory_game','trajectory_game.contracts','trajectory_game.scenario',
                     'trajectory_game.evaluation','trajectory_game.capture_verification'):
            __import__(name)
        actual={name for name in sys.modules if name=='trajectory_game' or name.startswith('trajectory_game.')}
        if any(name not in loader.entries or sys.modules[name].__loader__ is not loader for name in actual):
            raise ValueError('project module bypassed controlled loader')
        context=command['reader_context']
        keys={'run_anchor','run_scope','registry_bytes','registry_file_identity','root_identities','frame_seal',
              'capture_inputs','binding','episode_end'}
        if not isinstance(context,dict) or set(context)!=keys or not isinstance(context['registry_bytes'],str):
            raise ValueError('reader context invalid')
        module=sys.modules['trajectory_game.capture_verification']
        evaluation=sys.modules['trajectory_game.evaluation'];scenario=sys.modules['trajectory_game.scenario']
        task_type=evaluation.TaskEvaluator;task_update=task_type.update;task_reset=task_type.reset
        inside_goal=scenario.inside_goal
        if evaluation.inside_goal is not inside_goal:
            raise ValueError('evaluator goal binding differs from registered scenario')
        result=None;replay_error=None
        try:
            with module._FrozenCaptureReader(context['run_anchor'],context['run_scope'],
                        registry_bytes=context['registry_bytes'].encode('utf-8'),
                        registry_file_identity=context['registry_file_identity'],root_identities=context['root_identities'],
                        frame_seal=context['frame_seal'],capture_inputs=context['capture_inputs']) as reader:
                if reader.read_registry(context['run_anchor'])!=context['registry_bytes'].encode('utf-8'):
                    raise ValueError('reader registry differs from controller bytes')
                paths={item.get('relative_path') for item in context['capture_inputs'] if isinstance(item,dict)}
                required={'evaluation/physical.jsonl','evaluation/results.jsonl','evaluation/episode_end.jsonl'}
                if not required.issubset(paths):
                    replay_error={'stage':'evaluation_replay','code':'unavailable',
                                  'detail':'Required evaluation capture files are not present.'}
                else:
                    try:
                        result=module._replay_evaluation(reader,run_anchor=context['run_anchor'],
                            run_scope=context['run_scope'],binding=context['binding'],frame_seal=context['frame_seal'],
                            episode_end=context['episode_end'],capture_inputs=context['capture_inputs'])
                    except Exception as exc:
                        replay_error={'stage':'evaluation_replay','code':type(exc).__name__,'detail':str(exc)}
                        raise
        except Exception:
            if replay_error is None:raise
        if (evaluation.TaskEvaluator is not task_type or task_type.update is not task_update
                or task_type.reset is not task_reset or scenario.inside_goal is not inside_goal
                or evaluation.inside_goal is not inside_goal):
            raise ValueError('registered evaluator bindings changed during replay')
        actual={name for name in sys.modules if name=='trajectory_game' or name.startswith('trajectory_game.')}
        if any(name not in loader.entries or sys.modules[name].__loader__ is not loader for name in actual):
            raise ValueError('project module bypassed controlled loader during replay')
        definition=loader.entries['trajectory_game.capture_verification']
        reader_record={'module':'trajectory_game.capture_verification','relative_path':definition['relative_path'],
                       'sha256':definition['sha256'],'loaded_pid':os.getpid()}
        send({'kind':'module_preflight','challenge':challenge,'project_modules':loader.events,'reader':reader_record,
              'status':'incomplete','replay_result':result,'errors':[] if replay_error is None else [replay_error]})
    finally:
        os.close(root_fd)
except Exception as exc:
    send({'kind':'failed','challenge':challenge,'error':{'stage':'worker','code':type(exc).__name__,
                                                          'detail':str(exc)}})
    sys.exit(1)
'''


def _object_pairs(pairs):
    result={}
    for key,value in pairs:
        if key in result:raise ValueError('duplicate JSON key')
        result[key]=value
    return result


def _number(text):
    value=float(text)
    if not math.isfinite(value):raise ValueError('nonfinite JSON number')
    return value


def _json(data):
    if not isinstance(data,bytes):raise ValueError('JSON input must be bytes')
    def invalid_constant(_):raise ValueError('nonfinite JSON number')
    return json.loads(data.decode('utf-8'),object_pairs_hook=_object_pairs,parse_float=_number,
                      parse_constant=invalid_constant)


def _plain(value):
    if is_dataclass(value):return {field.name:_plain(getattr(value,field.name)) for field in fields(value)}
    if isinstance(value,Mapping):
        if any(not isinstance(key,str) for key in value):raise ValueError('JSON object keys must be strings')
        return {key:_plain(child) for key,child in value.items()}
    if isinstance(value,(tuple,list)):return [_plain(child) for child in value]
    return value


def _canonical(value):
    return json.dumps(_plain(value),ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode('utf-8')


def _digest(value):return hashlib.sha256(value).hexdigest()


def _sha(value):
    return isinstance(value,str) and len(value)==64 and all(c in '0123456789abcdef' for c in value)


def _fields(value,expected,label):
    if not isinstance(value,dict) or set(value)!=set(expected):raise ValueError(label+' fields invalid')
    return value


def _string(value,label):
    if not isinstance(value,str) or not value:raise ValueError(label+' missing')
    return value


def _int(value,label,minimum=None):
    if type(value) is not int or (minimum is not None and value<minimum):raise ValueError(label+' invalid')
    return value


def _finite(value,label):
    try:valid=type(value) in (int,float) and math.isfinite(value)
    except OverflowError:valid=False
    if not valid:raise ValueError(label+' invalid')
    return value


def _vector(value,length,label):
    if not isinstance(value,list) or len(value)!=length:raise ValueError(label+' invalid')
    return tuple(_finite(x,label) for x in value)


def _relative(value):
    if (not isinstance(value,str) or not value or '\0' in value or '\\' in value or ':' in value or value.startswith('/')
            or any(part in ('','.','..') for part in value.split('/')) or PurePosixPath(value).is_absolute()):
        raise ValueError('unsafe registered relative path')
    return value


@dataclass(frozen=True)
class _EvaluationActor:
    actor_id: str
    task: TaskSpec
    motion: MotionSpec


@dataclass(frozen=True)
class _EvaluationScene:
    actors: tuple[_EvaluationActor, ...]
    timeout_frames: int
    tail_frames: int
    warmup_frames: int


def _evaluation_projection(spec):
    """Build only the frozen fields read by TaskEvaluator, without loading policy assets."""
    _fields(spec,tuple(field.name for field in fields(RunSpec)),'evaluation RunSpec')
    scene=spec['scene'];clock=spec['clock'];settings=spec['evaluation']
    _fields(scene,tuple(field.name for field in fields(SceneSpec)),'evaluation scene')
    _fields(clock,tuple(field.name for field in fields(ClockSpec)),'evaluation clock')
    if not isinstance(settings,dict):raise ValueError('evaluation settings invalid')
    architecture=_string(spec['architecture_id'],'evaluation architecture')
    clock=ClockSpec(**clock)
    timeout=_int(scene['timeout_frames'],'evaluation timeout',1)
    tail=_int(scene['tail_frames'],'evaluation tail',0)
    warmup=_int(scene['warmup_frames'],'evaluation warmup',0)
    rows=scene['actors']
    if not isinstance(rows,list) or not rows:raise ValueError('evaluation actors missing')
    actors=[];seen=set()
    for row in rows:
        _fields(row,tuple(field.name for field in fields(ActorSpec)),'evaluation actor')
        actor=_string(row['actor_id'],'evaluation actor id')
        if actor in seen:raise ValueError('evaluation actor duplicate')
        seen.add(actor)
        task=row['task'];motion=row['motion']
        _fields(task,tuple(field.name for field in fields(TaskSpec)),'evaluation task')
        _fields(motion,tuple(field.name for field in fields(MotionSpec)),'evaluation motion')
        _int(task['dwell_frames'],'evaluation dwell',1)
        if task['completion_rule'] not in ('inside_goal_and_stopped','past_goal_line'):
            raise ValueError('evaluation completion rule invalid')
        if not isinstance(task['temporary_goals'],list):raise ValueError('evaluation temporary goals invalid')
        def project_goal(raw,kind):
            goal=_goal(raw,actor)
            if goal.kind!=kind:raise ValueError('evaluation goal kind invalid')
            region=raw['region']
            if not isinstance(region,dict) or 'center_sl_m' not in region or 'radius_m' not in region:
                raise ValueError('evaluation goal region invalid')
            _vector(region['center_sl_m'],2,'evaluation goal center')
            if _finite(region['radius_m'],'evaluation goal radius')<=0:
                raise ValueError('evaluation goal radius invalid')
            return goal
        final=project_goal(task['final_goal'],'final')
        temporary=tuple(project_goal(goal,'temporary') for goal in task['temporary_goals'])
        if len({goal.goal_ref for goal in (final,*temporary)})!=len(temporary)+1:
            raise ValueError('evaluation goal duplicate')
        if _finite(motion['stop_speed_epsilon'],'evaluation stop speed')<=0:
            raise ValueError('evaluation stop speed invalid')
        actors.append(_EvaluationActor(actor,TaskSpec(final,temporary,task['completion_rule'],
                                                        task['dwell_frames'],task['runout_s_m']),MotionSpec(**motion)))
    window=settings.get('stagnation_window_frames',40)
    if type(window) is not int or window<1:raise ValueError('evaluation stagnation window invalid')
    distance=_finite(settings.get('stagnation_distance_m',.05),'evaluation stagnation distance')
    if distance<0:raise ValueError('evaluation stagnation distance invalid')
    return clock,_EvaluationScene(tuple(actors),timeout,tail,warmup),dict(settings,architecture_id=architecture)


def _reader_identity(info):
    return {'kind':'posix_dev_ino','device':info.st_dev,'file':info.st_ino}


def _reader_signature(info):
    return (info.st_dev,info.st_ino,info.st_mode,info.st_nlink,info.st_size,info.st_mtime_ns,info.st_ctime_ns)


def _reader_validate_identity(identity):
    if (not isinstance(identity,dict) or set(identity)!={'kind','device','file'}
            or identity['kind']!='posix_dev_ino' or type(identity['device']) is not int or identity['device']<0
            or type(identity['file']) is not int or identity['file']<1):
        raise ValueError('reader file identity invalid')
    return identity


def _reader_open_root(path):
    if (os.name!='posix' or not isinstance(path,str) or not path.startswith('/') or path.startswith('//')
            or path=='/' or '\0' in path or os.path.normpath(path)!=path
            or any(not hasattr(os,name) for name in ('O_DIRECTORY','O_NOFOLLOW','O_CLOEXEC'))):
        raise ValueError('restricted root is unavailable or unsafe')
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
    current=os.open('/',flags)
    try:
        for part in path.strip('/').split('/'):
            following=os.open(part,flags,dir_fd=current)
            os.close(current);current=following
        return current
    except BaseException:
        os.close(current)
        raise


def _reader_open_file(root_fd,relative):
    if not hasattr(os,'O_NONBLOCK'):raise ValueError('nonblocking evidence open unavailable')
    parts=_relative(relative).split('/')
    parent=os.dup(root_fd)
    try:
        flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
        for part in parts[:-1]:
            following=os.open(part,flags,dir_fd=parent)
            os.close(parent);parent=following
        fd=os.open(parts[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK,dir_fd=parent)
        try:
            info=os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1:
                raise ValueError('evidence file type or links invalid')
            return fd
        except BaseException:
            os.close(fd)
            raise
    finally:
        os.close(parent)


class _VerifiedCaptureStream:
    """A single sequential read; verification succeeds only after observed EOF."""
    __slots__=('__owner','__root_key','__fd','__before','__expected_sha','__expected_size',
               '__digest','__count','__buffer','__source_eof','__closed')
    def __init__(self,owner,root_key,fd,expected_sha,expected_size):
        self.__owner=owner;self.__root_key=root_key;self.__fd=fd;self.__before=os.fstat(fd)
        self.__expected_sha=expected_sha;self.__expected_size=expected_size
        self.__digest=hashlib.sha256();self.__count=0;self.__buffer=bytearray()
        self.__source_eof=False;self.__closed=False

    def __enter__(self):
        if self.__closed:raise ValueError('evidence stream is closed')
        return self

    def _consume(self,data):
        self.__digest.update(data);self.__count+=len(data);return data

    def read(self,size=-1):
        try:return self._read(size)
        except Exception as exc:
            self.__owner._stream_error(type(exc).__name__+': '+str(exc))
            raise

    def _read(self,size=-1):
        if self.__closed:raise ValueError('evidence stream is closed')
        if type(size) is not int or size < -1:raise ValueError('invalid evidence read size')
        if size==0:return b''
        chunks=[]
        if self.__buffer:
            take=len(self.__buffer) if size<0 else min(size,len(self.__buffer))
            chunks.append(bytes(self.__buffer[:take]));del self.__buffer[:take]
            if size>0:size-=take
        while not self.__source_eof and size!=0:
            length=65536 if size<0 else min(size,65536)
            chunk=os.read(self.__fd,length)
            if not chunk:self.__source_eof=True;break
            chunks.append(chunk)
            if size>0:size-=len(chunk)
        return self._consume(b''.join(chunks))

    def readline(self,size=-1):
        try:return self._readline(size)
        except Exception as exc:
            self.__owner._stream_error(type(exc).__name__+': '+str(exc))
            raise

    def _readline(self,size=-1):
        if self.__closed:raise ValueError('evidence stream is closed')
        if type(size) is not int or size < -1:raise ValueError('invalid evidence read size')
        if size==0:return b''
        while True:
            limit=len(self.__buffer) if size<0 else min(size,len(self.__buffer))
            newline=self.__buffer.find(b'\n',0,limit)
            if newline>=0:
                end=newline+1
                data=bytes(self.__buffer[:end]);del self.__buffer[:end]
                return self._consume(data)
            if size>0 and len(self.__buffer)>=size:
                data=bytes(self.__buffer[:size]);del self.__buffer[:size]
                return self._consume(data)
            if self.__source_eof:
                data=bytes(self.__buffer);self.__buffer.clear()
                return self._consume(data)
            if len(self.__buffer)>16*1024*1024:
                raise ValueError('evidence line exceeds limit')
            chunk=os.read(self.__fd,65536)
            if chunk:self.__buffer.extend(chunk)
            else:self.__source_eof=True

    def __iter__(self):return self
    def __next__(self):
        value=self.readline()
        if not value:raise StopIteration
        return value

    def _abort(self,reason):
        if self.__closed:return
        self.__owner._stream_error(reason)
        self.__closed=True
        try:os.close(self.__fd)
        except Exception as exc:self.__owner._stream_error(type(exc).__name__+': '+str(exc))
        finally:self.__owner._stream_done(self)

    def __exit__(self,kind,value,traceback):
        if self.__closed:return False
        if kind is not None:
            self._abort('consumer exception before verified close')
            return False
        try:
            if not self.__source_eof or self.__buffer:raise ValueError('evidence stream did not reach EOF')
            after=os.fstat(self.__fd)
            if _reader_signature(self.__before)!=_reader_signature(after):
                raise ValueError('evidence file identity or metadata changed')
            if self.__count!=self.__before.st_size or (self.__expected_size is not None
                    and self.__count!=self.__expected_size):
                raise ValueError('evidence file size mismatch')
            if self.__digest.hexdigest()!=self.__expected_sha:raise ValueError('evidence file hash mismatch')
            self.__owner._check_root(self.__root_key)
        except Exception as exc:
            self._abort(type(exc).__name__+': '+str(exc))
            raise
        else:
            self.__closed=True
            try:os.close(self.__fd)
            except Exception as exc:
                self.__owner._stream_error(type(exc).__name__+': '+str(exc))
                raise
            finally:self.__owner._stream_done(self)
        return False


class _RoleCaptureView:
    """A fixed-role view; the caller never chooses another actor or root."""
    __slots__=('__reader','__prefix')
    def __init__(self,reader,actor):
        self.__reader=reader
        self.__prefix='roles/'+hashlib.sha256(actor.encode('utf-8')).hexdigest()+'/'
    def open_verified(self,relative_path,*,sha256,nbytes=None):
        try:relative=_relative(relative_path)
        except Exception as exc:
            self.__reader._stream_error(type(exc).__name__+': '+str(exc))
            raise
        return self.__reader.open_verified('capture',self.__prefix+relative,
                                           sha256=sha256,nbytes=nbytes)


class _FrozenCaptureReader:
    """Bind one worker to externally anchored roots and a closed file allowlist."""
    def __init__(self,run_anchor,run_scope,*,registry_bytes,registry_file_identity,root_identities,frame_seal,capture_inputs):
        anchor=_plain(run_anchor);scope=_plain(run_scope);seal=_plain(frame_seal)
        roots=_plain(root_identities);capture=_plain(capture_inputs)
        _fields(anchor,('schema_version','plan_id','registry_path','registry_sha256'),'reader anchor')
        _fields(scope,('schema_version','plan_id','run_id','episode_id','episode_attempt_id','registry_sha256'),'reader scope')
        if (anchor['schema_version']!='capture_run_anchor.v1' or scope['schema_version']!='replay_run_scope.v1'
                or anchor['plan_id']!=scope['plan_id'] or anchor['registry_sha256']!=scope['registry_sha256']
                or not _sha(anchor['registry_sha256']) or not isinstance(registry_bytes,bytes)
                or _digest(registry_bytes)!=anchor['registry_sha256']):
            raise ValueError('reader external anchor mismatch')
        for key in ('plan_id','run_id','episode_id','episode_attempt_id'):_string(scope[key],'reader '+key)
        registry=_json(registry_bytes)
        if _canonical(registry)!=registry_bytes or not isinstance(registry,dict):
            raise ValueError('reader registry is not canonical')
        if (registry.get('schema_version')!='capture_run_registry.v2'
                or any(registry.get(key)!=scope[key] for key in ('plan_id','run_id','episode_id','episode_attempt_id'))):
            raise ValueError('reader registry scope mismatch')
        spec=registry.get('run_spec')
        if (not isinstance(spec,dict) or _digest(_canonical(spec))!=registry.get('run_spec_sha256')
                or not isinstance(spec.get('episodes'),list) or len(spec['episodes'])!=1
                or not isinstance(spec['episodes'][0],dict) or spec['episodes'][0].get('episode_id')!=scope['episode_id']):
            raise ValueError('reader registry RunSpec mismatch')
        self._anchor=anchor;self._scope=scope;self._registry_bytes=registry_bytes
        self._registry_identity=_reader_validate_identity(_plain(registry_file_identity));self._pid=os.getpid()
        self._roots={};self._files={};self._active=set();self._errors=[];self._closed=False
        try:
            self._check_registry()
            self._bind_roots(registry,roots)
            self._bind_files(registry,seal,capture)
        except BaseException:
            for fd,_,_ in self._roots.values():os.close(fd)
            self._roots.clear();self._closed=True
            raise

    def _check_registry(self):
        path=self._anchor['registry_path']
        if not isinstance(path,str) or not path.startswith('/') or path.startswith('//') or path=='/' or os.path.normpath(path)!=path:
            raise ValueError('reader registry path invalid')
        parent,name=os.path.split(path)
        directory=_reader_open_root(parent)
        try:
            fd=_reader_open_file(directory,name)
            try:
                before=os.fstat(fd)
                if _reader_identity(before)!=self._registry_identity or before.st_size>16*1024*1024:
                    raise ValueError('reader registry identity mismatch')
                parts=[];total=0
                while True:
                    value=os.read(fd,65536)
                    if not value:break
                    total+=len(value)
                    if total>16*1024*1024:raise ValueError('reader registry exceeds limit')
                    parts.append(value)
                if _reader_signature(before)!=_reader_signature(os.fstat(fd)):
                    raise ValueError('reader registry changed')
                data=b''.join(parts)
                if data!=self._registry_bytes or _digest(data)!=self._anchor['registry_sha256']:
                    raise ValueError('reader registry bytes mismatch')
            finally:os.close(fd)
        finally:os.close(directory)

    def _bind_roots(self,registry,roots):
        runtime=registry.get('python_runtime')
        if (not isinstance(runtime,dict) or not isinstance(runtime.get('runtime_roots'),list)
                or any(not isinstance(item,dict) or set(item)!={'root_id','path'}
                       or not isinstance(item['root_id'],str) or not item['root_id'] for item in runtime['runtime_roots'])):
            raise ValueError('reader runtime roots invalid')
        expected=[{'role':role,'root_id':None,'path':registry.get(role+'_root')} for role in ('trace','capture','source')]
        expected.extend({'role':'runtime','root_id':item.get('root_id'),'path':item.get('path')}
                        for item in runtime['runtime_roots'] if isinstance(item,dict))
        expected.sort(key=lambda item:(item['role'],item['root_id'] or ''))
        if not isinstance(roots,list) or len(roots)!=len(expected):raise ValueError('reader root list mismatch')
        seen=set();paths=[]
        for item,wanted in zip(roots,expected):
            _fields(item,('role','root_id','path','file_identity'),'reader root')
            _reader_validate_identity(item['file_identity'])
            if any(item[key]!=wanted[key] for key in ('role','root_id','path')):
                raise ValueError('reader root declaration mismatch')
            key=(item['role'],item['root_id']);path=item['path']
            if key in self._roots:raise ValueError('reader root duplicate')
            if any(os.path.commonpath((path,other)) in (path,other) for other in paths):
                raise ValueError('reader roots overlap')
            fd=_reader_open_root(path)
            try:
                identity=_reader_identity(os.fstat(fd))
                if identity!=item['file_identity'] or (identity['device'],identity['file']) in seen:
                    raise ValueError('reader root identity mismatch or alias')
                seen.add((identity['device'],identity['file']));paths.append(path)
                self._roots[key]=(fd,path,identity)
            except BaseException:
                os.close(fd)
                raise
        for role in ('trace','capture'):
            root_path=self._roots[(role,None)][1]
            if os.path.commonpath((self._anchor['registry_path'],root_path))==root_path:
                raise ValueError('reader registry inside output root')

    def _allow(self,root,root_id,path,digest,size,*,allow_identical=False):
        key=(root,root_id,_relative(path))
        if (root,root_id) not in self._roots or not _sha(digest):
            raise ValueError('reader allowlist identity invalid')
        if size is not None:_int(size,'reader allowed size',0)
        value=(digest,size)
        if key in self._files and (self._files[key]!=value or not allow_identical):
            raise ValueError('reader allowlist duplicate or conflicts')
        self._files[key]=value

    def _bind_files(self,registry,seal,capture):
        _fields(seal,('schema_version','episode_id','steps_relative_path','steps_sha256','steps_nbytes','rows',
                      'first_frame','last_frame','run_spec_relative_path','run_spec_file_sha256'),'reader frame seal')
        if seal['schema_version']!='frame_seal.v1' or seal['episode_id']!=self._scope['episode_id']:
            raise ValueError('reader frame seal identity mismatch')
        self._allow('trace',None,seal['steps_relative_path'],seal['steps_sha256'],seal['steps_nbytes'])
        self._allow('trace',None,seal['run_spec_relative_path'],seal['run_spec_file_sha256'],None)
        if not isinstance(capture,list):raise ValueError('reader capture list invalid')
        previous=''
        for item in capture:
            _fields(item,('relative_path','nbytes','sha256'),'reader capture input')
            if item['relative_path']<=previous:raise ValueError('reader capture list not sorted')
            previous=item['relative_path']
            self._allow('capture',None,item['relative_path'],item['sha256'],item['nbytes'])
        deps=registry.get('replay_dependencies')
        if (not isinstance(deps,list) or _digest(_canonical(deps))!=registry.get('replay_dependency_manifest_sha256')):
            raise ValueError('reader source list or digest invalid')
        for item in deps:
            _fields(item,('module','relative_path','sha256','is_package'),'reader source input')
            self._allow('source',None,item['relative_path'],item['sha256'],None)
        runtime=registry['python_runtime']
        for name in ('launcher','sys_executable','process_image'):
            item=runtime.get(name)
            _fields(item,('root_id','relative_path','sha256'),'reader runtime input')
            self._allow('runtime',item['root_id'],item['relative_path'],item['sha256'],None,allow_identical=True)
        for item in runtime.get('cpython_libraries',[]):
            _fields(item,('role','linkage','root_id','relative_path','sha256'),'reader cpython input')
            self._allow('runtime',item['root_id'],item['relative_path'],item['sha256'],None,allow_identical=True)
        standard=runtime.get('stdlib_manifest')
        if not isinstance(standard,list) or _digest(_canonical(standard))!=runtime.get('stdlib_manifest_sha256'):
            raise ValueError('reader stdlib list or digest invalid')
        previous=''
        for item in standard:
            _fields(item,('module','origin','root_id','relative_path','sha256'),'reader stdlib input')
            module=_string(item['module'],'reader stdlib module')
            if '\0' in module or module<=previous:raise ValueError('reader stdlib modules not strictly sorted')
            previous=module
            if item['origin'] in ('file','extension'):
                self._allow('runtime',item['root_id'],item['relative_path'],item['sha256'],None,allow_identical=True)
            elif item['origin'] not in ('builtin','frozen') or any(item[key] is not None for key in ('root_id','relative_path','sha256')):
                raise ValueError('reader stdlib origin invalid')
        actors=registry.get('run_spec',{}).get('scene',{}).get('actors',[])
        if (not isinstance(actors,list) or not actors or any(not isinstance(item,dict)
                or not isinstance(item.get('actor_id'),str) or not item['actor_id'] for item in actors)):
            raise ValueError('reader role list invalid')
        self._actors={item['actor_id'] for item in actors}
        if len(self._actors)!=len(actors):raise ValueError('reader role list contains duplicates')

    def _check_root(self,key):
        if os.getpid()!=self._pid or self._closed or key not in self._roots:raise ValueError('reader root is closed or cross-process')
        fd,path,identity=self._roots[key]
        if _reader_identity(os.fstat(fd))!=identity:raise ValueError('reader root handle changed')
        reopened=_reader_open_root(path)
        try:
            if _reader_identity(os.fstat(reopened))!=identity:raise ValueError('reader root path changed')
        finally:os.close(reopened)

    def _stream_error(self,reason):self._errors.append(reason)
    def _stream_done(self,stream):self._active.discard(stream)

    def read_registry(self,anchor):
        try:
            if os.getpid()!=self._pid or self._closed or _plain(anchor)!=self._anchor:raise ValueError('reader registry anchor mismatch')
            self._check_registry()
            return self._registry_bytes
        except Exception as exc:
            self._stream_error(type(exc).__name__+': '+str(exc))
            raise

    def open_verified(self,root,relative_path,*,sha256,nbytes=None,root_id=None):
        try:
            if os.getpid()!=self._pid or self._closed:raise ValueError('reader is closed or cross-process')
            if root not in ('trace','capture','source','runtime') or (root=='runtime')!=(root_id is not None):
                raise ValueError('reader root or root id invalid')
            key=(root,root_id,_relative(relative_path))
            if key not in self._files or self._files[key]!=(sha256,nbytes):
                raise ValueError('file is not in the frozen reader allowlist')
            self._check_root((root,root_id))
            fd=_reader_open_file(self._roots[(root,root_id)][0],relative_path)
            try:stream=_VerifiedCaptureStream(self,(root,root_id),fd,sha256,nbytes)
            except BaseException:
                os.close(fd)
                raise
            self._active.add(stream)
            return stream
        except Exception as exc:
            self._stream_error(type(exc).__name__+': '+str(exc))
            raise

    def role_view(self,actor_id):
        try:
            if (os.getpid()!=self._pid or self._closed or not isinstance(actor_id,str)
                    or actor_id not in self._actors):raise ValueError('reader role is not registered')
            return _RoleCaptureView(self,actor_id)
        except Exception as exc:
            self._stream_error(type(exc).__name__+': '+str(exc))
            raise

    def close(self):
        if self._closed:return
        if os.getpid()!=self._pid:raise ValueError('reader close is cross-process')
        for stream in tuple(self._active):stream._abort('evidence stream left open')
        try:
            try:self._check_registry()
            except Exception as exc:self._stream_error(type(exc).__name__+': '+str(exc))
            for key in self._roots:
                try:self._check_root(key)
                except Exception as exc:self._stream_error(type(exc).__name__+': '+str(exc))
        finally:
            for fd,_,_ in self._roots.values():
                try:os.close(fd)
                except Exception as exc:self._stream_error(type(exc).__name__+': '+str(exc))
            self._roots.clear();self._closed=True
        if self._errors:raise ValueError('reader evidence incomplete: '+'; '.join(self._errors))

    def __enter__(self):
        if os.getpid()!=self._pid or self._closed:raise ValueError('reader is closed or cross-process')
        return self

    def __exit__(self,kind,value,traceback):
        if kind is not None:
            try:self.close()
            except Exception:pass
            return False
        self.close()
        return False


def _state(value,actor):
    _fields(value,('actor_id','position_sl_m','velocity_sl_m','body_heading_rad','motion_heading_rad',
                   'box_vertices_sl_m','availability'),'actor state')
    if value['actor_id']!=actor or value['availability']!='live':raise ValueError('actor state identity or availability invalid')
    position=_vector(value['position_sl_m'],2,'actor position');velocity=_vector(value['velocity_sl_m'],2,'actor velocity')
    heading=_finite(value['body_heading_rad'],'body heading');motion=value['motion_heading_rad']
    if motion is not None:_finite(motion,'motion heading')
    vertices=value['box_vertices_sl_m']
    if not isinstance(vertices,list) or len(vertices)<3:raise ValueError('actor polygon incomplete')
    return ActorState(actor,position,velocity,heading,motion,tuple(_vector(point,2,'actor polygon') for point in vertices),'live')


def _event(value,frame):
    _fields(value,('frame','actor_ids','event_kind','evidence'),'contact event')
    event_frame=_int(value['frame'],'event frame',0)
    if event_frame>frame:raise ValueError('contact event is from the future')
    actors=value['actor_ids'];kind=_string(value['event_kind'],'event kind')
    if not isinstance(actors,list) or not actors or any(not isinstance(x,str) or not x for x in actors):
        raise ValueError('contact actor ids invalid')
    if not isinstance(value['evidence'],dict):raise ValueError('contact evidence invalid')
    return ContactEvent(event_frame,tuple(actors),kind,value['evidence'])


def _world(value):
    _fields(value,('episode_id','frame','native_frame','time_ns','actors','feedback','contact_events'),'world frame')
    episode=_string(value['episode_id'],'episode');frame=_int(value['frame'],'frame',0)
    native=_int(value['native_frame'],'native frame',0);timestamp=_int(value['time_ns'],'time',0)
    actors=value['actors'];feedback=value['feedback']
    if not isinstance(actors,dict) or not actors or not isinstance(feedback,dict) or set(actors)!=set(feedback):
        raise ValueError('world actor set invalid')
    states={key:_state(item,_string(key,'actor id')) for key,item in actors.items()};readbacks={}
    for key,item in feedback.items():
        _fields(item,('actor_id','frame','own_state','applied_command_id','control_readback','tracking_error'),'feedback')
        if item['actor_id']!=key or _int(item['frame'],'feedback frame',0)!=frame:
            raise ValueError('feedback actor or frame mismatch')
        own=_state(item['own_state'],key)
        if own!=states[key]:raise ValueError('feedback state differs from physical state')
        command=item['applied_command_id']
        if command is not None:_string(command,'applied command id')
        if not isinstance(item['control_readback'],dict) or not isinstance(item['tracking_error'],dict):
            raise ValueError('feedback control fields invalid')
        readbacks[key]=ExecutionFeedback(key,frame,own,command,item['control_readback'],item['tracking_error'])
    events=value['contact_events']
    if not isinstance(events,list):raise ValueError('contact event list invalid')
    contacts=tuple(_event(x,frame) for x in events)
    if any(not set(event.actor_ids).issubset(states) for event in contacts):raise ValueError('contact event actor mismatch')
    return WorldFrame(episode,frame,native,timestamp,states,readbacks,contacts)


def _goal(value,actor):
    _fields(value,('goal_ref','owner_actor_id','region','kind'),'intent goal')
    if value['owner_actor_id']!=actor or not isinstance(value['region'],dict):raise ValueError('intent goal owner or region invalid')
    return GoalSpec(_string(value['goal_ref'],'goal ref'),actor,value['region'],_string(value['kind'],'goal kind'))


def _active(value,actor,frame):
    _fields(value,('intent','activated_frame','age_frames'),'active intent')
    intent=value['intent'];_fields(intent,('actor_id','intent_id','sequence','action','goal_ref','desired_speed_mps',
                                         'proposed_frame','replaces','goal_snapshot'),'behavior intent')
    if intent['actor_id']!=actor:raise ValueError('active intent actor mismatch')
    proposed=_int(intent['proposed_frame'],'proposed frame',0);activated=_int(value['activated_frame'],'activation frame',0)
    age=_int(value['age_frames'],'intent age',0)
    if not proposed<=activated<=frame or age!=frame-activated:raise ValueError('active intent timing invalid')
    replacement=intent['replaces']
    if replacement is not None:_string(replacement,'replaced intent')
    goal=_goal(intent['goal_snapshot'],actor) if intent['goal_snapshot'] is not None else None
    goal_ref=_string(intent['goal_ref'],'intent goal ref')
    if goal is not None and (goal.goal_ref!=goal_ref or goal.kind!='temporary'):raise ValueError('dynamic goal mismatch')
    speed=_finite(intent['desired_speed_mps'],'intent speed')
    if speed<0:raise ValueError('intent speed negative')
    value_intent=BehaviorIntent(actor,_string(intent['intent_id'],'intent id'),_int(intent['sequence'],'intent sequence',0),
                                _string(intent['action'],'intent action'),goal_ref,speed,proposed,replacement,goal)
    return ActiveIntent(value_intent,activated,age)


def _command(value,frame,actors):
    _fields(value,('actor_id','command_id','plan_id','intent_id','issued_frame','apply_frame','valid_through_frame',
                   'control_type','control_values','saturation'),'command')
    actor=_string(value['actor_id'],'command actor')
    if actor not in actors or _int(value['issued_frame'],'issued frame',0)!=frame:
        raise ValueError('command actor or issued frame invalid')
    apply=_int(value['apply_frame'],'apply frame',1);valid=_int(value['valid_through_frame'],'valid frame',1)
    if apply!=frame+1 or valid!=apply:raise ValueError('command application time invalid')
    for name in ('plan_id','intent_id'):
        if value[name] is not None:_string(value[name],name)
    if value['control_type'] not in ('vehicle','walker') or not isinstance(value['control_values'],dict) or not isinstance(value['saturation'],dict):
        raise ValueError('command control fields invalid')
    return ActuatorCommand(actor,_string(value['command_id'],'command id'),value['plan_id'],value['intent_id'],
                           frame,apply,valid,value['control_type'],value['control_values'],value['saturation'])


def _task(value,world):
    _fields(value,('frame','per_actor_status','goal_events','contact_events','joint_status','termination_reason'),'task result')
    if _int(value['frame'],'task frame',0)!=world.frame:raise ValueError('task frame mismatch')
    statuses=value['per_actor_status']
    if not isinstance(statuses,dict) or set(statuses)!=set(world.actors) or any(x not in ('pending','complete','terminated') for x in statuses.values()):
        raise ValueError('task actor statuses invalid')
    if not isinstance(value['goal_events'],list) or any(not isinstance(x,dict) for x in value['goal_events']):
        raise ValueError('task goal events invalid')
    if not isinstance(value['contact_events'],list):raise ValueError('task contact events invalid')
    events=tuple(_event(x,world.frame) for x in value['contact_events'])
    if events!=world.contact_events:raise ValueError('task contact events differ from world')
    reason=value['termination_reason']
    if reason is not None and reason not in ('contact','overlap','timeout','complete'):
        raise ValueError('task termination reason invalid')
    if value['joint_status']!=(reason or 'running'):raise ValueError('task joint status invalid')
    return TaskResult(world.frame,statuses,tuple(value['goal_events']),events,value['joint_status'],reason)


def decode_replay_frame(raw):
    value=_json(raw)
    _fields(value,('world_frame','per_actor_observations','features','beliefs','decisions','pending_intents',
                   'active_intents','plans','issued_commands','task_result','ego_evidence'),'frame record')
    world=_world(value['world_frame']);active=value['active_intents'];commands=value['issued_commands']
    for key in ('per_actor_observations','features','beliefs','decisions','pending_intents','plans','ego_evidence'):
        if not isinstance(value[key],dict):raise ValueError('frame record mapping invalid')
    if not isinstance(active,dict) or not set(active).issubset(world.actors) or not isinstance(commands,list):
        raise ValueError('active intents or commands invalid')
    intents={actor:_active(item,actor,world.frame) for actor,item in active.items()}
    issued=tuple(_command(item,world.frame,world.actors) for item in commands)
    if len({item.actor_id for item in issued})!=len(issued):raise ValueError('duplicate command actor')
    return ReplayFrame('replay_frame.v1',world,intents,issued,_task(value['task_result'],world))


def _replay_typed_control(value):
    if type(value) is bool:return {'type':'bool','value':value}
    if type(value) is int:return {'type':'int','value':value}
    if type(value) is float and math.isfinite(value):return {'type':'float','value':value}
    if isinstance(value,(tuple,list)):
        return {'type':'vector','length':len(value),'items':[_replay_typed_control(item) for item in value]}
    raise ValueError('physical control value invalid')


def _replay_line(stream):
    value=stream.readline(16*1024*1024+1)
    if not value:return None
    if len(value)>16*1024*1024 or not value.endswith(b'\n'):
        raise ValueError('replay JSONL row truncated or too large')
    return value


def _replay_physical(raw,episode,frame,clock,actor_ids):
    value=_json(raw)
    _fields(value,('schema_version','episode_id','frame','native_frame','time_ns','world_frame','completeness','reason'),
            'physical capture')
    _int(value['native_frame'],'physical native frame',0)
    if (value['schema_version']!='physical_capture.v1' or value['episode_id']!=episode
            or type(value['frame']) is not int or value['frame']!=frame
            or value['completeness']!='complete' or value['reason'] is not None
            or type(value['time_ns']) is not int or value['time_ns']!=frame*clock.physics_step_ns):
        raise ValueError('physical capture identity or clock invalid')
    world=value['world_frame']
    if (not isinstance(world,dict) or world.get('episode_id')!=episode or world.get('frame')!=frame
            or world.get('native_frame')!=value['native_frame'] or world.get('time_ns')!=value['time_ns']
            or not isinstance(world.get('actors'),dict) or set(world['actors'])!=actor_ids
            or not isinstance(world.get('feedback'),dict) or set(world['feedback'])!=actor_ids):
        raise ValueError('physical captured world identity invalid')
    return value


def _replay_evaluation(reader,*,run_anchor,run_scope,binding,frame_seal,episode_end,capture_inputs):
    """Recompute actual evaluation streams in one restricted worker; raise on every gap."""
    from .evaluation import TaskEvaluator
    anchor=_plain(run_anchor);scope=_plain(run_scope);bound=_plain(binding)
    seal=_plain(frame_seal);end=_plain(episode_end);inputs=_plain(capture_inputs)
    _fields(anchor,('schema_version','plan_id','registry_path','registry_sha256'),'replay anchor')
    _fields(scope,('schema_version','plan_id','run_id','episode_id','episode_attempt_id','registry_sha256'),'replay scope')
    _fields(bound,tuple(field.name for field in fields(CaptureRunBinding)),'replay binding')
    _fields(seal,('schema_version','episode_id','steps_relative_path','steps_sha256','steps_nbytes','rows',
                  'first_frame','last_frame','run_spec_relative_path','run_spec_file_sha256'),'replay frame seal')
    _fields(end,('schema_version','episode_id','terminal_frame','terminal_reason','last_frame','final_reason',
                 'tail_frames','actor_ids'),'replay episode end')
    for key in ('plan_id','run_id','episode_id','episode_attempt_id'):_string(scope[key],'replay '+key)
    data=reader.read_registry(run_anchor)
    if (not isinstance(data,bytes) or _digest(data)!=anchor['registry_sha256']
            or anchor['registry_sha256']!=scope['registry_sha256']):raise ValueError('replay registry anchor mismatch')
    registry=_json(data)
    _fields(registry,('schema_version','plan_id','run_id','episode_id','episode_attempt_id','run_spec',
                      'run_spec_sha256','trace_root','capture_root','source_root','replay_dependencies',
                      'replay_dependency_manifest_sha256','sensor_retention','python_runtime'),'replay registry')
    if (_canonical(registry)!=data or registry['schema_version']!='capture_run_registry.v2'
            or scope['schema_version']!='replay_run_scope.v1' or anchor['schema_version']!='capture_run_anchor.v1'
            or any(registry[key]!=scope[key] for key in ('plan_id','run_id','episode_id','episode_attempt_id'))
            or anchor['plan_id']!=scope['plan_id'] or bound['schema_version']!='capture_run_binding.v1'
            or bound['plan_id']!=scope['plan_id'] or bound['registry_sha256']!=scope['registry_sha256']):
        raise ValueError('replay registry scope or binding mismatch')
    spec=registry['run_spec']
    if (not isinstance(spec,dict) or not _sha(registry['run_spec_sha256']) or _digest(_canonical(spec))!=registry['run_spec_sha256']
            or bound['run_spec_sha256']!=registry['run_spec_sha256']):
        raise ValueError('replay frozen RunSpec mismatch')
    if (not isinstance(spec.get('episodes'),list) or len(spec['episodes'])!=1
            or not isinstance(spec['episodes'][0],dict) or spec['episodes'][0].get('episode_id')!=scope['episode_id']):
        raise ValueError('replay RunSpec episode mismatch')
    clock,scene,settings=_evaluation_projection(spec)
    actor_ids={actor.actor_id for actor in scene.actors};ordered_actors=sorted(actor_ids)
    bound_actors=bound['actor_ids']
    if (not isinstance(bound_actors,list) or any(not isinstance(actor,str) for actor in bound_actors)
            or len(bound_actors)!=len(set(bound_actors)) or set(bound_actors)!=actor_ids
            or bound['episode_id']!=scope['episode_id']
            or any(type(bound[key]) is not int for key in ('physics_step_ns','timeout_frames','tail_frames'))
            or bound['physics_step_ns']!=clock.physics_step_ns or bound['timeout_frames']!=scene.timeout_frames
            or bound['tail_frames']!=scene.tail_frames or bound['trace_root']!=registry['trace_root']
            or bound['capture_root']!=registry['capture_root']
            or bound['replay_dependency_manifest_sha256']!=registry['replay_dependency_manifest_sha256']):
        raise ValueError('replay binding differs from frozen RunSpec')
    if (seal['schema_version']!='frame_seal.v1' or seal['episode_id']!=scope['episode_id']
            or type(seal['first_frame']) is not int or seal['first_frame']!=0
            or type(seal['last_frame']) is not int or seal['last_frame']<0
            or type(seal['rows']) is not int or seal['rows']!=seal['last_frame']+1
            or end['schema_version']!='episode_capture_end.v1' or end['episode_id']!=scope['episode_id']):
        raise ValueError('replay seal or episode end identity invalid')
    _int(seal['steps_nbytes'],'replay trace size',0)
    if not _sha(seal['steps_sha256']) or not _sha(seal['run_spec_file_sha256']):
        raise ValueError('replay seal hash invalid')
    _relative(seal['steps_relative_path']);_relative(seal['run_spec_relative_path'])
    if not isinstance(inputs,list):raise ValueError('replay capture inputs invalid')
    refs={};prior=''
    for item in inputs:
        _fields(item,('relative_path','nbytes','sha256'),'replay capture input')
        path=_relative(item['relative_path'])
        if path<=prior or not _sha(item['sha256']):raise ValueError('replay capture input order or hash invalid')
        _int(item['nbytes'],'replay capture size',0);refs[path]=item;prior=path
    for path in ('evaluation/physical.jsonl','evaluation/results.jsonl','evaluation/episode_end.jsonl'):
        if path not in refs:raise ValueError('replay required capture file missing: '+path)
    with reader.open_verified('trace',seal['run_spec_relative_path'],sha256=seal['run_spec_file_sha256']) as stream:
        actual=stream.read(16*1024*1024+1)
        if len(actual)>16*1024*1024 or stream.read(1):raise ValueError('replay RunSpec file exceeds size limit')
        decoded_spec=_json(actual)
        if _canonical(decoded_spec)!=_canonical(spec):raise ValueError('replay trace RunSpec differs from registry')
    evaluator=TaskEvaluator(clock,settings);evaluator.reset(scene)
    previous_commands={};previous_active={};first=None;last=None;last_native=None;count=0
    digest=hashlib.sha256()
    with ExitStack() as stack:
        trace=stack.enter_context(reader.open_verified('trace',seal['steps_relative_path'],
                                      sha256=seal['steps_sha256'],nbytes=seal['steps_nbytes']))
        streams={}
        for name in ('physical','results','episode_end'):
            path='evaluation/'+name+'.jsonl';ref=refs[path]
            streams[name]=stack.enter_context(reader.open_verified('capture',path,sha256=ref['sha256'],nbytes=ref['nbytes']))
        for frame in range(-scene.warmup_frames,0):
            line=_replay_line(streams['physical'])
            if line is None:raise ValueError('replay physical warmup incomplete')
            physical=_replay_physical(line,scope['episode_id'],frame,clock,actor_ids)
            native=physical['native_frame']
            if last_native is not None and native<=last_native:raise ValueError('replay native frame not increasing')
            last_native=native
        while True:
            trace_line=_replay_line(trace);physical_line=_replay_line(streams['physical']);result_line=_replay_line(streams['results'])
            if trace_line is None and physical_line is None and result_line is None:break
            if trace_line is None or physical_line is None or result_line is None:
                raise ValueError('replay trace or capture frame count mismatch')
            row=decode_replay_frame(trace_line);world=row.world_frame;frame=count
            if (world.episode_id!=scope['episode_id'] or world.frame!=frame
                    or world.time_ns!=frame*clock.physics_step_ns or set(world.actors)!=actor_ids):
                raise ValueError('replay trace episode, frame, clock or actor mismatch')
            physical=_replay_physical(physical_line,scope['episode_id'],frame,clock,actor_ids)
            if (physical['native_frame']!=world.native_frame
                    or (last_native is not None and world.native_frame<=last_native)):
                raise ValueError('replay physical native frame mismatch')
            last_native=world.native_frame
            expected_world=_plain(world)
            for feedback in expected_world['feedback'].values():
                values=feedback['control_readback']
                if not isinstance(values,dict) or any(not isinstance(key,str) or not key for key in values):
                    raise ValueError('replay control fields invalid')
                feedback['control_readback']={key:_replay_typed_control(value) for key,value in values.items()}
            if _canonical(physical['world_frame'])!=_canonical(expected_world):
                raise ValueError('replay physical world differs from trace')
            captured=_json(result_line)
            _fields(captured,('schema_version','episode_id','frame','native_frame','task_result'),'evaluation capture')
            if (captured['schema_version']!='evaluation_capture.v1' or captured['episode_id']!=scope['episode_id']
                    or type(captured['frame']) is not int or captured['frame']!=frame
                    or type(captured['native_frame']) is not int or captured['native_frame']!=world.native_frame):
                raise ValueError('replay evaluation identity mismatch')
            recorded=_task(captured['task_result'],world)
            applied={}
            for actor,command in previous_commands.items():
                if world.feedback[actor].applied_command_id!=command.command_id:
                    raise ValueError('replay previous command readback mismatch')
                active=previous_active.get(actor)
                if active is not None and active.intent.intent_id==command.intent_id:applied[actor]=active
            actual_result=evaluator.update(world,applied)
            if (_canonical(actual_result)!=_canonical(row.task_result)
                    or _canonical(actual_result)!=_canonical(recorded)):
                raise ValueError('replayed evaluation differs from trace or capture')
            digest.update(_canonical(actual_result)+b'\n')
            if first is None and actual_result.termination_reason is not None:
                first=(frame,actual_result.termination_reason)
            final=first is not None and frame==first[0]+scene.tail_frames
            if first is not None and frame>first[0]+scene.tail_frames:
                raise ValueError('replay continues after expected terminal tail')
            commands={command.actor_id:command for command in row.issued_commands}
            if (final and commands) or (not final and set(commands)!=actor_ids):
                raise ValueError('replay frame command coverage invalid')
            previous_commands=commands;previous_active=dict(row.active_intents);last=(frame,actual_result.termination_reason)
            count+=1
        end_line=_replay_line(streams['episode_end'])
        if end_line is None or _replay_line(streams['episode_end']) is not None:
            raise ValueError('replay episode end count invalid')
        captured_end=_json(end_line)
        if _canonical(captured_end)!=_canonical(end):raise ValueError('replay episode end differs from request')
        if (first is None or last is None or count!=seal['rows'] or last[0]!=seal['last_frame']
                or type(end['terminal_frame']) is not int or type(end['last_frame']) is not int
                or type(end['tail_frames']) is not int or end['actor_ids']!=ordered_actors
                or (end['terminal_frame'],end['terminal_reason'])!=first
                or (end['last_frame'],end['final_reason'])!=last or end['tail_frames']!=scene.tail_frames
                or end['last_frame']!=end['terminal_frame']+end['tail_frames']):
            raise ValueError('replay terminal state or frame coverage mismatch')
    return {'schema_version':'replay_result.v1','run_id':scope['run_id'],'episode_id':scope['episode_id'],
            'episode_attempt_id':scope['episode_attempt_id'],'verified':True,'terminal_frame':first[0],
            'terminal_reason':first[1],'last_frame':last[0],'final_reason':last[1],'rows':count,
            'frame_results_sha256':digest.hexdigest(),'errors':[]}


def _bind_run_start(anchor,actual,*,scope,trace,capture_path,capture_identity,evaluator):
    """Bind independently supplied run scope to actual pre-reset state and held output roots."""
    from collections import deque
    from .evaluation import TaskEvaluator
    from . import evaluation,scenario
    if (type(anchor) is not CaptureRunAnchor or anchor.schema_version!='capture_run_anchor.v1'
            or type(scope) is not ReplayRunScope or scope.schema_version!='replay_run_scope.v1'
            or type(actual) is not RunSpec or anchor.plan_id!=scope.plan_id
            or anchor.registry_sha256!=scope.registry_sha256 or not _sha(anchor.registry_sha256)):
        raise ValueError('start anchor, scope or RunSpec invalid')
    for name in ('plan_id','run_id','episode_id','episode_attempt_id'):
        value=_string(getattr(scope,name),'start '+name)
        if '\0' in value:raise ValueError('start '+name+' invalid')
    path=anchor.registry_path
    if (not isinstance(path,str) or not path.startswith('/') or path.startswith('//') or path=='/'
            or '\0' in path or os.path.normpath(path)!=path):raise ValueError('start registry path invalid')
    parent,name=os.path.split(path);directory=_reader_open_root(parent)
    try:
        fd=_reader_open_file(directory,name)
        with os.fdopen(fd,'rb') as stream:
            before=os.fstat(stream.fileno());data=stream.read(16*1024*1024+1)
            if (len(data)>16*1024*1024 or len(data)!=before.st_size
                    or _reader_signature(before)!=_reader_signature(os.fstat(stream.fileno()))):
                raise ValueError('start registry changed or exceeds size limit')
    finally:os.close(directory)
    if _digest(data)!=anchor.registry_sha256:raise ValueError('start registry hash mismatch')
    registry=_json(data)
    _fields(registry,('schema_version','plan_id','run_id','episode_id','episode_attempt_id','run_spec',
                      'run_spec_sha256','trace_root','capture_root','source_root','replay_dependencies',
                      'replay_dependency_manifest_sha256','sensor_retention','python_runtime'),'start registry')
    if (_canonical(registry)!=data or registry['schema_version']!='capture_run_registry.v2'
            or any(registry[key]!=getattr(scope,key) for key in ('plan_id','run_id','episode_id','episode_attempt_id'))):
        raise ValueError('start registry scope mismatch')
    actual_bytes=_canonical(actual)
    if (not _sha(registry['run_spec_sha256']) or _digest(actual_bytes)!=registry['run_spec_sha256']
            or _canonical(registry['run_spec'])!=actual_bytes):raise ValueError('start RunSpec mismatch')
    if (len(actual.episodes)!=1 or actual.episodes[0].get('episode_id')!=scope.episode_id
            or type(actual.clock) is not ClockSpec or type(actual.scene) is not SceneSpec):
        raise ValueError('start actual episode or evaluator types invalid')
    for actor in actual.scene.actors:
        if (type(actor) is not ActorSpec or type(actor.task) is not TaskSpec or type(actor.motion) is not MotionSpec
                or type(actor.task.final_goal) is not GoalSpec
                or any(type(goal) is not GoalSpec for goal in actor.task.temporary_goals)):
            raise ValueError('start actual evaluation field types invalid')
    clock,projected,settings=_evaluation_projection(_plain(actual))
    actors=tuple(sorted(actor.actor_id for actor in projected.actors))
    if (type(evaluator) is not TaskEvaluator or getattr(evaluator.update,'__func__',None) is not TaskEvaluator.update
            or getattr(evaluator.reset,'__func__',None) is not TaskEvaluator.reset
            or evaluation.inside_goal is not scenario.inside_goal or evaluator.clock is not actual.clock
            or evaluator.scene is not actual.scene or _canonical(evaluator.settings)!=_canonical(settings)):
        raise ValueError('start actual evaluator or settings differ from RunSpec')
    if (evaluator.frame!=-1 or evaluator.episode!='unbound' or evaluator.reason is not None
            or evaluator.complete!=set() or evaluator.counts!={} or evaluator.counted!=set()
            or evaluator.events!=[] or evaluator.contacts!=[]):
        raise ValueError('start evaluator is not freshly reset')
    window=settings.get('stagnation_window_frames',40)
    if (set(evaluator.waiting)!=set(actors) or set(evaluator.stagnant)!=set(actors) or set(evaluator.history)!=set(actors)
            or any(type(evaluator.waiting[key]) is not int or evaluator.waiting[key]!=0
                   or type(evaluator.stagnant[key]) is not int or evaluator.stagnant[key]!=0
                   or type(evaluator.history[key]) is not deque or evaluator.history[key].maxlen!=window
                   or len(evaluator.history[key])!=0 for key in actors)):
        raise ValueError('start evaluator counters are not freshly reset')
    if (not isinstance(trace,dict) or set(trace)!={'root_path','root_identity','steps_identity','run_spec_bytes'}
            or trace['root_path']!=registry['trace_root'] or capture_path!=registry['capture_root']
            or actual.resources.get('output')!=registry['trace_root']):
        raise ValueError('start output roots differ from RunSpec or registry')
    _reader_validate_identity(trace['root_identity']);_reader_validate_identity(trace['steps_identity'])
    _reader_validate_identity(capture_identity)
    if _canonical(_json(trace['run_spec_bytes']))!=actual_bytes:
        raise ValueError('start trace RunSpec differs from actual RunSpec')
    runtime=registry['python_runtime']
    _fields(runtime,('implementation','version','launcher','sys_executable','process_image','startup_args',
                     'runtime_roots','cpython_libraries','stdlib_manifest','stdlib_manifest_sha256','process_policy',
                     'provenance_level','child_bootstrap'),'start python runtime')
    roots=runtime['runtime_roots']
    if not isinstance(roots,list) or not roots:raise ValueError('start runtime roots missing')
    root_ids=set();root_paths=[registry['trace_root'],registry['capture_root'],registry['source_root']]
    for item in roots:
        _fields(item,('root_id','path'),'start runtime root')
        identifier=_string(item['root_id'],'start runtime root id')
        if identifier in root_ids:raise ValueError('start runtime root duplicate')
        root_ids.add(identifier);root_paths.append(item['path'])
    if (runtime['implementation']!='cpython' or not isinstance(runtime['version'],str) or not runtime['version']
            or runtime['startup_args']!=['-I','-S','-B'] or runtime['provenance_level']!='trusted_host'):
        raise ValueError('start replay runtime unsupported')
    for name in ('launcher','sys_executable','process_image'):
        item=runtime[name];_fields(item,('root_id','relative_path','sha256'),'start runtime artifact')
        if item['root_id'] not in root_ids or not _sha(item['sha256']):
            raise ValueError('start runtime artifact invalid')
        _relative(item['relative_path'])
    policy=runtime['process_policy']
    _fields(policy,('containment','timeout_s','require_no_survivors','platform_policy'),'start process policy')
    if (policy['containment']!='trusted_host_process' or policy['require_no_survivors'] is not True
            or not isinstance(policy['platform_policy'],dict) or _finite(policy['timeout_s'],'start timeout')<=0):
        raise ValueError('start process policy unsupported')
    libraries=runtime['cpython_libraries']
    if not isinstance(libraries,list) or not libraries:raise ValueError('start cpython libraries missing')
    for item in libraries:
        _fields(item,('role','linkage','root_id','relative_path','sha256'),'start cpython library')
        if (not isinstance(item['role'],str) or not item['role']
                or item['linkage'] not in ('dynamic','static_in_executable')
                or item['root_id'] not in root_ids or not _sha(item['sha256'])):
            raise ValueError('start cpython library invalid')
        _relative(item['relative_path'])
    if not any(item['role']=='cpython_core' for item in libraries):
        raise ValueError('start cpython core missing')
    for item in libraries:
        if (item['role']=='cpython_core' and item['linkage']=='static_in_executable'
                and any(item[key]!=runtime['process_image'][key] for key in ('root_id','relative_path','sha256'))):
            raise ValueError('start static cpython core differs from process image')
    if not isinstance(runtime['stdlib_manifest'],list):raise ValueError('start stdlib manifest invalid')
    previous=''
    for item in runtime['stdlib_manifest']:
        _fields(item,('module','origin','root_id','relative_path','sha256'),'start stdlib item')
        module=_string(item['module'],'start stdlib module')
        if '\0' in module or module<=previous:raise ValueError('start stdlib modules not strictly sorted')
        previous=module
        if item['origin'] in ('file','extension'):
            if item['root_id'] not in root_ids or not _sha(item['sha256']):raise ValueError('start stdlib item invalid')
            _relative(item['relative_path'])
        elif item['origin'] not in ('builtin','frozen') or any(item[key] is not None for key in ('root_id','relative_path','sha256')):
            raise ValueError('start stdlib origin invalid')
    identities=set();seen_paths=[]
    for index,root in enumerate(root_paths):
        for prior in seen_paths:
            if os.path.commonpath((root,prior)) in (root,prior):raise ValueError('start roots overlap')
        fd=_reader_open_root(root)
        try:identity=_reader_identity(os.fstat(fd))
        finally:os.close(fd)
        pair=(identity['device'],identity['file'])
        if pair in identities:raise ValueError('start root alias')
        if index==0 and identity!=trace['root_identity']:raise ValueError('start trace root changed')
        if index==1 and identity!=capture_identity:raise ValueError('start capture root changed')
        identities.add(pair);seen_paths.append(root)
    if any(os.path.commonpath((path,root))==root for root in root_paths[:2]):
        raise ValueError('start registry inside output root')
    dependencies=registry['replay_dependencies']
    if not isinstance(dependencies,list) or not dependencies:raise ValueError('start dependencies missing')
    names=set();paths=set()
    for item in dependencies:
        _fields(item,('module','relative_path','sha256','is_package'),'start dependency')
        module=_string(item['module'],'start dependency module');relative=_relative(item['relative_path'])
        if (module in names or relative in paths or not (module=='trajectory_game' or module.startswith('trajectory_game.'))
                or any(not part.isidentifier() for part in module.split('.')) or type(item['is_package']) is not bool
                or not _sha(item['sha256'])):raise ValueError('start dependency identity invalid')
        names.add(module);paths.add(relative)
    required={'trajectory_game','trajectory_game.contracts','trajectory_game.scenario',
              'trajectory_game.evaluation','trajectory_game.capture_verification'}
    if (not required.issubset(names) or _digest(_canonical(dependencies))!=registry['replay_dependency_manifest_sha256']
            or _digest(_canonical(runtime['stdlib_manifest']))!=runtime['stdlib_manifest_sha256']):
        raise ValueError('start dependency manifest mismatch')
    entry=runtime['child_bootstrap']
    _fields(entry,('module','relative_path','constant_name','constant_sha256'),'start child bootstrap')
    if (entry['module']!='trajectory_game.capture_verification' or not isinstance(entry['constant_name'],str)
            or not entry['constant_name'].isidentifier() or not _sha(entry['constant_sha256'])
            or not any(item['module']==entry['module'] and item['relative_path']==entry['relative_path']
                       for item in dependencies)):
        raise ValueError('start child bootstrap invalid')
    retention=registry['sensor_retention']
    if not isinstance(retention,list):raise ValueError('start sensor retention invalid')
    ranges={}
    for item in retention:
        _fields(item,('actor_id','sensor_id','start_frame','last_frame'),'start sensor retention')
        actor=item['actor_id'];sensor=_string(item['sensor_id'],'start sensor id')
        start=_int(item['start_frame'],'start sensor frame');last=_int(item['last_frame'],'start sensor frame')
        if actor not in actors or start>last:raise ValueError('start sensor retention range invalid')
        key=(actor,sensor)
        if any(start<=prior_last and prior_start<=last for prior_start,prior_last in ranges.get(key,())):
            raise ValueError('start sensor retention ranges overlap')
        ranges.setdefault(key,[]).append((start,last))
    return CaptureRunBinding('capture_run_binding.v1',scope.plan_id,scope.registry_sha256,registry['run_spec_sha256'],
        scope.episode_id,actors,clock.physics_step_ns,projected.timeout_frames,projected.tail_frames,
        registry['trace_root'],registry['capture_root'],registry['replay_dependency_manifest_sha256'])


class CaptureCompletionVerifier:
    """Diagnostic binding only; formal registry and trusted replay are not yet available."""
    def __init__(self):self.binding=None;self._registry_data=None

    def bind(self,anchor,actual,*,reader):
        if self.binding is not None:raise ValueError('capture verifier already bound')
        if (type(anchor) is not CaptureRunAnchor or anchor.schema_version!='capture_run_anchor.v1'
                or not isinstance(anchor.registry_path,str) or not os.path.isabs(anchor.registry_path)
                or not _sha(anchor.registry_sha256) or not isinstance(anchor.plan_id,str) or not anchor.plan_id
                or type(actual) is not RunSpec):raise ValueError('capture anchor or RunSpec invalid')
        data=reader.read_registry(anchor)
        if not isinstance(data,bytes) or _digest(data)!=anchor.registry_sha256:raise ValueError('capture registry hash mismatch')
        registry=_json(data)
        _fields(registry,('schema_version','plan_id','run_spec','run_spec_sha256','trace_root','capture_root',
                          'source_root','replay_dependencies','replay_dependency_manifest_sha256','sensor_retention'),
                'capture registry')
        if registry['schema_version']!='capture_run_registry.diagnostic.v0' or registry['plan_id']!=anchor.plan_id:
            raise ValueError('capture registry identity mismatch')
        actual_bytes=_canonical(actual)
        if (not _sha(registry['run_spec_sha256']) or _digest(actual_bytes)!=registry['run_spec_sha256']
                or _canonical(registry['run_spec'])!=actual_bytes):raise ValueError('capture RunSpec mismatch')
        if len(actual.episodes)!=1 or not isinstance(actual.episodes[0].get('episode_id'),str) or not actual.episodes[0]['episode_id']:
            raise ValueError('capture requires one identified episode')
        actors=tuple(sorted(actor.actor_id for actor in actual.scene.actors))
        if not actors or any(not isinstance(x,str) or not x for x in actors) or len(set(actors))!=len(actors):
            raise ValueError('capture RunSpec actors invalid')
        _int(actual.clock.physics_step_ns,'physics step',1)
        _int(actual.scene.timeout_frames,'timeout frame',1);_int(actual.scene.tail_frames,'tail frames',0)
        for name in ('trace_root','capture_root','source_root'):
            if not isinstance(registry[name],str) or not os.path.isabs(registry[name]):raise ValueError('registered root is not absolute')
        anchor_path=os.path.normcase(os.path.realpath(anchor.registry_path))
        for name in ('trace_root','capture_root'):
            root=os.path.normcase(os.path.realpath(registry[name]))
            try:inside=os.path.commonpath((anchor_path,root))==root
            except ValueError:inside=False
            if inside:raise ValueError('capture registry is inside a run output root')
        deps=registry['replay_dependencies']
        if not isinstance(deps,list) or not deps:raise ValueError('registered replay dependencies missing')
        seen=set();paths=set()
        for item in deps:
            _fields(item,('module','relative_path','sha256','is_package'),'replay dependency')
            module=_string(item['module'],'dependency module');path=_relative(item['relative_path'])
            if (module in seen or path in paths or not (module=='trajectory_game' or module.startswith('trajectory_game.'))
                    or any(not part.isidentifier() for part in module.split('.')) or type(item['is_package']) is not bool
                    or (module=='trajectory_game' and item['is_package'] is not True)
                    or not _sha(item['sha256'])):raise ValueError('replay dependency identity invalid')
            seen.add(module);paths.add(path)
        required={'trajectory_game','trajectory_game.contracts','trajectory_game.scenario',
                  'trajectory_game.evaluation','trajectory_game.capture_verification'}
        if not required.issubset(seen):raise ValueError('required replay dependency missing')
        if not _sha(registry['replay_dependency_manifest_sha256']) or _digest(_canonical(deps))!=registry['replay_dependency_manifest_sha256']:
            raise ValueError('replay dependency manifest mismatch')
        retention=registry['sensor_retention']
        if not isinstance(retention,list):raise ValueError('sensor retention invalid')
        ranges={}
        for item in retention:
            _fields(item,('actor_id','sensor_id','start_frame','last_frame'),'sensor retention')
            if item['actor_id'] not in actors or not isinstance(item['sensor_id'],str) or not item['sensor_id']:
                raise ValueError('sensor retention identity invalid')
            start=_int(item['start_frame'],'sensor start');last=_int(item['last_frame'],'sensor end')
            if start>last:raise ValueError('sensor retention range invalid')
            key=(item['actor_id'],item['sensor_id'])
            if any(start<=prior_last and prior_start<=last for prior_start,prior_last in ranges.get(key,())):
                raise ValueError('sensor retention ranges overlap')
            ranges.setdefault(key,[]).append((start,last))
        self._registry_data=data
        self.binding=CaptureRunBinding('capture_run_binding.diagnostic.v0',anchor.plan_id,anchor.registry_sha256,
            registry['run_spec_sha256'],actual.episodes[0]['episode_id'],actors,actual.clock.physics_step_ns,
            actual.scene.timeout_frames,actual.scene.tail_frames,registry['trace_root'],registry['capture_root'],
            registry['replay_dependency_manifest_sha256'])
        return self.binding

    def verify(self,binding,seal,end,*,reader):
        # Complete requires verified source execution, file coverage and replay, which are not yet wired.
        episode=binding.episode_id if type(binding) is CaptureRunBinding else ''
        return CaptureCompletionReport('capture_completion_report.v1',episode,False,None,None,None,None,0,(),(),
                ({'stage':'trusted_replay','message':'isolated replay and coverage verification unavailable'},))
