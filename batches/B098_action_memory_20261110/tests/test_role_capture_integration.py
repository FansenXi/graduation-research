"""Exercise the real shared recorder with role-local synthetic CPU inputs."""
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[3]
sys.path[:0]=[str(ROOT/'src'),str(Path(__file__).resolve().parent)]
import trajectory_game.contracts as contracts
import trajectory_game.recording as recording
import trajectory_game.runtime as runtime
import trajectory_game.role_vision_adapter as adapter_module
import test_role_model_capture as fixture


@unittest.skipUnless(fixture.torch is not None and hasattr(contracts,'RoleModelConsumptionCapture')
                     and hasattr(recording,'EvidenceCaptureRecorder') and hasattr(runtime,'_SafeCapture'),
                     'shared capture and CPU torch are required')
class SharedRecorderIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.helper=fixture.AdapterCaptureTests('test_actual_pixels_tensor_tokens_and_outputs_match_without_capture')
        self.helper.setUp();self.addCleanup(self.helper.doCleanups)

    def recorder(self,name,missing=False):
        recorder=recording.EvidenceCaptureRecorder(self.helper.root/name)
        for index,(frame,native,pixels) in enumerate(self.helper.frames):
            if missing and index==0:continue
            event=contracts.SensorAvailabilityCapture('sensor_availability_capture.v1','episode','ped','role_ped',
                frame,native,2,'available','rgb8',sha256(pixels.tobytes()).hexdigest(),None,None)
            recorder.record_sensor_available(event)
        self.addCleanup(recorder.close)
        return recorder

    def test_real_collector_binds_arrivals_and_actual_model_bytes(self):
        recorder=self.recorder('collector');adapter=self.helper.adapter('collector_model')
        safe=runtime._SafeCapture(recorder);arrivals={-5:2,0:2}
        safe.begin_role_call('ped','episode',self.helper.request,self.helper.frames,arrivals)
        adapter.set_evidence_capture(safe.for_role('ped','episode'),'episode')
        result=adapter.decide(self.helper.request,self.helper.frames,availability_frames={-5:2,0:2})
        safe.end_role_call('ped',2)
        self.assertEqual(result.evidence['model_query_status'],'queried')
        ref=dict(result.evidence['consumed_evidence_ref'])
        data=(recorder.output/Path(ref['relative_path'])).read_bytes()
        self.assertEqual(sha256(data).hexdigest(),ref['sha256'])
        captured=json.loads(data)
        self.assertEqual(captured['frame'],2);self.assertEqual(captured['attention_cutoff_frame'],1)
        self.assertEqual([item['available_frame'] for item in captured['images']],[2,2])
        self.assertEqual(captured['token_status'],'captured')
        tensor=(recorder.output/Path(captured['image_tensor']['relative_path'])).read_bytes()
        self.assertEqual(sha256(tensor).hexdigest(),captured['image_tensor']['sha256'])
        self.assertTrue(recorder.consumptions[('ped',2)]['verified'])
        self.assertEqual(safe.role_consumptions[('ped',2)],ref)
        manifest=recorder.close()
        self.assertFalse(any(error['stage']=='integrity' for error in manifest.errors))

    def test_missing_arrival_leaves_query_unverified(self):
        recorder=self.recorder('missing_collector',missing=True);adapter=self.helper.adapter('missing_model')
        safe=runtime._SafeCapture(recorder);arrivals={-5:2,0:2}
        safe.begin_role_call('ped','episode',self.helper.request,self.helper.frames,arrivals)
        adapter.set_evidence_capture(safe.for_role('ped','episode'),'episode')
        result=adapter.decide(self.helper.request,self.helper.frames,availability_frames={-5:2,0:2})
        safe.end_role_call('ped',2)
        self.assertEqual(result.action,'STOP');self.assertEqual(result.evidence['model_query_status'],'unknown')
        self.assertIsNone(result.evidence['consumed_evidence_ref'])
        self.assertFalse(recorder.consumptions[('ped',2)]['verified'])
        self.assertNotIn(('ped',2),safe.role_consumptions)
        self.assertEqual(len(adapter.model.calls),1)

    def test_real_collector_preserves_failed_model_exception(self):
        recorder=self.recorder('failed_collector');failure=RuntimeError('original failure')
        adapter=self.helper.adapter('failed_model',fail=failure);safe=runtime._SafeCapture(recorder)
        safe.begin_role_call('ped','episode',self.helper.request,self.helper.frames,{-5:2,0:2})
        adapter.set_evidence_capture(safe.for_role('ped','episode'),'episode')
        with self.assertRaises(RuntimeError) as caught:
            adapter.decide(self.helper.request,self.helper.frames,availability_frames={-5:2,0:2})
        safe.end_role_call('ped',2)
        self.assertIs(caught.exception,failure)
        self.assertEqual(recorder.consumptions[('ped',2)]['status'],'failed')
        self.assertNotIn(('ped',2),safe.role_consumptions)
        self.assertEqual(len(adapter.model.calls),1)

    def test_failed_resource_rescan_is_an_explicit_collector_gap(self):
        recorder=self.recorder('rescan_collector');adapter=self.helper.adapter('rescan_model')
        safe=runtime._SafeCapture(recorder);arrivals={-5:2,0:2}
        safe.begin_role_call('ped','episode',self.helper.request,self.helper.frames,arrivals)
        old=adapter_module._resource_snapshot(adapter)
        with patch.object(adapter_module,'_resource_snapshot',side_effect=[old,OSError('rescan failure')]):
            adapter.set_evidence_capture(safe.for_role('ped','episode'),'episode')
            result=adapter.decide(self.helper.request,self.helper.frames,availability_frames=arrivals)
        safe.end_role_call('ped',2)
        self.assertEqual(result.evidence['model_query_status'],'queried')
        ref=result.evidence['consumed_evidence_ref']
        captured=json.loads((recorder.output/Path(ref['relative_path'])).read_bytes())
        self.assertEqual(captured['resources']['code_evidence_status'],'unresolved')
        self.assertIn('post_chat_enumeration_failed:OSError',captured['resources']['unresolved_code_modules']['model'])
        self.assertIsNone(captured['resources']['tokenizer_files_sha256'])
        self.assertTrue(any('unresolved' in gap for gap in captured['capture_gaps']))
        self.assertEqual(recorder.close().status,'incomplete')


if __name__=='__main__':unittest.main()
