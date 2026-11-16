"""CPU fakes for the optional shared recovery sensor path."""
from pathlib import Path
from queue import Queue
import sys
from types import SimpleNamespace
import unittest

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.model_adapter import SimLingoAdapter


class FakeAgent:
    def __init__(self):
        self.model = SimpleNamespace(route=None, speed_wps=None)
        self.control = None
        self.received = []

    def run_step(self, observations, timestamp):
        self.received.append({key: (value[0], value[1].tobytes() if hasattr(value[1], 'tobytes') else dict(value[1]))
                              for key, value in observations.items()})
        return SimpleNamespace(steer=.1, throttle=.2, brake=0., hand_brake=False,
                               reverse=False, manual_gear_shift=False, gear=1)


def adapter(enabled, include_imu=True):
    native = 742
    direction = SimpleNamespace(x=1., y=0., z=0.)
    ego = SimpleNamespace(get_velocity=lambda: SimpleNamespace(x=2., y=0., z=0.),
                          get_transform=lambda: SimpleNamespace(get_forward_vector=lambda: direction),
                          get_control=lambda: SimpleNamespace(steer=0., throttle=.1, brake=0.))
    result = SimLingoAdapter.__new__(SimLingoAdapter)
    result.np, result.ego, result.cfg = np, ego, {'sync_filter_control': True}
    result.agent, result.trace, result.first_input_frame = FakeAgent(), None, None
    result.camera_spec = {'id': 'rgb_0'}
    result.provider = SimpleNamespace(on_carla_tick=lambda: None)
    result.capture_recovery_inputs = enabled
    result.last_recovery_payload = None
    raw = bytes([0,0,255,255, 255,0,0,255, 0,255,0,255, 10,20,30,255])
    messages = {'rgb_0': SimpleNamespace(frame=native, raw_data=raw, width=2, height=2),
                'gps': SimpleNamespace(frame=native, latitude=30.1, longitude=120.2, altitude=3.)}
    if include_imu:
        messages['imu'] = SimpleNamespace(frame=native, accelerometer=SimpleNamespace(x=.1,y=.2,z=.3),
                                          gyroscope=SimpleNamespace(x=.4,y=.5,z=.6), compass=.7)
    result.buffers = {}
    for key, message in messages.items():
        queue = Queue()
        queue.put(message)
        result.buffers[key] = queue
    return result


class SensorCaptureTests(unittest.TestCase):
    def test_same_step_optional_capture_preserves_native_inputs(self):
        native, captured = adapter(False), adapter(True)
        left = native.step(742, 5., 1., native_control=True)
        right = captured.step(742, 5., 1., native_control=True)
        self.assertEqual(left[:3], right[:3])
        self.assertEqual(native.agent.received, captured.agent.received)
        self.assertEqual(len(captured.agent.received), 1)
        self.assertIsNone(native.recovery_sensor_payload(742))
        payload = captured.recovery_sensor_payload(742)
        self.assertEqual(payload[0], 742)
        self.assertEqual(payload[1], (30.1, 120.2, 3.))
        self.assertEqual(payload[2], (.1,.2,.3,.4,.5,.6,.7))
        self.assertEqual(payload[3], 2.)
        self.assertIsInstance(payload, tuple)
        self.assertIsNone(captured.recovery_sensor_payload(743))
        self.assertIsNone(captured.recovery_sensor_payload(True))
        captured.flush()
        self.assertIsNone(captured.recovery_sensor_payload(742))

    def test_missing_sensor_gives_no_recovery_payload(self):
        captured = adapter(True, include_imu=False)
        result = captured.step(742, 5., 1., native_control=True)
        self.assertEqual(result[0]['throttle'], .2)
        self.assertEqual(len(captured.agent.received), 1)
        self.assertIsNone(captured.recovery_sensor_payload(742))

    def test_nonfinite_sensor_is_not_reused_for_recovery(self):
        captured = adapter(True)
        old = captured.buffers['gps'].get_nowait()
        captured.buffers['gps'].put(SimpleNamespace(frame=old.frame, latitude=float('nan'), longitude=old.longitude, altitude=old.altitude))
        result = captured.step(742, 5., 1., native_control=True)
        self.assertEqual(result[0]['throttle'], .2)
        self.assertIsNone(captured.recovery_sensor_payload(742))


if __name__ == '__main__':
    unittest.main()
