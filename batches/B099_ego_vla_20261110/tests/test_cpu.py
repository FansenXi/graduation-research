import copy
import hashlib
import json
import math
from pathlib import Path
from queue import Queue
import sys
from types import SimpleNamespace
import unittest
import uuid

import numpy as np

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH/'tools'))
from check_protocol import validate, validate_visual_request, calibration_hash, road_frame_hash, project_road_state
from recovery_guard import Guard, _clearance
from recovery_geometry import geometry_hash
from audit_history import close, prefix_snapshot, write_new_result
from frame_bridge import make_rgb_frame
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.model_adapter import SimLingoAdapter

CONFIG = json.loads((BATCH/'configs/protocol_v2.json').read_text(encoding='utf-8'))
HISTORICAL_CONFIG = json.loads((BATCH/'configs/protocol.json').read_text(encoding='utf-8'))
NATIVE = {'steer': 0.12, 'throttle': 0.0, 'brake': 1.0, 'hand_brake': False,
          'reverse': False, 'manual_gear_shift': False, 'gear': 0}
PI = {'steer': 0.0, 'throttle': 0.35, 'brake': 0.0}


def identity():
    return [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.]


def vehicle_geometry():
    value = {'actor_id': 'ego', 'geometry_id': 'fixture', 'body_from_box_4x4': identity(),
             'half_extents_xyz_m': [2., 1., .8], 'geometry_error_bound_m': 0.,
             'source': 'vehicle_specification', 'validation_evidence_sha256': 'c'*64}
    value['geometry_sha256'] = geometry_hash(value)
    return value


def obs(frame, **overrides):
    road = {'frame_id': 'road_s_l_right_v1', 'origin_world_xy_m': [0., 0.], 'axis_yaw_world_rad': 0.,
            'origin_error_bound_m': 0., 'axis_yaw_error_bound_rad': 0., 'source': 'public_navigation',
            'evidence_sha256': 'd'*64}
    road['reference_sha256'] = road_frame_hash(road)
    own = {'actor_id': 'ego', 'frame': frame, 'available_frame': frame, 'source': 'onboard_estimate',
           'road_frame_sha256': road['reference_sha256'], 'position_sl_m': [0., 0.], 'velocity_sl_mps': [0., 0.],
           'velocity_world_xyz_mps': [0., 0., 0.], 'bounds_sl_m': [-2., 2., -1., 1.], 'position_error_bound_m': 0.,
           'speed_mps': 0., 'speed_error_bound_mps': 0., 'velocity_error_bound_mps': 0., 'heading_rad': 0.,
           'world_from_body_4x4': identity(), 'orientation_error_bound_rad': 0.}
    value = {'observed_frame': frame, 'available_frame': frame, 'coverage_complete': True,
             'objects_complete': True, 'yielding_status': 'clear', 'own': own, 'road_frame': road, 'vehicle_geometry': vehicle_geometry(),
             'objects': [], 'expected_ids': []}
    value.update(overrides)
    return value


def tick(guard, frame, proposal, speed, observation, native=NATIVE, pi=PI, task=True):
    observation = copy.deepcopy(observation)
    if isinstance(observation, dict) and isinstance(observation.get('own'), dict) and math.isfinite(speed) and speed >= 0:
        observation['own']['speed_mps'] = speed
        observation['own']['velocity_sl_mps'] = [speed, 0.]
        observation['own']['velocity_world_xyz_mps'] = [speed, 0., 0.]
    prior = copy.deepcopy(getattr(guard, '_test_last_control', NATIVE))
    previous = {'actor_id': 'ego', 'command_id': f'cmd-{frame-1}', 'issued_frame': frame-1, 'apply_frame': frame,
                'valid_through_frame': frame, 'control_type': 'vehicle', 'control_values': prior}
    readback = dict(prior, actor_id='ego', frame=frame, applied_frame=frame, command_id=f'cmd-{frame-1}',
                    command_id_origin='adapter_pending_attribution')
    if not prior['manual_gear_shift']:
        readback['gear'] = 1
    if frame == 0:
        previous = readback = None
    result = guard.update(frame, proposal, speed, observation, native, pi, task, previous, readback)
    guard._test_last_control = result['control']
    return result


