"""Synchronous CARLA world behind the shared episode port."""
import json
import math
from itertools import combinations
from pathlib import Path
from queue import Queue, Empty

from .actor_lifecycle import capture, snapshot_membership
from .carla_support import actor_state, matching_frame, select_route
from .contracts import ActorState, CleanupReceipt, ContactEvent, ExecutionFeedback, WorldFrame
from .model_adapter import SimLingoAdapter
from .role_model_adapter import VisualRoleAdapter
from .role_vision import _select_frame_indices
from .role_vision_adapter import PureVisualModelAdapter
from .resource_cleanup import cleanup
from .scenario import overlap_area_m2

__all__ = ['CarlaAdapter']


def _hull(points):
    points = sorted(set(points))

    def half(sequence):
        result = []
        for point in sequence:
            while len(result) >= 2:
                a, b = result[-2:]
                if (b[0]-a[0])*(point[1]-a[1]) > (b[1]-a[1])*(point[0]-a[0]):
                    break
                result.pop()
            result.append(point)
        return result[:-1]

    return tuple(half(points) + half(reversed(points)))


class CarlaAdapter:
    def __init__(self, resources, clock, *, driver_view=False):
        self.resources = resources
        self.clock = clock
        self.client = None
        self.driver_view = driver_view
        self.videos = {}
        self.owned = []
        self.actors = {}
        self.pending = None
        self.contact_queue = Queue()
        self.raw_contacts = []
        self.reported_contacts = set()
        self.first_native = None
        self.native = None
        self.receipt = None
        self.model = None
        self.model_actor_id = None
        self.role_models = {}
        self.role_images = {}

    def reset(self, scene):
        import carla
        import cv2
        import numpy as np

        self.carla = carla
        self.np = np
        self.output = Path(self.resources['output'])
        self.scene = scene
        self.specs = {actor.actor_id: actor for actor in scene.actors}
        self.frame = -scene.warmup_frames
        self.dt = self.clock.physics_step_ns / 1e9
        self.client = carla.Client('127.0.0.1', self.resources['rpc_port'])
        self.client.set_timeout(120.)
        expected_version = self.resources.get('carla_version')
        if expected_version and (self.client.get_client_version() != expected_version
                                 or self.client.get_server_version() != expected_version):
            raise RuntimeError('CARLA client/server differ from configured reference version')
        existing = self.client.get_world()
        settings = existing.get_settings()
        settings.synchronous_mode = True
        settings.fixed_delta_seconds = self.dt
        settings.substepping = True
        settings.max_substep_delta_time = .01
        settings.max_substeps = 10
        existing.apply_settings(settings)
        self.world = self.client.load_world(scene.map['name'], reset_settings=False)
        self.world.set_weather(carla.WeatherParameters.ClearNoon)
        self.world.set_pedestrians_seed(self.resources['episode_seed'])
        route = select_route(self.world, scene.map, carla)
        start = route[0].transform
        self.origin = (start.location.x, start.location.y, start.location.z)
        self.yaw = math.radians(start.rotation.yaw)
        self.axes = ((math.cos(self.yaw), math.sin(self.yaw)),
                     (-math.sin(self.yaw), math.cos(self.yaw)))
        route_evidence = self._merge_route_evidence(start.rotation.yaw) if scene.public_geometry.merge is not None else None
        library = self.world.get_blueprint_library()
        ordered = sorted(scene.actors, key=lambda a: a.actor_id) if scene.family == 'merge_pedestrian' else scene.actors
        for actor in ordered:
            wheeled = actor.kind != 'pedestrian'
            if wheeled:
                blueprint = library.find(actor.blueprint if scene.family != 'pedestrian_cross' else 'vehicle.lincoln.mkz_2020')
            else:
                blueprint = (library.find(actor.blueprint) if scene.family == 'merge_pedestrian' and '*' not in actor.blueprint
                             else min(library.filter('walker.pedestrian.*'), key=lambda item: item.id))
                if blueprint.has_attribute('is_invincible'):
                    blueprint.set_attribute('is_invincible', 'false')
            s, lateral = actor.initial_state.position_sl_m
            yaw = math.degrees(self.yaw + actor.initial_state.body_heading_rad)
            transform = carla.Transform(
                self._location(s, lateral, .5 if wheeled else 1.),
                carla.Rotation(yaw=yaw),
            )
            native_actor = self.world.spawn_actor(blueprint, transform)
            self.owned.append(native_actor)
            self.actors[actor.actor_id] = native_actor
        obstacle=self.resources.get('audit_external_obstacle')
        if obstacle:
            blueprint=library.find(obstacle['blueprint'])
            position=obstacle['position_sl_m']
            transform=carla.Transform(self._location(position[0],position[1],obstacle['height_m']),
                                      carla.Rotation(yaw=math.degrees(self.yaw)))
            fixture=self.world.spawn_actor(blueprint,transform)
            self.owned.append(fixture)
            self._write('external_obstacle.json',{'actor_id':fixture.id,'blueprint':fixture.type_id,'configuration':dict(obstacle)})
        for key, actor in self.actors.items():
            sensor = self.world.spawn_actor(library.find('sensor.other.collision'),
                                            carla.Transform(), attach_to=actor)
            self.owned.append(sensor)
            sensor.listen(lambda event, key=key: self._capture_contact(key, event))
        self._send({
            key: self._control(
                'vehicle', {'brake': 1.}
            ) if spec.kind != 'pedestrian' else self._control(
                'walker', {'speed_mps': 0., 'direction_sl': (0., -1.), 'jump': False}
            )
            for key, spec in self.specs.items()
        })
        self._open_video(cv2, library, 'top', (320, 240), 95, carla.Transform(
            self._location(scene.public_geometry.conflict_s_m, 0., 29.),
            carla.Rotation(pitch=-90., yaw=start.rotation.yaw),
        ))
        if self.driver_view:
            ego_id = next(actor.actor_id for actor in scene.actors if actor.role == 'ego')
            mount = carla.Transform(carla.Location(x=.55, y=-.38, z=1.42), carla.Rotation(pitch=-3.))
            self._open_video(cv2, library, 'driver', (960, 540), 95, mount, parent=self.actors[ego_id])
        model_actor = next((actor for actor in scene.actors if actor.role == 'ego'
                            and actor.behavior.get('kind') in ('simlingo_native','simlingo_bridge')), None)
        if model_actor is not None:
            self.model_actor_id = model_actor.actor_id
            self.model = SimLingoAdapter(self.resources, self.output, self.world, self.client, route,
                                         self.actors[self.model_actor_id], self.output.name, carla, np,
                                         register_sensor=self.owned.append)
        for actor in scene.actors:
            kind=actor.behavior.get('kind')
            if kind not in ('visual_role','pure_visual_role'):
                continue
            model_config=actor.behavior['visual_model' if kind=='visual_role' else 'pure_visual_model']
            camera = model_config['camera']
            mount = carla.Transform(carla.Location(x=camera['location_m'][0],y=camera['location_m'][1],
                                                  z=camera['location_m'][2]),
                                    carla.Rotation(pitch=camera['rotation_deg'][0],
                                                   yaw=camera['rotation_deg'][1],roll=camera['rotation_deg'][2]))
            self._open_video(cv2,library,'role_'+actor.actor_id,(camera['width'],camera['height']),
                             camera['fov_deg'],mount,parent=self.actors[actor.actor_id])
            adapter=VisualRoleAdapter if kind=='visual_role' else PureVisualModelAdapter
            self.role_models[actor.actor_id] = adapter(self.resources,self.output,actor)
            self.role_images[actor.actor_id] = {}
        self.native = self.world.tick()
        self.first_native = self.native - self.frame
        evidence = {
            'map': self.world.get_map().name, 'origin_xyz_m': self.origin,
            'yaw_rad': self.yaw, 'axes': self.axes, 'first_native_frame': self.first_native,
            'client_version': self.client.get_client_version(),
            'server_version': self.client.get_server_version(),
            'actor_ids': {key: actor.id for key, actor in self.actors.items()},
            'blueprints': {key: actor.type_id for key, actor in self.actors.items()},
        }
        if route_evidence is not None:
            evidence['merge_route'] = route_evidence
        self._write('carla_world.json', evidence)
        if self.resources.get('model_input_audit'):
            self._audit_world_context(route)
        return self._read_frame()

    def _audit_world_context(self, route):
        road=self.world.get_map();samples=[]
        for s in range(0,int(self.scene.map['route_length_m'])+1,2):
            wp=road.get_waypoint(self._location(s,0.,0.),project_to_road=True,lane_type=self.carla.LaneType.Driving)
            point=wp.transform.location
            samples.append({'s_m':s,'lane_center_sl_m':self._project((point.x,point.y)),
                            'road_id':wp.road_id,'lane_id':wp.lane_id,'lane_width_m':wp.lane_width,
                            'is_junction':wp.is_junction,'yaw_deg':wp.transform.rotation.yaw})
        environment=[]
        vehicle_objects={}
        vehicle_labels=[label for label in ('Vehicles','Car','Truck','Bus','Motorcycle','Bicycle')
                        if hasattr(self.carla.CityObjectLabel,label)]
        if not vehicle_labels:
            raise RuntimeError('CARLA provides no known vehicle semantic labels for scene audit')
        for label in vehicle_labels:
            for obj in self.world.get_environment_objects(getattr(self.carla.CityObjectLabel,label)):
                vehicle_objects[obj.id]=obj
        for obj in vehicle_objects.values():
            p=obj.transform.location
            sl=self._project((p.x,p.y))
            if -15<=sl[0]<=self.scene.map['route_length_m']+15 and abs(sl[1])<=15:
                box=obj.bounding_box
                environment.append({'id':obj.id,'name':obj.name,'sl_m':sl,'position_xyz':[p.x,p.y,p.z],
                                    'box_center_xyz':[box.location.x,box.location.y,box.location.z],
                                    'box_extent_xyz':[box.extent.x,box.extent.y,box.extent.z],
                                    'box_rotation_deg':[box.rotation.pitch,box.rotation.yaw,box.rotation.roll]})
        lights=[]
        for light in self.world.get_actors().filter('traffic.traffic_light*'):
            p=light.get_transform().location;sl=self._project((p.x,p.y))
            if -20<=sl[0]<=self.scene.map['route_length_m']+20 and abs(sl[1])<=30:
                lights.append({'id':light.id,'sl_m':sl,'state':str(light.get_state())})
        walkers=[]
        for actor in self.world.get_actors().filter('walker.pedestrian.*'):
            p=actor.get_transform().location
            walkers.append({'id':actor.id,'type':actor.type_id,'sl_m':self._project((p.x,p.y))})
        semantic_people=[]
        people_labels=[label for label in ('Pedestrians','Rider') if hasattr(self.carla.CityObjectLabel,label)]
        if 'Pedestrians' not in people_labels:
            raise RuntimeError('CARLA provides no pedestrian semantic label for scene audit')
        for label in people_labels:
            for obj in self.world.get_environment_objects(getattr(self.carla.CityObjectLabel,label)):
                p=obj.transform.location
                semantic_people.append({'id':obj.id,'type':label,'name':obj.name,'sl_m':self._project((p.x,p.y))})
        self._write('model_input_audit_world.json',{'lane_samples':samples,'environment_vehicles':environment,
            'traffic_lights':lights,'all_world_walkers':walkers,'environment_people':semantic_people,
            'owned_actor_ids':{k:a.id for k,a in self.actors.items()},
            'semantic_labels':{'vehicles':vehicle_labels,'people':people_labels},
            'client_version':self.client.get_client_version(),'server_version':self.client.get_server_version()})

    def model_control(self, actor_id, frame):
        if self.model is None or actor_id != self.model_actor_id or frame != self.frame or frame < 0:
            raise RuntimeError('SimLingo requested outside its current actor frame')
        snapshot = self.world.get_snapshot()
        if snapshot.frame != self.native:
            raise RuntimeError('SimLingo input world frame differs from the shared frame')
        control, proposal, prediction, image, elapsed = self.model.step(
            self.native, snapshot.timestamp.elapsed_seconds, self.resources.get('sensor_timeout_s', 25.),
            native_control=True)
        evidence = {'sensor_native_frame': self.native, 'sensor_ids': sorted(self.model.buffers),
                    'inference_ms': elapsed, 'model_speed_proposal_mps': proposal, 'model_prediction': prediction}
        if self.model.last_audit_receipt is not None:evidence['model_input_audit']=self.model.last_audit_receipt
        if self.resources.get('export_model_rgb', False):
            import cv2
            import hashlib
            folder = self.output/'model_inputs'/actor_id
            folder.mkdir(parents=True,exist_ok=True)
            file = folder/f'{frame:06d}.png'
            if not cv2.imwrite(str(file),image):
                raise RuntimeError('Could not export the actual SimLingo input image')
            evidence.update(input_image=str(file.relative_to(self.output)),
                            input_image_sha256=hashlib.sha256(file.read_bytes()).hexdigest())
        return control, evidence

    def role_decision(self, request):
        if (request.actor_id not in self.role_models or request.frame != self.frame
                or not request.observed_frame <= request.available_frame <= self.frame):
            raise RuntimeError('Role model requested outside its authorized actor frame')
        cache = self.role_images[request.actor_id]
        if request.observed_frame not in cache:
            raise RuntimeError('Delivered role observation has no matching camera frame')
        native, pixels = cache[request.observed_frame]
        if native != self.first_native+request.observed_frame:
            raise RuntimeError('Role camera native frame differs from observation time')
        return self.role_models[request.actor_id].decide(request,pixels,native)

    def pure_visual_decision(self,request):
        if (request.actor_id not in self.role_models or request.frame!=self.frame
                or self.specs[request.actor_id].behavior.get('kind')!='pure_visual_role'):
            raise RuntimeError('Pure visual request outside its own actor frame')
        cache=self.role_images[request.actor_id]
        frames=[]
        for frame in _select_frame_indices(request,cache):
            native,pixels=cache[frame]
            if native!=self.first_native+frame:
                raise RuntimeError('Pure visual camera native frame mismatch')
            frames.append((frame,native,pixels))
        return self.role_models[request.actor_id].decide(request,tuple(frames))

    def _open_video(self, cv2, library, name, size, fov, transform, parent=None):
        blueprint = library.find('sensor.camera.rgb')
        for key, value in {'image_size_x': size[0], 'image_size_y': size[1], 'fov': fov, 'sensor_tick': 0}.items():
            blueprint.set_attribute(key, str(value))
        attachment = {} if parent is None else {'attach_to': parent, 'attachment_type': self.carla.AttachmentType.Rigid}
        camera = self.world.spawn_actor(blueprint, transform, **attachment)
        self.owned.append(camera)
        images = Queue()
        camera.listen(images.put)
        filename = name+'.mp4'
        writer = cv2.VideoWriter(str(self.output/filename), cv2.VideoWriter_fourcc(*'mp4v'), 1/self.dt, size)
        if not writer.isOpened():
            writer.release()
            raise RuntimeError(f'CARLA video writer unavailable: {filename}')
        evidence = {'file': filename, 'size_px': size, 'fov_deg': fov, 'fps': 1/self.dt,
                    'camera_actor_id': camera.id, 'parent_actor_id': None if parent is None else parent.id,
                    'location_m': [transform.location.x, transform.location.y, transform.location.z],
                    'rotation_deg': [transform.rotation.pitch, transform.rotation.yaw, transform.rotation.roll],
                    'frames': 0, 'first_native_frame': None, 'last_native_frame': None}
        self.videos[name] = (images, writer, evidence)

    def _merge_route_evidence(self, yaw_deg):
        cfg = self.scene.map
        origin_error = math.dist(self.origin[:2], cfg['expected_route_origin_xy_m'])
        yaw_error = abs((yaw_deg-cfg['expected_route_yaw_deg']+180.)%360.-180.)
        if origin_error > cfg['route_origin_tolerance_m'] or yaw_error > cfg['route_yaw_tolerance_deg']:
            raise ValueError(f'merge route signature differs: origin={self.origin}, yaw={yaw_deg}')
        road = self.world.get_map()
        geometry = self.scene.public_geometry.merge
        samples = []
        for s in cfg['lane_check_s_m']:
            for lane in (geometry.source_lane_l_m, geometry.target_lane_l_m):
                wp = road.get_waypoint(self._location(s, lane, 0.), project_to_road=True,
                                       lane_type=self.carla.LaneType.Driving)
                p = wp.transform.location
                projected = self._project((p.x, p.y))
                if abs(projected[1]-lane) > cfg['lane_center_tolerance_m']:
                    raise ValueError(f'merge route lane center differs at {s}: requested={lane}, actual={projected[1]}')
                samples.append({'s_m': s, 'requested_l_m': lane, 'lane_center_sl_m': projected,
                                'road_id': wp.road_id, 'lane_id': wp.lane_id})
        return {'origin_error_m': origin_error, 'yaw_error_deg': yaw_error, 'lane_samples': samples}

    def _write(self, name, data):
        (self.output / name).write_text(json.dumps(data, indent=2, allow_nan=False) + '\n',
                                        encoding='utf-8')

    def _location(self, s, lateral, height):
        x, y = self._to_world((s, lateral))
        return self.carla.Location(x=self.origin[0]+x, y=self.origin[1]+y,
                                   z=self.origin[2]+height)

    def _to_world(self, vector):
        return tuple(vector[0]*self.axes[0][i] + vector[1]*self.axes[1][i] for i in range(2))

    def _to_road(self, vector):
        return tuple(vector[0]*axis[0] + vector[1]*axis[1] for axis in self.axes)

    def _project(self, point):
        return self._to_road((point[0]-self.origin[0], point[1]-self.origin[1]))

    def _control(self, kind, values):
        if kind == 'vehicle':
            return self.carla.VehicleControl(**dict(values))
        if kind == 'walker':
            x, y = self._to_world(values['direction_sl'])
            return self.carla.WalkerControl(
                direction=self.carla.Vector3D(x=x, y=y, z=0.),
                speed=values['speed_mps'], jump=values['jump'],
            )
        raise ValueError(f'Unsupported CARLA control {kind}')

    def _send(self, controls):
        batch = []
        for key, control in controls.items():
            kind = self.specs[key].kind
            command = (self.carla.command.ApplyVehicleControl if kind != 'pedestrian'
                       else self.carla.command.ApplyWalkerControl)
            batch.append(command(self.actors[key].id, control))
        responses = self.client.apply_batch_sync(batch, False)
        if len(responses) != len(batch):
            raise RuntimeError('CARLA batch acknowledgement count mismatch')
        for key, response in zip(controls, responses):
            if response.error or response.actor_id != self.actors[key].id:
                raise RuntimeError(f'CARLA control acknowledgement {key}: {response.error}')

    def apply_batch(self, commands):
        keys = {command.actor_id for command in commands}
        if self.pending is not None or keys != self.actors.keys() or len(commands) != len(keys):
            raise ValueError('One CARLA command per live actor per frame required')
        controls = {}
        for command in commands:
            if command.issued_frame != self.frame or command.apply_frame != self.frame + 1:
                raise ValueError('CARLA control frame mismatch')
            expected = 'vehicle' if self.specs[command.actor_id].kind != 'pedestrian' else 'walker'
            if command.control_type != expected:
                raise ValueError(f'Expected {expected} control for {command.actor_id}')
            controls[command.actor_id] = self._control(expected, command.control_values)
        self._send(controls)
        self.pending = {command.actor_id: command for command in commands}

    def tick(self):
        if self.frame >= 0 and self.pending is None:
            raise RuntimeError('Formal CARLA tick requires a full control batch')
        native = self.world.tick()
        if native != self.native + 1:
            raise RuntimeError(f'CARLA frame gap: {self.native} → {native}')
        self.native = native
        self.frame += 1
        result = self._read_frame()
        self.pending = None
        return result

    def _read_control(self, key, command):
        measured = self.actors[key].get_control()
        expected = command.control_values
        if command.control_type == 'vehicle':
            actual = {name: getattr(measured, name) for name in expected}
        else:
            direction = self._to_road((measured.direction.x, measured.direction.y))
            heading = expected['heading_rad']
            heading += math.remainder(math.atan2(direction[1], direction[0])-heading, 2*math.pi)
            actual = {'speed_mps': measured.speed, 'heading_rad': heading,
                      'direction_sl': direction, 'jump': measured.jump}
        for name, value in expected.items():
            if name == 'gear' and not expected.get('manual_gear_shift', False):
                continue
            observed = actual[name]
            if isinstance(value, tuple):
                match = all(abs(a-b) <= 1e-5 for a, b in zip(value, observed))
            else:
                match = observed == value if isinstance(value, bool) else abs(observed-value) <= 1e-5
            if not match:
                raise RuntimeError(f'CARLA readback frame {self.frame}, {key}.{name}: '
                                   f'expected {value}, observed {observed}')
        return actual

    def _capture_contact(self, key, event):
        impulse = event.normal_impulse
        self.contact_queue.put({
            'observer': key, 'native_frame': event.frame, 'other_id': event.other_actor.id,
            'other_type': event.other_actor.type_id, 'impulse_xyz': [impulse.x, impulse.y, impulse.z],
        })

    def _contacts(self, *, closing=False):
        events = []
        ids = {actor.id: key for key, actor in self.actors.items()}
        while True:
            try:
                raw = self.contact_queue.get_nowait()
            except Empty:
                return events
            raw['available_native_frame'] = self.native
            self.raw_contacts.append(raw)
            other = ids.get(raw['other_id'])
            native = raw['native_frame']
            if self.first_native is None or native < self.first_native:
                continue
            pair = tuple(sorted((raw['observer'], other))) if other is not None else (raw['observer'],)
            identity = ((pair,native) if other is not None else ('environment',raw['observer'],native,raw['other_id'],raw['other_type']))
            if identity not in self.reported_contacts:
                self.reported_contacts.add(identity)
                events.append(ContactEvent(native-self.first_native, pair, 'contact',
                                           dict(raw, closing=closing,scope='participants' if other is not None else 'environment')))

    def _read_frame(self):
        timeout = self.resources.get('sensor_timeout_s', 25.)
        images = {name: matching_frame(queue, self.native, timeout) for name, (queue, _, _) in self.videos.items()}
        snapshot = self.world.get_snapshot()
        if snapshot.frame != self.native or any(image.frame != self.native or
                abs(image.timestamp-snapshot.timestamp.elapsed_seconds) > 1e-6 for image in images.values()):
            raise RuntimeError('CARLA camera and world snapshots disagree')
        if self.model is not None and self.frame < 0:
            self.model.flush()
        for actor_id, cache in self.role_images.items():
            image = images['role_'+actor_id]
            bgra = self.np.frombuffer(image.raw_data,dtype=self.np.uint8).reshape(image.height,image.width,4)
            cache[self.frame] = (image.frame,self.np.ascontiguousarray(bgra[:,:,:3][:,:,::-1]))
            spec=self.specs[actor_id]
            if spec.behavior.get('kind')=='pure_visual_role':
                config=spec.behavior['pure_visual_model']
                oldest=self.frame-config['history_frames']-config['max_attention_lag_frames']-2
            else:
                oldest = self.frame-spec.observation.delay_frames-2
            for key in tuple(cache):
                if key < oldest:
                    del cache[key]
        raw, availability = capture(self.actors, actor_state, snapshot_membership(snapshot, self.actors))
        if raw.keys() != self.actors.keys():
            raise RuntimeError(f'CARLA actor feedback unavailable: {availability}')
        actors = {}
        feedback = {}
        for key, item in raw.items():
            velocity = self._to_road(item['velocity_mps'])
            speed = math.hypot(*velocity)
            heading = math.remainder(math.radians(item['rotation_deg'][2])-self.yaw, 2*math.pi)
            motion = (math.atan2(velocity[1], velocity[0])
                      if speed >= self.specs[key].motion.motion_heading_min_speed_mps else None)
            box = _hull(self._project(vertex) for vertex in item['bounding_box_world_vertices_m'])
            actors[key] = ActorState(key, self._project(item['position_m']), velocity, heading, motion, box)
            command = self.pending.get(key) if self.pending else None
            values = self._read_control(key, command) if command else {}
            reference = command.saturation.get('reference_speed_mps') if command else None
            tracking = {'speed_mps': speed-reference} if reference is not None else {}
            feedback[key] = ExecutionFeedback(key, self.frame, actors[key],
                                              command.command_id if command else None, values, tracking)
        events = self._contacts()
        for first, second in combinations(actors.values(), 2):
            area = overlap_area_m2(first.box_vertices_sl_m, second.box_vertices_sl_m)
            if area > 1e-10:
                events.append(ContactEvent(self.frame, (first.actor_id, second.actor_id),
                                           'overlap', {'area_m2': area, 'backend': 'carla'}))
        if self.frame >= 0:
            for name, image in images.items():
                _, writer, evidence = self.videos[name]
                pixels = self.np.frombuffer(image.raw_data, dtype=self.np.uint8)
                writer.write(self.np.ascontiguousarray(pixels.reshape(image.height, image.width, 4)[:, :, :3]))
                if evidence['frames'] == 0:
                    evidence['first_native_frame'] = image.frame
                evidence['last_native_frame'] = image.frame
                evidence['frames'] += 1
        return WorldFrame('unbound', self.frame, self.native, self.frame*self.clock.physics_step_ns,
                          actors, feedback, tuple(events))

    def close(self):
        if self.receipt is not None:
            return self.receipt
        for _, writer, _ in self.videos.values():
            writer.release()
        if 'driver' in self.videos:
            self._write('driver_view.json', {name: video[2] for name, video in self.videos.items()})
        ids = tuple(str(actor.id) for actor in self.owned)
        errors = []
        destroyed = ()
        if self.client is not None and self.owned:
            record = cleanup(self.client, self.carla, self.owned)
            errors.extend(str(error) for error in record['errors'])
            # The synchronous client actor list still reflects the last tick.
            # A second destroy RPC checks the server registry without ticking.
            self.client.set_timeout(10.)
            responses = self.client.apply_batch_sync(
                [self.carla.command.DestroyActor(actor.id) for actor in self.owned], False)
            verification = {key: response.error for key, response in zip(ids, responses)}
            remaining = {key for key in ids
                         if verification.get(key) != 'unable to destroy actor: not found'}
            if remaining:
                errors.append(f'Owned actor absence unconfirmed: {sorted(remaining)}')
            destroyed = tuple(key for key in ids if key not in remaining)
            if self._contacts(closing=True):
                errors.append('Undelivered formal contact at cleanup')
            self._write('carla_cleanup.json', dict(record, remaining_actor_ids=sorted(remaining),
                                                   absence_rpc=verification,
                                                   collision_callbacks=self.raw_contacts))
        if self.model is not None:
            self.model.release_model()
            self.model = None
        for model in self.role_models.values():
            model.release_model()
        self.role_models.clear()
        self.role_images.clear()
        self.receipt = CleanupReceipt(ids, destroyed, tuple(errors), 0)
        return self.receipt
