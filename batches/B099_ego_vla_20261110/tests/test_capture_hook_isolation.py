"""Optional capture discovery and reporting never change the original episode."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_capture_timing_fixture import run_delayed_fixture
from test_causal_capture import MemorySink
from trajectory_game.recording import EvidenceCaptureRecorder
from trajectory_game.runtime import EpisodeRunner


def with_backend_fault(kind,*,fail_apply=False):
    original=EpisodeRunner.run
    def configure(runner,spec,components):
        simulator=components.simulator
        if kind=='policy_lookup':
            participant=components.participants['p'];policy=participant.policy
            class PolicyProxy:
                def __getattr__(self,name):
                    if name=='set_evidence_capture_enabled':raise OSError('synthetic policy capture lookup failure')
                    return getattr(policy,name)
            participant.policy=PolicyProxy()
        class BadEntry:
            def get(self,*args):raise RuntimeError('synthetic error item failure')
        def broken_iterator():
            yield {'stage':'prior_adapter_gap','message':'preserved before iterator failure'}
            raise OSError('synthetic error iterator failure')
        class Proxy:
            def __getattr__(self,name):
                if name=='set_evidence_capture' and kind=='binder_lookup':
                    raise OSError('synthetic binder lookup failure')
                if name=='_evidence_capture_errors':
                    if kind=='errors_lookup':raise OSError('synthetic error list lookup failure')
                    if kind=='errors_iteration':return broken_iterator()
                    if kind=='errors_item':return [BadEntry(),{'stage':'later_adapter_gap','message':'later item preserved'}]
                return getattr(simulator,name)
        components.simulator=Proxy()
        return original(runner,spec,components)
    with patch.object(EpisodeRunner,'run',configure):
        return run_delayed_fixture(capture=MemorySink(),fail_apply=fail_apply)


class CaptureHookIsolationTests(unittest.TestCase):
    def test_real_recorder_persists_original_and_marker_failures(self):
        class BrokenRecorder(EvidenceCaptureRecorder):
            @property
            def mark_incomplete(self):raise OSError('marker lookup failure')
            def record_before(self,item,*,episode_end=False):raise OSError('original capture write failure')
        work=Path(__file__).resolve().parents[1]/'work';work.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='capture-hook-',dir=work) as directory:
            output=Path(directory)/'capture'
            baseline,p0,r0=run_delayed_fixture()
            result,p1,r1=run_delayed_fixture(capture=BrokenRecorder(output))
            self.assertIsNone(baseline.fault);self.assertIsNone(result.fault)
            self.assertEqual(p0.calls,p1.calls);self.assertEqual(r0.rows,r1.rows)
            manifest=json.loads((output/'manifest.json').read_text(encoding='utf-8'))
            self.assertEqual(manifest['status'],'incomplete')
            self.assertTrue(any(item['stage']=='record_before' and 'original capture write failure' in item['message']
                                for item in manifest['errors']))
            self.assertTrue(any(item['stage']=='mark_incomplete' and 'marker lookup failure' in item['message']
                                for item in manifest['errors']))

    def test_marker_lookup_and_call_failures_preserve_both_errors_and_controls(self):
        class BrokenCapture(MemorySink):
            def record_before(self,item,*,episode_end=False):raise OSError('original capture write failure')
        class BrokenLookup(BrokenCapture):
            @property
            def mark_incomplete(self):raise OSError('marker lookup failure')
        class BrokenCall(BrokenCapture):
            def mark_incomplete(self,stage,message):raise RuntimeError('marker call failure')
        baseline,p0,r0=run_delayed_fixture()
        for sink,kind in ((BrokenLookup(),'OSError'),(BrokenCall(),'RuntimeError')):
            with self.subTest(kind=kind):
                result,p1,r1=run_delayed_fixture(capture=sink)
                self.assertIsNone(baseline.fault);self.assertIsNone(result.fault)
                self.assertEqual(p0.calls,p1.calls);self.assertEqual(r0.rows,r1.rows)
                errors=result.artifact_manifest['evidence_capture']['errors']
                self.assertTrue(any(item['stage']=='record_before' and 'original capture write failure' in item['message']
                                    for item in errors))
                self.assertTrue(any(item['stage']=='mark_incomplete' and item['type']==kind
                                    and 'marker' in item['message'] for item in errors))
                self.assertEqual(result.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')

    def test_capture_binder_lookup_failure_preserves_normal_and_faulted_episode(self):
        for fail_apply in (False,True):
            for kind,stage,phrase in (('binder_lookup','bind_control_capture','binder lookup failure'),
                                      ('policy_lookup','bind_policy_capture.p','policy capture lookup failure')):
                with self.subTest(fail_apply=fail_apply,kind=kind):
                    baseline,p0,r0=run_delayed_fixture(capture=MemorySink(),fail_apply=fail_apply)
                    result,p1,r1=with_backend_fault(kind,fail_apply=fail_apply)
                    self.assertEqual(p0.calls,p1.calls);self.assertEqual(r0.rows,r1.rows)
                    if fail_apply:
                        self.assertEqual((result.fault['stage'],result.fault['type'],result.fault['message']),
                                         (baseline.fault['stage'],baseline.fault['type'],baseline.fault['message']))
                    else:self.assertIsNone(result.fault)
                    errors=result.artifact_manifest['evidence_capture']['errors']
                    self.assertTrue(any(item['stage']==stage and phrase in item['message'] for item in errors))
                    self.assertIsNone(r1.simulator.capture)

    def test_adapter_error_list_failures_preserve_fault_cleanup_and_later_items(self):
        for fail_apply in (False,True):
            baseline,p0,r0=run_delayed_fixture(capture=MemorySink(),fail_apply=fail_apply)
            for kind in ('errors_lookup','errors_iteration','errors_item'):
                with self.subTest(fail_apply=fail_apply,kind=kind):
                    result,p1,r1=with_backend_fault(kind,fail_apply=fail_apply)
                    self.assertEqual(p0.calls,p1.calls);self.assertEqual(r0.rows,r1.rows)
                    if fail_apply:
                        self.assertEqual((result.fault['stage'],result.fault['type'],result.fault['message']),
                                         (baseline.fault['stage'],baseline.fault['type'],baseline.fault['message']))
                    else:self.assertIsNone(result.fault)
                    errors=result.artifact_manifest['evidence_capture']['errors']
                    expected='read_adapter_capture_error' if kind=='errors_item' else 'read_adapter_capture_errors'
                    self.assertTrue(any(item['stage']==expected and 'failure' in item['message'] for item in errors))
                    if kind=='errors_iteration':
                        self.assertTrue(any(item['stage']=='prior_adapter_gap' for item in errors))
                    if kind=='errors_item':
                        self.assertTrue(any(item['stage']=='later_adapter_gap' for item in errors))
                    self.assertIsNone(r1.simulator.capture)


if __name__=='__main__':unittest.main()
