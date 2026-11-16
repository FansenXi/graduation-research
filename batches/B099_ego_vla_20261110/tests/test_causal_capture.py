from dataclasses import FrozenInstanceError,replace
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest

from test_capture_timing_fixture import run_delayed_fixture
from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.contracts import (ActuatorCommand,AfterDecisionCapture,ControlReadbackCapture,
    EvidenceCaptureManifest,SensorAvailabilityCapture,ContactEvent)
from trajectory_game.recording import EvidenceCaptureRecorder

BATCH=Path(__file__).resolve().parents[1]


class MemorySink:
    def __init__(self):
        self.physical=[];self.before=[];self.before_flags=[];self.submissions=[];self.after=[];self.sensors=[];self.controls=[]
    def capture_capabilities(self):return ('episode_end_before.v1',)
    def record_physical(self,item):self.physical.append(item)
    def record_before(self,item,*,episode_end=False):self.before.append(item);self.before_flags.append((item.actor_id,item.frame,episode_end))
    def record_scheduler_submission(self,item):self.submissions.append(item)
    def record_after(self,item):self.after.append(item)
    def record_sensor_available(self,item):self.sensors.append(item)
    def record_control_readback(self,item):self.controls.append(item)
    def close(self):return EvidenceCaptureManifest('evidence_capture_manifest.v1','fixture','complete',(),{},())


