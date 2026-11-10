import json
from pathlib import Path
import queue
import sys
from types import SimpleNamespace
import unittest

import numpy as np

RELEASE = Path(__file__).resolve().parents[1]/'release'
sys.path.insert(0, str(RELEASE))
from model_adapter import SimLingoAdapter


class TensorStub:
    def __init__(self, values): self.values = values
    def detach(self): return self
    def float(self): return self
    def cpu(self): return self
    def tolist(self): return self.values


def adapter_for(points):
    a = SimLingoAdapter.__new__(SimLingoAdapter)
    a.np = np
    sample = SimpleNamespace(frame=10, timestamp=1.25, raw_data=bytes((1, 2, 3, 255)), height=1, width=1)
    buffer = queue.Queue(); buffer.put(sample)
    a.buffers = {'rgb_0': buffer}; a.camera_spec = {'id': 'rgb_0'}
    a.ego = SimpleNamespace(get_velocity=lambda: SimpleNamespace(x=1.,y=0.,z=0.),
                            get_transform=lambda: SimpleNamespace(get_forward_vector=lambda: SimpleNamespace(x=1.,y=0.,z=0.)))
    a.provider = SimpleNamespace(on_carla_tick=lambda: None)
    model = SimpleNamespace(route=None, speed_wps=TensorStub([points]) if points is not None else None)
    a.agent = SimpleNamespace(model=model, config=SimpleNamespace(carla_fps=20,data_save_freq=5,wp_dilation=1),
        run_step=lambda observations,timestamp: SimpleNamespace(steer=.1,throttle=.4,brake=0.))
    return a


class AdapterTests(unittest.TestCase):
    def test_valid_proposal_and_original_control(self):
        a = adapter_for([[0.,0.],[1.,1.],[.3,.4]])
        control, proposal, prediction, image, _ = a.step(10, 1.25, 1.)
        self.assertAlmostEqual(proposal, 1.0, places=6)
        self.assertEqual(control, {'steer':.1,'throttle':.4,'brake':0.})
        self.assertEqual(a.last_proposal_status['status'], 'ok')
        self.assertEqual(a.last_sensor_metadata['rgb_0']['frame'], 10)
        self.assertEqual(image.shape, (1,1,3))

    def test_missing_or_nonfinite_proposal_keeps_valid_original_control(self):
        for points in (None, [[0.,0.],[1.,1.],[float('nan'),0.]]):
            a = adapter_for(points)
            control, proposal, prediction, _, _ = a.step(10, 1.25, 1.)
            self.assertIsNone(proposal)
            self.assertEqual(control, {'steer':.1,'throttle':.4,'brake':0.})
            self.assertIn(a.last_proposal_status['status'], ('unavailable','invalid'))
            json.dumps(prediction, allow_nan=False)
            if points is not None:
                self.assertEqual(a.last_prediction_nonfinite['speed_wps'], 1)


if __name__ == '__main__':
    unittest.main(verbosity=2)