def run_to_active(mode='O'):
    guard = Guard(mode, CONFIG['guard'])
    for frame in range(41):
        result = tick(guard, frame, .05, .01, obs(frame))
        if frame < 40:
            assert not result['active'] and result['control'] == NATIVE
    assert result['active']
    return guard, result


def visual_fixture():
    matrix = identity()
    cameras = []
    for sensor in ('rgb_left', 'rgb_right'):
        calibration = {'sensor_id': sensor, 'width': 2, 'height': 2,
                       'intrinsics_3x3': [2., 0., 1., 0., 2., 1., 0., 0., 1.],
                       'distortion_model': 'none', 'distortion_coefficients': [],
                       'body_from_camera_4x4': matrix[:], 'intrinsic_error_bound_px': .1,
                       'camera_frame_convention': 'carla_sensor_xyz', 'body_frame_convention': 'carla_body_forward_right_up',
                       'extrinsic_translation_error_bound_m': .01, 'extrinsic_rotation_error_bound_rad': .01,
                       'sensor_spec_sha256': 'f'*64,
                       'calibration_version': 'fixture-v1', 'projection_mode': 'implicit_model',
                       'model_camera_profile_sha256': 'b'*64, 'validation_evidence_sha256': 'c'*64}
        calibration['calibration_sha256'] = calibration_hash(calibration)
        cameras.append(calibration)
    settings = {'source': 'visual_estimate', 'history_samples': 40, 'max_age_frames': 2, 'physics_step_ns': 50000000,
                'camera_calibrations': cameras, 'coverage_contract_sha256': 'd'*64,
                'yielding_rule_id': 'conservative_swept_v2'}
    frames = []
    for frame in range(2, 42):
        for cal in cameras:
            pixels = bytes([frame % 256] * 12)
            frames.append({'sensor_id': cal['sensor_id'], 'capture_frame': frame, 'native_frame': frame+500,
                           'available_frame': frame, 'capture_time_ns': frame*50000000, 'width': 2, 'height': 2,
                           'calibration_sha256': cal['calibration_sha256'], 'source_bgr_sha256': hashlib.sha256(pixels).hexdigest(), 'rgb8': pixels,
                           'sha256': hashlib.sha256(pixels).hexdigest()})
    stamps = [{'sensor_id': name, 'capture_frame': 41, 'available_frame': 41, 'sha256': 'e'*64}
              for name in ('gps', 'imu', 'speed')]
    road = {'frame_id':'road_s_l_right_v1', 'origin_world_xy_m':[0.,0.], 'axis_yaw_world_rad':0.,
            'origin_error_bound_m':.1, 'axis_yaw_error_bound_rad':.01, 'source':'public_navigation', 'evidence_sha256':'d'*64}
    road['reference_sha256'] = road_frame_hash(road)
    own = {'actor_id': 'ego', 'source': 'onboard_estimate', 'road_frame_sha256':road['reference_sha256'],
           'position_sl_m': [0., 0.], 'velocity_sl_mps': [0., 0.], 'velocity_world_xyz_mps': [0., 0., 0.], 'speed_error_bound_mps': .02,
           'velocity_error_bound_mps': .02,
           'frame': 41, 'available_frame': 41, 'bounds_sl_m': [-2.2, 2.2, -1.2, 1.2], 'position_error_bound_m': .1,
           'speed_mps': 0., 'heading_rad': 0., 'world_from_body_4x4': matrix,
           'orientation_error_bound_rad': .02, 'sensor_stamps': stamps}
    history = []
    for frame in range(2, 42):
        pose = copy.deepcopy(own)
        pose['frame'] = pose['available_frame'] = frame
        for stamp in pose['sensor_stamps']:
            stamp['capture_frame'] = stamp['available_frame'] = frame
        history.append(pose)
    request = {'episode_id': 'fixture', 'actor_id': 'ego', 'frame': 41, 'frames': frames, 'own': own, 'road_frame': road, 'vehicle_geometry': vehicle_geometry(),
               'own_history': history,
               'route_world_xyz_m': [[0., 0., 0.], [10., 0., 0.]], 'road_projection_version': 'fixture-v1'}
    return request, settings


