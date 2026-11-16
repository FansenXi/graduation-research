"""CPU-only recovery control chain tests; no CARLA runtime or model is loaded."""
from dataclasses import dataclass, FrozenInstanceError, replace
from types import SimpleNamespace
import unittest

from test_recovery_contracts import build, estimate, geometry, readback, road
from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.contracts import (ActuatorCommand, ActorState, CleanupReceipt, ClockSpec, DecisionContext,
    EpisodeSummary, EvidenceCaptureManifest, ExecutionFeedback, GoalSpec, MotionPlan, MotionSpec, PreferenceSpec, RecoveryControlReadback, RecoveryEvidenceItem,
    RecoveryEvidenceReport, RecoveryEvidenceSubject, RecoveryObject, RecoveryObservation, ReferenceSample, TaskView,
    TaskResult, WorldFrame, RecoveryBatchEntry, RecoveryBatchAnchor, _recovery_canonical_sha256)
from trajectory_game.ego import (build_recovery_feedback, SimLingoEgoProvider, SimLingoRecoveryProvider,
                                 _recovery_clearance)
from trajectory_game.execution import MotionExecutor
from trajectory_game.runtime import EpisodeComponents, EpisodeRunner, ParticipantComponents


class FakeControl:
    def __init__(self, **values):
        # These defaults belong to this test double, not CARLA.
        defaults = {'throttle':0., 'brake':0., 'steer':0., 'hand_brake':False,
                    'reverse':False, 'manual_gear_shift':False, 'gear':0}
        self.__dict__.update(defaults, **values)


class FakeActor:
    def __init__(self, native_id):
        self.id = native_id
        self.control = None
        self.read_count = 0
        self.error = None

    def get_control(self):
        self.read_count += 1
        if self.error is not None:
            raise self.error
        return self.control


class FakeClient:
    def __init__(self, responses=None, error=None):
        self.responses = responses
        self.error = error
        self.calls = []

    def apply_batch_sync(self, batch, tick):
        self.calls.append((tuple(batch), tick))
        if self.error is not None:
            raise self.error
        if self.responses is not None:
            return self.responses
        return [SimpleNamespace(actor_id=item[0], error='') for item in batch]


class FakeWorld:
    def __init__(self, native):
        self.native = native
        self.calls = 0

    def tick(self):
        self.calls += 1
        self.native += 1
        return self.native


def make_adapter(*, responses=None, error=None, actor_ids=('ego',)):
    adapter = CarlaAdapter({}, ClockSpec())
    adapter.frame, adapter.native = 0, 100
    adapter.actors = {name:FakeActor(index+11) for index,name in enumerate(actor_ids)}
    adapter.specs = {name:SimpleNamespace(kind='vehicle') for name in actor_ids}
    adapter.carla = SimpleNamespace(VehicleControl=FakeControl,
        command=SimpleNamespace(ApplyVehicleControl=lambda actor, control:(actor,control)))
    adapter.client = FakeClient(responses, error)
    adapter.world = FakeWorld(adapter.native)
    adapter._bind_recovery_control('episode-A', 'ego')
    adapter._read_frame = lambda: {name:adapter._read_control(name, adapter.pending[name]) for name in actor_ids}
    return adapter


def prefix_command(actor_id='ego'):
    clock = ClockSpec()
    actor = SimpleNamespace(actor_id=actor_id, kind='vehicle', initial_state=SimpleNamespace(body_heading_rad=0.),
        motion=SimpleNamespace(max_speed_mps=10.), executor={'kind':'vehicle_pi','throttle_gain':.55,
            'brake_gain':.6,'integral_gain':.2,'integral_limit':3.,'maximum_throttle':.7,
            'maximum_brake':1.,'stop_hold_target_limit_mps':.05,'stop_hold_brake':1.})
    state = ActorState(actor_id,(10.,0.),(0.,0.),0.,None,((8.,-1.),(12.,-1.),(12.,1.),(8.,1.)))
    feedback = ExecutionFeedback(actor_id,0,state)
    plan = MotionPlan(actor_id,'plan','intent','road_s_l_right_v1',0,1,1,'STOP',
                      (ReferenceSample(1,(10.,0.),0.,0.),))
    executor = MotionExecutor(clock)
    executor.reset(actor)
    return executor.command(plan, feedback, 0)


def readback_for(command, *, gear=1):
    return SimpleNamespace(**dict(command.control_values, manual_gear_shift=False, gear=gear))


def prepare_batch(adapter,commands,episode='episode-A'):
    bindings = dict(adapter.recovery_actor_bindings())
    entries = tuple(RecoveryBatchEntry(index,command.actor_id,bindings[command.actor_id],
                                      _recovery_canonical_sha256(command)) for index,command in enumerate(commands))
    anchor = RecoveryBatchAnchor('recovery_batch_anchor.v1',episode,f'{episode}:batch:{adapter.frame}',
                                 adapter.frame,adapter.frame+1,entries)
    adapter.prepare_recovery_batch(anchor)
    return anchor


def feedback(own, readback, command, encoding, application, episode='episode-A', expected_batch_anchor=None):
    return build_recovery_feedback(own, readback, expected_source='onboard_estimate', previous_command=command,
        road_frame=road(), vehicle_geometry=geometry(), expected_episode=episode,
        previous_encoding=encoding, application=application,expected_batch_anchor=expected_batch_anchor)


