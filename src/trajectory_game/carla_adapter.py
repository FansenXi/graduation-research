"""Synchronous CARLA world behind the shared episode port."""
import json
import hashlib
import inspect
import math
from dataclasses import replace
from itertools import combinations
from pathlib import Path
from queue import Queue, Empty

from .actor_lifecycle import capture, snapshot_membership
from .carla_support import actor_state, matching_frame, select_route
from .contracts import (ActorState, CleanupReceipt, ContactEvent, ExecutionFeedback, WorldFrame,
                        ControlReadbackCapture, SensorAvailabilityCapture, EncodedVehicleControl,
                        ControlApplicationConfirmation, RecoveryControlReadback, _RECOVERY_VEHICLE_FIELDS,
                        _recovery_canonical_sha256, _validate_recovery_batch_anchor, _validate_recovery_control_link)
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


def _supports_availability_frames(model):
    try:
        parameter=inspect.signature(model.decide).parameters.get('availability_frames')
        return parameter is not None and parameter.kind in (inspect.Parameter.KEYWORD_ONLY,
                                                              inspect.Parameter.POSITIONAL_OR_KEYWORD)
    except Exception:
        return False


class CarlaAdapter:
    def __init__(self, resources, clock, *, driver_view=False):
        if type(resources.get('capture_initial_actor_geometry', False)) is not bool:
            raise ValueError('resources.capture_initial_actor_geometry must be boolean')
        self.resources = resources
        self.clock = clock
        self.client = None
        self.driver_view = driver_view
        self._evidence_capture = None
        self._evidence_episode_id = None
        self._evidence_capture_errors = []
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
        self.role_image_arrivals = {}
        self._role_capture_bound = set()
        self._role_availability_supported = set()
        self._recovery_control_binding = None
        self._recovery_control_sequence = 0
        self._recovery_control_inflight = None
        self._recovery_control_pending = None
        self._recovery_control_pending_anchor = None
        self._recovery_prepared_anchor = None
        self._recovery_control_observed = None
        self._recovery_control_completed = None
        self._recovery_control_history = []
        self._recovery_control_errors = []

    def _bind_recovery_control(self, episode_id, actor_id):
        """Bind the optional control evidence path before an episode starts."""
        if (not isinstance(episode_id, str) or not episode_id
                or not isinstance(actor_id, str) or not actor_id or self.pending is not None):
            raise ValueError('invalid recovery control binding')
        self._recovery_control_binding = (episode_id, actor_id)
        self._recovery_control_sequence = 0
        self._recovery_control_inflight = None
        self._recovery_control_pending = None
        self._recovery_control_pending_anchor = None
        self._recovery_prepared_anchor = None
        self._recovery_control_observed = None
        self._recovery_control_completed = None
        self._recovery_control_history = []
        self._recovery_control_errors = []

    def recovery_control_evidence(self, actor_id, frame):
        """Return only the bound actor's completed evidence for the current frame."""
        binding = getattr(self, '_recovery_control_binding', None)
        completed = getattr(self, '_recovery_control_completed', None)
        if (binding is None or actor_id != binding[1] or type(frame) is not int
                or frame != self.frame or completed is None or completed[2].apply_frame != frame):
            return None, None, None
        return completed

    def recovery_actor_bindings(self):
        """Return the currently created logical/native actor bindings."""
        return tuple((actor_id,actor.id) for actor_id,actor in self.actors.items())

    def prepare_recovery_batch(self, anchor):
        """Receive the Runner's pre-submit anchor; never submit controls here."""
        self._recovery_prepared_anchor = None
        binding = getattr(self, '_recovery_control_binding', None)
        if binding is None:
            raise ValueError('recovery control is not bound')
        _validate_recovery_batch_anchor(anchor,episode_id=binding[0],issued_frame=self.frame,
                                        bindings=self.recovery_actor_bindings())
        if binding[1] not in {entry.actor_id for entry in anchor.entries}:
            raise ValueError('recovery actor missing from batch anchor')
        self._recovery_prepared_anchor = anchor

    def _recovery_start_attempt(self, commands):
        binding = getattr(self, '_recovery_control_binding', None)
        if binding is None:
            return
        episode_id, actor_id = binding
        matching = [(index, command) for index, command in enumerate(commands) if command.actor_id == actor_id]
        if len(matching) != 1:
            return
        index, command = matching[0]
        anchor = getattr(self, '_recovery_prepared_anchor', None)
        self._recovery_prepared_anchor = None
        anchor_error = None
        try:
            _validate_recovery_batch_anchor(anchor,episode_id=episode_id,issued_frame=self.frame,
                                            commands=tuple(commands),bindings=self.recovery_actor_bindings())
        except Exception as exc:
            anchor = None
            anchor_error = type(exc).__name__+': '+str(exc)
        self._recovery_control_sequence += 1
        self._recovery_control_inflight = {'episode_id':episode_id, 'actor_id':actor_id, 'command':command,
            'response_index':index, 'batch_id':anchor.local_batch_id if anchor is not None else
                f'{episode_id}:{actor_id}:{self.frame}:{self._recovery_control_sequence}',
            'anchor':anchor, 'anchor_error':anchor_error, 'encoding':None, 'encoding_error':None,
            'responses':None, 'response_received':False}

    def _recovery_hook_failure(self, stage, exc):
        try:
            errors = getattr(self, '_recovery_control_errors', None)
            if errors is not None:
                errors.append((stage, type(exc).__name__, str(exc)))
        except Exception:
            pass

    def _try_recovery_start_attempt(self, commands):
        try:
            self._recovery_start_attempt(commands)
        except Exception as exc:
            self._recovery_control_inflight = None
            self._recovery_prepared_anchor = None
            self._recovery_hook_failure('start_attempt', exc)

    def _try_recovery_snapshot_encoding(self, command, control):
        try:
            self._recovery_snapshot_encoding(command, control)
        except Exception as exc:
            try:
                attempt = getattr(self, '_recovery_control_inflight', None)
                if attempt is not None:
                    attempt['encoding'] = None
                    attempt['encoding_error'] = type(exc).__name__+': '+str(exc)
            except Exception:
                self._recovery_control_inflight = None
            self._recovery_hook_failure('snapshot_encoding', exc)

    def _try_recovery_finish_attempt(self, status, reason=None):
        try:
            self._recovery_finish_attempt(status, reason)
        except Exception as exc:
            self._recovery_control_inflight = None
            self._recovery_control_pending = None
            self._recovery_control_pending_anchor = None
            self._recovery_hook_failure('finish_attempt', exc)

    def _try_recovery_finish_readback(self, key, command, measured, reason=None, mismatch=False):
        try:
            self._recovery_finish_readback(key, command, measured, reason, mismatch)
        except Exception as exc:
            self._recovery_control_pending = None
            self._recovery_control_pending_anchor = None
            self._recovery_control_observed = None
            self._recovery_control_completed = None
            self._recovery_hook_failure('finish_readback', exc)

    def _recovery_snapshot_encoding(self, command, control):
        attempt = getattr(self, '_recovery_control_inflight', None)
        if attempt is None or command.actor_id != attempt['actor_id'] or command.control_type != 'vehicle':
            return
        try:
            values = {name:getattr(control, name) for name in _RECOVERY_VEHICLE_FIELDS}
            origins = {name:('explicit_command_field' if name in command.control_values else
                             'constructed_control_attribute') for name in _RECOVERY_VEHICLE_FIELDS}
            encoding = EncodedVehicleControl('encoded_vehicle_control.v1', attempt['episode_id'], command.actor_id,
                command.command_id, command.issued_frame, command.apply_frame, _recovery_canonical_sha256(command),
                'carla.VehicleControl.attributes.v1', values, origins)
            _recovery_canonical_sha256(encoding)
            attempt['encoding'] = encoding
        except Exception as exc:
            attempt['encoding_error'] = type(exc).__name__+': '+str(exc)

    def _recovery_finish_attempt(self, batch_status, reason=None):
        attempt = getattr(self, '_recovery_control_inflight', None)
        if attempt is None:
            return
        # Diagnostic capture is best-effort; the original batch result remains authoritative.
        try:
            rows = []
            if attempt['response_received']:
                for index, response in enumerate(attempt['responses']):
                    try: native_id = response.actor_id
                    except Exception: native_id = None
                    try: error = response.error
                    except Exception: error = None
                    rows.append((index, native_id if type(native_id) is int else None,
                                 error if isinstance(error, str) else None))
            index = attempt['response_index']
            row = rows[index] if index < len(rows) else None
            encoding = attempt['encoding']
            anchor = attempt['anchor']
            command = attempt['command']
            confirmation = ControlApplicationConfirmation('control_application_confirmation.v1', attempt['episode_id'],
                attempt['actor_id'], attempt['batch_id'], command.command_id, command.issued_frame, command.apply_frame,
                _recovery_canonical_sha256(encoding) if encoding is not None else None, batch_status,
                row[0] if row else None, row[1] if row else None, row[2] if row else None, None, 'unavailable',
                reason or attempt['encoding_error'] or attempt['anchor_error'] or 'awaiting_readback', tuple(rows),
                _recovery_canonical_sha256(anchor) if anchor is not None else None)
            record = (command, encoding, confirmation)
            self._recovery_control_history.append(record)
            self._recovery_control_pending = record if batch_status == 'accepted' else None
            self._recovery_control_pending_anchor = anchor if batch_status == 'accepted' else None
        except Exception as exc:
            self._recovery_control_errors.append(('batch_capture', type(exc).__name__, str(exc)))
            self._recovery_control_pending = None
            self._recovery_control_pending_anchor = None
        finally:
            self._recovery_control_inflight = None

    def _recovery_finish_readback(self, key, command, measured, reason=None, mismatch=False):
        pending = getattr(self, '_recovery_control_pending', None)
        binding = getattr(self, '_recovery_control_binding', None)
        if (pending is None or binding is None or key != binding[1] or command is not pending[0]
                or self.frame != command.apply_frame):
            return
        try:
            observed = {}
            if measured is not None:
                for name in _RECOVERY_VEHICLE_FIELDS:
                    try: observed[name] = getattr(measured, name)
                    except Exception: observed[name] = None
            else:
                observed = {name:None for name in _RECOVERY_VEHICLE_FIELDS}
            readback = (RecoveryControlReadback(key, self.frame, self.frame, command.command_id,
                observed['throttle'], observed['brake'], observed['steer'], observed['hand_brake'],
                observed['reverse'], observed['manual_gear_shift'], observed['gear'],
                'adapter_pending_attribution', binding[0]) if measured is not None else None)
            candidate = replace(pending[2], readback=readback, match_status='matched', reason=None)
            anchor = getattr(self, '_recovery_control_pending_anchor', None)
            if pending[1] is None or anchor is None:
                candidate = replace(candidate, match_status='unavailable',
                                    reason=pending[2].reason or 'encoded control or batch anchor unavailable')
            elif reason or mismatch or any(value is None for value in observed.values()):
                status = 'mismatch' if mismatch else 'unavailable'
                candidate = replace(candidate, match_status=status, reason=reason or 'readback fields unavailable')
            else:
                try:
                    _validate_recovery_control_link(command, pending[1], candidate, readback,
                                                    episode_id=binding[0], actor_id=key, frame=self.frame,
                                                    expected_batch_anchor=anchor)
                except (TypeError, ValueError, OverflowError) as exc:
                    candidate = replace(candidate, match_status='mismatch', reason=type(exc).__name__+': '+str(exc))
            record = (command, pending[1], candidate)
            self._recovery_control_observed = record
        except Exception as exc:
            self._recovery_control_errors.append(('readback_capture', type(exc).__name__, str(exc)))
            self._recovery_control_observed = None
        finally:
            self._recovery_control_pending = None
            self._recovery_control_pending_anchor = None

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
            self.role_image_arrivals[actor.actor_id] = {}
            if kind=='pure_visual_role' and _supports_availability_frames(self.role_models[actor.actor_id]):
                self._role_availability_supported.add(actor.actor_id)
            if kind=='pure_visual_role' and self._evidence_capture is not None:
                try:
                    setter=getattr(self.role_models[actor.actor_id],'set_evidence_capture',None)
                    if not callable(setter):raise ValueError('role adapter lacks consumption capture')
                    setter(self._evidence_capture.for_role(actor.actor_id,self._evidence_episode_id),self._evidence_episode_id)
                    self._role_capture_bound.add(actor.actor_id)
                except Exception as exc:
                    self._evidence_capture.note('bind_role_capture.'+actor.actor_id,type(exc).__name__+': '+str(exc))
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
        if self.resources.get('capture_initial_actor_geometry', False):
            self._write('carla_initial_actor_geometry.json', self._capture_initial_actor_geometry())
        if self.resources.get('model_input_audit'):
            self._audit_world_context(route)
        return self._read_frame()

    def _capture_initial_actor_geometry(self):
        """Capture the spawned actors' boxes without advancing the CARLA world."""
        def vector(value):
            result = [float(value.x), float(value.y), float(value.z)]
            if not all(math.isfinite(item) for item in result):
                raise ValueError('nonfinite CARLA geometry vector')
            return result

        def rotation(value):
            result = [float(value.roll), float(value.pitch), float(value.yaw)]
            if not all(math.isfinite(item) for item in result):
                raise ValueError('nonfinite CARLA geometry rotation')
            return result

        if not self.actors or self.world.get_snapshot().frame != self.native:
            raise ValueError('initial actor set missing or native frame changed')
        actors = {}
        native_ids = set()
        for key, actor in sorted(self.actors.items()):
            if (not isinstance(key, str) or not key or type(actor.id) is not int or actor.id <= 0
                    or actor.id in native_ids or not isinstance(actor.type_id, str) or not actor.type_id):
                raise ValueError('initial actor identity invalid')
            native_ids.add(actor.id)
            transform, box = actor.get_transform(), actor.bounding_box
            extent = vector(box.extent)
            if any(value <= 0 for value in extent):
                raise ValueError('initial bounding box extent must be positive')
            vertices = [vector(item) for item in box.get_world_vertices(transform)]
            if len(vertices) != 8:
                raise ValueError('initial bounding box must have eight vertices')
            actors[key] = {
                'actor_id': actor.id, 'blueprint_id': actor.type_id,
                'world_position_xyz_m': vector(transform.location),
                'world_rotation_roll_pitch_yaw_deg': rotation(transform.rotation),
                'box_local_center_xyz_m': vector(box.location),
                'box_local_extent_xyz_m': extent,
                'box_local_rotation_roll_pitch_yaw_deg': rotation(box.rotation),
                'box_world_vertices_xyz_m': vertices,
            }
        if self.world.get_snapshot().frame != self.native:
            raise ValueError('native frame changed while reading initial actor geometry')
        return {'schema_version': 'carla_initial_actor_geometry.v1',
                'episode_frame': self.frame, 'native_frame': self.native, 'actors': actors}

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
        arrivals=getattr(self,'role_image_arrivals',{}).get(request.actor_id,{})
        frames=[]
        for frame in _select_frame_indices(request,cache):
            native,pixels=cache[frame]
            if native!=self.first_native+frame:
                raise RuntimeError('Pure visual camera native frame mismatch')
            available=arrivals.get(frame)
            if available is not None and (type(available) is not int or not frame<=available<=request.frame):
                raise RuntimeError('Pure visual camera arrival is outside its causal window')
            frames.append((frame,native,pixels))
        availability={frame:arrivals.get(frame) for frame,_,_ in frames}
        supported=request.actor_id in getattr(self,'_role_availability_supported',set())
        if request.actor_id in self._role_capture_bound:
            try:
                cfg=self.specs[request.actor_id].behavior.get('pure_visual_model',{})
                if cfg.get('memory_mode')=='m05':
                    role_config={key:cfg[key] for key in ('memory_mode','m05_arm','enabled_actions')}
                    self._evidence_capture.begin_role_call(request.actor_id,self._evidence_episode_id,request,frames,arrivals,
                                                           role_config=role_config)
                else:
                    self._evidence_capture.begin_role_call(request.actor_id,self._evidence_episode_id,request,frames,arrivals)
            except Exception as exc:
                self._evidence_capture.note('role_request.'+request.actor_id,type(exc).__name__+': '+str(exc))
            try:
                if supported:
                    return self.role_models[request.actor_id].decide(request,tuple(frames),availability_frames=availability)
                return self.role_models[request.actor_id].decide(request,tuple(frames))
            finally:
                try:self._evidence_capture.end_role_call(request.actor_id,request.frame)
                except Exception as exc:
                    self._evidence_capture.note('role_request_end.'+request.actor_id,type(exc).__name__+': '+str(exc))
        if supported:
            return self.role_models[request.actor_id].decide(request,tuple(frames),availability_frames=availability)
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
        try:
            attempt = getattr(self, '_recovery_control_inflight', None)
            if attempt is not None:
                attempt['response_received'] = True
                attempt['responses'] = responses
        except Exception as exc:
            self._recovery_control_inflight = None
            self._recovery_hook_failure('batch_responses', exc)
        if len(responses) != len(batch):
            raise RuntimeError('CARLA batch acknowledgement count mismatch')
        for key, response in zip(controls, responses):
            if response.error or response.actor_id != self.actors[key].id:
                raise RuntimeError(f'CARLA control acknowledgement {key}: {response.error}')

    def apply_batch(self, commands):
        keys = {command.actor_id for command in commands}
        if self.pending is not None or keys != self.actors.keys() or len(commands) != len(keys):
            self._recovery_prepared_anchor = None
            raise ValueError('One CARLA command per live actor per frame required')
        controls = {}
        self._try_recovery_start_attempt(commands)
        try:
            for command in commands:
                if command.issued_frame != self.frame or command.apply_frame != self.frame + 1:
                    raise ValueError('CARLA control frame mismatch')
                expected = 'vehicle' if self.specs[command.actor_id].kind != 'pedestrian' else 'walker'
                if command.control_type != expected:
                    raise ValueError(f'Expected {expected} control for {command.actor_id}')
                controls[command.actor_id] = self._control(expected, command.control_values)
                self._try_recovery_snapshot_encoding(command, controls[command.actor_id])
            self._send(controls)
        except Exception as exc:
            try:
                attempt = getattr(self, '_recovery_control_inflight', None)
                if attempt is not None:
                    self._try_recovery_finish_attempt('failed' if attempt['response_received'] else 'unknown',
                                                      type(exc).__name__+': '+str(exc))
            except Exception as hook_error:
                self._recovery_control_inflight = None
                self._recovery_control_pending = None
                self._recovery_control_pending_anchor = None
                self._recovery_hook_failure('finish_failed_attempt', hook_error)
            raise
        self.pending = {command.actor_id: command for command in commands}
        self._try_recovery_finish_attempt('accepted')

    def tick(self):
        if self.frame >= 0 and self.pending is None:
            raise RuntimeError('Formal CARLA tick requires a full control batch')
        native = self.world.tick()
        if native != self.native + 1:
            raise RuntimeError(f'CARLA frame gap: {self.native} → {native}')
        self.native = native
        self.frame += 1
        try:
            result = self._read_frame()
        except Exception as exc:
            observed = getattr(self, '_recovery_control_observed', None)
            if observed is not None:
                try:
                    if observed[2].match_status == 'matched':
                        incomplete = replace(observed[2], match_status='unavailable',
                                             reason='frame_read_failed: '+type(exc).__name__+': '+str(exc))
                        observed = (observed[0],observed[1],incomplete)
                    self._recovery_control_history.append(observed)
                except Exception:
                    pass
            self._recovery_control_observed = None
            self._recovery_control_completed = None
            raise
        self._recovery_control_completed = getattr(self, '_recovery_control_observed', None)
        if self._recovery_control_completed is not None:
            try:
                self._recovery_control_history.append(self._recovery_control_completed)
            except Exception:
                self._recovery_control_completed = None
        self._recovery_control_observed = None
        self.pending = None
        return result

    def set_evidence_capture(self, capture, episode_id):
        if (capture is None) != (episode_id is None) or (capture is not None and (not isinstance(episode_id, str) or not episode_id)):
            raise ValueError('capture and episode id must be bound together')
        self._evidence_capture = capture
        self._evidence_episode_id = episode_id
        if capture is not None:
            self._evidence_capture_errors = []

    def _emit_evidence(self, method, snapshot):
        capture = getattr(self, '_evidence_capture', None)
        if capture is None:
            return
        try:
            getattr(capture, method)(snapshot)
        except Exception as exc:
            errors = getattr(self, '_evidence_capture_errors', None)
            if errors is not None:
                errors.append({'stage':method, 'type':type(exc).__name__, 'message':str(exc)})

    def _capture_control(self, key, command, values, status, reason=None, conversion=None):
        if getattr(self, '_evidence_capture', None) is None:
            return
        try:
            command_id = getattr(command, 'command_id', None)
            origin = 'adapter_pending_attribution' if isinstance(command_id, str) and command_id else 'unknown'
            self._emit_evidence('record_control_readback', ControlReadbackCapture(
                'control_readback_capture.v1',self._evidence_episode_id,key,self.frame,self.native,command_id,
                origin,getattr(command,'control_type',None),values,status,reason,conversion))
        except Exception as exc:
            self._evidence_capture_errors.append({'stage':'record_control_readback', 'type':type(exc).__name__, 'message':str(exc)})

    def _capture_sensor(self, name, image=None, reason=None, pixels=None):
        if getattr(self, '_evidence_capture', None) is None or not name.startswith('role_'):
            return
        try:
            actor_id = name[5:]
            if actor_id not in self.role_images:
                return
            native = image.frame if image is not None else self.native
            capture_frame = native-self.first_native if image is not None and self.first_native is not None else self.frame
            if image is not None and pixels is None:raise ValueError('cached RGB pixels unavailable')
            digest = hashlib.sha256(pixels.tobytes()).hexdigest() if image is not None else None
            self._emit_evidence('record_sensor_available', SensorAvailabilityCapture(
                'sensor_availability_capture.v1',self._evidence_episode_id,actor_id,name,capture_frame,native,self.frame,
                'available' if image is not None else 'unavailable','rgb8' if image is not None else None,digest,None,reason))
        except Exception as exc:
            self._evidence_capture_errors.append({'stage':'record_sensor_available', 'type':type(exc).__name__, 'message':str(exc)})

    def _cache_role_frame(self, actor_id, image):
        bgra=self.np.frombuffer(image.raw_data,dtype=self.np.uint8).reshape(image.height,image.width,4)
        pixels=self.np.ascontiguousarray(bgra[:,:,:3][:,:,::-1])
        self.role_images[actor_id][self.frame]=(image.frame,pixels)
        self.role_image_arrivals[actor_id][self.frame]=self.frame
        if self._evidence_capture is not None:
            self._capture_sensor('role_'+actor_id,image,pixels=pixels)

    def _read_control(self, key, command):
        try:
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
        except Exception as exc:
            self._try_recovery_finish_readback(key,command,None,type(exc).__name__+': '+str(exc))
            self._capture_control(key,command,None,'unavailable',type(exc).__name__+': '+str(exc))
            raise
        if getattr(self, '_evidence_capture', None) is not None and command.control_type == 'vehicle':
            try:
                captured = dict(actual)
                captured.update({name:getattr(measured,name) for name in
                                 ('throttle','brake','steer','hand_brake','reverse','manual_gear_shift','gear')})
                self._capture_control(key,command,captured,'available')
            except Exception as exc:
                self._capture_control(key,command,actual,'unavailable',type(exc).__name__+': '+str(exc))
        elif getattr(self, '_evidence_capture', None) is not None and command.control_type == 'walker':
            try:
                captured={'speed_mps':measured.speed,'jump':measured.jump,
                          'direction_world_xyz':(measured.direction.x,measured.direction.y,measured.direction.z),
                          'direction_sl':direction}
                conversion={'frame_id':'road_s_l_right_v1','axis_s_world_xy':tuple(self.axes[0]),
                            'axis_l_world_xy':tuple(self.axes[1])}
                self._capture_control(key,command,captured,'available',conversion=conversion)
            except Exception as exc:
                partial={name:actual[name] for name in ('speed_mps','jump','direction_sl') if name in actual}
                self._capture_control(key,command,partial,'unavailable',type(exc).__name__+': '+str(exc))
        else:
            self._capture_control(key,command,actual,'available')
        for name, value in expected.items():
            if name == 'gear' and not expected.get('manual_gear_shift', False):
                continue
            observed = actual[name]
            if isinstance(value, tuple):
                match = all(abs(a-b) <= 1e-5 for a, b in zip(value, observed))
            else:
                match = observed == value if isinstance(value, bool) else abs(observed-value) <= 1e-5
            if not match:
                self._try_recovery_finish_readback(key,command,measured,
                                                   f'{name}: expected {value}, observed {observed}',mismatch=True)
                raise RuntimeError(f'CARLA readback frame {self.frame}, {key}.{name}: '
                                   f'expected {value}, observed {observed}')
        self._try_recovery_finish_readback(key,command,measured)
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
        images = {}
        for name, (queue, _, _) in self.videos.items():
            try:
                images[name] = matching_frame(queue, self.native, timeout)
            except Exception as exc:
                self._capture_sensor(name,reason=type(exc).__name__+': '+str(exc))
                raise
        snapshot = self.world.get_snapshot()
        if snapshot.frame != self.native or any(image.frame != self.native or
                abs(image.timestamp-snapshot.timestamp.elapsed_seconds) > 1e-6 for image in images.values()):
            raise RuntimeError('CARLA camera and world snapshots disagree')
        if self.model is not None and self.frame < 0:
            self.model.flush()
        for actor_id, cache in self.role_images.items():
            image = images['role_'+actor_id]
            self._cache_role_frame(actor_id,image)
            spec=self.specs[actor_id]
            if spec.behavior.get('kind')=='pure_visual_role':
                config=spec.behavior['pure_visual_model']
                oldest=self.frame-config['history_frames']-config['max_attention_lag_frames']-2
            else:
                oldest = self.frame-spec.observation.delay_frames-2
            for key in tuple(cache):
                if key < oldest:
                    del cache[key]
                    self.role_image_arrivals[actor_id].pop(key,None)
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
        errors = []

        def attempt(stage, operation):
            try:
                return True, operation()
            except Exception as exc:
                try:
                    message = str(exc)
                except Exception:
                    message = '<exception message unavailable>'
                errors.append(f'{stage}: {type(exc).__name__}: {message}')
                return False, None

        for name, (_, writer, _) in self.videos.items():
            attempt('release_video.' + name, lambda: writer.release())
        if 'driver' in self.videos:
            attempt('write_driver_view', lambda: self._write(
                'driver_view.json', {name: video[2] for name, video in self.videos.items()}))
        ids = tuple(str(actor.id) for actor in self.owned)
        destroyed = ()
        if self.client is not None and self.owned:
            ok, record = attempt('destroy_owned', lambda: cleanup(self.client, self.carla, self.owned))
            if ok and isinstance(record, dict) and isinstance(record.get('errors'), (list, tuple)):
                errors.extend(str(error) for error in record['errors'])
            else:
                if ok:
                    errors.append('destroy_owned: invalid cleanup result')
                record = {'status': 'failed', 'errors': ['destroy_owned did not return a valid result']}
            # The synchronous client actor list still reflects the last tick.
            # A second destroy RPC checks the server registry without ticking.
            attempt('set_absence_timeout', lambda: self.client.set_timeout(10.))
            ok, responses = attempt('verify_actor_absence', lambda: self.client.apply_batch_sync(
                [self.carla.command.DestroyActor(actor.id) for actor in self.owned], False))
            attempt('restore_timeout', lambda: self.client.set_timeout(120.))
            verification = {}
            if ok:
                try:
                    responses = tuple(responses)
                    if len(responses) != len(ids):
                        errors.append('verify_actor_absence: response count differs from owned actors')
                    verification = {key: response.error for key, response in zip(ids, responses)}
                except Exception as exc:
                    errors.append(f'verify_actor_absence_response: {type(exc).__name__}: {exc}')
            remaining = {key for key in ids
                         if verification.get(key) != 'unable to destroy actor: not found'}
            if remaining:
                errors.append(f'Owned actor absence unconfirmed: {sorted(remaining)}')
            destroyed = tuple(key for key in ids if key not in remaining)
            ok, contacts = attempt('drain_final_contacts', lambda: self._contacts(closing=True))
            if ok and contacts:
                errors.append('Undelivered formal contact at cleanup')
            attempt('write_carla_cleanup', lambda: self._write(
                'carla_cleanup.json', dict(record, remaining_actor_ids=sorted(remaining),
                                           absence_rpc=verification, collision_callbacks=self.raw_contacts)))
        elif self.owned:
            errors.append('Owned actor absence unconfirmed: CARLA client unavailable')
        if self.model is not None:
            attempt('release_ego_model', lambda: self.model.release_model())
            self.model = None
        for key, model in self.role_models.items():
            attempt('release_role_model.' + key, lambda: model.release_model())
        self.role_models.clear()
        self.role_images.clear()
        self.role_image_arrivals.clear()
        self._role_capture_bound.clear()
        self._role_availability_supported.clear()
        self._recovery_control_binding = None
        self._recovery_control_inflight = None
        self._recovery_control_pending = None
        self._recovery_control_pending_anchor = None
        self._recovery_prepared_anchor = None
        self._recovery_control_observed = None
        self._recovery_control_completed = None
        self.receipt = CleanupReceipt(ids, destroyed, tuple(errors), 0)
        return self.receipt
