"""Actual role audit hook through the shared runner's final-frame capture."""
import unittest
from test_capture_timing_fixture import run_delayed_fixture
from test_causal_capture import MemorySink


class RoleTerminalIntegrationTests(unittest.TestCase):
    def test_real_role_audit_hook_accepts_runner_final_frame(self):
        sink=MemorySink();summary,policy,_=run_delayed_fixture(capture=sink,use_actual_role_audit=True)
        self.assertIsNone(summary.fault);self.assertEqual(policy.calls,[0])
        final=next(item for item in sink.before if item.actor_id=='p' and item.frame==3)
        self.assertEqual(final.memory_status,'available')
        self.assertEqual(final.memory_snapshot['history'][-1].intent_ids[-1],
                         final.memory_snapshot['current'].active_intent_id)
        self.assertEqual([frame for actor,frame,flag in sink.before_flags if actor=='p' and flag],[3])

    def test_real_role_audit_with_legacy_port_is_unavailable_but_run_is_unchanged(self):
        class LegacySink(MemorySink):
            capture_capabilities=None
            def record_before(self,item):self.before.append(item)
        sink=LegacySink();summary,policy,_=run_delayed_fixture(capture=sink,use_actual_role_audit=True)
        self.assertIsNone(summary.fault);self.assertEqual(policy.calls,[0])
        final=next(item for item in sink.before if item.actor_id=='p' and item.frame==3)
        self.assertEqual((final.memory_status,final.memory_snapshot),('unavailable',None))
        self.assertEqual(summary.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')


if __name__=='__main__':unittest.main()