def diagnostic_fixture(shadow_target=1.5, missing_frames=(), proposal_fn=None):
    clock = ClockSpec()
    goal = GoalSpec('ego.final','ego',{'center_sl_m':(100.,0.),'radius_m':.5},'final')
    actor = SimpleNamespace(actor_id='ego',kind='vehicle',initial_state=SimpleNamespace(body_heading_rad=0.),
        task=SimpleNamespace(final_goal=goal,temporary_goals=(),completion_rule='past_goal_line',runout_s_m=100.),
        motion=MotionSpec('vehicle',1.5,6.,2.,3.,1.), preferences=PreferenceSpec(),
        behavior={'kind':'simlingo_recovery','native_start_frame':40},
        ego_segments=({'from_frame':0,'until_frame':1000,'target_speed_mps':0.},),
        executor={'kind':'vehicle_pi','throttle_gain':.55,'brake_gain':.6,'integral_gain':.2,
                  'integral_limit':3.,'maximum_throttle':.7,'maximum_brake':1.,
                  'stop_hold_target_limit_mps':.01,'stop_hold_brake':1.})
    reference,shape = road(),geometry()
    subject = RecoveryEvidenceSubject('simulator_geometry_diagnostic',(), 'synthetic','f'*64,'fixture',
        'conservative_swept_v2',reference.reference_sha256,'road_s_l_right_v1','straight_fixture',
        'synthetic_vehicle',shape.geometry_id,shape.source,shape.geometry_sha256)
    items = tuple(RecoveryEvidenceItem(kind,None,'verified',digest*64,'synthetic fixture')
                  for kind,digest in [('coverage','a'),('error_bounds','b'),('navigation_reference','c'),('vehicle_geometry','d')])
    report = RecoveryEvidenceReport('e'*64,_recovery_canonical_sha256(subject),items,True)
    def observer(episode,actor_id,frame):
        own = replace(estimate(frame=frame,speed=0.,source='simulator_own_diagnostic',road_frame=reference),
                      actor_id=actor_id,episode_id=episode,sensor_stamps=())
        if frame in missing_frames: return own,None
        observation = RecoveryObservation(episode,actor_id,frame,'simulator_geometry_diagnostic',frame,frame,
            reference.reference_sha256,(),own,(),'complete','complete','clear','a'*64,'a'*64,'a'*64)
        return own,observation
    def model(actor_id,frame):
        return ({'throttle':0.,'brake':1.,'steer':.12,'hand_brake':False,'reverse':False,
                 'manual_gear_shift':False,'gear':0},
                {'model_speed_proposal_mps':proposal_fn(frame) if proposal_fn is not None else .05})
    def provider(mode,episode_id='episode-A'):
        result = SimLingoRecoveryProvider(clock,model,mode=mode,observer=observer,road_frame=reference,
            vehicle_geometry=shape,evidence_subject=subject,evidence_report=report,
            frozen_registry_sha256='e'*64,shadow_target_mps=shadow_target)
        result.reset(actor)
        result.bind_recovery_episode(episode_id)
        return result
    return clock,actor,goal,model,provider,subject,report,reference,shape


@dataclass(frozen=True)
class TapeFrame:
    frame: int
    source_episode_id: str
    context: DecisionContext
    own: object
    observation: object
    native_fields: tuple
    proposal: float
    previous_command: object
    control_evidence: tuple
    expected_batch_anchor: object


def fixture_configuration_hash(clock,actor):
    return _recovery_canonical_sha256({'clock':clock,'actor_id':actor.actor_id,'behavior':actor.behavior,
        'executor':actor.executor,'motion':actor.motion,'goal':actor.task.final_goal,'segments':actor.ego_segments})


def build_reference_tape(shadow_target=1.5, missing_frames=(), end=41, proposal_fn=None):
    clock,actor,goal,model,make_provider,*_ = diagnostic_fixture(shadow_target,missing_frames,proposal_fn)
    native = SimLingoEgoProvider(clock,model);native.reset(actor)
    observer = make_provider('G').observer
    executor = MotionExecutor(clock);executor.reset(actor)
    adapter = make_adapter()
    tape = []
    previous = previous_anchor = None
    for frame in range(end+1):
        state = ActorState('ego',(10.,0.),(0.,0.),0.,None,((8.,-1.),(12.,-1.),(12.,1.),(8.,1.)))
        own_feedback = ExecutionFeedback('ego',frame,state,previous.command_id if previous else None)
        context = DecisionContext('ego',frame,None,None,None,TaskView('ego',goal,(),'pending'),actor.preferences,
                                  own_feedback,None,None)
        evidence = adapter.recovery_control_evidence('ego',frame)
        own,observation = observer('episode-A','ego',frame)
        controls,model_evidence = model('ego',frame)
        tape.append(TapeFrame(frame,'episode-A',context,own,observation,tuple(sorted(controls.items())),
                              model_evidence['model_speed_proposal_mps'],previous,evidence,previous_anchor))
        if frame == end:break
        result = native.command(context)
        command = result.direct_control if result.control_mode == 'vehicle_control' else executor.command(result.plan,own_feedback,frame)
        adapter.actors['ego'].control = readback_for(command)
        previous_anchor = prepare_batch(adapter,(command,))
        adapter.apply_batch((command,));adapter.tick()
        previous = command
    tape = tuple(tape)
    manifest = {'schema_version':'synthetic_recovery_tape.v1','source_episode_id':'episode-A',
                'fixture_configuration_sha256':fixture_configuration_hash(clock,actor),
                'frames':tuple((item.frame,_recovery_canonical_sha256(item)) for item in tape)}
    return tape,manifest,_recovery_canonical_sha256(manifest)


def verify_reference_tape(tape,manifest,expected_manifest_sha256):
    if (not isinstance(expected_manifest_sha256,str) or _recovery_canonical_sha256(manifest)!=expected_manifest_sha256
            or manifest.get('schema_version')!='synthetic_recovery_tape.v1'
            or manifest.get('source_episode_id')!='episode-A'
            or len(tape)!=len(manifest.get('frames',()))):
        raise ValueError('synthetic tape anchor mismatch')
    for index,(item,entry) in enumerate(zip(tape,manifest['frames'])):
        if (item.frame!=index or item.source_episode_id!=manifest['source_episode_id']
                or entry!=(index,_recovery_canonical_sha256(item))):
            raise ValueError('synthetic tape frame mismatch')


