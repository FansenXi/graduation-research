"""Pre-reset binding against independent run scope and held Linux output handles."""
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest

from test_evaluation_capture import SyntheticSimulator,SyntheticEgo,spec_fixture
from trajectory_game.capture_verification import _canonical,_plain
from trajectory_game.contracts import CaptureRunAnchor,ReplayRunScope
from trajectory_game.evaluation import TaskEvaluator
from trajectory_game.execution import MotionExecutor
from trajectory_game.recording import EvidenceCaptureRecorder,Recorder
from trajectory_game.runtime import EpisodeComponents,EpisodeRunner,ParticipantComponents


def sha(data):return hashlib.sha256(data).hexdigest()


class StartCase:
    def __init__(self,root,*,capture_class=EvidenceCaptureRecorder):
        self.root=root;root.mkdir(parents=True)
        self.trace=root/'trace';self.capture_path=root/'capture';self.source=root/'source';self.runtime=root/'runtime'
        self.source.mkdir();self.runtime.mkdir();(root/'registry').mkdir()
        spec=spec_fixture()
        self.spec=replace(spec,resources=dict(spec.resources,output=str(self.trace)))
        self.capture=capture_class(self.capture_path);self.recorder=Recorder(self.trace)
        self.evaluator=TaskEvaluator(self.spec.clock,dict(self.spec.evaluation,architecture_id=self.spec.architecture_id))
        self.evaluator.reset(self.spec.scene)
        modules=('trajectory_game','trajectory_game.contracts','trajectory_game.scenario',
                 'trajectory_game.evaluation','trajectory_game.capture_verification')
        deps=[{'module':name,'relative_path':name.replace('.','/')+('/__init__.py' if name=='trajectory_game' else '.py'),
               'sha256':str(index)*64,'is_package':name=='trajectory_game'} for index,name in enumerate(modules,1)]
        artifact={'root_id':'python','relative_path':'python','sha256':'a'*64}
        runtime={'implementation':'cpython','version':'3.12','launcher':artifact,'sys_executable':artifact,
            'process_image':artifact,'startup_args':['-I','-S','-B'],
            'runtime_roots':[{'root_id':'python','path':str(self.runtime)}],
            'cpython_libraries':[{'role':'cpython_core','linkage':'static_in_executable',**artifact}],
            'stdlib_manifest':[],'stdlib_manifest_sha256':sha(_canonical([])),
            'process_policy':{'containment':'trusted_host_process','timeout_s':10,'require_no_survivors':True,
                              'platform_policy':{}},
            'provenance_level':'trusted_host','child_bootstrap':{'module':'trajectory_game.capture_verification',
                'relative_path':'trajectory_game/capture_verification.py','constant_name':'_ISOLATED_BOOTSTRAP',
                'constant_sha256':'a'*64}}
        self.registry={'schema_version':'capture_run_registry.v2','plan_id':'plan','run_id':'run-1',
            'episode_id':'evaluation-fixture','episode_attempt_id':'attempt-1','run_spec':_plain(self.spec),
            'run_spec_sha256':sha(_canonical(self.spec)),'trace_root':str(self.trace),'capture_root':str(self.capture_path),
            'source_root':str(self.source),'replay_dependencies':deps,
            'replay_dependency_manifest_sha256':sha(_canonical(deps)),'sensor_retention':[],'python_runtime':runtime}
        self.registry_path=root/'registry/plan.json';self.write_registry()

    def write_registry(self,raw=None):
        data=_canonical(self.registry) if raw is None else raw
        self.registry_path.write_bytes(data);digest=sha(data)
        self.anchor=CaptureRunAnchor('capture_run_anchor.v1','plan',str(self.registry_path),digest)
        self.scope=ReplayRunScope('replay_run_scope.v1','plan','run-1','evaluation-fixture','attempt-1',digest)

    def prepare(self):
        self.recorder.begin(self.spec,{})
        return self.recorder.prepare_capture_start(str(self.trace))

    def bind(self,guard,*,scope=None,evaluator=None,spec=None):
        return self.capture.bind_start_v2(self.anchor,spec or self.spec,scope=scope or self.scope,trace=guard,
                                          evaluator=evaluator or self.evaluator)

    def close(self):
        if self.recorder.stream is not None:self.recorder.stream.close();self.recorder.stream=None
        if self.recorder._capture_guard is not None:self.recorder._capture_guard.close()
        self.capture.close()


