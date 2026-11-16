import copy
import math
import unittest

from test_cpu import CONFIG, HISTORICAL_CONFIG, NATIVE, PI, obs, run_to_active, tick
from recovery_geometry import conservative_own_bounds, geometry_hash, validate_own_motion
from recovery_guard import Guard, _clearance, _swept_intersection, _verify_readback


def previous_and_readback(frame, previous_control=None):
    control = copy.deepcopy(previous_control or NATIVE)
    previous = {'actor_id': 'ego', 'command_id': 'issued', 'issued_frame': frame-1, 'apply_frame': frame,
                'valid_through_frame': frame, 'control_type': 'vehicle', 'control_values': control}
    readback = dict(control, actor_id='ego', frame=frame, applied_frame=frame, command_id='issued',
                    command_id_origin='adapter_pending_attribution')
    if not readback['manual_gear_shift']:
        readback['gear'] = 1
    return previous, readback


def shifted_observation(frame=41):
    data = obs(frame)
    data['own']['world_from_body_4x4'][3] = 2.
    data['own']['position_sl_m'] = [2., 0.]
    data['own']['bounds_sl_m'] = [0., 4., -1., 1.]
    return data


def object_item(box, velocity, position_error=0., velocity_error=0., horizon=3.):
    return {'id': 'ped', 'box': box, 'velocity': velocity, 'valid': True,
            'position_error_bound_m': position_error, 'velocity_error_bound_mps': velocity_error,
            'motion_bound_horizon_s': horizon}


class ContinuousSweepTests(unittest.TestCase):
    def clearance(self, item, *, frame=41, observed=41):
        data = shifted_observation(frame)
        data.update(observed_frame=observed, available_frame=observed, objects=[item], expected_ids=['ped'])
        return _clearance(frame, data, CONFIG['guard'])

    def test_corner_crossed_between_old_sample_points(self):
        item = object_item([-1.02, -.02, 1.42, 1.92], [1., 1.], position_error=.005)
        self.assertEqual(self.clearance(item), (False, 'occupied_or_predicted'))
        corridor = [0., 14., -1.5, 1.5]
        for t in (0., .1):
            box = item['box']
            self.assertFalse(box[1]+t+.005 >= corridor[0] and box[0]+t-.005 <= corridor[1]
                             and box[3]+t+.005 >= corridor[2] and box[2]+t-.005 <= corridor[3])

    def test_single_instant_tangent_and_fast_crossing(self):
        tangent = object_item([-1., -.1, 1.4, 1.9], [1., 1.])
        fast = object_item([5., 5.1, 4., 4.1], [0., -100.])
        self.assertEqual(self.clearance(tangent), (False, 'occupied_or_predicted'))
        self.assertEqual(self.clearance(fast), (False, 'occupied_or_predicted'))
        self.assertTrue(_swept_intersection([-1., -.1, 1.4, 1.9], [1., 1.], 0., 0.,
                                            [0., 14., -1.5, 1.5], 0, 3, 1e-9))

    def test_bound_must_cover_observation_age_and_three_seconds(self):
        far = object_item([50., 51., 0., 1.], [0., 0.], horizon=3.)
        self.assertEqual(self.clearance(far), (True, 'clear'))
        self.assertEqual(self.clearance(far, observed=39), (False, 'object_invalid'))
        far['motion_bound_horizon_s'] = 3.1
        self.assertEqual(self.clearance(far, observed=39), (True, 'clear'))
        for unknown in (None, math.nan, -1.):
            far['motion_bound_horizon_s'] = unknown
            self.assertEqual(self.clearance(far), (False, 'object_invalid'))

    def test_motion_uncertainty_expands_continuously(self):
        item = object_item([16., 16.5, 0., 1.], [0., 0.], velocity_error=.7)
        self.assertEqual(self.clearance(item), (False, 'occupied_or_predicted'))
        item['velocity_error_bound_mps'] = .1
        self.assertEqual(self.clearance(item), (True, 'clear'))

    def test_historical_config_cannot_activate_v2(self):
        with self.assertRaises(ValueError):
            Guard('O', HISTORICAL_CONFIG['guard'])
        altered = copy.deepcopy(CONFIG['guard'])
        altered['intersection_tolerance_m'] = 0.
        with self.assertRaises(ValueError):
            Guard('O', altered)


