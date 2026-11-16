"""Causal replay over synthetic runner rows and independently retained capture streams."""
from contextlib import contextmanager
from dataclasses import replace
import copy
import hashlib
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(ROOT/'batches/B095_pedestrian_decision_20261110/tests')]
from test_pure_visual_runtime import make_spec
from test_capture_timing_fixture import run_delayed_fixture
from trajectory_game.capture_verification import _canonical,_plain,_replay_evaluation,_evaluation_projection
from trajectory_game.contracts import (CaptureRunAnchor,CaptureRunBinding,ContactEvent,EpisodeCaptureEnd,
    EvaluationCapture,GoalSpec,PhysicalCapture,TaskSpec)
from trajectory_game.evaluation import TaskEvaluator
from trajectory_game.recording import _payload,_typed_fields
from trajectory_game.runtime import EpisodeRunner


def sha(value):return hashlib.sha256(value).hexdigest()
def jsonl(rows):return b''.join(_canonical(row)+b'\n' for row in rows)


class MemoryReader:
    def __init__(self,registry,files):self.registry=registry;self.files=files
    def read_registry(self,anchor):return self.registry
    @contextmanager
    def open_verified(self,root,path,*,sha256,nbytes=None,root_id=None):
        data=self.files[(root,path)]
        if sha(data)!=sha256 or (nbytes is not None and len(data)!=nbytes):raise ValueError('fixture hash mismatch')
        stream=io.BytesIO(data)
        try:
            yield stream
            if stream.tell()!=len(data):raise ValueError('fixture stream did not reach EOF')
        finally:stream.close()


def fixture_rows(*,overlap=False,distinct_previous=False):
    original=EpisodeRunner.run
    def run_with_tail(self,spec,components):
        scene=SimpleNamespace(**dict(vars(spec.scene),tail_frames=3))
        return original(self,SimpleNamespace(**dict(vars(spec),scene=scene)),components)
    with patch.object(EpisodeRunner,'run',run_with_tail) if overlap else patch.object(EpisodeRunner,'run',original):
        _,_,recorder=run_delayed_fixture()
    rows=list(recorder.rows[:5] if overlap else recorder.rows)
    if overlap:
        for frame,kind in ((1,'overlap'),(2,'contact')):
            event=ContactEvent(frame,('p','other'),kind,{})
            rows[frame]=replace(rows[frame],world_frame=replace(rows[frame].world_frame,contact_events=(event,)))
        rows[-1]=replace(rows[-1],issued_commands=())
    if distinct_previous:
        for frame,identifier,goal_ref in ((0,'p.intent.0','p.old'),(1,'p.next','p.new')):
            active=dict(rows[frame].active_intents);prior=active['p']
            goal=GoalSpec(goal_ref,'p',{'center_sl_m':(0.,0.),'radius_m':.2},'temporary')
            intent=replace(prior.intent,intent_id=identifier,goal_ref=goal_ref,goal_snapshot=goal)
            active['p']=replace(prior,intent=intent)
            commands=tuple(replace(command,intent_id=identifier) if command.actor_id=='p' else command
                           for command in rows[frame].issued_commands)
            rows[frame]=replace(rows[frame],active_intents=active,issued_commands=commands)
    return rows


