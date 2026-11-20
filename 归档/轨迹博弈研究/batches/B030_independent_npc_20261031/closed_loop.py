"""Eight independent-NPC CARLA reference profiles with acknowledged controls and physical telemetry."""
import argparse
import itertools
import json
import math
from pathlib import Path
import queue
import sys
import time
import traceback
from trajectory_game.carla_support import select_route, actor_state, matching_frame
from trajectory_game.actor_lifecycle import drain_events
from trajectory_game.resource_cleanup import cleanup
from trajectory_game.response_rules import target_heading_deg, vehicle_control
from speed_control import Settings, SpeedController
from measurements import control_record, physics_record, route_projection
from calibration_reference import Reference, summarize
from control_delivery import apply_controls


def atomic_json(path, value):
    temp = path.with_suffix('.tmp'); temp.write_text(json.dumps(value, indent=2, allow_nan=False)); temp.replace(path)


def validate(p, dt):
    if dt != .05 or p['simulation_dt_s'] != dt or p['model_inference'] is not False:
        raise ValueError('Twenty Hz physical calibration required')
    if p['controllers'] != ['p_hold', 'pi_hold'] or [x['id'] for x in p['profiles']] != ['step15','step30','idm_free','idm_stop']:
        raise ValueError('Registered NPC controller/reference grid required')
    if p['expected_episodes'] != 8 or p['warmup_frames'] != 60 or p['duration_s'] != 16. or p['target_step_down_s'] != 12.:
        raise ValueError('Registered physical windows required')
    if p['route_length_m'] != 80. or p['route_index'] != 0 or p['vehicle_type'] != 'vehicle.tesla.model3':
        raise ValueError('Registered NPC physical fixture required')
    if not p['record_vehicle_physics'] or not p['record_applied_gear_and_acceleration'] or p['video_stride_frames'] != 4:
        raise ValueError('Physical evidence required')
    Settings(**{k:v for k,v in p['controller'].items() if k!='anti_windup'})
    for profile in p['profiles']:
        if profile['kind'] not in ['step','idm'] or not 0 < profile['maximum_speed_mps'] <= 3.:
            raise ValueError('Invalid NPC calibration profile')
        Reference(profile,p)


