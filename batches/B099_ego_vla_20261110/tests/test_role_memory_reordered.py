"""A later activation may originate from an earlier proposed intent."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'batches/B098_action_memory_20261110/tests'))
from test_action_memory import ACTOR,CLOCK,ChoiceRng,context,intent
from trajectory_game.contracts import DelaySpec
from trajectory_game.recording import _validate_role_memory
from trajectory_game.role_memory import ActionMemory
from trajectory_game.scheduler import IntentScheduler


class ReorderedProposalTests(unittest.TestCase):
    def test_real_scheduler_merged_event_keeps_each_proposal_time(self):
        scheduler=IntentScheduler(CLOCK);scheduler.reset(intent(0,'WAIT',0),DelaySpec('fixed',frames=1),ChoiceRng())
        memory=ActionMemory(ACTOR,CLOCK,.1);previous=None
        for frame in range(5):
            active=scheduler.advance(frame);ctx=context(frame,active,scheduler.snapshot().pending_intents,previous)
            memory.observe(ctx)
            if frame==1:scheduler.submit(intent(1,'STOP',1),frame)
            if frame==2:scheduler.submit(intent(2,'STOP',0),frame)
            if frame==3:scheduler.submit(intent(3,'WAIT',3),frame)
            previous=active.intent.intent_id
        current,history=memory.snapshot(4)
        event=history[1]
        self.assertEqual([(item['proposed_frame'],item['activated_frame']) for item in event.intent_activations],[(1,2),(0,3)])
        wrapper={'schema_version':'own_action_memory.v1','actor_id':ACTOR,'frame':4,
                 'current':current,'history':history,'recent_choices':()}
        _validate_role_memory(wrapper,ACTOR,4,ctx)
        invalid=dict(event.intent_activations[1],proposed_frame=3)
        bad_event=replace(event,intent_activations=(event.intent_activations[0],invalid))
        with self.assertRaises(ValueError):_validate_role_memory(dict(wrapper,history=(history[0],bad_event)),ACTOR,4,ctx)
        for alteration in ({'activated_frame':2},{'activated_frame':4},
                           {'first_control_readback_frame':None,'first_motion_feedback_frame':4}):
            with self.subTest(alteration=alteration):
                invalid=dict(event.intent_activations[1],**alteration)
                bad_event=replace(event,intent_activations=(event.intent_activations[0],invalid))
                with self.assertRaises(ValueError):_validate_role_memory(dict(wrapper,history=(history[0],bad_event)),ACTOR,4,ctx)
        active=scheduler.advance(5);ctx5=context(5,active,scheduler.snapshot().pending_intents,previous)
        memory.observe(ctx5);current5,history5=memory.snapshot(5)
        late=replace(history5[-1],ended_frame=5,ended_s=.25)
        overlap=dict(wrapper,frame=5,current=current5,history=(history5[0],late))
        with self.assertRaisesRegex(ValueError,'overlaps current'):_validate_role_memory(overlap,ACTOR,5,ctx5)

    def test_final_frame_may_close_the_current_event(self):
        from test_causal_capture import MemorySink
        from test_capture_timing_fixture import run_delayed_fixture
        sink=MemorySink();summary,_,_=run_delayed_fixture(capture=sink)
        final=next(item for item in sink.before if item.actor_id=='p' and item.frame==3)
        self.assertIsNone(summary.fault);self.assertEqual(final.memory_status,'available')
        self.assertEqual(final.memory_snapshot['history'][-1].intent_ids[-1],
                         final.memory_snapshot['current'].active_intent_id)
        self.assertEqual([frame for actor,frame,flag in sink.before_flags if actor=='p' and flag],[3])
        with self.assertRaises(ValueError):_validate_role_memory(final.memory_snapshot,'p',3,final.context)
        _validate_role_memory(final.memory_snapshot,'p',3,final.context,episode_end=True)
        memory=dict(final.memory_snapshot);last=memory['history'][-1]
        changed=dict(last.intent_activations[-1],proposed_frame=1)
        bad=replace(last,proposed_frame=1,intent_activations=(changed,))
        memory['history']=(*memory['history'][:-1],bad)
        with self.assertRaises(ValueError):_validate_role_memory(memory,'p',3,final.context,episode_end=True)
        earlier=next(item for item in sink.before if item.actor_id=='p' and item.frame==0)
        with self.assertRaises(ValueError):_validate_role_memory(earlier.memory_snapshot,'p',0,earlier.context,episode_end=True)

    def test_legacy_and_broken_capability_ports_preserve_run(self):
        from test_causal_capture import MemorySink
        from test_capture_timing_fixture import run_delayed_fixture
        class LegacySink(MemorySink):
            capture_capabilities=None
            def record_before(self,item):self.before.append(item)
        class BrokenSink(LegacySink):
            def capture_capabilities(self):raise RuntimeError('synthetic capability failure')
        for kind in (LegacySink,BrokenSink):
            with self.subTest(kind=kind.__name__):
                sink=kind();summary,policy,_=run_delayed_fixture(capture=sink)
                final=next(item for item in sink.before if item.actor_id=='p' and item.frame==3)
                self.assertIsNone(summary.fault);self.assertEqual(policy.calls,[0])
                self.assertEqual((final.memory_status,final.memory_snapshot),('unavailable',None))
                self.assertEqual(summary.artifact_manifest['evidence_capture']['manifest'].status,'incomplete')


if __name__=='__main__':unittest.main()
