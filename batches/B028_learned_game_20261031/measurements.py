"""Pure measurements shared by the live recorder and independent run audit."""
import math


CONTROL_FIELDS = ('throttle', 'brake', 'steer', 'gear', 'reverse', 'hand_brake', 'manual_gear_shift')


def control_record(control):
    return {name: getattr(control, name) for name in CONTROL_FIELDS}


def physics_record(physics):
    scalar = ('mass', 'drag_coefficient', 'max_rpm', 'moi', 'clutch_strength', 'final_ratio',
              'gear_switch_time', 'damping_rate_full_throttle',
              'damping_rate_zero_throttle_clutch_engaged', 'damping_rate_zero_throttle_clutch_disengaged',
              'use_gear_autobox', 'use_sweep_wheel_collision')
    value = {name: getattr(physics, name) for name in scalar}
    value['center_of_mass'] = [getattr(physics.center_of_mass, axis) for axis in 'xyz']
    for curve in ('torque_curve', 'steering_curve'):
        value[curve] = [[point.x, point.y] for point in getattr(physics, curve)]
    value['forward_gears'] = [{name: getattr(gear, name) for name in ('ratio', 'down_ratio', 'up_ratio')}
                              for gear in physics.forward_gears]
    wheel_fields = ('tire_friction', 'damping_rate', 'max_steer_angle', 'radius', 'max_brake_torque',
                    'max_handbrake_torque', 'lat_stiff_max_load', 'lat_stiff_value', 'long_stiff_value')
    value['wheels'] = [{**{name: getattr(wheel, name) for name in wheel_fields},
                       'position': [getattr(wheel.position, axis) for axis in 'xyz']} for wheel in physics.wheels]
    return value


def route_projection(state, origin, yaw_deg):
    angle = math.radians(yaw_deg); dx, dy = [state['position_m'][i] - origin[i] for i in range(2)]
    vx, vy = state['velocity_mps'][:2]
    return {'s_m': dx * math.cos(angle) + dy * math.sin(angle),
            'lateral_m': -dx * math.sin(angle) + dy * math.cos(angle),
            'speed_mps': math.hypot(vx, vy), 'signed_speed_mps': vx * math.cos(angle) + vy * math.sin(angle)}


def sustained_start(rows, predicate, dt, window_s):
    count = round(window_s / dt)
    for i in range(len(rows) - count + 1):
        if all(predicate(row) for row in rows[i:i + count]):
            return rows[i]['time_s']
    return None


def summarize(rows, protocol, target):
    dt = protocol['simulation_dt_s']; cfg = protocol['metrics']; threshold = cfg['settling_speed_error_mps']
    steady = [r for r in rows if cfg['steady_window_s'][0] <= r['time_s'] < cfg['steady_window_s'][1]]
    moving = [r for r in rows if r['time_s'] < protocol['target_step_down_s']]
    stopping = [r for r in rows if r['time_s'] >= protocol['target_step_down_s']]
    if not steady or not moving or not stopping:
        return {'complete_windows': False, 'recorded_frames': len(rows)}
    errors = [r['projection']['speed_mps'] - target for r in steady]
    settle = sustained_start(moving, lambda r: abs(r['projection']['speed_mps'] - target) <= threshold, dt, cfg['settling_window_s'])
    stopped = sustained_start(stopping, lambda r: r['projection']['speed_mps'] <= threshold, dt, cfg['settling_window_s'])
    stop_origin = stopping[0]['projection']['s_m']; stop_s = [r['projection']['s_m'] for r in stopping]
    return {'complete_windows': True, 'recorded_frames': len(rows),
            'steady_speed_mean_mps': sum(r['projection']['speed_mps'] for r in steady) / len(steady),
            'steady_signed_error_mean_mps': sum(errors) / len(errors),
            'steady_speed_mae_mps': sum(abs(v) for v in errors) / len(errors),
            'steady_speed_rmse_mps': math.sqrt(sum(v * v for v in errors) / len(errors)),
            'moving_peak_speed_mps': max(r['projection']['speed_mps'] for r in moving),
            'overshoot_mps': max(0., max(r['projection']['speed_mps'] for r in moving) - target),
            'first_one_second_within_tolerance_s': settle,
            'first_one_second_stopped_after_step_s': None if stopped is None else stopped - protocol['target_step_down_s'],
            'stop_peak_advance_m': max(stop_s) - stop_origin, 'stop_final_advance_m': stop_s[-1] - stop_origin,
            'stop_rollback_from_peak_m': max(stop_s) - stop_s[-1],
            'stop_minimum_signed_speed_mps': min(r['projection']['signed_speed_mps'] for r in stopping),
            'final_speed_mps': rows[-1]['projection']['speed_mps'],
            'final_s_m': rows[-1]['projection']['s_m'],
            'maximum_absolute_lateral_m': max(abs(r['projection']['lateral_m']) for r in rows),
            'maximum_control_step': {key: max(abs(b['issued_control'][key] - a['issued_control'][key]) for a, b in zip(rows, rows[1:]))
                                     for key in ('throttle', 'brake', 'steer')}}