class EvaluationReplayFixture:
    def __init__(self,*,overlap=False,distinct_previous=False):
        template=make_spec();actors=[]
        for identifier,source in zip(('p','other'),template.scene.actors):
            goal=GoalSpec(identifier+'.final',identifier,{'center_sl_m':(5.,0.),'radius_m':.2},'final')
            actors.append(replace(source,actor_id=identifier,task=TaskSpec(goal,(),dwell_frames=1)))
        scene=replace(template.scene,actors=tuple(actors),timeout_frames=3,tail_frames=3 if overlap else 0,warmup_frames=0)
        self.spec=replace(template,scene=scene,episodes=({'episode_id':'fixture','seed':1},))
        rows=fixture_rows(overlap=overlap,distinct_previous=distinct_previous)
        evaluator=TaskEvaluator(self.spec.clock,dict(self.spec.evaluation,architecture_id=self.spec.architecture_id))
        evaluator.reset(self.spec.scene)
        previous={};active={};self.rows=[]
        for row in rows:
            applied={key:active[key] for key,command in previous.items()
                     if key in active and active[key].intent.intent_id==command.intent_id}
            result=evaluator.update(row.world_frame,applied)
            self.rows.append(replace(row,task_result=result))
            previous={command.actor_id:command for command in row.issued_commands};active=dict(row.active_intents)
        first=next(row for row in self.rows if row.task_result.termination_reason is not None)
        last=self.rows[-1]
        self.end=_plain(EpisodeCaptureEnd('episode_capture_end.v1','fixture',first.world_frame.frame,
            first.task_result.termination_reason,last.world_frame.frame,last.task_result.termination_reason,
            scene.tail_frames,tuple(sorted(actor.actor_id for actor in actors))))
        spec=_plain(self.spec)
        deps=[]
        self.registry={'schema_version':'capture_run_registry.v2','plan_id':'plan','run_id':'run',
            'episode_id':'fixture','episode_attempt_id':'attempt-1','run_spec':spec,'run_spec_sha256':sha(_canonical(spec)),
            'trace_root':'/trace','capture_root':'/capture','source_root':'/source','replay_dependencies':deps,
            'replay_dependency_manifest_sha256':sha(_canonical(deps)),'sensor_retention':[],'python_runtime':{}}
        self.registry_bytes=_canonical(self.registry);registry_sha=sha(self.registry_bytes)
        self.anchor=_plain(CaptureRunAnchor('capture_run_anchor.v1','plan','/trusted/registry.json',registry_sha))
        self.scope={'schema_version':'replay_run_scope.v1','plan_id':'plan','run_id':'run','episode_id':'fixture',
                    'episode_attempt_id':'attempt-1','registry_sha256':registry_sha}
        self.binding=_plain(CaptureRunBinding('capture_run_binding.v1','plan',registry_sha,sha(_canonical(spec)),
            'fixture',tuple(sorted(actor.actor_id for actor in actors)),self.spec.clock.physics_step_ns,
            scene.timeout_frames,scene.tail_frames,'/trace','/capture',sha(_canonical(deps))))
        self.files={('trace','resolved_run_spec.json'):json.dumps(spec,ensure_ascii=False,indent=2).encode(),
                    ('trace','steps.jsonl'):jsonl(self.rows)}
        physical=[];evaluations=[]
        for row in self.rows:
            world=row.world_frame
            capture=PhysicalCapture('physical_capture.v1','fixture',world.frame,world.native_frame,world.time_ns,
                                    world,'complete',None)
            value=_payload(capture)
            for actor,feedback in world.feedback.items():
                value['world_frame']['feedback'][actor]['control_readback']=_typed_fields(feedback.control_readback)
            physical.append(value)
            evaluations.append(EvaluationCapture('evaluation_capture.v1','fixture',world.frame,world.native_frame,row.task_result))
        self.files[('capture','evaluation/physical.jsonl')]=jsonl(physical)
        self.files[('capture','evaluation/results.jsonl')]=jsonl(evaluations)
        self.files[('capture','evaluation/episode_end.jsonl')]=jsonl([self.end])
        self.seal={'schema_version':'frame_seal.v1','episode_id':'fixture','steps_relative_path':'steps.jsonl',
            'steps_sha256':'','steps_nbytes':0,'rows':len(self.rows),'first_frame':0,'last_frame':len(self.rows)-1,
            'run_spec_relative_path':'resolved_run_spec.json','run_spec_file_sha256':sha(self.files[('trace','resolved_run_spec.json')])}
        self.refresh()

    def refresh(self):
        trace=self.files[('trace','steps.jsonl')]
        self.seal.update(steps_sha256=sha(trace),steps_nbytes=len(trace))
        self.inputs=[{'relative_path':path,'nbytes':len(data),'sha256':sha(data)}
                     for (root,path),data in sorted(self.files.items()) if root=='capture']

    def replay(self):
        self.refresh()
        return _replay_evaluation(MemoryReader(self.registry_bytes,self.files),run_anchor=self.anchor,
            run_scope=self.scope,binding=self.binding,frame_seal=self.seal,episode_end=self.end,capture_inputs=self.inputs)

    def mutate_row(self,root,path,index,edit):
        rows=[json.loads(line) for line in self.files[(root,path)].splitlines()]
        edit(rows[index]);self.files[(root,path)]=jsonl(rows)