class SelfGeometryTests(unittest.TestCase):
    def test_displaced_or_missing_box_does_not_authorize_recovery(self):
        data = obs(41)
        data['own']['world_from_body_4x4'][3] = 10.
        data['own']['position_sl_m'] = [10., 0.]
        data['own']['bounds_sl_m'] = [100., 104., 100., 102.]
        self.assertEqual(_clearance(41, data, CONFIG['guard']), (False, 'geometry_invalid'))
        for key in ('vehicle_geometry', 'road_frame'):
            data = obs(41)
            data[key] = None
            self.assertEqual(_clearance(41, data, CONFIG['guard']), (False, 'geometry_invalid'))

    def test_offset_box_and_uncertainty_are_reconstructed(self):
        data = obs(41)
        geometry, own = data['vehicle_geometry'], data['own']
        geometry['body_from_box_4x4'][3] = .5
        geometry['geometry_error_bound_m'] = .2
        geometry['geometry_sha256'] = geometry_hash(geometry)
        own['bounds_sl_m'] = [-1.7, 2.7, -1.2, 1.2]
        self.assertEqual(conservative_own_bounds(own, geometry, data['road_frame']), (-1.7, 2.7, -1.2, 1.2))
        own['bounds_sl_m'][1] = 2.49
        self.assertEqual(_clearance(41, data, CONFIG['guard']), (False, 'geometry_invalid'))
        own['bounds_sl_m'][1] = 2.7
        geometry['geometry_error_bound_m'] = None
        self.assertEqual(_clearance(41, data, CONFIG['guard']), (False, 'geometry_invalid'))

    def test_pitch_and_roll_change_projected_envelope(self):
        data = obs(41)
        own = data['own']
        pitch, roll = math.radians(30), math.radians(20)
        cp, sp, cr, sr = math.cos(pitch), math.sin(pitch), math.cos(roll), math.sin(roll)
        own['world_from_body_4x4'] = [cp, sp*sr, sp*cr, 0., 0., cr, -sr, 0., -sp, cp*sr, cp*cr, 0., 0., 0., 0., 1.]
        half_s, half_l = 2*cp+sp*sr+.8*sp*cr, cr+.8*sr
        own['bounds_sl_m'] = [-half_s, half_s, -half_l, half_l]
        bounds = conservative_own_bounds(own, data['vehicle_geometry'], data['road_frame'])
        self.assertAlmostEqual(bounds[1], half_s)
        self.assertAlmostEqual(bounds[3], half_l)
        own['bounds_sl_m'][3] = 1.
        self.assertEqual(_clearance(41, data, CONFIG['guard']), (False, 'geometry_invalid'))

    def test_three_dimensional_speed_on_grade_and_lateral_motion(self):
        data = obs(41)
        own = data['own']
        angle = math.radians(10)
        c, s = math.cos(angle), math.sin(angle)
        own['world_from_body_4x4'] = [c, 0., s, 0., 0., 1., 0., 0., -s, 0., c, 0., 0., 0., 0., 1.]
        own['velocity_world_xyz_mps'] = [1.5*c, 0., -1.5*s]
        own['velocity_sl_mps'] = [1.5*c, 0.]
        own['speed_mps'] = 1.5
        own['bounds_sl_m'] = [-(2*c+.8*s), 2*c+.8*s, -1., 1.]
        validate_own_motion(own, data['road_frame'])
        self.assertEqual(_clearance(41, data, CONFIG['guard']), (True, 'clear'))
        for field, value in [('velocity_world_xyz_mps', None), ('velocity_sl_mps', [0., 0.]), ('speed_mps', 5.)]:
            bad = copy.deepcopy(data)
            bad['own'][field] = value
            self.assertEqual(_clearance(41, bad, CONFIG['guard']), (False, 'geometry_invalid'))
        lateral = obs(41)
        lateral['own']['velocity_world_xyz_mps'] = [1., 1., 0.]
        lateral['own']['velocity_sl_mps'] = [1., 1.]
        lateral['own']['speed_mps'] = 1.
        validate_own_motion(lateral['own'], lateral['road_frame'])
        lateral['own']['world_from_body_4x4'][0] = -1.
        self.assertEqual(_clearance(41, lateral, CONFIG['guard']), (False, 'geometry_invalid'))


class ControlTests(unittest.TestCase):
    def test_automatic_command_zero_and_forward_physical_gear(self):
        previous, readback = previous_and_readback(41)
        self.assertTrue(_verify_readback(41, 'ego', NATIVE, previous, readback))
        for gear in (0, -1):
            readback['gear'] = gear
            self.assertFalse(_verify_readback(41, 'ego', NATIVE, previous, readback))

    def test_manual_forward_gear_must_match_all_commands(self):
        native = dict(NATIVE, manual_gear_shift=True, gear=2)
        previous, readback = previous_and_readback(41, native)
        self.assertTrue(_verify_readback(41, 'ego', native, previous, readback))
        for mutation in ('native', 'previous', 'readback'):
            a, b, c = copy.deepcopy(native), copy.deepcopy(previous), copy.deepcopy(readback)
            target = {'native': a, 'previous': b['control_values'], 'readback': c}[mutation]
            target['gear'] = 1
            self.assertFalse(_verify_readback(41, 'ego', a, b, c))

    def test_reverse_handbrake_unknown_and_missing_readback_pass_native(self):
        for native, edit in [(dict(NATIVE, reverse=True, gear=-1), None),
                             (dict(NATIVE, hand_brake=True), None),
                             (dict(NATIVE, gear=-1), None),
                             ({k: v for k, v in NATIVE.items() if k != 'gear'}, None),
                             (NATIVE, 'neutral'), (NATIVE, 'missing'), (NATIVE, 'wrong_id'), (NATIVE, 'unknown_origin')]:
            guard, _ = run_to_active()
            previous, readback = previous_and_readback(41, guard._test_last_control)
            if edit == 'neutral':
                readback['gear'] = 0
            elif edit == 'missing':
                readback = None
            elif edit == 'wrong_id':
                readback['command_id'] = 'wrong'
            elif edit == 'unknown_origin':
                readback['command_id_origin'] = 'unknown'
            result = guard.update(41, .05, 0., obs(41), native, PI, True, previous, readback)
            self.assertFalse(result['active'])
            self.assertEqual(result['control'], native)
            self.assertEqual(result['reason'], 'control_readback_unknown')

    def test_native_throttle_and_brake_pass_through_without_exception(self):
        guard, _ = run_to_active()
        native = dict(NATIVE, throttle=.25, brake=.35)
        result = tick(guard, 41, .05, 0., obs(41), native=native)
        self.assertEqual(result['control'], native)
        self.assertEqual(result['reason'], 'native_longitudinal_conflict')
        self.assertFalse(result['active'])


if __name__ == '__main__':
    unittest.main()