class GuardTests(unittest.TestCase):
    def test_native_passthrough_and_control_factor(self):
        _, g = run_to_active('G')
        _, o = run_to_active('O')
        self.assertEqual(g['control']['brake'], 1.0)
        self.assertEqual(g['control']['throttle'], 0.0)
        self.assertEqual(o['control']['brake'], 0.0)
        self.assertEqual(o['control']['throttle'], .35)
        self.assertEqual(g['control']['steer'], NATIVE['steer'])
        self.assertEqual(o['control']['steer'], NATIVE['steer'])
        self.assertEqual(NATIVE['brake'], 1.0)

    def test_recovery_persists_after_acceleration_and_native_takes_over(self):
        guard, _ = run_to_active()
        for frame in range(41, 60):
            self.assertTrue(tick(guard, frame, 1.5, 1.0, obs(frame))['active'])
        value = tick(guard, 60, 1.5, 1.0, obs(60))
        self.assertFalse(value['active'])
        self.assertEqual(value['reason'], 'native_takeover')
        self.assertEqual(value['control'], NATIVE)

    def test_unknown_coverage_yield_or_missing_observation_fails_closed(self):
        cases = [(None, 'observation_missing'), (obs(41, coverage_complete=False), 'coverage_unknown'),
                 (obs(41, objects_complete=False), 'coverage_unknown'), (obs(41, yielding_status='yielding'), 'yielding_or_unknown'),
                 (obs(41, yielding_status='unknown'), 'yielding_or_unknown'), (obs(38), 'observation_stale'),
                 (obs(41, expected_ids=['ped']), 'objects_missing')]
        for value, expected in cases:
            with self.subTest(expected=expected):
                guard, _ = run_to_active()
                result = tick(guard, 41, .05, .05, value)
                self.assertFalse(result['active'])
                self.assertEqual(result['reason'], expected)
                self.assertEqual(result['control'], NATIVE)

    def test_current_and_approaching_pedestrian_block(self):
        for box, velocity in [([5, 6, 0, 1], [0, 0]), ([5, 6, 3, 4], [0, -1])]:
            data = obs(41, objects=[{'id': 'ped', 'box': box, 'velocity': velocity, 'valid': True,
                                     'position_error_bound_m': 0., 'velocity_error_bound_mps': 0., 'motion_bound_horizon_s': 4.}], expected_ids=['ped'])
            guard, _ = run_to_active()
            result = tick(guard, 41, .05, .05, data)
            self.assertEqual(result['reason'], 'occupied_or_predicted')
            self.assertEqual(result['control'], NATIVE)

    def test_object_and_clock_invalid(self):
        invalid = obs(41, objects=[{'id': 'p', 'box': [5, 6, 0, 1], 'velocity': [math.nan, 0], 'valid': True}])
        self.assertEqual(_clearance(41, invalid, CONFIG['guard'])[1], 'object_invalid')
        self.assertEqual(_clearance(41, obs(41, available_frame=42), CONFIG['guard'])[1], 'observation_time_invalid')
        guard, _ = run_to_active()
        result = tick(guard, 43, .05, .05, obs(43))
        self.assertEqual(result['reason'], 'frame_gap')
        self.assertFalse(result['active'])
        with self.assertRaises(ValueError):
            tick(guard, 43, .05, .05, obs(43))

    def test_observation_age_and_uncertainty_are_conservative(self):
        actor = {'id': 'p', 'box': [11.8, 11.9, 0, 1], 'velocity': [5., 0.], 'valid': True,
                 'position_error_bound_m': 0., 'velocity_error_bound_mps': 0., 'motion_bound_horizon_s': 4.}
        self.assertEqual(_clearance(41, obs(41, observed_frame=39, available_frame=39, objects=[actor], expected_ids=['p']), CONFIG['guard']), (True, 'clear'))
        uncertain = dict(actor, box=[13., 13.2, 0, 1], velocity=[0., 0.], position_error_bound_m=1.1)
        self.assertEqual(_clearance(41, obs(41, objects=[uncertain], expected_ids=['p']), CONFIG['guard'])[1], 'occupied_or_predicted')
        unknown = dict(actor, position_error_bound_m=None)
        self.assertEqual(_clearance(41, obs(41, objects=[unknown]), CONFIG['guard'])[1], 'object_invalid')
        invalid_own = obs(41)
        invalid_own['own']['position_error_bound_m'] = None
        self.assertEqual(_clearance(41, invalid_own, CONFIG['guard'])[1], 'geometry_invalid')

    def test_input_failure_and_overspeed_exit_immediately(self):
        for proposal, speed, pi, task, reason in [(math.nan, .1, PI, True, 'model_or_speed_invalid'),
                                                  (.1, 1.71, PI, True, 'overspeed'),
                                                  (.1, .1, {'throttle': 1, 'brake': 1, 'steer': 0}, True, 'pi_control_invalid'),
                                                  (.1, .1, PI, False, 'task_inactive')]:
            guard, _ = run_to_active()
            value = tick(guard, 41, proposal, speed, obs(41), pi=pi, task=task)
            self.assertEqual(value['reason'], reason)
            self.assertFalse(value['active'])
            self.assertEqual(value['control'], NATIVE)

    def test_decision_clock_alignment(self):
        guard = Guard('O', CONFIG['guard'], decision_origin=34)
        for frame in range(35, 75):
            value = tick(guard, frame, .05, .01, obs(frame))
        self.assertTrue(value['active'])
        self.assertEqual(value['frame'], 74)