def synthetic_tape(shadow_target=1.5, missing_frames=(), end=41, proposal_fn=None):
    tape,manifest,expected = build_reference_tape(shadow_target,missing_frames,end,proposal_fn)
    verify_reference_tape(tape,manifest,expected)
    clock,actor,_,_,make_provider,*_ = diagnostic_fixture(shadow_target,missing_frames)
    if fixture_configuration_hash(clock,actor) != manifest['fixture_configuration_sha256']:
        raise ValueError('synthetic tape configuration mismatch')
    def model(actor_id,frame):
        item = tape[frame]
        return dict(item.native_fields),{'model_speed_proposal_mps':item.proposal}
    native = SimLingoEgoProvider(clock,model);native.reset(actor)
    methods = {'N':native,'G':make_provider('G'),'O':make_provider('O')}
    for name in ('G','O'):
        methods[name].model_control = model
        methods[name].observer = lambda episode,actor_id,frame:(tape[frame].own,tape[frame].observation)
    rows = {key:[] for key in methods}
    for item in tape:
        for name,method in methods.items():
            result = (method.command(item.context) if name=='N' else
                      method.command(item.context,expected_episode='episode-A',previous_command=item.previous_command,
                                     control_evidence=item.control_evidence,expected_batch_anchor=item.expected_batch_anchor))
            rows[name].append(result)
    return rows


def run_synthetic_runner(mode,backend='synthetic',invalid_bindings=False,tamper_frame=None,bind_failure=False,capture=None,
                         evidence_failure=None,evidence_failure_after=0):
    clock,actor,goal,model,make_provider,_,_,reference,_ = diagnostic_fixture()
    engine = make_adapter()
    class Simulator:
        def __getattribute__(self,name):
            if (name=='recovery_control_evidence' and evidence_failure=='attribute'
                    and object.__getattribute__(self,'frame')>=evidence_failure_after):
                raise RuntimeError('synthetic evidence attribute failure')
            return object.__getattribute__(self,name)
        def __init__(self):
            self.engine = engine
            self.frame = 0
            self.position = 10.
            self.speed = 0.
            self.previous = None
            self.anchors = []
        def _bind_recovery_control(self,episode_id,actor_id):
            if bind_failure:
                self.engine._recovery_control_binding=None
                raise RuntimeError('synthetic binding failure')
            self.engine._bind_recovery_control(episode_id,actor_id)
        @property
        def _recovery_control_errors(self):return self.engine._recovery_control_errors
        def recovery_control_evidence(self,actor_id,frame):
            if evidence_failure=='call' and frame>=evidence_failure_after:raise RuntimeError('synthetic evidence call failure')
            values=self.engine.recovery_control_evidence(actor_id,frame)
            if frame == tamper_frame and values[2] is not None:
                return values[0],values[1],replace(values[2],batch_responses=())
            return values
        def recovery_actor_bindings(self):
            return () if invalid_bindings else self.engine.recovery_actor_bindings()
        def prepare_recovery_batch(self,anchor):
            self.anchors.append(anchor)
            return self.engine.prepare_recovery_batch(anchor)
        def own(self,episode_id,actor_id,frame):
            pose = list(estimate(frame=frame,speed=self.speed,source='simulator_own_diagnostic',
                                 road_frame=reference).world_from_body_4x4)
            pose[3] = self.position
            return replace(estimate(frame=frame,speed=self.speed,source='simulator_own_diagnostic',road_frame=reference),
                actor_id=actor_id,episode_id=episode_id,sensor_stamps=(),position_sl_m=(self.position,0.),
                bounds_sl_m=(self.position-2.,self.position+2.,-1.,1.),world_from_body_4x4=pose)
        def observe(self,episode_id,actor_id,frame):
            own = self.own(episode_id,actor_id,frame)
            observation = RecoveryObservation(episode_id,actor_id,frame,'simulator_geometry_diagnostic',frame,frame,
                reference.reference_sha256,(),own,(),'complete','complete','clear','a'*64,'a'*64,'a'*64)
            return own,observation
        def world(self):
            position,speed = self.position,self.speed
            state=ActorState('ego',(position,0.),(speed,0.),0.,0. if speed else None,
                             ((position-2.,-1.),(position+2.,-1.),(position+2.,1.),(position-2.,1.)))
            control={} if self.previous is None else dict(self.previous.control_values)
            current=ExecutionFeedback('ego',self.frame,state,self.previous.command_id if self.previous else None,control)
            return WorldFrame('synthetic',self.frame,100+self.frame,self.frame*clock.physics_step_ns,
                              {'ego':state},{'ego':current})
        def reset(self,scene):return self.world()
        def apply_batch(self,commands):
            self.engine.apply_batch(commands)
        def tick(self):
            command=self.engine.pending['ego']
            values=command.control_values
            self.speed=max(0.,self.speed+.05*(2.*values['throttle']-3.*values['brake']))
            self.position+=.05*self.speed
            self.engine.actors['ego'].control=readback_for(command)
            self.engine.tick()
            self.previous=command
            self.frame+=1
            return self.world()
        def close(self):return CleanupReceipt((),(),(),0)
    class Recorder:
        def __init__(self):self.count=0;self.rows=[]
        def begin(self,spec,source):pass
        def write_frame(self,row):self.rows.append(row);self.count+=1
        def finish(self,summary):pass
    class Evaluator:
        def update(self,world,applied):
            reason='test_end' if world.frame>=42 else None
            return TaskResult(world.frame,{'ego':'terminated' if reason else 'pending'},(),(),reason or 'running',reason)
        def finish(self):return EpisodeSummary('synthetic',{},'test_end',None,0,clock,{},'synthetic')
    simulator,recorder=Simulator(),Recorder()
    if mode == 'N':
        provider=SimLingoEgoProvider(clock,model);provider.reset(actor)
    else:
        provider=make_provider(mode)
        provider.reset(actor)
        provider.observer=simulator.observe
    executor=MotionExecutor(clock);executor.reset(actor)
    components=EpisodeComponents(simulator,{'ego':ParticipantComponents(actor,executor,ego=provider)},recorder,Evaluator(),
                                 evidence_capture=capture)
    spec=SimpleNamespace(episodes=({'episode_id':'episode-A'},),scene=SimpleNamespace(actors=(actor,),tail_frames=0),
                         clock=clock,resources={'backend':backend},source_manifest={},architecture_id='synthetic')
    summary=EpisodeRunner().run(spec,components)
    return summary,recorder.rows,simulator


