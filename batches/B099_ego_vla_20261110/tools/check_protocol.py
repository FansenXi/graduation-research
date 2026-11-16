"""Fail closed on deviations from the preregistered B099 protocol."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from recovery_geometry import conservative_own_bounds, validate_own_motion


def validate_guard_v2(guard):
    expected = {'stall_samples': 40, 'proposal_stall_below_mps': 0.4, 'speed_stall_below_mps': 0.1,
                'clear_samples': 20, 'max_observation_age_frames': 2, 'physics_step_s': 0.05,
                'required_yielding_status': 'clear', 'corridor_forward_m': 10.0, 'corridor_lateral_margin_m': 0.5,
                'prediction_horizon_s': 3.0, 'target_speed_mps': 1.5, 'native_takeover_samples': 20,
                'native_takeover_mps': 1.5, 'overspeed_mps': 1.7, 'sweep_method': 'continuous_affine_v2',
                'yielding_rule_id': 'conservative_swept_v2', 'intersection_tolerance_m': 1e-9}
    integer_keys = {'stall_samples', 'clear_samples', 'max_observation_age_frames', 'native_takeover_samples'}
    if not isinstance(guard, dict) or set(guard) != set(expected):
        return ['v2 guard fields']
    errors = []
    for key, value in expected.items():
        got = guard[key]
        if (key in integer_keys and type(got) is not int) or (isinstance(value, float) and not _finite(got)) or got != value:
            errors.append('v2 guard ' + key)
    return errors


def validate(config):
    errors = []
    def require(condition, name):
        if not condition:
            errors.append(name)
    try:
        clock, study, runtime = config['clock'], config['study'], config['runtime']
        guard, bridge, match = config['guard'], config['bridge'], config['matching']
        require(config['training_allowed'] is False, 'training must remain closed')
        require(config['physical_execution_enabled'] is False, 'physical execution is not released')
        require(runtime['requires_center_slot'] is True, 'center GPU slot required')
        require((runtime['carla_version'], runtime['quality'], runtime['sensor_profile']) == ('0.9.15', 'Epic', 'bench2drive'), 'visual reference')
        require(runtime['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487', 'GPU identity')
        require((clock['physics_step_ns'], clock['model_period_frames'], clock['decision_period_frames'], clock['control_application_lag_frames']) == (50000000, 1, 5, 1), 'clock')
        require(study['arms'] == ['N', 'P', 'CV', 'R', 'G', 'O'], 'arms')
        require(study['seeds'] == [16941, 16942], 'seeds')
        require(len(set(study['scenarios'])) == 4 and len(study['scenarios']) == 4, 'scenarios')
        require(study['episode_count'] == len(study['arms']) * len(study['seeds']) * len(study['scenarios']) == 48, 'matrix size')
        require((study['timeout_frames'], study['tail_frames']) == (800, 20), 'task duration')
        require(study['scenario_configs_frozen'] is False, 'scenario freeze status')
        require(match['require_identical_input_hashes'] is True, 'input matching')
        require((bridge['slow_speed_mps'], bridge['recover_below_mps'], bridge['recover_speed_mps'], bridge['prediction_min_clearance_m']) == (1.5, 0.1, 1.5, 0.35), 'bridge parameters')
        require((guard['stall_samples'], guard['proposal_stall_below_mps'], guard['speed_stall_below_mps'], guard['clear_samples'], guard['max_observation_age_frames']) == (40, 0.4, 0.1, 20, 2), 'guard activation')
        require(guard['physics_step_s'] == clock['physics_step_ns'] / 1e9, 'observation clock')
        require(guard['required_yielding_status'] == 'clear', 'yielding status')
        protocol_id = config['protocol_id']
        if protocol_id == 'b099_frozen_ego_v1':
            require((guard['corridor_forward_m'], guard['corridor_lateral_margin_m'], guard['prediction_horizon_s'], guard['prediction_step_s']) == (10.0, 0.5, 3.0, 0.1), 'historical guard geometry')
            require('sweep_method' not in guard and 'yielding_rule_id' not in guard, 'historical guard version')
        elif protocol_id == 'b099_frozen_ego_v2':
            errors.extend(validate_guard_v2(guard))
        else:
            errors.append('protocol version')
        require((guard['target_speed_mps'], guard['native_takeover_samples'], guard['native_takeover_mps'], guard['overspeed_mps']) == (1.5, 20, 1.5, 1.7), 'guard release')
        ids = [x['id'] for x in config['historical_traces']]
        require(len(ids) == len(set(ids)) == 16, 'historical inputs')
    except (KeyError, TypeError, ValueError) as exc:
        errors.append('malformed protocol: ' + str(exc))
    return errors


def _finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _sha(value):
    return isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value)


def calibration_hash(calibration):
    data = {k: v for k, v in calibration.items() if k not in ('calibration_sha256', 'validation_evidence_sha256')}
    encoded = json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def road_frame_hash(reference):
    data = {k: v for k, v in reference.items() if k not in ('reference_sha256', 'evidence_sha256')}
    encoded = json.dumps(data, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def project_road_state(world_xy, world_yaw, world_velocity, road_origin, axis_yaw):
    """Express one world state in the frozen rotated road frame."""
    vectors = (world_xy, world_velocity, road_origin)
    if (any(not isinstance(x, (tuple, list)) or len(x) != 2 or not all(_finite(v) for v in x) for x in vectors)
            or not _finite(world_yaw) or not _finite(axis_yaw)):
        raise ValueError('invalid world or road state')
    c, s = math.cos(axis_yaw), math.sin(axis_yaw)
    dx, dy = world_xy[0]-road_origin[0], world_xy[1]-road_origin[1]
    vx, vy = world_velocity
    return {'position_sl_m': (dx*c+dy*s, -dx*s+dy*c), 'velocity_sl_mps': (vx*c+vy*s, -vx*s+vy*c),
            'heading_rad': (world_yaw-axis_yaw+math.pi) % (2*math.pi)-math.pi}


def _rigid_matrix(value, determinant=1):
    if not isinstance(value, (list, tuple)) or len(value) != 16 or not all(_finite(x) for x in value):
        return False
    if any(abs(value[12+i] - x) > 1e-6 for i, x in enumerate((0., 0., 0., 1.))):
        return False
    rows = [[value[4*i+j] for j in range(3)] for i in range(3)]
    det = (rows[0][0]*(rows[1][1]*rows[2][2]-rows[1][2]*rows[2][1])
           - rows[0][1]*(rows[1][0]*rows[2][2]-rows[1][2]*rows[2][0])
           + rows[0][2]*(rows[1][0]*rows[2][1]-rows[1][1]*rows[2][0]))
    return (abs(det-determinant) <= 1e-6
            and all(abs(sum(rows[i][k]*rows[j][k] for k in range(3)) - float(i == j)) <= 1e-6
                    for i in range(3) for j in range(3)))


def validate_visual_request(request, settings):
    """Check synthetic visual interface boundaries; this does not validate perception."""
    errors = []
    def need(condition, name):
        if not condition:
            errors.append(name)
    try:
        frame = request['frame']
        need(type(frame) is int and frame >= 0, 'request frame')
        need(isinstance(request['episode_id'], str) and bool(request['episode_id']), 'episode id')
        need(isinstance(request['actor_id'], str) and bool(request['actor_id']), 'actor id')
        need(settings['source'] == 'visual_estimate', 'visual source')
        need((settings['history_samples'], settings['max_age_frames'], settings['physics_step_ns']) == (40, 2, 50000000), 'visual clock')
        need(settings['yielding_rule_id'] == 'conservative_swept_v2', 'yielding rule')
        need(_sha(settings['coverage_contract_sha256']), 'coverage contract')
        road = request['road_frame']
        need(road['frame_id'] == 'road_s_l_right_v1' and road['source'] == 'public_navigation', 'road reference source')
        origin = road['origin_world_xy_m']
        need(isinstance(origin, (tuple, list)) and len(origin) == 2 and all(_finite(x) for x in origin)
             and _finite(road['axis_yaw_world_rad']), 'road reference geometry')
        for key in ('origin_error_bound_m', 'axis_yaw_error_bound_rad'):
            need(_finite(road[key]) and road[key] >= 0, 'road reference error bound')
        need(_sha(road['evidence_sha256']) and _sha(road['reference_sha256'])
             and road['reference_sha256'] == road_frame_hash(road), 'road reference hash')
        calibrations = settings['camera_calibrations']
        need(isinstance(calibrations, (tuple, list)) and bool(calibrations), 'camera list')
        by_id = {}
        for cal in calibrations:
            sensor = cal['sensor_id']
            need(isinstance(sensor, str) and bool(sensor) and sensor not in by_id, 'camera id')
            by_id[sensor] = cal
            k = cal['intrinsics_3x3']
            valid_k = (isinstance(k, (list, tuple)) and len(k) == 9 and all(_finite(x) for x in k)
                       and k[0] > 0 and k[4] > 0 and all(abs(k[i]-v) <= 1e-6 for i, v in ((6, 0), (7, 0), (8, 1))))
            need(valid_k, 'camera intrinsics')
            convention = cal['camera_frame_convention']
            need(cal['body_frame_convention'] == 'carla_body_forward_right_up'
                 and convention in ('carla_sensor_xyz', 'optical_right_down_forward'), 'camera frame convention')
            need(_rigid_matrix(cal['body_from_camera_4x4'], -1 if convention == 'optical_right_down_forward' else 1), 'camera extrinsics')
            need(type(cal['width']) is int and cal['width'] > 0 and type(cal['height']) is int and cal['height'] > 0, 'camera dimensions')
            distortion, coeffs = cal['distortion_model'], cal['distortion_coefficients']
            need(isinstance(coeffs, (tuple, list)) and all(_finite(x) for x in coeffs)
                 and ((distortion == 'none' and len(coeffs) == 0) or (distortion == 'opencv' and len(coeffs) in (4, 5, 8, 12, 14))), 'camera distortion')
            for key in ('intrinsic_error_bound_px', 'extrinsic_translation_error_bound_m', 'extrinsic_rotation_error_bound_rad'):
                need(_finite(cal[key]) and cal[key] >= 0, 'camera error bound')
            need(_sha(cal['sensor_spec_sha256']), 'camera sensor specification hash')
            need(isinstance(cal['calibration_version'], str) and bool(cal['calibration_version']), 'camera version')
            need(_sha(cal['calibration_sha256']) and cal['calibration_sha256'] == calibration_hash(cal), 'camera calibration hash')
            need(_sha(cal['validation_evidence_sha256']), 'camera validation evidence')
            mode = cal['projection_mode']
            need(mode in ('explicit_geometry', 'implicit_model'), 'camera projection mode')
            if mode == 'implicit_model':
                need(_sha(cal['model_camera_profile_sha256']), 'implicit camera profile')
        frames = request['frames']
        need(isinstance(frames, (list, tuple)) and bool(frames), 'visual frames')
        observed = {}
        offsets = set()
        ordering = []
        for value in frames:
            sensor, capture, available = value['sensor_id'], value['capture_frame'], value['available_frame']
            need(sensor in by_id, 'unconfigured sensor')
            if sensor not in by_id:
                continue
            cal = by_id[sensor]
            if type(capture) is not int or type(available) is not int or type(value['native_frame']) is not int:
                errors.append('camera frame types')
                continue
            ordering.append((capture, sensor))
            observed.setdefault(sensor, []).append(capture)
            offsets.add(value['native_frame']-capture)
            need(0 <= capture <= available <= frame and value['native_frame'] >= 0, 'camera timing')
            need(value['capture_time_ns'] == capture * settings['physics_step_ns'], 'camera timestamp')
            need((value['width'], value['height']) == (cal['width'], cal['height']), 'camera frame dimensions')
            need(value['calibration_sha256'] == cal['calibration_sha256'], 'camera frame calibration')
            need(_sha(value['source_bgr_sha256']), 'source BGR hash')
            rgb = value['rgb8']
            need(isinstance(rgb, bytes) and len(rgb) == cal['width'] * cal['height'] * 3, 'camera RGB bytes')
            if isinstance(rgb, bytes):
                need(_sha(value['sha256']) and hashlib.sha256(rgb).hexdigest() == value['sha256'], 'camera RGB hash')
        need(ordering == sorted(ordering), 'camera frame ordering')
        need(len(offsets) == 1, 'camera native frame alignment')
        need(set(observed) == set(by_id), 'missing configured sensor')
        ends = {max(v) for v in observed.values() if v}
        need(len(ends) == 1, 'camera cross-sensor alignment')
        if len(ends) == 1:
            last = next(iter(ends))
            need(0 <= frame-last <= settings['max_age_frames'], 'latest camera age')
            for captures in observed.values():
                need(captures == list(range(last-settings['history_samples']+1, last+1)), 'camera history')
        def check_own(own, expected_frame):
            estimate_frame, estimate_available = own['frame'], own['available_frame']
            need(own['actor_id'] == request['actor_id'], 'own actor mismatch')
            need(own['source'] == 'onboard_estimate', 'own source not onboard')
            need(own['road_frame_sha256'] == road['reference_sha256'], 'own road reference mismatch')
            need(type(estimate_frame) is int and type(estimate_available) is int and estimate_frame == expected_frame
                 and estimate_frame <= estimate_available <= frame, 'own estimate frame')
            for key in ('position_error_bound_m', 'orientation_error_bound_rad', 'speed_mps', 'speed_error_bound_mps', 'velocity_error_bound_mps'):
                need(_finite(own[key]) and own[key] >= 0, 'own error or speed unknown')
            need(_finite(own['heading_rad']) and _rigid_matrix(own['world_from_body_4x4']), 'own pose unknown')
            for key in ('position_sl_m', 'velocity_sl_mps'):
                value = own[key]
                need(isinstance(value, (tuple, list)) and len(value) == 2 and all(_finite(v) for v in value), 'own motion unknown')
            try:
                validate_own_motion(own, road)
            except ValueError:
                errors.append('own speed projection mismatch')
            matrix = own['world_from_body_4x4']
            if _rigid_matrix(matrix) and _finite(own['heading_rad']) and isinstance(own['position_sl_m'], (list, tuple)) and len(own['position_sl_m']) == 2 and all(_finite(v) for v in own['position_sl_m']):
                yaw = math.atan2(matrix[4], matrix[0])
                projected = project_road_state((matrix[3], matrix[7]), yaw, (0., 0.), origin, road['axis_yaw_world_rad'])
                need(math.dist(projected['position_sl_m'], own['position_sl_m']) <= 1e-4, 'own position frame mismatch')
                difference = (own['heading_rad']-projected['heading_rad']+math.pi) % (2*math.pi)-math.pi
                need(abs(difference) <= 1e-6, 'own heading frame mismatch')
            bounds = own['bounds_sl_m']
            need(isinstance(bounds, (tuple, list)) and len(bounds) == 4 and all(_finite(x) for x in bounds)
                 and bounds[0] < bounds[1] and bounds[2] < bounds[3], 'own bounds unknown')
            try:
                conservative_own_bounds(own, request['vehicle_geometry'], road)
            except (KeyError, ValueError):
                errors.append('own vehicle geometry mismatch')
            stamps = own['sensor_stamps']
            names = [x['sensor_id'] for x in stamps]
            need(sorted(names) == ['gps', 'imu', 'speed'], 'own sensor set')
            for stamp in stamps:
                capture, available = stamp['capture_frame'], stamp['available_frame']
                need(type(capture) is int and type(available) is int and 0 <= capture <= estimate_frame
                     and capture <= available <= estimate_available and estimate_frame-capture <= settings['max_age_frames']
                     and _sha(stamp['sha256']), 'own sensor timing')
        check_own(request['own'], frame)
        history = request['own_history']
        need(isinstance(history, (tuple, list)) and len(history) == settings['history_samples'], 'own pose history')
        if len(ends) == 1 and isinstance(history, (tuple, list)):
            last = next(iter(ends))
            expected_frames = list(range(last-settings['history_samples']+1, last+1))
            need([x['frame'] for x in history] == expected_frames, 'own pose capture alignment')
            for pose, expected_frame in zip(history, expected_frames):
                check_own(pose, expected_frame)
        route = request['route_world_xyz_m']
        need(isinstance(route, (tuple, list)) and len(route) >= 2 and all(isinstance(p, (tuple, list)) and len(p) == 3
             and all(_finite(v) for v in p) for p in route), 'route projection input')
        need(isinstance(request['road_projection_version'], str) and bool(request['road_projection_version']), 'road projection version')
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        errors.append('malformed visual request: ' + str(exc))
    return sorted(set(errors))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    args = parser.parse_args()
    errors = validate(json.loads(args.config.read_text(encoding='utf-8')))
    print(json.dumps({'status': 'failed' if errors else 'passed', 'errors': errors, 'physical_execution_enabled': False}, ensure_ascii=False, indent=2))
    return int(bool(errors))


if __name__ == '__main__':
    raise SystemExit(main())