class EvaluationReplayTests(unittest.TestCase):
    def test_previous_applied_intent_drives_evaluation(self):
        fixture=EvaluationReplayFixture(distinct_previous=True)
        self.assertEqual(fixture.rows[1].task_result.goal_events[0]['goal_ref'],'p.old')
        self.assertEqual(fixture.rows[2].task_result.goal_events[0]['goal_ref'],'p.new')
        result=fixture.replay()
        self.assertTrue(result['verified']);self.assertEqual((result['terminal_frame'],result['last_frame']),(3,3))
        self.assertEqual(result['frame_results_sha256'],sha(jsonl([row.task_result for row in fixture.rows])))

    def test_overlap_then_contact_keeps_both_terminal_reasons(self):
        result=EvaluationReplayFixture(overlap=True).replay()
        self.assertEqual((result['terminal_frame'],result['terminal_reason'],result['last_frame'],result['final_reason']),
                         (1,'overlap',4,'contact'))

    def test_projection_does_not_open_policy_assets(self):
        fixture=EvaluationReplayFixture();spec=_plain(fixture.spec)
        spec['scene']['actors'][0]['behavior']['policy_model']={'asset_json':'/unavailable/model/weights.json'}
        with patch('builtins.open',side_effect=AssertionError('unexpected file access')):
            _,scene,settings=_evaluation_projection(spec)
        self.assertEqual(len(scene.actors),2);self.assertEqual(settings['architecture_id'],fixture.spec.architecture_id)

    def test_mismatched_physical_evaluation_and_frame_coverage_fail(self):
        cases=(
            ('physical',lambda f:f.mutate_row('capture','evaluation/physical.jsonl',1,
                lambda row:row['world_frame']['actors']['p']['position_sl_m'].__setitem__(0,99))),
            ('evaluation',lambda f:f.mutate_row('capture','evaluation/results.jsonl',1,
                lambda row:row['task_result']['per_actor_status'].__setitem__('p','complete'))),
            ('native',lambda f:f.mutate_row('capture','evaluation/results.jsonl',1,
                lambda row:row.__setitem__('native_frame',999))),
            ('missing',lambda f:f.files.__setitem__(('capture','evaluation/results.jsonl'),
                b'\n'.join(f.files[('capture','evaluation/results.jsonl')].splitlines()[:-1])+b'\n')),
        )
        for name,change in cases:
            with self.subTest(name=name):
                fixture=EvaluationReplayFixture();change(fixture)
                with self.assertRaises(ValueError):fixture.replay()

    def test_previous_command_and_self_consistent_false_terminal_fail(self):
        fixture=EvaluationReplayFixture()
        def alter(row):row['world_frame']['feedback']['p']['applied_command_id']='forged'
        fixture.mutate_row('trace','steps.jsonl',1,alter)
        fixture.mutate_row('capture','evaluation/physical.jsonl',1,alter)
        with self.assertRaisesRegex(ValueError,'previous command readback'):fixture.replay()
        fixture=EvaluationReplayFixture();fixture.end['terminal_reason']='contact'
        fixture.files[('capture','evaluation/episode_end.jsonl')]=jsonl([fixture.end])
        with self.assertRaisesRegex(ValueError,'terminal state'):fixture.replay()

    def test_full_frozen_spec_and_projection_fields_are_checked(self):
        fixture=EvaluationReplayFixture()
        changed=copy.deepcopy(_plain(fixture.spec));changed['scene']['tail_frames']+=1
        fixture.files[('trace','resolved_run_spec.json')]=_canonical(changed)
        fixture.seal['run_spec_file_sha256']=sha(fixture.files[('trace','resolved_run_spec.json')])
        with self.assertRaisesRegex(ValueError,'RunSpec differs'):fixture.replay()
        changed=copy.deepcopy(_plain(fixture.spec));changed['scene']['actors'][0]['task']['final_goal']['owner_actor_id']='other'
        with self.assertRaisesRegex(ValueError,'owner'): _evaluation_projection(changed)


if __name__=='__main__':unittest.main()