class ProtocolAndAuditTests(unittest.TestCase):
    def test_protocol_rejects_changed_permissions_or_clock(self):
        self.assertEqual(validate(CONFIG), [])
        self.assertEqual(validate(HISTORICAL_CONFIG), [])
        with self.assertRaises(ValueError):
            Guard('O', HISTORICAL_CONFIG['guard'])
        for section, key, bad in [('', 'training_allowed', True), ('', 'physical_execution_enabled', True),
                                  ('clock', 'control_application_lag_frames', 0), ('guard', 'required_yielding_status', 'unknown'),
                                  ('runtime', 'quality', 'Low')]:
            altered = copy.deepcopy(CONFIG)
            (altered[section] if section else altered)[key] = bad
            self.assertTrue(validate(altered))

    def test_prefix_checks_actor_and_control_until_boundary(self):
        row = {'world_frame': {'actors': {'ego': {'position_sl_m': [0., 0.]}, 'ped_01': {'position_sl_m': [1., 0.]}}},
               'per_actor_observations': {'ped_01': {'observed_frame': 2}}, 'decisions': {}, 'pending_intents': {},
               'active_intents': {}, 'plans': {}, 'issued_commands': [{'actor_id': 'ego', 'control_values': NATIVE}]}
        a = prefix_snapshot(row, 33, 34)
        changed = copy.deepcopy(row)
        changed['world_frame']['actors']['ped_01']['position_sl_m'][0] += .02
        self.assertFalse(close(a, prefix_snapshot(changed, 33, 34), 1e-9))
        self.assertIn('controls', a)
        self.assertNotIn('controls', prefix_snapshot(row, 34, 34))

    def test_audit_result_never_overwrites_existing_snapshot(self):
        path = BATCH/'work'/'snapshot_tests'/(uuid.uuid4().hex+'.json')
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.write_bytes(b'original snapshot')
            with self.assertRaises(FileExistsError):
                write_new_result(path, {'status': 'changed'})
            self.assertEqual(path.read_bytes(), b'original snapshot')
        finally:
            path.unlink(missing_ok=True)

    def test_visual_camera_and_clock_matching(self):
        request, settings = visual_fixture()
        self.assertEqual(validate_visual_request(request, settings), [])
        changed = copy.deepcopy(request)
        changed['frames'] = [f for f in changed['frames'] if f['sensor_id'] != 'rgb_right']
        self.assertIn('missing configured sensor', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['frames'][0]['calibration_sha256'] = settings['camera_calibrations'][1]['calibration_sha256']
        self.assertIn('camera frame calibration', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['frames'][0]['native_frame'] += 1
        self.assertIn('camera native frame alignment', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['frames'][0]['available_frame'] = 42
        self.assertIn('camera timing', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['frames'][0]['rgb8'] = bytes(12)
        self.assertIn('camera RGB hash', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['frames'][0]['source_bgr_sha256'] = None
        self.assertIn('source BGR hash', validate_visual_request(changed, settings))

    def test_visual_calibration_and_pose_unknown(self):
        request, settings = visual_fixture()
        changed = copy.deepcopy(settings)
        changed['camera_calibrations'][0]['intrinsics_3x3'][0] = 0.
        errors = validate_visual_request(request, changed)
        self.assertIn('camera intrinsics', errors)
        self.assertIn('camera calibration hash', errors)
        changed = copy.deepcopy(settings)
        changed['camera_calibrations'][0]['validation_evidence_sha256'] = None
        self.assertIn('camera validation evidence', validate_visual_request(request, changed))
        changed = copy.deepcopy(settings)
        changed['camera_calibrations'][0]['sensor_spec_sha256'] = None
        self.assertIn('camera sensor specification hash', validate_visual_request(request, changed))
        changed = copy.deepcopy(settings)
        changed['camera_calibrations'][0]['model_camera_profile_sha256'] = None
        self.assertIn('implicit camera profile', validate_visual_request(request, changed))
        changed = copy.deepcopy(request)
        changed['own']['world_from_body_4x4'] = None
        self.assertIn('own pose unknown', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['own']['world_from_body_4x4'][0] = -1.
        self.assertIn('own pose unknown', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['own']['sensor_stamps'][0]['capture_frame'] = 38
        self.assertIn('own sensor timing', validate_visual_request(changed, settings))

    def test_road_frame_rotation_and_lateral_speed(self):
        rotated = project_road_state((10., 23.), math.pi/2, (0., 3.), (10., 20.), math.pi/2)
        self.assertAlmostEqual(rotated['position_sl_m'][0], 3.)
        self.assertAlmostEqual(rotated['velocity_sl_mps'][0], 3.)
        self.assertAlmostEqual(rotated['velocity_sl_mps'][1], 0.)
        self.assertAlmostEqual(rotated['heading_rad'], 0.)
        fixed_axis = project_road_state((0., 0.), math.pi/2, (0., 3.), (0., 0.), 0.)
        self.assertAlmostEqual(fixed_axis['velocity_sl_mps'][0], 0.)
        self.assertAlmostEqual(fixed_axis['velocity_sl_mps'][1], 3.)
        self.assertAlmostEqual(fixed_axis['heading_rad'], math.pi/2)
        request, settings = visual_fixture()
        request['own']['velocity_sl_mps'] = [1., 1.]
        request['own']['velocity_world_xyz_mps'] = [1., 1., 0.]
        request['own']['speed_mps'] = 1.
        self.assertEqual(validate_visual_request(request, settings), [])
        request['own']['speed_mps'] = 4.
        self.assertIn('own speed projection mismatch', validate_visual_request(request, settings))

    def test_optical_axis_parity_and_road_binding(self):
        request, settings = visual_fixture()
        cal = settings['camera_calibrations'][0]
        cal['camera_frame_convention'] = 'optical_right_down_forward'
        self.assertIn('camera extrinsics', validate_visual_request(request, settings))
        cal['body_from_camera_4x4'] = [0.,0.,1.,0., 1.,0.,0.,0., 0.,-1.,0.,0., 0.,0.,0.,1.]
        cal['calibration_sha256'] = calibration_hash(cal)
        for frame in request['frames']:
            if frame['sensor_id'] == cal['sensor_id']:
                frame['calibration_sha256'] = cal['calibration_sha256']
        self.assertEqual(validate_visual_request(request, settings), [])
        request['own']['road_frame_sha256'] = 'a'*64
        self.assertIn('own road reference mismatch', validate_visual_request(request, settings))

    def test_delayed_images_require_capture_time_pose(self):
        request, settings = visual_fixture()
        request['frame'] = request['own']['frame'] = request['own']['available_frame'] = 43
        for stamp in request['own']['sensor_stamps']:
            stamp['capture_frame'] = stamp['available_frame'] = 43
        self.assertEqual(validate_visual_request(request, settings), [])
        changed = copy.deepcopy(request)
        changed['own_history'][-1]['frame'] = 43
        self.assertIn('own pose capture alignment', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['own_history'][-1]['sensor_stamps'][0]['capture_frame'] = 43
        self.assertIn('own sensor timing', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['own_history'].pop()
        self.assertIn('own pose history', validate_visual_request(changed, settings))

    def test_own_truth_and_actor_mismatch_do_not_enter_visual(self):
        request, settings = visual_fixture()
        changed = copy.deepcopy(request)
        changed['own']['source'] = 'simulator_own_diagnostic'
        self.assertIn('own source not onboard', validate_visual_request(changed, settings))
        changed = copy.deepcopy(request)
        changed['own_history'][0]['actor_id'] = 'other'
        self.assertIn('own actor mismatch', validate_visual_request(changed, settings))

    def test_frame_color_timing_and_immutable_hashes(self):
        bgr = bytes([0, 0, 255, 255, 0, 0, 0, 255, 0])
        converted = make_rgb_frame('rgb_0', 17, 517, 18, 3, 1, 'a'*64, bgr)
        self.assertEqual(converted['rgb8'], bytes([255, 0, 0, 0, 0, 255, 0, 255, 0]))
        self.assertEqual(converted['source_bgr_sha256'], hashlib.sha256(bgr).hexdigest())
        self.assertEqual(converted['sha256'], hashlib.sha256(converted['rgb8']).hexdigest())
        self.assertEqual((converted['capture_frame'], converted['available_frame'], converted['native_frame']), (17, 18, 517))
        self.assertEqual(converted['capture_time_ns'], 850000000)
        with self.assertRaises(ValueError):
            make_rgb_frame('rgb_0', 17, 517, 16, 3, 1, 'a'*64, bgr)

    def test_existing_native_adapter_input_is_unchanged(self):
        raw = bytes([0, 0, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255, 10, 20, 30, 255])

        def make_adapter():
            class Agent:
                def __init__(self):
                    self.model = SimpleNamespace(route=None, speed_wps=None)
                    self.control = None
                    self.received = []
                def run_step(self, observations, timestamp):
                    native, bgra = observations['rgb_0']
                    self.received.append((native, bgra.tobytes(), timestamp))
                    return SimpleNamespace(steer=.1, throttle=.2, brake=0., hand_brake=False,
                                           reverse=False, manual_gear_shift=False, gear=1)
            direction = SimpleNamespace(x=1., y=0., z=0.)
            ego = SimpleNamespace(get_velocity=lambda: SimpleNamespace(x=2., y=0., z=0.),
                                  get_transform=lambda: SimpleNamespace(get_forward_vector=lambda: direction),
                                  get_control=lambda: SimpleNamespace(steer=.0, throttle=.1, brake=0.))
            instance = SimLingoAdapter.__new__(SimLingoAdapter)
            instance.np, instance.ego, instance.cfg = np, ego, {'sync_filter_control': True}
            instance.agent, instance.trace, instance.first_input_frame = Agent(), None, None
            instance.camera_spec = {'id': 'rgb_0'}
            instance.provider = SimpleNamespace(on_carla_tick=lambda: None)
            queue = Queue()
            queue.put(SimpleNamespace(frame=742, raw_data=raw, width=2, height=2))
            instance.buffers = {'rgb_0': queue}
            return instance

        original, converted = make_adapter(), make_adapter()
        left = original.step(742, 5.0, 1., native_control=True)
        right = converted.step(742, 5.0, 1., native_control=True)
        before = right[3].tobytes()
        frame = make_rgb_frame('rgb_0', 42, 742, 42, 2, 2, 'a'*64, before)
        self.assertEqual(original.agent.received, converted.agent.received)
        self.assertEqual(converted.agent.received, [(742, raw, 5.0)])
        self.assertEqual(left[:3], right[:3])
        self.assertEqual(right[3].tobytes(), before)
        self.assertEqual(frame['rgb8'][:6], bytes([255, 0, 0, 0, 0, 255]))


if __name__ == '__main__':
    unittest.main()
