"""Synthetic failure checks for CARLA cleanup and episode fault reporting."""
from dataclasses import replace
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.contracts import CleanupReceipt
from trajectory_game.evaluation import TaskEvaluator
from trajectory_game.execution import MotionExecutor
from trajectory_game.recording import Recorder
from trajectory_game.runtime import EpisodeComponents, EpisodeRunner, ParticipantComponents

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'batches/B099_ego_vla_20261110/tests'))
from test_evaluation_capture import SyntheticEgo, SyntheticSimulator, spec_fixture


class Client:
    def __init__(self, fail_verify=False):
        self.calls = []
        self.fail_verify = fail_verify

    def set_timeout(self, timeout):
        self.calls.append(('timeout', timeout))

    def apply_batch_sync(self, commands, do_tick):
        self.calls.append(('verify', commands, do_tick))
        if self.fail_verify:
            raise OSError('synthetic verify failure')
        return [NS(error='unable to destroy actor: not found') for _ in commands]


class Resource:
    def __init__(self, name, calls, fail=False):
        self.name, self.calls, self.fail = name, calls, fail

    def release(self):
        self.calls.append(self.name)
        if self.fail:
            raise OSError('synthetic writer failure')

    def release_model(self):
        self.calls.append(self.name)
        if self.fail:
            raise OSError('synthetic model failure')


def make_adapter():
    adapter = CarlaAdapter({}, clock=None)
    calls = []
    adapter.client = Client()
    adapter.carla = NS(command=NS(DestroyActor=lambda actor_id: ('destroy', actor_id)))
    adapter.owned = [NS(id=41), NS(id=42)]
    adapter.videos = {'driver': (None, Resource('driver', calls, fail=True), {}),
                      'top': (None, Resource('top', calls), {})}
    adapter.model = Resource('ego model', calls, fail=True)
    adapter.role_models = {'ped': Resource('ped model', calls)}
    adapter._contacts = lambda closing: []
    return adapter, calls


class FailureRecorder(Recorder):
    def finish(self, summary):
        if self.stream is not None:
            self.stream.close()
            self.stream = None
        raise OSError('synthetic finish failure')


class MultipleFailureRecorder(Recorder):
    def finish(self, summary):
        original = self.stream
        class Stream:
            def flush(self):
                raise OSError('synthetic flush failure')

            def close(self):
                original.close()
                raise OSError('synthetic close failure')

        class Guard:
            def close(self):
                raise OSError('synthetic guard release failure')

        self.stream = Stream()
        self._capture_guard = Guard()
        return super().finish(summary)


class BrokenGuardPropertyRecorder(FailureRecorder):
    @property
    def capture_guard_release_error(self):
        raise OSError('synthetic guard property failure')


class UnprintableGuardError(OSError):
    def __str__(self):
        raise ValueError('synthetic broken exception formatting')


class UnprintableGuardPropertyRecorder(FailureRecorder):
    @property
    def capture_guard_release_error(self):
        raise UnprintableGuardError()


class ResetFailureSimulator:
    def __init__(self):
        self.closed = False

    def reset(self, scene):
        raise OSError('synthetic geometry write failure')

    def close(self):
        self.closed = True
        return CleanupReceipt(('41',), (), ('synthetic cleanup failure',), 0)


