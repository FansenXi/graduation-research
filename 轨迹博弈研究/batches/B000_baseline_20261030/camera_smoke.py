"""Check real CARLA RGB delivery before evaluating any driving policy."""
from __future__ import annotations
import argparse
import json
import queue
import sys
import time
import traceback
from pathlib import Path


def run(config, out):
    sys.path.insert(0, config['carla_python'])
    import carla
    import numpy as np
    from PIL import Image

    client = carla.Client('127.0.0.1', config['rpc_port'])
    client.set_timeout(config['server_ready_timeout_s'])
    world = client.get_world()
    original = world.get_settings()
    result = {
        'client_version': client.get_client_version(),
        'server_version': client.get_server_version(),
        'map': world.get_map().name,
        'available_maps': client.get_available_maps(),
        'original_settings': str(original),
        'frames': [],
    }
    owned = []
    sensor = None
    try:
        settings = world.get_settings()
        settings.synchronous_mode = False
        settings.no_rendering_mode = False
        settings.fixed_delta_seconds = None
        world.apply_settings(settings)
        world.set_weather(carla.WeatherParameters.ClearNoon)
        lib = world.get_blueprint_library()
        vehicle_bp = lib.find('vehicle.tesla.model3')
        vehicle_bp.set_attribute('role_name', 'trajectory_game_smoke')
        ego = None
        for transform in world.get_map().get_spawn_points()[:30]:
            ego = world.try_spawn_actor(vehicle_bp, transform)
            if ego is not None:
                break
        if ego is None:
            raise RuntimeError('No free ego spawn point')
        owned.append(ego)
        ego.apply_control(carla.VehicleControl(brake=1.0))
        camera_bp = lib.find('sensor.camera.rgb')
        width, height = config['smoke_image_size']
        for key, value in {'image_size_x': width, 'image_size_y': height,
                           'fov': 100, 'sensor_tick': 0,
                           'enable_postprocess_effects': 'false'}.items():
            camera_bp.set_attribute(key, str(value))
        sensor = world.spawn_actor(camera_bp,
            carla.Transform(carla.Location(x=1.6, z=1.7)), attach_to=ego)
        owned.append(sensor)
        images = queue.Queue()
        sensor.listen(images.put)
        (out / 'progress.json').write_text(json.dumps({
            'stage': 'waiting_for_async_rgb', 'sensor_id': sensor.id,
            'is_listening': sensor.is_listening(), 'settings': str(world.get_settings())}))
        deadline = time.monotonic() + config['sensor_timeout_s']
        while len(result['frames']) < 3 and time.monotonic() < deadline:
            try:
                im = images.get(timeout=min(2, max(.05, deadline-time.monotonic())))
            except queue.Empty:
                continue
            arr = np.frombuffer(im.raw_data, dtype=np.uint8).reshape(im.height, im.width, 4)
            rgb = arr[:, :, :3][:, :, ::-1].copy()
            Image.fromarray(rgb).save(out / f'async_{im.frame}.png')
            result['frames'].append({'mode': 'async', 'frame': im.frame,
                'timestamp': im.timestamp, 'shape': list(rgb.shape),
                'std': float(rgb.std()), 'min': int(rgb.min()), 'max': int(rgb.max())})
        if len(result['frames']) < 3:
            raise RuntimeError('RGB callback timeout in asynchronous mode')
        settings = world.get_settings()
        settings.synchronous_mode = True
        settings.fixed_delta_seconds = config['simulation_dt_s']
        settings.substepping = True
        settings.max_substep_delta_time = .01
        settings.max_substeps = 10
        world.apply_settings(settings)
        # Advance the render pipeline before asking it for a matching RGB frame.
        for _ in range(5):
            world.tick(20)
        while not images.empty():
            images.get_nowait()
        for _ in range(3):
            target = world.tick(20)
            deadline = time.monotonic() + config['sensor_timeout_s']
            received = None
            while time.monotonic() < deadline:
                try:
                    im = images.get(timeout=min(2, max(.05, deadline-time.monotonic())))
                except queue.Empty:
                    continue
                if im.frame == target:
                    received = im
                    break
                if im.frame > target:
                    raise RuntimeError(f'RGB frame {im.frame} advanced beyond world {target}')
            if received is None:
                raise RuntimeError(f'RGB callback timeout in synchronous mode, frame {target}')
            rgb = np.frombuffer(received.raw_data, np.uint8).reshape(height, width, 4)[:, :, :3][:, :, ::-1].copy()
            Image.fromarray(rgb).save(out / f'sync_{target}.png')
            result['frames'].append({'mode': 'sync', 'frame': target,
                'timestamp': received.timestamp, 'std': float(rgb.std())})
        result['passed'] = all(x['std'] > 1 for x in result['frames'])
        if not result['passed']:
            raise RuntimeError('RGB output is effectively uniform')
        return result
    finally:
        if sensor is not None and sensor.is_listening():
            sensor.stop()
        client.apply_batch([carla.command.DestroyActor(actor.id) for actor in reversed(owned)])
        world.apply_settings(original)
        (out / 'result.json').write_text(json.dumps(result, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    try:
        result = run(json.loads(args.config.read_text()), args.out)
        print(json.dumps(result), flush=True)
    except Exception:
        (args.out / 'error.txt').write_text(traceback.format_exc())
        raise


if __name__ == '__main__':
    main()