class CausalCaptureTests(unittest.TestCase):
    def setUp(self):
        work=BATCH/'work';work.mkdir(exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(prefix='capture_cpu_',dir=work)
        self.root=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()

    def test_capture_on_and_off_have_identical_behavior_and_frozen_snapshots(self):
        baseline,policy0,record0=run_delayed_fixture()
        sink=MemorySink()
        captured,policy1,record1=run_delayed_fixture(capture=sink)
        self.assertIsNone(baseline.fault);self.assertIsNone(captured.fault)
        self.assertEqual(policy0.calls,policy1.calls)
        self.assertEqual(policy0.before,policy1.before)
        self.assertEqual(record0.rows,record1.rows)
        self.assertIsNone(record1.simulator.capture)
        first=next(x for x in sink.before if x.actor_id=='p' and x.frame==0)
        passive=next(x for x in sink.before if x.actor_id=='other' and x.frame==0)
        self.assertEqual((passive.memory_status,passive.memory_snapshot),('not_applicable',None))
        self.assertEqual(first.memory_status,'available')
        self.assertEqual(first.memory_snapshot['current'].active_intent_id,'p.intent.0')
        self.assertEqual(first.memory_snapshot['history'],())
        with self.assertRaises(FrozenInstanceError):first.context.frame=10
        self.assertEqual(first.context.scheduler_snapshot.pending_intents,())
        after=next(x for x in sink.after if x.actor_id=='p' and x.frame==0)
        self.assertEqual(after.scheduler_after.pending_intents[0].intent.intent_id,'p.intent.1')
        self.assertEqual(after.model_query_status,'unknown')

    def test_file_partitions_preserve_shapes_types_and_missing_evidence(self):
        port=EvidenceCaptureRecorder(self.root/'out')
        summary,_,_=run_delayed_fixture(capture=port)
        self.assertIsNone(summary.fault)
        manifest=summary.artifact_manifest['evidence_capture']['manifest']
        self.assertEqual(manifest.status,'incomplete')
        physical=[json.loads(x) for x in (self.root/'out/evaluation/physical.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertEqual(len(physical[0]['world_frame']['actors']['p']['box_vertices_sl_m']),6)
        role_hash=hashlib.sha256(b'p').hexdigest()
        role=self.root/'out'/'roles'/role_hash
        before=[json.loads(x) for x in (role/'before.jsonl').read_text(encoding='utf-8').splitlines()]
        after=[json.loads(x) for x in (role/'after.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertNotIn('world_frame',before[0])
        self.assertEqual(before[0]['context']['scheduler_snapshot']['pending_intents'],[])
        self.assertEqual(after[0]['scheduler_after']['pending_intents'][0]['intent']['intent_id'],'p.intent.1')
        self.assertEqual(after[0]['decision']['selected_candidate_id'],'p.candidate.1')
        self.assertEqual(after[0]['decision']['candidates'][0]['candidate_id'],'p.candidate.1')
        self.assertEqual(after[0]['decision']['proposed_intent']['intent_id'],'p.intent.1')
        self.assertEqual(after[0]['decision']['policy_evidence']['query_frame'],0)
        self.assertTrue(after[0]['decision']['policy_evidence']['queried'])
        self.assertEqual(after[0]['model_query_status'],'unknown')
        submissions=[json.loads(x) for x in (role/'scheduler_submissions.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertEqual((submissions[0]['status'],submissions[0]['eligible_frame']),('accepted',3))
        typed=after[0]['issued_command']['control_values']
        self.assertEqual(typed['jump'],{'type':'bool','value':False})
        self.assertEqual(typed['speed_mps']['type'],'float')
        self.assertEqual((typed['direction_sl']['type'],typed['direction_sl']['length']),('vector',2))
        controls=[json.loads(x) for x in (self.root/'out/control/readbacks.jsonl').read_text(encoding='utf-8').splitlines()]
        first=next(x for x in controls if x['capture']['actor_id']=='p' and x['capture']['frame']==0)
        next_frame=next(x for x in controls if x['capture']['actor_id']=='p' and x['capture']['frame']==1)
        self.assertEqual(first['comparison']['status'],'not_applicable')
        self.assertEqual(next_frame['comparison']['status'],'matched')
        self.assertEqual(next_frame['capture']['command_id_origin'],'adapter_pending_attribution')
        self.assertIn('model query status unknown',[x['message'] for x in manifest.errors])
        self.assertNotIn('role memory snapshot unavailable',[x['message'] for x in manifest.errors])

    def test_capture_callback_failure_does_not_change_simulation(self):
        class FaultSink(MemorySink):
            def record_before(self,item):raise OSError('synthetic storage failure')
        baseline,p0,r0=run_delayed_fixture()
        result,p1,r1=run_delayed_fixture(capture=FaultSink())
        self.assertIsNone(baseline.fault);self.assertIsNone(result.fault)
        self.assertEqual(p0.before,p1.before);self.assertEqual(p0.calls,p1.calls);self.assertEqual(r0.rows,r1.rows)
        self.assertTrue(result.artifact_manifest['evidence_capture']['errors'])
        self.assertEqual(result.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')

    def test_readback_mismatch_is_saved_before_world_frame_fails(self):
        port=EvidenceCaptureRecorder(self.root/'out')
        summary,_,_=run_delayed_fixture(capture=port,mismatch_frame=2)
        self.assertEqual(summary.fault['stage'],'tick')
        controls=[json.loads(x) for x in (self.root/'out/control/readbacks.jsonl').read_text(encoding='utf-8').splitlines()]
        mismatch=next(x for x in controls if x['capture']['actor_id']=='p' and x['capture']['frame']==2)
        self.assertEqual(mismatch['capture']['control_values']['speed_mps']['value'],.75)
        self.assertEqual(mismatch['comparison']['status'],'mismatch')
        physical=[json.loads(x) for x in (self.root/'out/evaluation/physical.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertNotIn(2,[x['frame'] for x in physical])
        self.assertEqual(summary.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')

    def test_carla_captures_actual_value_before_existing_mismatch_exception(self):
        class Actor:
            def get_control(self):return SimpleNamespace(throttle=0.,brake=.2,steer=0.,hand_brake=False,
                                                          reverse=False,manual_gear_shift=False,gear=1)
        sink=MemorySink();adapter=object.__new__(CarlaAdapter)
        adapter.actors={'ego':Actor()};adapter.frame=42;adapter.native=542
        adapter.set_evidence_capture(sink,'fixture')
        command=SimpleNamespace(command_id='cmd-41',control_type='vehicle',
            control_values={'throttle':0.,'brake':1.,'steer':0.,'hand_brake':False,'reverse':False,
                            'manual_gear_shift':False,'gear':0})
        with self.assertRaisesRegex(RuntimeError,'readback frame 42'):adapter._read_control('ego',command)
        self.assertEqual(len(sink.controls),1)
        self.assertEqual(sink.controls[0].control_values['brake'],.2)
        self.assertEqual(sink.controls[0].control_values['gear'],1)
        self.assertEqual(sink.controls[0].command_id_origin,'adapter_pending_attribution')

    def test_carla_read_failure_and_capture_failure_preserve_original_behavior(self):
        class BrokenActor:
            def get_control(self):raise RuntimeError('physical read failed')
        sink=MemorySink();adapter=object.__new__(CarlaAdapter)
        adapter.actors={'ego':BrokenActor()};adapter.frame=42;adapter.native=542
        adapter.set_evidence_capture(sink,'fixture')
        command=SimpleNamespace(command_id='cmd-41',control_type='vehicle',control_values={'brake':1.})
        with self.assertRaisesRegex(RuntimeError,'physical read failed'):adapter._read_control('ego',command)
        self.assertEqual(sink.controls[0].status,'unavailable')
        self.assertIsNone(sink.controls[0].control_values)
        class Actor:
            def get_control(self):return SimpleNamespace(throttle=.2,brake=0.,steer=.1,hand_brake=False,
                                                          reverse=False,manual_gear_shift=False,gear=1)
        class BrokenSink(MemorySink):
            def record_control_readback(self,item):raise OSError('capture failed')
        adapter.actors={'ego':Actor()};adapter.set_evidence_capture(BrokenSink(),'fixture')
        command.control_values={'throttle':.2,'brake':0.,'steer':.1}
        self.assertEqual(adapter._read_control('ego',command),command.control_values)
        self.assertTrue(adapter._evidence_capture_errors)

    def test_control_type_vector_gear_and_source_comparison(self):
        expected={'throttle':.2,'brake':0.,'steer':.1,'hand_brake':False,'reverse':False,
                  'manual_gear_shift':False,'gear':0,'direction_sl':(1.,0.)}
        command=ActuatorCommand('p','cmd',None,None,0,1,1,'vehicle',expected)
        cases=[('valid',dict(expected,gear=1,throttle=.200001),'adapter_pending_attribution','matched'),
               ('bool_as_int',dict(expected,gear=1,reverse=0),'adapter_pending_attribution','mismatch'),
               ('short_vector',dict(expected,gear=1,direction_sl=(1.,)),'adapter_pending_attribution','mismatch'),
               ('neutral',dict(expected,gear=0),'adapter_pending_attribution','mismatch'),
               ('unknown_origin',dict(expected,gear=1),'unknown','unavailable')]
        for name,actual,origin,status in cases:
            with self.subTest(name=name):
                port=EvidenceCaptureRecorder(self.root/name)
                after=AfterDecisionCapture('after_decision_capture.v1','e','p',0,100,False,None,None,
                                           'not_queried',None,command,'accepted')
                port.record_after(after)
                readback=ControlReadbackCapture('control_readback_capture.v1','e','p',1,101,'cmd',origin,
                                                'vehicle',actual,'available',None)
                port.record_control_readback(readback);port.close()
                row=json.loads((self.root/name/'control/readbacks.jsonl').read_text(encoding='utf-8'))
                self.assertEqual(row['comparison']['status'],status)

    def test_cross_role_future_sensor_and_tampered_consumption_rejected(self):
        sink=MemorySink();run_delayed_fixture(capture=sink)
        before=next(x for x in sink.before if x.actor_id=='p' and x.frame==0)
        port=EvidenceCaptureRecorder(self.root/'cross')
        with self.assertRaises(ValueError):port.record_before(replace(before,actor_id='other'))
        hostile={'schema_version':'own_action_memory.v1','actor_id':'p','frame':0,'current':before.memory_snapshot['current'],
                 'history':[{'actor_id':'other','position':[12.,3.]}],'recent_choices':[]}
        with self.assertRaises(ValueError):port.record_before(replace(before,memory_status='available',memory_snapshot=hostile))
        sensor=SensorAvailabilityCapture('sensor_availability_capture.v1','fixture','p','camera',-2,498,-1,
                                         'available','bgra8',hashlib.sha256(b'pixels').hexdigest(),None,None)
        port.record_sensor_available(sensor)
        with self.assertRaises(ValueError):port.record_sensor_available(replace(sensor,capture_frame=1,available_frame=0))
        after=next(x for x in sink.after if x.actor_id=='p' and x.frame==0)
        role='roles/'+hashlib.sha256(b'p').hexdigest()
        path=self.root/'cross'/role/'inputs'/'consumed.bin';path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(b'actual')
        ref={'relative_path':role+'/inputs/consumed.bin','sha256':hashlib.sha256(b'actual').hexdigest()}
        valid=replace(after,model_query_status='queried',consumed_evidence_ref=ref,issued_command=None,submission_status='not_applicable')
        with self.assertRaisesRegex(ValueError,'not registered'):
            port.record_after(valid)
        path.write_bytes(b'tampered')
        with self.assertRaises(ValueError):
            port.record_after(replace(valid,frame=1,policy_called=False,decision=None,scheduler_after=None))
        foreign='roles/'+hashlib.sha256(b'other').hexdigest()+'/inputs/foreign.bin'
        target=self.root/'cross'/foreign;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(b'foreign')
        with self.assertRaises(ValueError):
            port.record_after(replace(valid,frame=2,policy_called=False,decision=None,scheduler_after=None,
                consumed_evidence_ref={'relative_path':foreign,'sha256':hashlib.sha256(b'foreign').hexdigest()}))
        self.assertEqual(port.close().status,'incomplete')

    def test_future_contact_and_duplicate_physical_frame_rejected(self):
        sink=MemorySink();run_delayed_fixture(capture=sink)
        first=sink.physical[0]
        port=EvidenceCaptureRecorder(self.root/'future')
        future=ContactEvent(first.frame+1,('p','other'),'contact',{})
        with self.assertRaises(ValueError):port.record_physical(replace(first,world_frame=replace(first.world_frame,contact_events=(future,))))
        port.record_physical(first)
        with self.assertRaises(ValueError):port.record_physical(first)
        self.assertEqual(port.close().status,'incomplete')

    def test_close_rechecks_actual_stream_bytes_after_tampering(self):
        sink=MemorySink();run_delayed_fixture(capture=sink)
        port=EvidenceCaptureRecorder(self.root/'tamper')
        port.record_physical(sink.physical[0])
        stream=port.streams['evaluation/physical.jsonl'][0];stream.flush()
        path=self.root/'tamper/evaluation/physical.jsonl'
        with path.open('ab') as writer:writer.write(b'altered after capture\n')
        manifest=port.close()
        item=next(x for x in manifest.partitions if x['relative_path']=='evaluation/physical.jsonl')
        self.assertEqual(manifest.status,'incomplete')
        self.assertNotEqual(item['sha256'],item['recorded_sha256'])
        self.assertEqual(item['sha256'],hashlib.sha256(path.read_bytes()).hexdigest())

    def test_scheduler_accept_noop_failure_are_recorded_at_submit(self):
        for mode,expected in (('accepted','accepted'),('no_op','no_op'),('exception','failed')):
            with self.subTest(mode=mode):
                sink=MemorySink();summary,_,_=run_delayed_fixture(capture=sink,submit_mode=mode)
                self.assertEqual(len(sink.submissions),1)
                event=sink.submissions[0]
                self.assertEqual(event.status,expected)
                if mode=='accepted':
                    self.assertEqual((event.eligible_frame,event.evidence_source),(3,'snapshot_delta'))
                    self.assertEqual(event.intent.intent_id,'p.intent.1')
                elif mode=='no_op':
                    self.assertEqual(event.scheduler_before,event.scheduler_after)
                    self.assertIsNone(event.eligible_frame)
                else:
                    self.assertIsNone(event.intent)
                    self.assertEqual(event.evidence_source,'submit_exception')
                    self.assertIn('actor/time mismatch',summary.fault['message'])

    def test_untrusted_scheduler_is_not_retried_or_declared_accepted(self):
        sink=MemorySink();summary,_,recorder=run_delayed_fixture(capture=sink,untrusted_scheduler=True)
        self.assertIsNone(summary.fault)
        self.assertEqual(recorder.simulator.scheduler_to_break.submit_calls,1)
        self.assertEqual(sink.submissions[0].status,'unknown')
        self.assertIsNone(sink.submissions[0].scheduler_before)
        self.assertIsNone(sink.submissions[0].scheduler_after)

    def test_scheduler_exception_is_not_masked_by_capture_failure(self):
        class BrokenSubmissionSink(MemorySink):
            def record_scheduler_submission(self,item):raise OSError('capture unavailable')
        summary,_,_=run_delayed_fixture(capture=BrokenSubmissionSink(),submit_mode='exception')
        self.assertIn('actor/time mismatch',summary.fault['message'])
        self.assertTrue(any(x['stage']=='record_scheduler_submission' for x in summary.artifact_manifest['evidence_capture']['errors']))

    def test_apply_and_capture_snapshot_double_failure_preserves_original_and_submission(self):
        port=EvidenceCaptureRecorder(self.root/'double')
        summary,_,_=run_delayed_fixture(capture=port,fail_apply=True,fail_capture_snapshot=True)
        self.assertEqual(summary.fault['stage'],'control')
        self.assertEqual(summary.fault['message'],'apply_batch original failure')
        self.assertTrue(any(x['stage']=='after_scheduler.p' for x in summary.artifact_manifest['evidence_capture']['errors']))
        role=self.root/'double'/'roles'/hashlib.sha256(b'p').hexdigest()
        event=json.loads((role/'scheduler_submissions.jsonl').read_text(encoding='utf-8'))
        self.assertEqual((event['status'],event['eligible_frame']),('accepted',3))

    def test_nested_role_memory_rejects_other_actor_unknown_fields_and_future_events(self):
        sink=MemorySink();run_delayed_fixture(capture=sink)
        first=next(x for x in sink.before if x.actor_id=='p' and x.frame==0)
        frame1=next(x for x in sink.before if x.actor_id=='p' and x.frame==1)
        frame3=next(x for x in sink.before if x.actor_id=='p' and x.frame==3)
        event=frame3.memory_snapshot['history'][0]
        bad_event=replace(event,actor_id='other')
        future_event=replace(event,activated_frame=100)
        activation=dict(event.intent_activations[0]);activation['position_sl_m']=(1.,2.)
        extra_activation=replace(event,intent_activations=(activation,))
        pending=dict(frame1.memory_snapshot['current'].pending_intents[0]);pending['other_position']=(3.,4.)
        bad_current=replace(frame1.memory_snapshot['current'],pending_intents=(pending,))
        cases=[(frame3,dict(frame3.memory_snapshot,history=(bad_event,))),
               (frame3,dict(frame3.memory_snapshot,history=(future_event,))),
               (frame3,dict(frame3.memory_snapshot,history=(extra_activation,))),
               (frame1,dict(frame1.memory_snapshot,current=bad_current)),
               (frame1,dict(frame1.memory_snapshot,recent_choices=({'frame':1,'action':'PROCEED'},))),
               (first,dict(first.memory_snapshot,other_position=(1.,2.))),
               (first,dict(first.memory_snapshot,current=replace(first.memory_snapshot['current'],speed_mps=float('nan')))),
               (first,dict(first.memory_snapshot,current=replace(first.memory_snapshot['current'],speed_mps=10**1000)))]
        for index,(snapshot,memory) in enumerate(cases):
            with self.subTest(index=index):
                port=EvidenceCaptureRecorder(self.root/f'bad-memory-{index}')
                with self.assertRaises((ValueError,OverflowError)):
                    port.record_before(replace(snapshot,memory_snapshot=memory))
                self.assertEqual(port.close().status,'incomplete')
        def inject(memory):
            return dict(memory,other_position=(9.,2.)) if memory['frame']==0 else memory
        sink=MemorySink();summary,_,_=run_delayed_fixture(capture=sink,memory_mutator=inject)
        self.assertIsNone(summary.fault)
        invalid=next(x for x in sink.before if x.actor_id=='p' and x.frame==0)
        self.assertEqual(invalid.memory_status,'unavailable')
        self.assertIsNone(invalid.memory_snapshot)

    def test_nested_scheduler_actor_and_future_state_rejected(self):
        sink=MemorySink();run_delayed_fixture(capture=sink)
        before=next(x for x in sink.before if x.actor_id=='p' and x.frame==0)
        after=next(x for x in sink.after if x.actor_id=='p' and x.frame==0)
        active=after.scheduler_after.active_intent
        foreign_active=replace(active,intent=replace(active.intent,actor_id='other'))
        foreign_scheduler=replace(after.scheduler_after,active_intent=foreign_active)
        pending=after.scheduler_after.pending_intents[0]
        foreign_pending=replace(pending,intent=replace(pending.intent,actor_id='other'))
        future_pending=replace(pending,eligible_frame=0)
        goal=before.context.task.final_goal
        extra_goal=replace(goal,region=dict(goal.region,other_position=(9.,2.)))
        hidden_position=replace(pending,intent=replace(pending.intent,goal_snapshot=extra_goal))
        for index,scheduler in enumerate((foreign_scheduler,replace(after.scheduler_after,pending_intents=(foreign_pending,)),
                                           replace(after.scheduler_after,pending_intents=(future_pending,)),
                                           replace(after.scheduler_after,pending_intents=(hidden_position,)))):
            with self.subTest(index=index):
                port=EvidenceCaptureRecorder(self.root/f'bad-scheduler-{index}')
                with self.assertRaises(ValueError):port.record_after(replace(after,scheduler_after=scheduler))
                port.close()
        bad_before=replace(before.context,scheduler_snapshot=foreign_scheduler)
        port=EvidenceCaptureRecorder(self.root/'bad-before-scheduler')
        with self.assertRaises(ValueError):port.record_before(replace(before,context=bad_before))
        port.close()

    def test_foreign_candidate_goal_is_not_dispatched_to_role_capture(self):
        def mutate(decision):
            candidate=decision.candidates[0]
            return replace(decision,candidates=(replace(candidate,goal=replace(candidate.goal,owner_actor_id='other')),))
        baseline,p0,r0=run_delayed_fixture(decision_mutator=mutate)
        sink=MemorySink();summary,p1,r1=run_delayed_fixture(capture=sink,decision_mutator=mutate)
        self.assertIsNone(baseline.fault);self.assertIsNone(summary.fault)
        self.assertEqual((p0.calls,r0.rows),(p1.calls,r1.rows))
        self.assertFalse(any(x.actor_id=='p' and x.frame==0 for x in sink.after))
        self.assertTrue(any(x['stage']=='after_snapshot.p' for x in summary.artifact_manifest['evidence_capture']['errors']))

    def test_nonfinite_and_huge_memory_or_control_are_gaps_without_behavior_change(self):
        baseline,policy,record=run_delayed_fixture()
        for index,bad in enumerate((float('nan'),float('inf'),10**1000)):
            with self.subTest(kind='memory',index=index):
                def mutate(memory):
                    return dict(memory,current=replace(memory['current'],speed_mps=bad)) if memory['frame']==0 else memory
                sink=MemorySink();summary,other,rows=run_delayed_fixture(capture=sink,memory_mutator=mutate)
                self.assertIsNone(summary.fault)
                self.assertEqual((other.calls,rows.rows),(policy.calls,record.rows))
                first=next(x for x in sink.before if x.actor_id=='p' and x.frame==0)
                self.assertEqual((first.memory_status,first.memory_snapshot),('unavailable',None))
            with self.subTest(kind='control',index=index):
                def mutate_readback(actor,frame,actual):
                    return dict(actual,direction_world_xyz=(bad,0.,0.)) if actor=='p' and frame==1 else actual
                port=EvidenceCaptureRecorder(self.root/f'bad-control-{index}')
                summary,other,rows=run_delayed_fixture(capture=port,readback_mutator=mutate_readback)
                self.assertIsNone(summary.fault)
                self.assertEqual((other.calls,rows.rows),(policy.calls,record.rows))
                self.assertEqual(summary.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')

    def test_walker_raw_direction_and_periodic_heading_sources(self):
        class Actor:
            def __init__(self,direction):self.direction=direction
            def get_control(self):return SimpleNamespace(speed=1.,jump=False,direction=self.direction)
        sink=MemorySink();adapter=object.__new__(CarlaAdapter)
        adapter.frame=42;adapter.native=542;adapter.axes=((1.,0.),(0.,1.))
        adapter.actors={'p':Actor(SimpleNamespace(x=0.,y=-1.,z=0.))}
        adapter.set_evidence_capture(sink,'fixture')
        values={'speed_mps':1.,'heading_rad':3*3.141592653589793/2,'direction_sl':(0.,-1.),'jump':False}
        command=ActuatorCommand('p','cmd',None,None,41,42,42,'walker',values)
        adapter._read_control('p',command)
        captured=sink.controls[0]
        self.assertEqual(captured.control_values['direction_world_xyz'],(0.,-1.,0.))
        self.assertNotIn('heading_rad',captured.control_values)
        port=EvidenceCaptureRecorder(self.root/'walker')
        port.record_after(AfterDecisionCapture('after_decision_capture.v1','fixture','p',41,541,False,None,None,
                                              'not_queried',None,command,'accepted'))
        port.record_control_readback(captured);port.close()
        result=json.loads((self.root/'walker/control/readbacks.jsonl').read_text(encoding='utf-8'))
        self.assertEqual(result['comparison']['status'],'matched')
        self.assertEqual(result['comparison']['field_origins']['heading_rad'],'atan2_direction_sl_periodic')
        self.assertEqual(result['capture']['conversion']['axis_s_world_xy'],[1.,0.])

    def test_walker_zero_direction_is_unknown_and_axes_mismatch_rejected(self):
        command=ActuatorCommand('p','cmd',None,None,0,1,1,'walker',
                                {'speed_mps':0.,'heading_rad':0.,'direction_sl':(0.,0.),'jump':False})
        actual={'speed_mps':0.,'direction_world_xyz':(0.,0.,0.),'direction_sl':(0.,0.),'jump':False}
        axes={'frame_id':'road_s_l_right_v1','axis_s_world_xy':(1.,0.),'axis_l_world_xy':(0.,1.)}
        for name,values,conversion,status in [('zero',actual,axes,'unavailable'),
               ('axes',dict(actual,direction_world_xyz=(1.,0.,0.)),axes,'mismatch')]:
            with self.subTest(name=name):
                port=EvidenceCaptureRecorder(self.root/name)
                port.record_after(AfterDecisionCapture('after_decision_capture.v1','e','p',0,100,False,None,None,
                                                      'not_queried',None,command,'accepted'))
                port.record_control_readback(ControlReadbackCapture('control_readback_capture.v1','e','p',1,101,'cmd',
                    'adapter_pending_attribution','walker',values,'available',None,conversion))
                port.close()
                result=json.loads((self.root/name/'control/readbacks.jsonl').read_text(encoding='utf-8'))
                self.assertEqual(result['comparison']['status'],status)


if __name__=='__main__':unittest.main()
