"""CPU tests for actual evaluation and terminal capture timing."""
from dataclasses import replace
import json
from pathlib import Path
import tempfile
import unittest

from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import (ActorCommand, ActorState, ActuatorCommand, CleanupReceipt, ContactEvent,
    EpisodeCaptureEnd, EvaluationCapture, ExecutionFeedback, PhysicalCapture, TaskResult, WorldFrame)
from trajectory_game.evaluation import TaskEvaluator
from trajectory_game.execution import MotionExecutor
from trajectory_game.recording import EvidenceCaptureRecorder, Recorder, _payload
from trajectory_game.runtime import EpisodeComponents, EpisodeRunner, ParticipantComponents
from trajectory_game.scenario import rectangle_vertices


ROOT = Path(__file__).resolve().parents[3]
CONFIG = ROOT/'batches/B045_modular_mvp_20261102/configs/point_rule_pilot.json'


def spec_fixture():
    original=load_run_spec(CONFIG)
    ego=next(actor for actor in original.scene.actors if actor.role=='ego')
    scene=replace(original.scene,actors=(ego,),warmup_frames=0,tail_frames=3,timeout_frames=100)
    return replace(original,scene=scene,episodes=({'episode_id':'evaluation-fixture','seed':1},))


def world_fixture(spec,frame,previous=None):
    actor=spec.scene.actors[0];initial=actor.initial_state
    state=ActorState(actor.actor_id,initial.position_sl_m,initial.velocity_sl_m,initial.body_heading_rad,None,
                     rectangle_vertices(initial.position_sl_m,actor.point_half_extent_m,initial.body_heading_rad))
    control={} if previous is None else previous.control_values
    feedback=ExecutionFeedback(actor.actor_id,frame,state,previous.command_id if previous else None,control)
    events=() if frame not in (1,2) else (ContactEvent(frame,(actor.actor_id,),
                                                       'overlap' if frame==1 else 'contact',{'scope':'environment'}),)
    return WorldFrame('evaluation-fixture',frame,500+frame,frame*spec.clock.physics_step_ns,
                      {actor.actor_id:state},{actor.actor_id:feedback},events)


class SyntheticSimulator:
    def __init__(self,spec):
        self.spec=spec;self.frame=0;self.previous=None;self.pending=None;self.batches=[]
    def reset(self,scene):return world_fixture(self.spec,0)
    def apply_batch(self,commands):
        if self.pending is not None:raise RuntimeError('batch already pending')
        self.pending=tuple(commands);self.batches.append(tuple(commands))
    def tick(self):
        if self.pending is None:raise RuntimeError('missing batch')
        self.previous=self.pending[0];self.pending=None;self.frame+=1
        return world_fixture(self.spec,self.frame,self.previous)
    def close(self):return CleanupReceipt((),(),(),0)


class SyntheticEgo:
    def __init__(self,timeline):self.timeline=timeline
    def command(self,context):
        frame=context.frame;actor=context.actor_id
        self.timeline.append(('decision',frame))
        command=ActuatorCommand(actor,f'{actor}.control.{frame}',None,None,frame,frame+1,frame+1,'vehicle',
            {'throttle':0.,'brake':1.,'steer':0.,'hand_brake':False,'reverse':False})
        return ActorCommand(actor,'vehicle_control',None,{},command)


class TimedEvaluator(TaskEvaluator):
    def __init__(self,spec,timeline):
        super().__init__(spec.clock,dict(spec.evaluation,architecture_id=spec.architecture_id))
        self.reset(spec.scene);self.timeline=timeline
    def update(self,world,applied_intents):
        result=super().update(world,applied_intents)
        self.timeline.append(('evaluated',world.frame))
        return result


class TimedRecorder(Recorder):
    def __init__(self,path,timeline,fail_final=False):
        super().__init__(path);self.timeline=timeline;self.fail_final=fail_final
    def write_frame(self,row):
        frame=row.world_frame.frame
        if self.fail_final and frame==4:raise OSError('synthetic final trace write failure')
        super().write_frame(row)
        self.timeline.append(('trace_written',frame))


class TimedCapture(EvidenceCaptureRecorder):
    def __init__(self,path,timeline,fail_callback=None):
        super().__init__(path);self.timeline=timeline;self.fail_callback=fail_callback
    def record_evaluation(self,snapshot):
        self.timeline.append(('evaluation_callback',snapshot.frame))
        if self.fail_callback=='evaluation' and snapshot.frame==1:
            raise OSError('synthetic evaluation callback failure')
        return super().record_evaluation(snapshot)
    def record_episode_end(self,snapshot):
        self.timeline.append(('end_callback',snapshot.last_frame))
        if self.fail_callback=='episode_end':raise OSError('synthetic end callback failure')
        return super().record_episode_end(snapshot)


