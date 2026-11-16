"""Actual role frame arrival is regular input state, independent of capture."""
from types import SimpleNamespace
import unittest
import numpy as np

from test_causal_capture import MemorySink
from trajectory_game.carla_adapter import CarlaAdapter,_supports_availability_frames
from trajectory_game.runtime import _SafeCapture


class ArrivalTests(unittest.TestCase):
    def adapter(self,capture=None):
        adapter=object.__new__(CarlaAdapter);adapter.np=np;adapter.frame=0;adapter.native=100;adapter.first_native=100
        adapter._evidence_capture=capture;adapter._evidence_episode_id='fixture' if capture else None
        adapter._evidence_capture_errors=[];adapter.role_images={'p':{}};adapter.role_image_arrivals={'p':{}}
        adapter._role_capture_bound=set();adapter._role_availability_supported=set()
        adapter.specs={'p':SimpleNamespace(behavior={'kind':'pure_visual_role'})}
        return adapter

    @staticmethod
    def image(native=100):
        bgra=np.array([[[3,2,1,255],[6,5,4,255]]],dtype=np.uint8)
        return SimpleNamespace(frame=native,width=2,height=1,raw_data=bgra.tobytes())

    @staticmethod
    def request(frame=0,lag=0):
        return SimpleNamespace(actor_id='p',frame=frame,attention_lag_frames=lag,history_frames=4,stride_frames=1)

    def test_cache_arrival_and_pixels_do_not_depend_on_evidence(self):
        class FaultSink(MemorySink):
            def record_sensor_available(self,item):raise OSError('synthetic capture failure')
        plain=self.adapter();safe=_SafeCapture(FaultSink());captured=self.adapter(safe)
        plain._cache_role_frame('p',self.image());captured._cache_role_frame('p',self.image())
        self.assertEqual(plain.role_image_arrivals,captured.role_image_arrivals)
        self.assertEqual(plain.role_image_arrivals['p'][0],0)
        self.assertEqual(plain.role_images['p'][0][1].tobytes(),captured.role_images['p'][0][1].tobytes())
        self.assertEqual(plain.role_images['p'][0][1].tobytes(),bytes((1,2,3,4,5,6)))
        self.assertTrue(any(x['stage']=='record_sensor_available' for x in safe.errors))

    def test_both_capture_states_pass_same_known_arrivals(self):
        class Model:
            def __init__(self):self.calls=[]
            def decide(self,request,frames,*,availability_frames=None):
                self.calls.append((tuple(x[0] for x in frames),availability_frames));return 'same action'
        results=[]
        for capture in (None,_SafeCapture(MemorySink())):
            adapter=self.adapter(capture);adapter._cache_role_frame('p',self.image())
            model=Model();adapter.role_models={'p':model}
            self.assertTrue(_supports_availability_frames(model));adapter._role_availability_supported={'p'}
            if capture:adapter._role_capture_bound={'p'}
            result=adapter.pure_visual_decision(self.request());results.append((result,model.calls))
        self.assertEqual(results[0],results[1]);self.assertEqual(results[0][1][0][1],{0:0})

    def test_invalid_known_arrivals_fail_before_model_in_both_states(self):
        class Model:
            def __init__(self):self.calls=0
            def decide(self,request,frames,*,availability_frames=None):self.calls+=1;return 'action'
        for capture in (None,_SafeCapture(MemorySink())):
            for available in (-1,1):
                with self.subTest(capture=capture is not None,available=available):
                    adapter=self.adapter(capture);adapter._cache_role_frame('p',self.image())
                    adapter.role_image_arrivals['p'][0]=available
                    model=Model();adapter.role_models={'p':model};adapter._role_availability_supported={'p'}
                    if capture:adapter._role_capture_bound={'p'}
                    with self.assertRaisesRegex(RuntimeError,'causal window'):adapter.pure_visual_decision(self.request())
                    self.assertEqual(model.calls,0)

    def test_arrival_after_cutoff_and_missing_arrival_and_legacy_signature(self):
        class Model:
            def __init__(self):self.calls=[]
            def decide(self,request,frames,*,availability_frames=None):self.calls.append(availability_frames);return 'ok'
        class Legacy:
            def __init__(self):self.calls=0
            def decide(self,request,frames):self.calls+=1;return 'legacy'
        adapter=self.adapter();adapter._cache_role_frame('p',self.image());adapter.frame=2
        adapter.role_image_arrivals['p'][0]=2
        model=Model();adapter.role_models={'p':model};adapter._role_availability_supported={'p'}
        self.assertEqual(adapter.pure_visual_decision(self.request(frame=2,lag=1)),'ok')
        self.assertEqual(model.calls,[{0:2}])
        adapter.role_image_arrivals['p'].clear()
        self.assertEqual(adapter.pure_visual_decision(self.request(frame=2,lag=1)),'ok')
        self.assertEqual(model.calls[-1],{0:None})
        old=Legacy();self.assertFalse(_supports_availability_frames(old))
        adapter.role_models={'p':old};adapter._role_availability_supported=set()
        self.assertEqual(adapter.pure_visual_decision(self.request(frame=2,lag=1)),'legacy');self.assertEqual(old.calls,1)


if __name__=='__main__':unittest.main()