class RecoveryControlChainTests(unittest.TestCase):
    def test_actual_prefix_command_is_encoded_then_read_once_next_frame(self):
        adapter = make_adapter(actor_ids=('ego','other'))
        command, other = prefix_command(), prefix_command('other')
        self.assertNotIn('manual_gear_shift', command.control_values)
        self.assertNotIn('gear', command.control_values)
        original = dict(command.control_values)
        adapter.actors['ego'].control = readback_for(command)
        adapter.actors['other'].control = readback_for(other)
        anchor = prepare_batch(adapter,(command,other))
        adapter.apply_batch((command,other))
        self.assertEqual(len(adapter.client.calls), 1)
        self.assertFalse(adapter.client.calls[0][1])
        self.assertEqual(adapter.recovery_control_evidence('ego',0), (None,None,None))
        self.assertEqual(adapter.actors['ego'].read_count, 0)
        self.assertEqual(adapter._recovery_control_history[-1][2].match_status, 'unavailable')
        adapter.tick()
        issued, encoded, confirmation = adapter.recovery_control_evidence('ego',1)
        self.assertIs(issued, command)
        self.assertEqual(dict(command.control_values), original)
        self.assertEqual(encoded.values['manual_gear_shift'], False)
        self.assertEqual(encoded.values['gear'], 0)
        self.assertEqual(encoded.field_origins['gear'], 'constructed_control_attribute')
        self.assertEqual(encoded.field_origins['brake'], 'explicit_command_field')
        self.assertEqual(confirmation.batch_status, 'accepted')
        self.assertEqual(confirmation.match_status, 'matched')
        self.assertEqual(confirmation.readback.gear, 1)
        self.assertEqual(confirmation.readback.command_id_origin, 'adapter_pending_attribution')
        self.assertEqual(confirmation.batch_responses, ((0,11,''),(1,12,'')))
        self.assertEqual(adapter.actors['ego'].read_count, 1)
        self.assertEqual(len(adapter.client.calls), 1)
        self.assertEqual(adapter.recovery_control_evidence('other',1), (None,None,None))
        self.assertEqual(adapter.recovery_control_evidence('ego',0), (None,None,None))
        own = replace(estimate(frame=1, speed=0.),episode_id='episode-A')
        result = feedback(own, confirmation.readback, command, encoded, confirmation,expected_batch_anchor=anchor)
        self.assertEqual(result.applied_command_id, command.command_id)
        self.assertEqual(result.control_readback['gear'], 1)
        with self.assertRaises(FrozenInstanceError): encoded.actor_id = 'other'
        with self.assertRaises(TypeError): encoded.values['gear'] = 2

    def test_initial_typed_empty_readback_and_forgery(self):
        own = replace(estimate(frame=0, speed=0.),episode_id='episode-A')
        empty = RecoveryControlReadback('ego',0,None,None,None,None,None,None,None,None,None,None,'episode-A')
        self.assertEqual(dict(feedback(own,empty,None,None,None).control_readback), {})
        for forged in (replace(empty, throttle=0.), replace(empty, command_id='fake'),
                       replace(empty, applied_frame=0), replace(empty, episode_id='episode-B')):
            with self.subTest(forged=forged), self.assertRaises(ValueError):
                feedback(own,forged,None,None,None)

    def test_episode_and_digests_cannot_be_rebound(self):
        adapter = make_adapter()
        command = prefix_command()
        adapter.actors['ego'].control = readback_for(command)
        anchor = prepare_batch(adapter,(command,))
        adapter.apply_batch((command,)); adapter.tick()
        _, encoded, application = adapter.recovery_control_evidence('ego',1)
        control = application.readback
        own = replace(estimate(frame=1, speed=0.),episode_id='episode-A')
        altered = replace(command, saturation={'changed':True})
        bad_encoding = replace(encoded, values=dict(encoded.values, throttle=.8))
        bad_origin = replace(encoded, field_origins=dict(encoded.field_origins, gear='explicit_command_field'))
        cases = [
            (own, control, command, encoded, application, 'episode-B'),
            (replace(own,episode_id='episode-B'), control, command, encoded, application, 'episode-B'),
            (own, control, altered, encoded, application, 'episode-A'),
            (own, control, command, bad_encoding, application, 'episode-A'),
            (own, control, command, bad_origin,
             replace(application,encoding_sha256=_recovery_canonical_sha256(bad_origin)), 'episode-A'),
            (own, replace(control,brake=.4), command, encoded, application, 'episode-A'),
            (own, control, command, encoded, replace(application,batch_status='failed'), 'episode-A'),
            (own, control, command, encoded, replace(application,batch_responses=((0,99,''),)), 'episode-A'),
        ]
        for args in cases:
            with self.subTest(case=args), self.assertRaises(ValueError): feedback(*args,expected_batch_anchor=anchor)
        # The hash rejects mixed or nested non-string mapping keys rather than coercing them.
        for value in ({1:'a','1':'b'}, {'nested':{1:'a'}}, {'bad':float('nan')}):
            with self.subTest(value=value), self.assertRaises(ValueError): _recovery_canonical_sha256(value)

    def test_independent_batch_anchor_rejects_self_consistent_truncation_and_reordering(self):
        adapter = make_adapter(actor_ids=('ego','other'))
        command,other = prefix_command(),prefix_command('other')
        adapter.actors['ego'].control=readback_for(command)
        adapter.actors['other'].control=readback_for(other)
        anchor=prepare_batch(adapter,(command,other))
        adapter.apply_batch((command,other));adapter.tick()
        _,encoding,application=adapter.recovery_control_evidence('ego',1)
        own=replace(estimate(frame=1,speed=0.),episode_id='episode-A')
        control=application.readback
        self.assertEqual(len(anchor.entries),2)
        self.assertEqual(len(application.batch_responses),2)
        feedback(own,control,command,encoding,application,expected_batch_anchor=anchor)
        truncated=replace(application,batch_responses=application.batch_responses[:1])
        shortened_anchor=replace(anchor,entries=anchor.entries[:1])
        forged=replace(truncated,batch_anchor_sha256=_recovery_canonical_sha256(shortened_anchor))
        reordered=replace(application,batch_responses=((0,12,''),(1,11,'')))
        duplicated=replace(application,batch_responses=((0,11,''),(1,11,'')))
        for bad,expected in [(truncated,anchor),(forged,anchor),(reordered,anchor),(duplicated,anchor),
                             (application,None),(application,shortened_anchor)]:
            with self.subTest(application=bad,expected=expected), self.assertRaises(ValueError):
                feedback(own,control,command,encoding,bad,expected_batch_anchor=expected)

    def test_incorrect_anchor_never_blocks_native_batch(self):
        adapter=make_adapter(actor_ids=('ego','other'))
        command,other=prefix_command(),prefix_command('other')
        anchor=prepare_batch(adapter,(command,other))
        # Changing the command after preparation invalidates the anchor without changing batch behavior.
        changed=replace(other,saturation={'changed':True})
        adapter.actors['ego'].control=readback_for(command)
        adapter.actors['other'].control=readback_for(changed)
        adapter.apply_batch((command,changed));adapter.tick()
        self.assertEqual(len(adapter.client.calls),1)
        _,_,application=adapter.recovery_control_evidence('ego',1)
        self.assertEqual(application.match_status,'unavailable')
        self.assertIsNone(application.batch_anchor_sha256)
        with self.assertRaises(ValueError):
            feedback(replace(estimate(frame=1,speed=0.),episode_id='episode-A'),application.readback,
                     command,adapter.recovery_control_evidence('ego',1)[1],application,expected_batch_anchor=anchor)

    def test_failed_batch_keeps_responses_and_original_exception(self):
        for responses, error, expected, status in [
            ([SimpleNamespace(actor_id=11,error=''),SimpleNamespace(actor_id=12,error='rejected')],None,
             'CARLA control acknowledgement other: rejected','failed'),
            ([SimpleNamespace(actor_id=11,error='')],None,'CARLA batch acknowledgement count mismatch','failed'),
            (None,RuntimeError('transport failure'),'transport failure','unknown')]:
            with self.subTest(expected=expected):
                adapter = make_adapter(responses=responses,error=error,actor_ids=('ego','other'))
                commands = (prefix_command(),prefix_command('other'))
                prepare_batch(adapter,commands)
                with self.assertRaisesRegex(RuntimeError,expected):
                    adapter.apply_batch(commands)
                self.assertEqual(len(adapter.client.calls), 1)
                self.assertIsNone(adapter.pending)
                confirmation = adapter._recovery_control_history[-1][2]
                self.assertEqual(confirmation.batch_status,status)
                self.assertEqual(confirmation.match_status,'unavailable')
                self.assertIn(expected,confirmation.reason)
                if responses is not None:
                    self.assertEqual(len(confirmation.batch_responses),len(responses))

    def test_missing_encoded_attribute_does_not_change_batch_or_lose_reason(self):
        class MissingGear(FakeControl):
            def __init__(self, **values):
                super().__init__(**values)
                del self.gear
        adapter = make_adapter()
        adapter.carla.VehicleControl = MissingGear
        command = prefix_command()
        adapter.actors['ego'].control = readback_for(command)
        prepare_batch(adapter,(command,))
        adapter.apply_batch((command,))
        adapter.tick()
        _, encoded, confirmation = adapter.recovery_control_evidence('ego',1)
        self.assertIsNone(encoded)
        self.assertEqual(confirmation.match_status,'unavailable')
        self.assertIn('gear',confirmation.reason)
        self.assertEqual(len(adapter.client.calls),1)
        self.assertEqual(adapter.actors['ego'].read_count,1)

    def test_readback_failure_is_preserved_and_missing_mode_fails_closed(self):
        for failure in ('read_error','mismatch','missing_gear','neutral'):
            with self.subTest(failure=failure):
                adapter = make_adapter()
                command = prefix_command()
                if failure == 'read_error':
                    adapter.actors['ego'].error = RuntimeError('readback failed')
                elif failure == 'mismatch':
                    adapter.actors['ego'].control = SimpleNamespace(**dict(command.control_values,
                        brake=.2,manual_gear_shift=False,gear=1))
                elif failure == 'missing_gear':
                    adapter.actors['ego'].control = SimpleNamespace(**dict(command.control_values))
                else:
                    adapter.actors['ego'].control = readback_for(command,gear=0)
                anchor = prepare_batch(adapter,(command,))
                adapter.apply_batch((command,))
                if failure in ('read_error','mismatch'):
                    with self.assertRaisesRegex(RuntimeError,'readback failed' if failure=='read_error' else 'CARLA readback frame'):
                        adapter.tick()
                    self.assertEqual(adapter.recovery_control_evidence('ego',1),(None,None,None))
                    _, encoded, application = adapter._recovery_control_history[-1]
                else:
                    adapter.tick()
                    _, encoded, application = adapter.recovery_control_evidence('ego',1)
                self.assertEqual(adapter.actors['ego'].read_count,1)
                self.assertNotEqual(application.match_status,'matched')
                with self.assertRaises(ValueError):
                    feedback(replace(estimate(frame=1,speed=0.),episode_id='episode-A'),
                             application.readback,command,encoded,application,expected_batch_anchor=anchor)

    def test_other_actor_frame_failure_does_not_publish_matched_evidence(self):
        adapter = make_adapter(actor_ids=('ego','other'))
        command, other = prefix_command(), prefix_command('other')
        adapter.actors['ego'].control = readback_for(command)
        adapter.actors['other'].error = RuntimeError('other actor failed')
        prepare_batch(adapter,(command,other))
        adapter.apply_batch((command,other))
        with self.assertRaisesRegex(RuntimeError,'other actor failed'):
            adapter.tick()
        self.assertEqual(adapter.recovery_control_evidence('ego',1),(None,None,None))
        confirmation = adapter._recovery_control_history[-1][2]
        self.assertEqual(confirmation.match_status,'unavailable')
        self.assertIn('other actor failed',confirmation.reason)