def episode(cfg, p, mode, profile, out, client, world, carla, np, cv2):
    out.mkdir(exist_ok=False); owned = []; rows = []; rows_file = writer = None; events = {'ego': []}
    target = profile['maximum_speed_mps']; reference = Reference(profile,p)
    result = {'controller': mode, 'target_speed_mps': target, 'profile_id': profile['id'], 'status': 'initializing', 'model_inference': False}
    dt = p['simulation_dt_s']; start = select_route(world, p, carla)[0].transform
    origin = [start.location.x, start.location.y]; yaw = start.rotation.yaw; setup_receipts = []
    previous = {'steer': 0., 'throttle': 0., 'brake': 1.}; started = time.monotonic()
    def deliver(ego, command):
        receipt = apply_controls(client, carla, {'ego': ego}, {'ego': command})
        if receipt['status'] != 'passed':
            atomic_json(out / 'control_delivery_failure.json', receipt); raise RuntimeError('Control delivery failed')
        return receipt
    try:
        lib = world.get_blueprint_library(); bp = lib.find(p['vehicle_type']); bp.set_attribute('role_name', 'hero')
        pose = carla.Transform(carla.Location(x=start.location.x, y=start.location.y, z=start.location.z + .5), start.rotation)
        ego = world.spawn_actor(bp, pose); owned.append(ego); setup_receipts.append(deliver(ego, previous))
        sensor = world.spawn_actor(lib.find('sensor.other.collision'), carla.Transform(), attach_to=ego); owned.append(sensor)
        def contact(event):
            events['ego'].append({'frame': event.frame, 'other_id': event.other_actor.id, 'other_type': event.other_actor.type_id,
                                  'impulse': [event.normal_impulse.x, event.normal_impulse.y, event.normal_impulse.z]})
        sensor.listen(contact)
        bp = lib.find('sensor.camera.rgb'); width, height = p['image_size']
        for key, value in [('image_size_x', width), ('image_size_y', height), ('fov', p['fov_deg']), ('sensor_tick', 0), ('lens_k', 0), ('lens_kcube', 0)]:
            bp.set_attribute(key, str(value))
        offset = p['camera_location_m']; camera = world.spawn_actor(bp, carla.Transform(carla.Location(x=offset[0], y=offset[1], z=offset[2])), attach_to=ego)
        owned.append(camera); buffer = queue.Queue(); camera.listen(buffer.put); preparation = []
        for step in range(p['warmup_frames']):
            frame = world.tick(30); image = matching_frame(buffer, frame, cfg['sensor_timeout_s']); state = actor_state(ego)
            preparation.append({'step': step, 'frame': frame, 'state': state, 'applied_control': control_record(ego.get_control()),
                                'speed_mps': math.sqrt(sum(v * v for v in state['velocity_mps'])), 'sensor_frame': image.frame})
        atomic_json(out / 'warmup.json', {'frames': preparation, 'control_receipts': setup_receipts, 'collision_events': events['ego']})
        if events['ego'] or max(r['speed_mps'] for r in preparation[-5:]) > .05:
            raise RuntimeError('Vehicle warmup did not settle without contact')
        atomic_json(out / 'vehicle_physics.json', physics_record(ego.get_physics_control()))
        atomic_json(out / 'initial_state.json', {'state': actor_state(ego), 'route_start': origin, 'road_yaw_deg': yaw,
                                               'route_start_z_m': start.location.z, 'protocol': p,
                                               'ego_actor_id': ego.id, 'camera_actor_id': camera.id, 'collision_sensor_id': sensor.id,
                                               'vehicle_bounding_box_extent_m': [ego.bounding_box.extent.x, ego.bounding_box.extent.y, ego.bounding_box.extent.z]})
        controller = SpeedController(mode, Settings(**{k: v for k, v in p['controller'].items() if k != 'anti_windup'}))
        writer = cv2.VideoWriter(str(out / 'rgb.mp4'), cv2.VideoWriter_fourcc(*'mp4v'), 1. / dt / p['video_stride_frames'], (width, height))
        if not writer.isOpened(): raise RuntimeError('Evidence video did not open')
        rows_file = (out / 'frames.jsonl').open('w'); started = time.monotonic(); status = 'completed'
        for step in range(round(p['duration_s'] / dt)):
            frame = world.tick(30); image = matching_frame(buffer, frame, cfg['sensor_timeout_s']); snapshot = world.get_snapshot()
            if snapshot.frame != frame or snapshot.find(ego.id) is None: raise RuntimeError('Ego missing from physical frame')
            state = actor_state(ego); projection = route_projection(state, origin, yaw); applied = control_record(ego.get_control())
            if max(abs(applied[key] - previous[key]) for key in previous) > 1e-5:
                atomic_json(out / 'control_readback_failure.json', {'frame': frame, 'applied': applied, 'expected': previous})
                raise RuntimeError('Applied control differs from previous acknowledged command')
            t = step * dt; requested, reference_state = reference.advance(step, projection['speed_mps'], projection['s_m'], ego.bounding_box.extent.x)
            physical_front = max((v[0]-origin[0])*math.cos(math.radians(yaw))+(v[1]-origin[1])*math.sin(math.radians(yaw)) for v in state['bounding_box_world_vertices_m'])
            reference_state['physical_bumper_gap_m'] = None if profile['virtual_stop_s_m'] is None else profile['virtual_stop_s_m']-physical_front
            command, controller_state = controller.advance(projection['speed_mps'], requested, dt)
            heading = target_heading_deg(projection['s_m'], projection['lateral_m'], projection['s_m'] + 6., 0., yaw)
            command['steer'] = vehicle_control(projection['speed_mps'], requested, state['rotation_deg'][2], heading)['steer']
            acceleration = ego.get_acceleration(); receipt = deliver(ego, command)
            array = np.frombuffer(image.raw_data, np.uint8).reshape(height, width, 4)
            if step % p['video_stride_frames'] == 0: writer.write(array[:, :, :3])
            if step in (0, round(p['target_step_down_s'] / dt), round(p['duration_s'] / dt) - 1):
                if not cv2.imwrite(str(out / ('rgb_step_' + str(step) + '.png')), array[:, :, :3]): raise RuntimeError('RGB save failed')
            row = {'step': step, 'frame': frame, 'time_s': t, 'world_elapsed_seconds': snapshot.timestamp.elapsed_seconds,
                   'sensor_frame': image.frame, 'sensor_timestamp': image.timestamp, 'state': state, 'projection': projection,
                   'world_acceleration_mps2': [acceleration.x, acceleration.y, acceleration.z],
                   'applied_control': applied, 'issued_control': command, 'controller_state': controller_state,
                   'target_speed_mps': requested, 'reference_state': reference_state, 'control_delivery': receipt, 'action_applies_from_frame': frame + 1,
                   'collisions': list(events['ego'])}
            if step == round(p['duration_s'] / dt) - 1:
                row['final_contact_drain'] = drain_events(events, lambda e: any(e.values()), .5)
                row['collisions'] = row['final_contact_drain']['events']['ego']
            rows_file.write(json.dumps(row, allow_nan=False) + '\n'); rows_file.flush(); rows.append(row); previous = command
            if step % 20 == 0: atomic_json(out / 'progress.json', {'stage': 'running', 'step': step, 'time_s': t, 'speed_mps': projection['speed_mps']})
            if row['collisions']: status = 'collision'; break
            if abs(projection['lateral_m']) > p['metrics']['maximum_lateral_m']: status = 'offroad'; break
            if projection['s_m'] > p['route_length_m'] - 5.: status = 'route_exit'; break
            if time.monotonic() - started > p['timeout_wall_s']: status = 'wall_timeout'; break
        result.update(status=status, steps=len(rows), simulation_duration_s=len(rows) * dt, wall_duration_s=time.monotonic() - started,
                      metrics=summarize(rows, p, profile), collision_events=rows[-1]['collisions'] if rows else [])
    except Exception:
        result.update(status='infrastructure_failure', error=traceback.format_exc()); raise
    finally:
        primary_error = sys.exc_info()[0] is not None
        if rows_file is not None: rows_file.close()
        if writer is not None: writer.release()
        atomic_json(out / 'summary.json', result); receipt = cleanup(client, carla, owned)
        atomic_json(out / 'cleanup_receipt.json', receipt); result['resource_cleanup'] = receipt; atomic_json(out / 'summary.json', result)
        atomic_json(out / 'progress.json', {'stage': result['status'], 'steps': len(rows)})
        if receipt['status'] != 'passed' and not primary_error: raise RuntimeError('Cleanup failed')
    return result


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--config', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); cfg = json.loads(args.config.read_text()); p = cfg['baseline_protocol']; validate(p, cfg['simulation_dt_s']); sys.path.insert(0, cfg['carla_python'])
    import carla
    import numpy as np
    import cv2
    client = carla.Client('127.0.0.1', cfg['rpc_port']); client.set_timeout(120); world = client.get_world()
    if not world.get_map().name.endswith(p['map_suffix']): raise RuntimeError('Unexpected map')
    original = world.get_settings(); settings = world.get_settings(); settings.synchronous_mode = True; settings.fixed_delta_seconds = p['simulation_dt_s']
    settings.no_rendering_mode = False; settings.substepping = True; settings.max_substep_delta_time = .01; settings.max_substeps = 10
    world.apply_settings(settings); world.set_weather(carla.WeatherParameters.ClearNoon)
    atomic_json(args.out / 'runtime_versions.json', {'python': sys.version, 'carla_client': client.get_client_version(), 'carla_server': client.get_server_version(),
                                                   'numpy': np.__version__, 'opencv': cv2.__version__, 'model_inference': False,
                                                   'gear_field_source': 'Vehicle.get_control().gear'})
    results = []; atomic_json(args.out / 'pilot_summary.json', {'episodes': results, 'completed': 0, 'expected': p['expected_episodes']})
    try:
        for mode, profile in itertools.product(p['controllers'], p['profiles']):
            name = 'NPC_tracking_' + mode + '_' + profile['id']
            result = episode(cfg, p, mode, profile, args.out / name, client, world, carla, np, cv2); result['episode_id'] = name
            atomic_json(args.out / name / 'summary.json', result); results.append(result)
            atomic_json(args.out / 'pilot_summary.json', {'episodes': results, 'completed': len(results), 'expected': p['expected_episodes']})
    finally:
        world.apply_settings(original)


if __name__ == '__main__': main()