class LegacyCapture:
    """Existing capture methods with no advertised evaluation/end capability."""
    def __init__(self,inner):self.inner=inner
    def __getattr__(self,name):
        if name in ('capture_capabilities','record_evaluation','record_episode_end'):raise AttributeError(name)
        return getattr(self.inner,name)


def run_fixture(root,*,capture_mode='normal',fail_final=False):
    spec=spec_fixture();timeline=[]
    simulator=SyntheticSimulator(spec)
    capture=TimedCapture(root/'capture',timeline,fail_callback=capture_mode if capture_mode in ('evaluation','episode_end') else None)
    port=LegacyCapture(capture) if capture_mode=='legacy' else capture
    recorder=TimedRecorder(root/'trace',timeline,fail_final=fail_final)
    evaluator=TimedEvaluator(spec,timeline)
    actor=spec.scene.actors[0];executor=MotionExecutor(spec.clock);executor.reset(actor)
    components=EpisodeComponents(simulator,{actor.actor_id:ParticipantComponents(actor,executor,ego=SyntheticEgo(timeline))},
                                 recorder,evaluator,evidence_capture=port)
    summary=EpisodeRunner().run(spec,components)
    return summary,timeline,simulator,capture


def jsonl(path):
    return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines()]


class EvaluationCaptureTests(unittest.TestCase):
    def test_actual_evaluation_and_terminal_files_follow_trace_timing(self):
        with tempfile.TemporaryDirectory(prefix='evaluation_capture_cpu_') as directory:
            root=Path(directory);summary,timeline,simulator,capture=run_fixture(root)
            self.assertIsNone(summary.fault)
            evaluations=jsonl(root/'capture/evaluation/results.jsonl')
            ending=jsonl(root/'capture/evaluation/episode_end.jsonl')
            steps=jsonl(root/'trace/steps.jsonl')
            self.assertEqual([row['frame'] for row in evaluations],[0,1,2,3,4])
            self.assertEqual([row['native_frame'] for row in evaluations],[500,501,502,503,504])
            self.assertEqual([row['task_result'] for row in evaluations],[row['task_result'] for row in steps])
            self.assertEqual([row['task_result']['termination_reason'] for row in evaluations],
                             [None,'overlap','contact','contact','contact'])
            self.assertEqual(ending,[{'schema_version':'episode_capture_end.v1','episode_id':'evaluation-fixture',
                'terminal_frame':1,'terminal_reason':'overlap','last_frame':4,'final_reason':'contact',
                'tail_frames':3,'actor_ids':['ego']}])
            for frame in range(4):
                self.assertLess(timeline.index(('evaluated',frame)),timeline.index(('evaluation_callback',frame)))
                self.assertLess(timeline.index(('evaluation_callback',frame)),timeline.index(('decision',frame)))
            self.assertLess(timeline.index(('trace_written',4)),timeline.index(('end_callback',4)))
            self.assertEqual(len(simulator.batches),4)
            self.assertEqual(capture.manifest.status,'incomplete')

    def test_legacy_port_and_callback_exceptions_do_not_change_controls(self):
        with tempfile.TemporaryDirectory(prefix='evaluation_capture_cpu_') as directory:
            root=Path(directory)
            baseline,_,baseline_sim,_=run_fixture(root/'baseline')
            self.assertIsNone(baseline.fault)
            original=jsonl(root/'baseline/trace/steps.jsonl')
            for mode in ('legacy','evaluation','episode_end'):
                with self.subTest(mode=mode):
                    summary,_,simulator,capture=run_fixture(root/mode,capture_mode=mode)
                    self.assertIsNone(summary.fault)
                    self.assertEqual(simulator.batches,baseline_sim.batches)
                    self.assertEqual(jsonl(root/mode/'trace/steps.jsonl'),original)
                    self.assertEqual(capture.manifest.status,'incomplete')
                    errors=summary.artifact_manifest['evidence_capture']['errors']
                    if mode=='legacy':
                        self.assertTrue(any('evaluation_capture.v1' in item['message'] for item in errors))
                        self.assertTrue(any('episode_capture_end.v1' in item['message'] for item in errors))
                        self.assertFalse((root/mode/'capture/evaluation/results.jsonl').exists())
                    else:
                        expected='record_evaluation' if mode=='evaluation' else 'record_episode_end'
                        self.assertTrue(any(item['stage']==expected for item in errors))
                    self.assertFalse((root/mode/'capture/evaluation/episode_end.jsonl').exists())

    def test_failed_final_main_trace_write_never_captures_terminal(self):
        with tempfile.TemporaryDirectory(prefix='evaluation_capture_cpu_') as directory:
            root=Path(directory);summary,timeline,_,capture=run_fixture(root,fail_final=True)
            self.assertEqual(summary.fault['stage'],'record')
            self.assertEqual(summary.fault['type'],'OSError')
            self.assertEqual(summary.fault['message'],'synthetic final trace write failure')
            self.assertEqual([row['frame'] for row in jsonl(root/'capture/evaluation/results.jsonl')],[0,1,2,3,4])
            self.assertEqual([row['world_frame']['frame'] for row in jsonl(root/'trace/steps.jsonl')],[0,1,2,3])
            self.assertNotIn(('end_callback',4),timeline)
            self.assertFalse((root/'capture/evaluation/episode_end.jsonl').exists())
            self.assertEqual(capture.manifest.status,'incomplete')

    def test_recorder_rejects_evaluation_mismatch_gap_and_duplicate(self):
        spec=spec_fixture();world0=world_fixture(spec,0)
        valid=TaskResult(0,{'ego':'pending'},(),(),'running',None)
        valid_capture=EvaluationCapture('evaluation_capture.v1','evaluation-fixture',0,500,valid)
        bad_captures=(replace(valid_capture,task_result=replace(valid,frame=1)),
            replace(valid_capture,native_frame=501),
            replace(valid_capture,task_result=replace(valid,per_actor_status={'other':'pending'})),
            replace(valid_capture,task_result=replace(valid,contact_events=(ContactEvent(0,('ego','wall'),'overlap'),))))
        with tempfile.TemporaryDirectory(prefix='evaluation_capture_cpu_') as directory:
            root=Path(directory)
            for index,bad in enumerate(bad_captures):
                with self.subTest(index=index):
                    recorder=EvidenceCaptureRecorder(root/f'bad-{index}')
                    recorder.record_physical(PhysicalCapture('physical_capture.v1','evaluation-fixture',0,500,0,world0,'complete',None))
                    with self.assertRaises(ValueError):recorder.record_evaluation(bad)
                    self.assertEqual(recorder.close().status,'incomplete')
            for kind in ('gap','duplicate'):
                with self.subTest(kind=kind):
                    recorder=EvidenceCaptureRecorder(root/kind)
                    recorder.record_physical(PhysicalCapture('physical_capture.v1','evaluation-fixture',0,500,0,world0,'complete',None))
                    recorder.record_evaluation(valid_capture)
                    if kind=='gap':
                        world2=world_fixture(spec,2)
                        recorder.record_physical(PhysicalCapture('physical_capture.v1','evaluation-fixture',2,502,
                            2*spec.clock.physics_step_ns,world2,'complete',None))
                        bad=EvaluationCapture('evaluation_capture.v1','evaluation-fixture',2,502,
                            TaskResult(2,{'ego':'terminated'},(),world2.contact_events,'contact','contact'))
                    else:bad=valid_capture
                    with self.assertRaises(ValueError):recorder.record_evaluation(bad)
                    self.assertEqual(recorder.close().status,'incomplete')

    def test_recorder_rejects_terminal_first_reason_tail_and_final_mismatch(self):
        spec=spec_fixture()
        valid=EpisodeCaptureEnd('episode_capture_end.v1','evaluation-fixture',1,'overlap',4,'contact',3,('ego',))
        bad=(replace(valid,terminal_frame=2),replace(valid,terminal_reason='contact'),replace(valid,tail_frames=2),
             replace(valid,last_frame=3),replace(valid,final_reason='overlap'),replace(valid,actor_ids=('other',)))
        with tempfile.TemporaryDirectory(prefix='evaluation_capture_cpu_') as directory:
            root=Path(directory)
            for index,ending in enumerate(bad):
                with self.subTest(index=index):
                    recorder=EvidenceCaptureRecorder(root/f'bad-end-{index}')
                    evaluator=TaskEvaluator(spec.clock,dict(spec.evaluation,architecture_id=spec.architecture_id))
                    evaluator.reset(spec.scene)
                    for frame in range(5):
                        world=world_fixture(spec,frame)
                        recorder.record_physical(PhysicalCapture('physical_capture.v1','evaluation-fixture',frame,
                            world.native_frame,world.time_ns,world,'complete',None))
                        recorder.record_evaluation(EvaluationCapture('evaluation_capture.v1','evaluation-fixture',frame,
                                                                     world.native_frame,evaluator.update(world,{})))
                    with self.assertRaises(ValueError):recorder.record_episode_end(ending)
                    self.assertFalse((root/f'bad-end-{index}'/'evaluation/episode_end.jsonl').exists())
                    self.assertEqual(recorder.close().status,'incomplete')


if __name__=='__main__':unittest.main()