class RecoveryProviderTapeTests(unittest.TestCase):
    def test_tape_replacement_cannot_replace_external_manifest_anchor(self):
        tape,manifest,expected = build_reference_tape(end=2)
        verify_reference_tape(tape,manifest,expected)
        modified = (replace(tape[0],proposal=.25),*tape[1:])
        forged = dict(manifest,frames=tuple((item.frame,_recovery_canonical_sha256(item)) for item in modified))
        self.assertNotEqual(_recovery_canonical_sha256(forged),expected)
        with self.assertRaises(ValueError):verify_reference_tape(modified,forged,expected)
        with self.assertRaises(ValueError):verify_reference_tape(tape,manifest,None)

    def test_same_tape_and_immediate_missing_observation_exit(self):
        rows = synthetic_tape(missing_frames=(41,))
        for frame in range(40):
            self.assertEqual(rows['N'][frame].control_mode,'trajectory')
            self.assertEqual(rows['G'][frame].plan,rows['N'][frame].plan)
            self.assertEqual(rows['O'][frame].plan,rows['N'][frame].plan)
        self.assertEqual(rows['G'][0].evidence['recovery']['reason'],'initial_no_readback')
        for frame in range(1,41):
            left,right = rows['G'][frame].evidence['recovery'],rows['O'][frame].evidence['recovery']
            self.assertEqual(left['shadow_integral_after'],right['shadow_integral_after'])
            self.assertEqual(left['shadow_control'],right['shadow_control'])
            self.assertEqual(left['stall_count'],right['stall_count'])
        for name in ('N','G'):
            self.assertEqual(rows[name][40].direct_control.control_values['brake'],1.)
            self.assertEqual(rows[name][40].direct_control.control_values['throttle'],0.)
        output = rows['O'][40].direct_control.control_values
        self.assertEqual((output['throttle'],output['brake'],output['steer']),(.7,0.,.12))
        self.assertEqual(rows['O'][40].evidence['recovery']['reason'],'active')
        for name in ('G','O'):
            result = rows[name][41]
            self.assertEqual(result.evidence['recovery']['reason'],'observation_missing')
            self.assertFalse(result.evidence['recovery']['active'])
            self.assertEqual(result.direct_control.control_values,rows['N'][41].direct_control.control_values)

    def test_shadow_integral_starts_at_frame_one(self):
        rows = synthetic_tape(shadow_target=.5,end=40)
        for name in ('G','O'):
            self.assertEqual(rows[name][0].evidence['recovery']['shadow_integral'],0.)
            self.assertAlmostEqual(rows[name][1].evidence['recovery']['shadow_integral_after'],.025)
            self.assertAlmostEqual(rows[name][40].evidence['recovery']['shadow_integral_after'],1.)

    def test_native_takeover_requires_twenty_consecutive_samples(self):
        rows = synthetic_tape(end=60,proposal_fn=lambda frame:1.5 if frame>=41 else .05)
        for name in ('G','O'):
            self.assertTrue(rows[name][59].evidence['recovery']['active'])
            self.assertEqual(rows[name][60].evidence['recovery']['reason'],'native_takeover')
            self.assertFalse(rows[name][60].evidence['recovery']['active'])
            self.assertEqual(rows[name][60].direct_control.control_values,rows['N'][60].direct_control.control_values)

    def test_feedback_loss_resets_shadow_and_counts_before_reentry(self):
        tape,manifest,anchor = build_reference_tape(shadow_target=.5,end=5)
        verify_reference_tape(tape,manifest,anchor)
        _,_,_,_,factory,*_ = diagnostic_fixture(shadow_target=.5)
        provider = factory('O')
        provider.model_control = lambda actor_id,frame:(dict(tape[frame].native_fields),
                                                       {'model_speed_proposal_mps':tape[frame].proposal})
        provider.observer = lambda episode,actor_id,frame:(tape[frame].own,tape[frame].observation)
        rows=[]
        for item in tape:
            evidence = item.control_evidence
            if item.frame == 4:
                command,encoding,application = evidence
                evidence = (command,replace(encoding,original_command_sha256='0'*64),application)
            rows.append(provider.command(item.context,expected_episode='episode-A',
                                         previous_command=item.previous_command,control_evidence=evidence,
                                         expected_batch_anchor=item.expected_batch_anchor))
        self.assertEqual(rows[4].evidence['recovery']['reason'],'feedback_unavailable')
        self.assertEqual(rows[4].evidence['recovery']['stall_count'],0)
        self.assertEqual(rows[5].evidence['recovery']['shadow_integral_before'],0.)
        self.assertAlmostEqual(rows[5].evidence['recovery']['shadow_integral_after'],.025)
        self.assertEqual(rows[5].evidence['recovery']['stall_count'],1)

    def test_invalid_release_cannot_construct_recovery(self):
        clock,actor,goal,model,_,subject,report,reference,shape = diagnostic_fixture()
        for broken in (replace(report,verified=False),replace(report,registry_sha256='0'*64),
                       replace(report,items=report.items[:-1])):
            with self.subTest(report=broken), self.assertRaises(ValueError):
                SimLingoRecoveryProvider(clock,model,mode='O',observer=lambda *a:None,road_frame=reference,
                    vehicle_geometry=shape,evidence_subject=subject,evidence_report=broken,frozen_registry_sha256='e'*64)

    def test_typed_diagnostic_sweep_and_observation_boundaries(self):
        _,_,_,_,factory,_,_,reference,_ = diagnostic_fixture()
        provider = factory('O')
        own, observation = provider.observer('episode-A','ego',42)
        safe_feedback = build(own,readback(42),expected_source='simulator_own_diagnostic')
        def clear(item):
            return _recovery_clearance(42,item,own,safe_feedback,reference,'a'*64)
        self.assertEqual(clear(observation),(True,'clear'))
        crossing = RecoveryObject('ped','pedestrian',(20.,21.,3.,4.),(0.,-1.),0.,0.,3.)
        tangent = RecoveryObject('ped','pedestrian',(22.,23.,0.,1.),(0.,0.),0.,0.,3.)
        far = RecoveryObject('ped','pedestrian',(30.,31.,0.,1.),(0.,0.),0.,0.,3.)
        self.assertEqual(clear(replace(observation,objects=(crossing,))),(False,'occupied_or_predicted'))
        self.assertEqual(clear(replace(observation,objects=(tangent,))),(False,'occupied_or_predicted'))
        self.assertEqual(clear(replace(observation,objects=(far,))),(True,'clear'))
        self.assertEqual(clear(replace(observation,observed_frame=40,available_frame=40,objects=(far,))),
                         (False,'object_invalid'))
        self.assertEqual(clear(replace(observation,observed_frame=40,available_frame=40,
                                       objects=(replace(far,motion_bound_horizon_s=3.1),))),(True,'clear'))
        for bad in (replace(observation,coverage='unknown'), replace(observation,inventory='incomplete'),
                    replace(observation,yielding='unknown'), replace(observation,observed_frame=39),
                    replace(observation,source='visual_estimate'),
                    replace(observation,objects=(far,far)),
                    replace(observation,objects=(replace(far,velocity_error_bound_mps=float('nan')),))):
            with self.subTest(observation=bad):self.assertFalse(clear(bad)[0])

    def test_actual_episode_runner_uses_independent_synthetic_feedback(self):
        runs = {mode:run_synthetic_runner(mode) for mode in ('N','G','O')}
        for summary,_,_ in runs.values():self.assertIsNone(summary.fault)
        for frame in range(41):
            states=[runs[mode][1][frame].world_frame.actors['ego'] for mode in ('N','G','O')]
            self.assertEqual(states[0],states[1]);self.assertEqual(states[0],states[2])
        commands={mode:runs[mode][1][40].issued_commands[0].control_values for mode in runs}
        self.assertEqual((commands['N']['throttle'],commands['N']['brake']),(0.,1.))
        self.assertEqual((commands['G']['throttle'],commands['G']['brake']),(0.,1.))
        self.assertEqual((commands['O']['throttle'],commands['O']['brake']),(.7,0.))
        for mode in ('N','G'):
            self.assertAlmostEqual(runs[mode][1][41].world_frame.actors['ego'].velocity_sl_m[0],0.)
        self.assertAlmostEqual(runs['O'][1][41].world_frame.actors['ego'].velocity_sl_m[0],.07)
        self.assertAlmostEqual(runs['O'][1][41].world_frame.actors['ego'].position_sl_m[0],10.0035)
        for mode in ('N','G','O'):
            anchors=runs[mode][2].anchors
            self.assertEqual(len(anchors),42)
            self.assertEqual(anchors[40].entries[0].original_command_sha256,
                             _recovery_canonical_sha256(runs[mode][1][40].issued_commands[0]))
            self.assertEqual(anchors[40].entries[0].actor_native_id,11)
            self.assertEqual(runs[mode][2].engine.recovery_control_evidence('ego',42)[2].match_status,'matched')

    def test_recovery_runner_rejects_non_synthetic_backend_before_reset(self):
        summary,rows,simulator=run_synthetic_runner('O',backend='carla')
        self.assertEqual(summary.fault['type'],'ValueError')
        self.assertIn('restricted to the synthetic CPU fixture',summary.fault['message'])
        self.assertEqual(rows,[])
        self.assertEqual(simulator.engine.client.calls,[])

    def test_runner_rejects_missing_anchor_and_truncated_active_confirmation(self):
        summary,rows,simulator=run_synthetic_runner('O',invalid_bindings=True)
        self.assertIsNone(summary.fault)
        self.assertEqual(simulator.anchors,[])
        self.assertEqual(rows[40].ego_evidence['ego']['recovery']['reason'],'feedback_unavailable')
        self.assertEqual(rows[40].issued_commands[0].control_values['brake'],1.)
        summary,rows,_=run_synthetic_runner('O',tamper_frame=41)
        self.assertIsNone(summary.fault)
        self.assertEqual(rows[40].ego_evidence['ego']['recovery']['reason'],'active')
        self.assertEqual(rows[41].ego_evidence['ego']['recovery']['reason'],'feedback_unavailable')
        self.assertEqual(rows[41].issued_commands[0].control_values['brake'],1.)

    def test_optional_recovery_binding_failure_keeps_native_control(self):
        _,baseline,_=run_synthetic_runner('N',bind_failure=True)
        expected={'stage':'bind_recovery_control','actor_id':'ego','type':'RuntimeError',
                  'message':'synthetic binding failure'}
        for mode in ('N','G','O'):
            with self.subTest(mode=mode):
                summary,rows,simulator=run_synthetic_runner(mode,bind_failure=True)
                self.assertIsNone(summary.fault)
                self.assertEqual(simulator.anchors,[])
                self.assertEqual(len(simulator.engine.client.calls),42)
                self.assertEqual(rows[40].issued_commands[0].control_values['brake'],1.)
                self.assertEqual([row.issued_commands for row in rows],[row.issued_commands for row in baseline])
                self.assertEqual(rows[0].ego_evidence['ego']['recovery_control_binding_error'],expected)
                self.assertEqual(rows[40].ego_evidence['ego']['recovery_control_binding_error'],expected)
                self.assertEqual(summary.artifact_manifest['recovery_control_binding_errors']['ego'],expected)
                self.assertIn(('bind_recovery_control','RuntimeError','synthetic binding failure'),
                              simulator.engine._recovery_control_errors)
                if mode!='N':
                    self.assertEqual(rows[40].ego_evidence['ego']['recovery']['reason'],'feedback_unavailable')

    def test_binding_failure_marks_optional_capture_incomplete(self):
        class Capture:
            def __init__(self):self.marked=[]
            def mark_incomplete(self,stage,message):self.marked.append((stage,message))
            def __getattr__(self,name):
                if name.startswith('record_'):return lambda *args,**kwargs:None
                raise AttributeError(name)
            def close(self):return EvidenceCaptureManifest('evidence_capture_manifest.v1','episode-A','complete',(),{},())
        capture=Capture()
        summary,rows,simulator=run_synthetic_runner('O',bind_failure=True,capture=capture)
        self.assertIsNone(summary.fault)
        self.assertEqual(len(simulator.engine.client.calls),42)
        self.assertIn(('bind_recovery_control.ego','RuntimeError: synthetic binding failure'),capture.marked)
        evidence=summary.artifact_manifest['evidence_capture']
        self.assertEqual(evidence['manifest'].status,'incomplete')
        self.assertTrue(any(item['stage']=='bind_recovery_control.ego' and
                            item['message']=='RuntimeError: synthetic binding failure' for item in evidence['errors']))

    def test_verified_source_snapshot_branches_at_b_and_uses_new_episode(self):
        tape,manifest,manifest_anchor = build_reference_tape(end=41)
        verify_reference_tape(tape,manifest,manifest_anchor)
        clock,actor,goal,_,factory,_,_,reference,_ = diagnostic_fixture()
        def model(actor_id,frame):
            return dict(tape[frame].native_fields),{'model_speed_proposal_mps':tape[frame].proposal}
        native=SimLingoEgoProvider(clock,model);native.reset(actor)
        providers={name:factory(name) for name in ('G','O')}
        for provider in providers.values():
            provider.model_control=model
            provider.observer=lambda episode,actor_id,frame:(tape[frame].own,tape[frame].observation)
        results={name:[] for name in ('N','G','O')}
        for item in tape[:41]:
            results['N'].append(native.command(item.context))
            for name,provider in providers.items():
                results[name].append(provider.command(item.context,expected_episode='episode-A',
                    previous_command=item.previous_command,control_evidence=item.control_evidence,
                    expected_batch_anchor=item.expected_batch_anchor))
        def source_snapshot(name):
            provider=providers[name]
            return {'source_episode_id':'episode-A','frame':40,'actor_id':'ego',
                'manifest_sha256':manifest_anchor,'source_state':tape[40].context.own_feedback.own_state,
                'mode':name,'active':provider.active,'stall_count':provider.stall_count,
                'clear_count':provider.clear_count,'takeover_count':provider.takeover_count,
                'shadow_integral':provider.shadow.integral,'shadow_last_heading':provider.shadow.last_heading,
                'plan':provider.plan}
        snapshots={name:source_snapshot(name) for name in ('G','O')}
        frozen_plans={name:('episode-A',40,'branch-'+name,manifest_anchor,
                            _recovery_canonical_sha256(snapshots[name])) for name in snapshots}
        def restore(name,snapshot,plan):
            source,frame,branch,source_manifest,snapshot_hash=plan
            if (source!='episode-A' or frame!=40 or branch!='branch-'+name or source_manifest!=manifest_anchor
                    or snapshot['source_episode_id']!=source or snapshot['frame']!=frame
                    or snapshot['actor_id']!='ego' or snapshot['manifest_sha256']!=source_manifest
                    or _recovery_canonical_sha256(snapshot)!=snapshot_hash):
                raise ValueError('unverified source snapshot or branch binding')
            provider=factory(name,episode_id=branch)
            provider.model_control=model
            provider.active=snapshot['active'];provider.stall_count=snapshot['stall_count']
            provider.clear_count=snapshot['clear_count'];provider.takeover_count=snapshot['takeover_count']
            provider.shadow.integral=snapshot['shadow_integral'];provider.shadow.last_heading=snapshot['shadow_last_heading']
            provider.plan=snapshot['plan'];provider._last_recovery_frame=frame
            return provider
        with self.assertRaises(ValueError):
            restore('G',dict(snapshots['G'],source_episode_id='relabelled'),frozen_plans['G'])
        outputs={}
        for name in ('N','G','O'):
            branch='branch-'+name
            command=results[name][40].direct_control
            engine=make_adapter();engine.frame=40;engine.native=140;engine.world=FakeWorld(140)
            engine._bind_recovery_control(branch,'ego')
            engine.actors['ego'].control=readback_for(command)
            branch_anchor=prepare_batch(engine,(command,),episode=branch)
            engine.apply_batch((command,));engine.tick()
            evidence=engine.recovery_control_evidence('ego',41)
            self.assertEqual(evidence[2].readback.episode_id,branch)
            speed=max(0.,.05*(2.*command.control_values['throttle']-3.*command.control_values['brake']))
            position=10.+.05*speed
            state=ActorState('ego',(position,0.),(speed,0.),0.,0. if speed else None,
                ((position-2.,-1.),(position+2.,-1.),(position+2.,1.),(position-2.,1.)))
            context=DecisionContext('ego',41,None,None,None,TaskView('ego',goal,(),'pending'),actor.preferences,
                ExecutionFeedback('ego',41,state,command.command_id),None,None)
            if name == 'N':
                result=native.command(context)
            else:
                provider=restore(name,snapshots[name],frozen_plans[name])
                pose=list(estimate(frame=41,speed=speed,source='simulator_own_diagnostic').world_from_body_4x4)
                pose[3]=position
                own=replace(estimate(frame=41,speed=speed,source='simulator_own_diagnostic'),episode_id=branch,
                    position_sl_m=(position,0.),bounds_sl_m=(position-2.,position+2.,-1.,1.),
                    world_from_body_4x4=pose,sensor_stamps=())
                observation=RecoveryObservation(branch,'ego',41,'simulator_geometry_diagnostic',41,41,
                    reference.reference_sha256,(),own,(),'complete','complete','clear','a'*64,'a'*64,'a'*64)
                provider.observer=lambda episode,actor_id,frame:(own,observation)
                result=provider.command(context,expected_episode=branch,previous_command=command,control_evidence=evidence,
                                        expected_batch_anchor=branch_anchor)
                self.assertEqual(result.evidence['recovery']['reason'],'active')
                if name == 'G':
                    swapped=restore(name,snapshots[name],frozen_plans[name])
                    swapped.observer=provider.observer
                    invalid=swapped.command(context,expected_episode=branch,previous_command=command,
                                            control_evidence=tape[41].control_evidence,
                                            expected_batch_anchor=branch_anchor)
                    self.assertEqual(invalid.evidence['recovery']['reason'],'feedback_unavailable')
            outputs[name]=(speed,position,result)
        self.assertEqual(outputs['N'][0],0.);self.assertEqual(outputs['G'][0],0.)
        self.assertAlmostEqual(outputs['O'][0],.07)
        self.assertAlmostEqual(outputs['O'][1],10.0035)


if __name__ == '__main__':
    unittest.main()