class CarlaCleanupTests(unittest.TestCase):
    def test_trace_close_runs_after_flush_failure_and_preserves_both_errors(self):
        class Stream:
            def __init__(self):
                self.closed = False

            def flush(self):
                raise OSError('synthetic flush failure')

            def close(self):
                self.closed = True
                raise OSError('synthetic close failure')

        recorder = Recorder(Path('unused'))
        stream = Stream()
        recorder.stream = stream
        with self.assertRaisesRegex(OSError, 'flush failure') as caught:
            recorder.finish(None)
        self.assertTrue(stream.closed)
        self.assertIsNone(recorder.stream)
        self.assertIn('close failure', str(caught.exception.__cause__))

    def test_write_and_writer_failures_do_not_stop_actor_cleanup_or_models(self):
        adapter, calls = make_adapter()
        writes = []
        def fail_write(name, data):
            writes.append(name)
            raise OSError('synthetic persistent write failure')
        adapter._write = fail_write
        with patch('trajectory_game.carla_adapter.cleanup', return_value={'errors': [], 'status': 'passed'}) as clean:
            receipt = adapter.close()
        self.assertEqual(clean.call_count, 1)
        self.assertEqual(receipt.destroyed_actor_ids, ('41', '42'))
        self.assertEqual(writes, ['driver_view.json', 'carla_cleanup.json'])
        self.assertEqual(calls, ['driver', 'top', 'ego model', 'ped model'])
        for stage in ('release_video.driver', 'write_driver_view', 'write_carla_cleanup', 'release_ego_model'):
            self.assertTrue(any(stage in item for item in receipt.errors), stage)
        self.assertIn(('verify', [('destroy', 41), ('destroy', 42)], False), adapter.client.calls)
        self.assertIs(adapter.close(), receipt)
        self.assertEqual(calls, ['driver', 'top', 'ego model', 'ped model'])

    def test_destroy_and_verification_failures_remain_unconfirmed(self):
        adapter, calls = make_adapter()
        adapter.client = Client(fail_verify=True)
        written = []
        adapter._write = lambda name, data: written.append((name, data))
        with patch('trajectory_game.carla_adapter.cleanup', side_effect=OSError('synthetic destroy failure')):
            receipt = adapter.close()
        self.assertEqual(receipt.destroyed_actor_ids, ())
        self.assertTrue(any('destroy_owned' in item for item in receipt.errors))
        self.assertTrue(any('verify_actor_absence' in item for item in receipt.errors))
        self.assertTrue(any('absence unconfirmed' in item for item in receipt.errors))
        self.assertIn('ped model', calls)
        self.assertEqual(written[-1][1]['remaining_actor_ids'], ['41', '42'])

    def test_original_reset_failure_survives_cleanup_and_finish_failures(self):
        spec = spec_fixture()
        simulator = ResetFailureSimulator()
        actor = spec.scene.actors[0]
        executor = MotionExecutor(spec.clock)
        executor.reset(actor)
        evaluator = TaskEvaluator(spec.clock, dict(spec.evaluation, architecture_id=spec.architecture_id))
        evaluator.reset(spec.scene)
        with tempfile.TemporaryDirectory(prefix='carla_cleanup_cpu_') as directory:
            recorder = FailureRecorder(Path(directory) / 'trace')
            participant = ParticipantComponents(actor, executor, ego=SyntheticEgo([]))
            components = EpisodeComponents(simulator, {actor.actor_id: participant}, recorder, evaluator)
            summary = EpisodeRunner().run(spec, components)
        self.assertTrue(simulator.closed)
        self.assertEqual(summary.fault['stage'], 'world_reset')
        self.assertIn('geometry write failure', summary.fault['message'])
        self.assertEqual(summary.fault['finish_recording_error']['stage'], 'finish_recording')
        self.assertIn('finish failure', summary.fault['finish_recording_error']['message'])
        self.assertIn('synthetic cleanup failure', summary.artifact_manifest['cleanup'].errors)

    def test_finish_failure_is_primary_without_an_earlier_failure(self):
        original = spec_fixture()
        spec = replace(original, scene=replace(original.scene, timeout_frames=1, tail_frames=0))
        simulator = SyntheticSimulator(spec)
        actor = spec.scene.actors[0]
        executor = MotionExecutor(spec.clock)
        executor.reset(actor)
        evaluator = TaskEvaluator(spec.clock, dict(spec.evaluation, architecture_id=spec.architecture_id))
        evaluator.reset(spec.scene)
        with tempfile.TemporaryDirectory(prefix='carla_cleanup_cpu_') as directory:
            recorder = FailureRecorder(Path(directory) / 'trace')
            participant = ParticipantComponents(actor, executor, ego=SyntheticEgo([]))
            components = EpisodeComponents(simulator, {actor.actor_id: participant}, recorder, evaluator)
            summary = EpisodeRunner().run(spec, components)
        self.assertEqual(summary.fault['stage'], 'finish_recording')
        self.assertIn('finish failure', summary.fault['message'])

    def test_original_fault_keeps_flush_close_and_guard_errors(self):
        spec = spec_fixture()
        simulator = ResetFailureSimulator()
        actor = spec.scene.actors[0]
        executor = MotionExecutor(spec.clock)
        executor.reset(actor)
        evaluator = TaskEvaluator(spec.clock, dict(spec.evaluation, architecture_id=spec.architecture_id))
        evaluator.reset(spec.scene)
        with tempfile.TemporaryDirectory(prefix='carla_cleanup_cpu_') as directory:
            recorder = MultipleFailureRecorder(Path(directory) / 'trace')
            participant = ParticipantComponents(actor, executor, ego=SyntheticEgo([]))
            summary = EpisodeRunner().run(spec, EpisodeComponents(
                simulator, {actor.actor_id: participant}, recorder, evaluator))
        self.assertEqual(summary.fault['stage'], 'world_reset')
        finish = summary.fault['finish_recording_error']
        self.assertIn('flush failure', finish['message'])
        self.assertIn('close failure', finish['cause']['message'])
        self.assertIn('guard release failure', finish['guard_release_error']['message'])

    def test_custom_recorder_property_failure_does_not_hide_original_fault(self):
        spec = spec_fixture()
        simulator = ResetFailureSimulator()
        actor = spec.scene.actors[0]
        executor = MotionExecutor(spec.clock)
        executor.reset(actor)
        evaluator = TaskEvaluator(spec.clock, dict(spec.evaluation, architecture_id=spec.architecture_id))
        evaluator.reset(spec.scene)
        with tempfile.TemporaryDirectory(prefix='carla_cleanup_cpu_') as directory:
            recorder = BrokenGuardPropertyRecorder(Path(directory) / 'trace')
            participant = ParticipantComponents(actor, executor, ego=SyntheticEgo([]))
            summary = EpisodeRunner().run(spec, EpisodeComponents(
                simulator, {actor.actor_id: participant}, recorder, evaluator))
        self.assertEqual(summary.fault['stage'], 'world_reset')
        finish = summary.fault['finish_recording_error']
        self.assertIn('finish failure', finish['message'])
        self.assertIn('guard property failure', finish['guard_release_error_read']['message'])

    def test_unprintable_guard_property_error_preserves_original_fault(self):
        spec = spec_fixture()
        simulator = ResetFailureSimulator()
        actor = spec.scene.actors[0]
        executor = MotionExecutor(spec.clock)
        executor.reset(actor)
        evaluator = TaskEvaluator(spec.clock, dict(spec.evaluation, architecture_id=spec.architecture_id))
        evaluator.reset(spec.scene)
        with tempfile.TemporaryDirectory(prefix='carla_cleanup_cpu_') as directory:
            recorder = UnprintableGuardPropertyRecorder(Path(directory) / 'trace')
            participant = ParticipantComponents(actor, executor, ego=SyntheticEgo([]))
            summary = EpisodeRunner().run(spec, EpisodeComponents(
                simulator, {actor.actor_id: participant}, recorder, evaluator))
        self.assertEqual(summary.fault['stage'], 'world_reset')
        issue = summary.fault['finish_recording_error']['guard_release_error_read']
        self.assertEqual(issue['message'], '<exception message unavailable>')


if __name__ == '__main__':
    unittest.main()
