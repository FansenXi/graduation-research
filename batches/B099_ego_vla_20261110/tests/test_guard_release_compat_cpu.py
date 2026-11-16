"""Trace guard close errors remain visible without changing episode behavior."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_capture_start_cpu import StartCase
from test_evaluation_capture import SyntheticEgo, SyntheticSimulator
from trajectory_game import recording
from trajectory_game.execution import MotionExecutor
from trajectory_game.recording import EvidenceCaptureRecorder, _TraceStartGuard
from trajectory_game.runtime import EpisodeComponents, EpisodeRunner, ParticipantComponents


class LegacyCapture(EvidenceCaptureRecorder):
    def capture_capabilities(self):
        return tuple(value for value in super().capture_capabilities() if value != 'staged_publication.v1')


class BrokenBinding(EvidenceCaptureRecorder):
    def bind_start_v2(self, *args, **kwargs):
        raise RuntimeError('original binding failure')


@unittest.skipUnless(os.name == 'posix' and Path('/proc/self/stat').exists(),
                     'restricted Linux capture handles required')
class GuardReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='b099-guard-release-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name); self.cases = []
        self.addCleanup(self.close_cases)

    def make(self, name, **kwargs):
        case = StartCase(self.root / name, **kwargs); self.cases.append(case)
        return case

    def close_cases(self):
        for case in self.cases:
            case.close()

    def run_case(self, case, *, fail_control=False):
        simulator = SyntheticSimulator(case.spec); calls = []
        if fail_control:
            apply = simulator.apply_batch
            def fail(commands):
                if simulator.frame == 2:raise RuntimeError('original control failure')
                return apply(commands)
            simulator.apply_batch = fail
        actor = case.spec.scene.actors[0]; executor = MotionExecutor(case.spec.clock); executor.reset(actor)
        components = EpisodeComponents(simulator,
            {actor.actor_id: ParticipantComponents(actor, executor, ego=SyntheticEgo(calls))},
            case.recorder, case.evaluator, evidence_capture=case.capture, capture_anchor=case.anchor,
            capture_scope=case.scope)
        return EpisodeRunner().run(case.spec, components), simulator, calls

    def close_then_fail(self, attempts):
        real_close = _TraceStartGuard.close
        def broken(guard):
            attempts.append(guard._fd)
            real_close(guard)
            raise OSError('synthetic guard close failure')
        return broken

    def test_constructor_validation_and_cleanup_failure_preserve_original(self):
        case = self.make('constructor'); primary = RuntimeError('original guard validation failure')
        def broken(guard, **kwargs):
            os.close(guard._fd)
            raise primary
        with patch.object(_TraceStartGuard, '_verify', broken):
            summary, _, _ = self.run_case(case)
        errors = summary.artifact_manifest['evidence_capture']['errors']
        self.assertIsNone(summary.fault)
        self.assertTrue(any(item['stage'] == 'bind_start_v2' and 'original guard validation failure' in item['message']
                            for item in errors))
        self.assertTrue(any(item['stage'] == 'release_trace_start_guard' and 'OSError' in item['message']
                            for item in errors))
        self.assertEqual(case.recorder.capture_guard_release_error['type'], 'OSError')
        direct = self.make('constructor-direct'); direct.recorder.begin(direct.spec, {})
        with patch.object(_TraceStartGuard, '_verify', broken):
            with self.assertRaises(RuntimeError) as caught:
                direct.recorder.prepare_capture_start(str(direct.trace))
        self.assertIs(caught.exception, primary)
        self.assertEqual(direct.recorder.capture_guard_release_error['type'], 'OSError')

    def test_binding_failure_records_close_before_or_after_os_release_without_retry(self):
        baseline = self.make('binding-baseline', capture_class=BrokenBinding)
        _, reference, reference_calls = self.run_case(baseline)
        for mode in ('before', 'after'):
            with self.subTest(mode=mode):
                case = self.make('binding-' + mode, capture_class=BrokenBinding); attempts = []
                def broken(guard):
                    attempts.append(guard._fd)
                    if mode == 'after':os.close(guard._fd)
                    raise OSError('guard close ' + mode)
                with patch.object(_TraceStartGuard, 'close', broken):
                    summary, simulator, calls = self.run_case(case)
                self.assertIsNone(summary.fault); self.assertEqual(len(attempts), 1)
                self.assertEqual((simulator.batches, calls), (reference.batches, reference_calls))
                errors = json.loads((case.capture_path / 'manifest.json').read_text(encoding='utf-8'))['errors']
                self.assertTrue(any(item['stage'] == 'bind_start_v2' and 'original binding failure' in item['message']
                                    for item in errors))
                self.assertTrue(any(item['stage'] == 'release_trace_start_guard' and 'guard close ' + mode in item['message']
                                    for item in errors))
                if mode == 'before':os.close(attempts[0])
                case.recorder._capture_guard._closed = True

    def test_successful_legacy_binding_records_release_without_changing_control_fault(self):
        for fault in (False, True):
            with self.subTest(fault=fault):
                baseline = self.make('legacy-reference-' + str(fault), capture_class=LegacyCapture)
                expected, reference, reference_calls = self.run_case(baseline, fail_control=fault)
                case = self.make('legacy-failure-' + str(fault), capture_class=LegacyCapture); attempts = []
                with patch.object(_TraceStartGuard, 'close', self.close_then_fail(attempts)):
                    summary, simulator, calls = self.run_case(case, fail_control=fault)
                self.assertEqual(len(attempts), 1)
                self.assertEqual((summary.fault, simulator.batches, calls), (expected.fault, reference.batches, reference_calls))
                errors = json.loads((case.capture_path / 'manifest.json').read_text(encoding='utf-8'))['errors']
                self.assertTrue(any(item['stage'] == 'release_trace_start_guard' for item in errors))
                self.assertTrue(any(item['stage'] == 'release_trace_start_guard'
                                    for item in summary.artifact_manifest['evidence_capture']['errors']))

    def test_direct_finish_records_release_and_preserves_summary_write_exception(self):
        case = self.make('direct-finish'); case.prepare(); attempts = []
        with patch.object(_TraceStartGuard, 'close', self.close_then_fail(attempts)):
            self.assertIsNone(case.recorder.finish(case.evaluator.finish()))
        self.assertEqual(len(attempts), 1)
        data = json.loads((case.trace / 'episode_summary.json').read_text(encoding='utf-8'))
        self.assertEqual(data['artifact_manifest']['capture_guard_release_error']['message'],
                         'synthetic guard close failure')
        error = case.recorder.capture_guard_release_error; error['message'] = 'changed copy'
        self.assertEqual(case.recorder.capture_guard_release_error['message'], 'synthetic guard close failure')
        failing = self.make('direct-summary-failure'); failing.prepare(); attempts = []
        primary = RuntimeError('original summary write failure')
        with patch.object(_TraceStartGuard, 'close', self.close_then_fail(attempts)):
            with patch.object(recording, '_write', side_effect=primary):
                with self.assertRaises(RuntimeError) as caught:failing.recorder.finish(failing.evaluator.finish())
        self.assertIs(caught.exception, primary); self.assertEqual(len(attempts), 1)
        self.assertEqual(failing.recorder.capture_guard_release_error['message'], 'synthetic guard close failure')



if __name__ == "__main__":unittest.main()
