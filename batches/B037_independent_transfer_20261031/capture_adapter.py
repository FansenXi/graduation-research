"""Frame-matched RGB evidence for fixed-action physical response checks."""
import queue
from trajectory_game.carla_support import matching_frame
from trajectory_game.resource_cleanup import cleanup


class CaptureAdapter:
    def __init__(self, cfg, out, world, client, route, ego, episode_id, carla, np):
        self.np = np; self.carla = carla; self.owned = []; self.buffer = queue.Queue()
        self.camera_spec = {'width': 1024, 'height': 512, 'fov': 110., 'x': -1.5, 'y': 0., 'z': 2.}
        self.specifications = [{'type': 'sensor.camera.rgb', 'id': 'rgb', **self.camera_spec}]
        blueprint = world.get_blueprint_library().find('sensor.camera.rgb')
        for key, value in [('image_size_x', 1024), ('image_size_y', 512), ('fov', 110), ('sensor_tick', 0), ('lens_k', 0), ('lens_kcube', 0)]:
            blueprint.set_attribute(key, str(value))
        camera = world.spawn_actor(blueprint, carla.Transform(carla.Location(x=-1.5, y=0., z=2.)), attach_to=ego)
        self.owned.append(camera); camera.listen(self.buffer.put); self.last_sensor_metadata = None

    def flush(self):
        while True:
            try: self.buffer.get_nowait()
            except queue.Empty: break

    def step(self, frame, timestamp, timeout):
        image = matching_frame(self.buffer, frame, timeout)
        if abs(image.timestamp-timestamp) > 1e-6:
            raise RuntimeError('RGB timestamp differs from measured physical frame')
        self.last_sensor_metadata = {'rgb': {'frame': image.frame, 'timestamp': image.timestamp}}
        array = self.np.frombuffer(image.raw_data, self.np.uint8).reshape(512, 1024, 4)[:, :, :3]
        return None, None, None, array, 0.

    def close(self, client):
        self.cleanup_receipt = cleanup(client, self.carla, self.owned)
        if self.cleanup_receipt['status'] != 'passed':
            raise RuntimeError('Response-check RGB cleanup failed')