@unittest.skipUnless(os.name=='posix' and Path('/proc/self/stat').exists(),
                     'restricted Linux start handles required')
class CaptureStartTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='b099-capture-start-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.cases=[];self.addCleanup(self.close_cases)

    def make(self,name,**kwargs):
        case=StartCase(self.root/name,**kwargs);self.cases.append(case);return case

    def close_cases(self):
        for case in self.cases:case.close()

    def test_scope_and_actual_evaluator_bind_before_reset(self):
        case=self.make('valid');events=[]
        class Simulator(SyntheticSimulator):
            def reset(inner,scene):
                events.append(('reset',case.capture._run_binding is not None))
                return super().reset(scene)
        simulator=Simulator(case.spec);actor=case.spec.scene.actors[0]
        executor=MotionExecutor(case.spec.clock);executor.reset(actor)
        components=EpisodeComponents(simulator,{actor.actor_id:ParticipantComponents(actor,executor,ego=SyntheticEgo([]))},
            case.recorder,case.evaluator,evidence_capture=case.capture,capture_anchor=case.anchor,capture_scope=case.scope)
        summary=EpisodeRunner().run(case.spec,components)
        self.assertIsNone(summary.fault);self.assertEqual(events,[('reset',True)])
        self.assertEqual(case.capture._run_scope,case.scope)
        self.assertEqual(case.capture._run_binding.episode_id,'evaluation-fixture')
        self.assertEqual(case.capture.manifest.status,'incomplete')
        self.assertTrue(case.recorder._capture_guard._closed)
        self.assertEqual(len(simulator.batches),4)

    def test_wrong_run_or_attempt_is_rejected_without_changing_controls(self):
        baseline=self.make('baseline');base_guard=baseline.prepare();base=baseline.bind(base_guard)
        self.assertEqual(base.plan_id,'plan')
        for field in ('run_id','episode_attempt_id'):
            with self.subTest(field=field):
                case=self.make(field);guard=case.prepare();wrong=replace(case.scope,**{field:'different'})
                with self.assertRaisesRegex(ValueError,'scope'):case.bind(guard,scope=wrong)
                self.assertIsNone(case.capture._run_binding)
                self.assertEqual(case.capture.close().status,'incomplete')

    def test_scope_failure_and_missing_capability_leave_runner_controls_unchanged(self):
        baseline=self.make('normal');variants=[('wrong_scope',baseline,replace(baseline.scope,run_id='other'))]
        class Legacy(EvidenceCaptureRecorder):
            def capture_capabilities(self):return tuple(x for x in super().capture_capabilities() if x!='run_binding.v2')
        legacy=self.make('legacy',capture_class=Legacy);variants.append(('legacy',legacy,legacy.scope))
        class Broken(EvidenceCaptureRecorder):
            def bind_start_v2(self,*args,**kwargs):raise OSError('synthetic binding failure')
        broken=self.make('broken',capture_class=Broken);variants.append(('broken',broken,broken.scope))
        batches=[]
        for name,case,scope in variants:
            simulator=SyntheticSimulator(case.spec);actor=case.spec.scene.actors[0]
            executor=MotionExecutor(case.spec.clock);executor.reset(actor)
            components=EpisodeComponents(simulator,{actor.actor_id:ParticipantComponents(actor,executor,ego=SyntheticEgo([]))},
                case.recorder,case.evaluator,evidence_capture=case.capture,capture_anchor=case.anchor,capture_scope=scope)
            summary=EpisodeRunner().run(case.spec,components)
            self.assertIsNone(summary.fault);self.assertIsNone(case.capture._run_binding)
            self.assertEqual(case.capture.manifest.status,'incomplete');batches.append(simulator.batches)
            self.assertTrue(any(item['stage'] in ('bind_start_v2','capture_capabilities')
                                for item in summary.artifact_manifest['evidence_capture']['errors']))
        self.assertEqual(batches[0],batches[1]);self.assertEqual(batches[0],batches[2])

    def test_evaluator_type_state_and_run_spec_type_are_verified(self):
        case=self.make('state');guard=case.prepare();case.evaluator.frame=0
        with self.assertRaisesRegex(ValueError,'freshly reset'):case.bind(guard)
        other=self.make('settings');guard=other.prepare();other.evaluator.settings['architecture_id']='different'
        with self.assertRaisesRegex(ValueError,'evaluator or settings'):other.bind(guard)
        altered=self.make('type');guard=altered.prepare();actor=altered.spec.scene.actors[0]
        changed=replace(actor,task=_plain(actor.task))
        bad_spec=replace(altered.spec,scene=replace(altered.spec.scene,actors=(changed,)))
        self.assertEqual(_canonical(bad_spec),_canonical(altered.spec))
        with self.assertRaisesRegex(ValueError,'field types'):altered.bind(guard,spec=bad_spec)

    def test_registry_duplicate_and_file_replacement_are_rejected(self):
        case=self.make('duplicate');raw=case.registry_path.read_bytes()
        case.write_registry(raw[:-1]+b',"plan_id":"plan"}')
        guard=case.prepare()
        with self.assertRaisesRegex(ValueError,'duplicate JSON'):case.bind(guard)
        case=self.make('trace-swap');guard=case.prepare()
        original=case.trace;original.rename(case.root/'old-trace');original.mkdir()
        (original/'steps.jsonl').write_bytes((case.root/'old-trace/steps.jsonl').read_bytes())
        (original/'resolved_run_spec.json').write_bytes((case.root/'old-trace/resolved_run_spec.json').read_bytes())
        with self.assertRaisesRegex(ValueError,'root path changed'):case.bind(guard)
        case=self.make('capture-swap');guard=case.prepare()
        case.capture_path.rename(case.root/'old-capture');case.capture_path.mkdir()
        with self.assertRaisesRegex(ValueError,'capture root changed'):case.bind(guard)

    def test_runtime_and_sensor_registry_must_be_well_formed(self):
        mutations=(
            ('provenance',lambda r:r['python_runtime'].__setitem__('provenance_level','unregistered')),
            ('core',lambda r:r['python_runtime']['cpython_libraries'][0].__setitem__('role','other')),
            ('child',lambda r:r['python_runtime']['child_bootstrap'].__setitem__('relative_path','wrong.py')),
            ('retention',lambda r:r.__setitem__('sensor_retention',[
                {'actor_id':'ego','sensor_id':'camera','start_frame':0,'last_frame':2},
                {'actor_id':'ego','sensor_id':'camera','start_frame':2,'last_frame':3}])),
        )
        for name,mutate in mutations:
            with self.subTest(name=name):
                case=self.make(name);mutate(case.registry);case.write_registry();guard=case.prepare()
                with self.assertRaises(ValueError):case.bind(guard)
                self.assertIsNone(case.capture._run_binding)

    def test_scope_identifier_with_nul_is_rejected(self):
        case=self.make('nul');guard=case.prepare()
        with self.assertRaisesRegex(ValueError,'run_id invalid'):
            case.bind(guard,scope=replace(case.scope,run_id='run\0other'))

    def test_stdlib_manifest_duplicate_or_reordered_is_rejected(self):
        def item(name):return {'module':name,'origin':'builtin','root_id':None,'relative_path':None,'sha256':None}
        for name,modules in (('duplicate',('a','a')),('reordered',('b','a'))):
            with self.subTest(name=name):
                case=self.make('stdlib-'+name);standard=[item(module) for module in modules]
                case.registry['python_runtime']['stdlib_manifest']=standard
                case.registry['python_runtime']['stdlib_manifest_sha256']=sha(_canonical(standard))
                case.write_registry();guard=case.prepare()
                with self.assertRaisesRegex(ValueError,'strictly sorted'):case.bind(guard)


if __name__=='__main__':unittest.main()
