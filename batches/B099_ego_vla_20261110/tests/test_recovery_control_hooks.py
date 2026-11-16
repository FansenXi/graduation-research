"""Recovery evidence callbacks must not change an existing control operation."""
import unittest

from test_recovery_synthetic_pipeline import make_adapter, prepare_batch, prefix_command, readback_for,run_synthetic_runner
from test_causal_capture import MemorySink


def fail_hook(*args, **kwargs):
    raise RuntimeError('synthetic evidence hook failure')


class RecoveryControlHookTests(unittest.TestCase):
    def test_recovery_evidence_attribute_and_call_failures_fall_back_to_native(self):
        baseline,rows0,sim0=run_synthetic_runner('N')
        self.assertIsNone(baseline.fault)
        expected=[row.issued_commands for row in rows0]
        _,normal_o,_=run_synthetic_runner('O')
        self.assertNotEqual(normal_o[40].issued_commands,rows0[40].issued_commands)
        for mode in ('G','O'):
            for failure in ('attribute','call'):
                for first_frame in (0,40):
                    with self.subTest(mode=mode,failure=failure,first_frame=first_frame):
                        sink=MemorySink()
                        summary,rows,sim=run_synthetic_runner(mode,capture=sink,evidence_failure=failure,
                                                             evidence_failure_after=first_frame)
                        self.assertIsNone(summary.fault)
                        self.assertEqual([row.issued_commands for row in rows],expected)
                        self.assertEqual(len(sim.engine.client.calls),len(sim0.engine.client.calls))
                        errors=summary.artifact_manifest['evidence_capture']['errors']
                        self.assertTrue(any(item['stage']=='recovery_control_evidence.ego'
                            and 'RuntimeError' in item['message'] and failure in item['message'] for item in errors))
                        self.assertEqual(summary.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')

    def test_hook_failures_do_not_change_transport_or_readback(self):
        for hook in ('_recovery_start_attempt','_recovery_snapshot_encoding',
                     '_recovery_finish_attempt','_recovery_finish_readback'):
            with self.subTest(hook=hook):
                adapter = make_adapter()
                setattr(adapter,hook,fail_hook)
                command = prefix_command()
                adapter.actors['ego'].control = readback_for(command)
                prepare_batch(adapter,(command,))
                adapter.apply_batch((command,))
                result = adapter.tick()
                self.assertEqual(result['ego'],dict(command.control_values))
                self.assertEqual(len(adapter.client.calls),1)
                self.assertEqual(adapter.actors['ego'].read_count,1)
                self.assertIsNone(adapter.pending)
                evidence = adapter.recovery_control_evidence('ego',1)
                self.assertTrue(evidence[2] is None or evidence[2].match_status != 'matched')
                self.assertTrue(adapter._recovery_control_errors)

    def test_hook_failure_does_not_replace_original_exception_object(self):
        transport = RuntimeError('original transport exception')
        adapter = make_adapter(error=transport)
        adapter._recovery_finish_attempt = fail_hook
        command = prefix_command()
        prepare_batch(adapter,(command,))
        with self.assertRaises(RuntimeError) as caught:
            adapter.apply_batch((command,))
        self.assertIs(caught.exception,transport)
        self.assertEqual(len(adapter.client.calls),1)
        read_error = RuntimeError('original control read exception')
        adapter = make_adapter()
        adapter._recovery_finish_readback = fail_hook
        adapter.actors['ego'].error = read_error
        command = prefix_command()
        prepare_batch(adapter,(command,))
        adapter.apply_batch((command,))
        with self.assertRaises(RuntimeError) as caught:
            adapter.tick()
        self.assertIs(caught.exception,read_error)
        self.assertEqual(len(adapter.client.calls),1)
        self.assertEqual(adapter.actors['ego'].read_count,1)


if __name__ == '__main__':
    unittest.main()
