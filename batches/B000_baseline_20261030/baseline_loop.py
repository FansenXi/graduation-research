"""Run the unmodified published SimLingo agent in small CARLA closed-loop cases."""
from __future__ import annotations
import argparse
import json
import math
import os
import queue
import random
import sys
import time
import traceback
from pathlib import Path


def atomic_json(path, value):
    temp = path.with_suffix('.tmp')
    temp.write_text(json.dumps(value, indent=2, allow_nan=False))
    temp.replace(path)


def matching_frame(buffer, target, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            measurement = buffer.get(timeout=min(2, max(.05, deadline-time.monotonic())))
        except queue.Empty:
            continue
        if measurement.frame == target:
            return measurement
        if measurement.frame > target:
            raise RuntimeError(f'Sensor frame {measurement.frame} exceeds world frame {target}')
    raise TimeoutError(f'Sensor did not deliver frame {target}')


def select_route(world, protocol, carla):
    length = protocol['route_length_m']
    spacing = protocol['route_spacing_m']
    options = []
    for start in sorted(world.get_map().get_spawn_points(), key=lambda p:(p.location.x,p.location.y)):
        wp = world.get_map().get_waypoint(start.location, project_to_road=True, lane_type=carla.LaneType.Driving)
        adjacent = wp.get_right_lane()
        if adjacent is not None and adjacent.lane_type == carla.LaneType.Driving:
            continue
        points = [wp]
        yaw = wp.transform.rotation.yaw
        for _ in range(math.ceil(length / spacing)):
            following = points[-1].next(spacing)
            if len(following) != 1:
                break
            nxt = following[0]
            delta = abs((nxt.transform.rotation.yaw-yaw+180)%360-180)
            if nxt.is_junction or delta > protocol['maximum_yaw_change_deg']:
                break
            points.append(nxt)
        if (len(points)-1)*spacing >= length and not wp.is_junction:
            options.append(points)
    if not options:
        raise RuntimeError('No straight non-junction route matching the frozen protocol')
    route_index=protocol.get('route_index',0)
    if not 0<=route_index<len(options):
        raise ValueError(f'Route index {route_index} outside {len(options)} usable routes')
    return options[route_index]


def actor_state(actor):
    transform, velocity = actor.get_transform(), actor.get_velocity()
    box = actor.bounding_box
    return {'id': actor.id, 'type': actor.type_id,
        'position_m': [transform.location.x, transform.location.y, transform.location.z],
        'yaw_deg': transform.rotation.yaw,
        'rotation_deg': [transform.rotation.roll, transform.rotation.pitch, transform.rotation.yaw],
        'bounding_box_local': {'center_m':[box.location.x,box.location.y,box.location.z],
            'extent_m':[box.extent.x,box.extent.y,box.extent.z],
            'rotation_deg':[box.rotation.roll,box.rotation.pitch,box.rotation.yaw]},
        'bounding_box_world_vertices_m':[[p.x,p.y,p.z] for p in box.get_world_vertices(transform)],
        'velocity_mps': [velocity.x, velocity.y, velocity.z]}


def episode(cfg, protocol, family, seed, out, client, world, carla, np, cv2):
    from agents.navigation.local_planner import RoadOption
    from srunner.scenariomanager.carla_data_provider import CarlaDataProvider
    from team_code.agent_simlingo import LingoAgent
    from shapely.geometry import MultiPoint
    out.mkdir(exist_ok=False)
    route = select_route(world, protocol, carla)
    start = route[0].transform
    forward = start.get_forward_vector()
    right = start.get_right_vector()
    origin = start.location
    owned, sensors, buffers = [], {}, {}
    agent = None
    writer = None
    rows = None
    collisions = []
    other_collisions = []
    other = None
    other_active = False
    clearance = None
    first_overlap = None
    peak_overlap_area = 0.
    result = {'family': family, 'seed': seed, 'policy': 'SimLingo', 'status': 'initializing',
              'policy_inputs': 'upstream RGB, GNSS, IMU, speedometer and navigation route',
              'route': [[wp.transform.location.x, wp.transform.location.y, wp.transform.location.z] for wp in route]}

    def location(longitudinal, lateral=0., z=.5):
        return carla.Location(x=origin.x+longitudinal*forward.x+lateral*right.x,
                              y=origin.y+longitudinal*forward.y+lateral*right.y,
                              z=origin.z+z)

    def footprint(actor):
        return MultiPoint([(v.x, v.y) for v in actor.bounding_box.get_world_vertices(actor.get_transform())]).convex_hull

    def speed(actor):
        v = actor.get_velocity()
        return math.sqrt(v.x*v.x+v.y*v.y+v.z*v.z)

    try:
        import torch
        random.seed(seed)
        np.random.seed(seed)
        torch.manual_seed(seed)
        world.set_pedestrians_seed(seed)
        lib = world.get_blueprint_library()
        bp = lib.find(protocol['ego_blueprint'])
        bp.set_attribute('role_name', 'hero')
        ego = world.spawn_actor(bp, carla.Transform(location(0), start.rotation))
        owned.append(ego)
        ego.apply_control(carla.VehicleControl(brake=1))
        crossing_at = protocol['crossing_position_m']
        half_width = protocol['crossing_half_width_m']
        if family == 'vehicle_follow':
            bp = lib.find('vehicle.tesla.model3')
            other = world.spawn_actor(bp, carla.Transform(location(protocol['lead_initial_distance_m']), start.rotation))
        elif family == 'pedestrian_cross':
            bp = sorted(lib.filter('walker.pedestrian.*'), key=lambda b:b.id)[seed % len(lib.filter('walker.pedestrian.*'))]
            if bp.has_attribute('is_invincible'):
                bp.set_attribute('is_invincible', 'false')
            other = world.spawn_actor(bp, carla.Transform(location(crossing_at, half_width, 1.),
                carla.Rotation(yaw=start.rotation.yaw-90)))
        elif family == 'bicycle_cross':
            bp = lib.find('vehicle.diamondback.century')
            other = world.spawn_actor(bp, carla.Transform(location(crossing_at, half_width),
                carla.Rotation(yaw=start.rotation.yaw-90)))
        if other is not None:
            owned.append(other)
        world.tick(30)
        CarlaDataProvider.set_client(client)
        CarlaDataProvider.set_world(world)
        os.environ['SAVE_PATH'] = str(out / 'agent')+'/'
        os.environ['ROUTES'] = family+'.xml'
        agent = LingoAgent('127.0.0.1', cfg['rpc_port'], False)
        agent.hero_actor = ego
        weights = Path(cfg['remote_root']) / 'assets/simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt'
        atomic_json(out/'progress.json', {'stage':'loading_model', 'family':family})
        # The agent documents checkpoint+output_name as its string-path logging interface.
        agent.setup(str(weights)+'+'+family, route_index=None)
        agent.model.eval()
        plan_world = [(wp.transform, RoadOption.LANEFOLLOW) for wp in route]
        plan_gps = []
        for wp in route:
            gps = world.get_map().transform_to_geolocation(wp.transform.location)
            plan_gps.append(({'lat':gps.latitude, 'lon':gps.longitude, 'z':gps.altitude}, RoadOption.LANEFOLLOW))
        agent.set_global_plan(plan_gps, plan_world)
        result['sensor_specifications'] = agent.sensors()
        for spec in result['sensor_specifications']:
            if spec['type'] == 'sensor.speedometer':
                continue
            bp = lib.find(spec['type'])
            if spec['type'].startswith('sensor.camera'):
                for key, value in {'image_size_x':spec['width'], 'image_size_y':spec['height'], 'fov':spec['fov']}.items():
                    bp.set_attribute(key, str(value))
            if bp.has_attribute('sensor_tick'):
                bp.set_attribute('sensor_tick', '0')
            transform = carla.Transform(carla.Location(x=spec['x'], y=spec['y'], z=spec['z']),
                carla.Rotation(roll=spec['roll'], pitch=spec['pitch'], yaw=spec['yaw']))
            sensor = world.spawn_actor(bp, transform, attach_to=ego)
            owned.append(sensor)
            buffers[spec['id']] = queue.Queue()
            sensor.listen(buffers[spec['id']].put)
            sensors[spec['id']] = sensor
        def attach_collision(owner, events):
            sensor = world.spawn_actor(lib.find('sensor.other.collision'), carla.Transform(), attach_to=owner)
            owned.append(sensor)
            sensor.listen(lambda event: events.append({'frame':event.frame,'timestamp':event.timestamp,
                'owner_id':owner.id,'owner_type':owner.type_id,
                'other_id':event.other_actor.id,'other_type':event.other_actor.type_id,
                'impulse':[event.normal_impulse.x,event.normal_impulse.y,event.normal_impulse.z]}))
            return sensor
        attach_collision(ego,collisions)
        if other is not None:
            attach_collision(other,other_collisions)
        for _ in range(protocol['settling_frames']):
            world.tick(30)
        collisions.clear()
        other_collisions.clear()
        for buffer in buffers.values():
            while not buffer.empty():
                buffer.get_nowait()
        rows = (out/'steps.jsonl').open('w')
        dt = cfg['simulation_dt_s']
        camera = next(s for s in result['sensor_specifications'] if s['type']=='sensor.camera.rgb')
        writer = cv2.VideoWriter(str(out/'front.mp4'), cv2.VideoWriter_fourcc(*'mp4v'),
            1/(dt*protocol['video_stride_frames']), (camera['width'],camera['height']))
        if not writer.isOpened():
            raise RuntimeError('Cannot open baseline video writer')
        began = time.monotonic()
        status = 'timeout'
        atomic_json(out/'initial_state.json',{'ego':actor_state(ego),
            'other':actor_state(other) if other is not None else None,
            'route':result['route'],'seed':seed,'protocol':protocol})
        for step in range(round(protocol['timeout_sim_s']/dt)):
            frame = world.tick(30)
            snapshot = world.get_snapshot()
            CarlaDataProvider.on_carla_tick()
            observations = {}
            measurements = {}
            for name, buffer in buffers.items():
                im = matching_frame(buffer, frame, cfg['sensor_timeout_s'])
                measurements[name] = im
                if name.startswith('rgb'):
                    value = np.frombuffer(im.raw_data,np.uint8).reshape(im.height,im.width,4).copy()
                elif name == 'gps':
                    value = np.array([im.latitude,im.longitude,im.altitude],dtype=np.float64)
                elif name == 'imu':
                    value = np.array([im.accelerometer.x,im.accelerometer.y,im.accelerometer.z,
                                      im.gyroscope.x,im.gyroscope.y,im.gyroscope.z,im.compass])
                else:
                    raise RuntimeError('Unexpected upstream sensor '+name)
                observations[name] = (frame,value)
            v = ego.get_velocity()
            f = ego.get_transform().get_forward_vector()
            observations['speed'] = (frame,{'speed':abs(v.x*f.x+v.y*f.y+v.z*f.z)})
            image = observations[camera['id']][1][:,:,:3]
            if step % protocol['video_stride_frames'] == 0:
                writer.write(image)
            if step == 0:
                cv2.imwrite(str(out/'front_first.png'),image)
            t0 = time.monotonic()
            control = agent.run_step(observations,snapshot.timestamp.elapsed_seconds)
            inference_ms = (time.monotonic()-t0)*1000
            if not all(math.isfinite(x) for x in [control.steer,control.throttle,control.brake]):
                raise RuntimeError('Non-finite model control')
            position = ego.get_location()
            progress = (position.x-origin.x)*forward.x+(position.y-origin.y)*forward.y
            lateral = (position.x-origin.x)*right.x+(position.y-origin.y)*right.y
            separation = None
            geometry = None
            if other is not None:
                ego_polygon, other_polygon = footprint(ego), footprint(other)
                separation = float(ego_polygon.distance(other_polygon))
                overlap_area = float(ego_polygon.intersection(other_polygon).area)
                peak_overlap_area = max(peak_overlap_area,overlap_area)
                geometry = {'ego_polygon_world_xy_m':list(ego_polygon.exterior.coords),
                    'other_polygon_world_xy_m':list(other_polygon.exterior.coords),
                    'intersection_area_m2':overlap_area}
                clearance = separation if clearance is None else min(clearance,separation)
                if separation <= 1e-6 and first_overlap is None:
                    first_overlap = step
                    cv2.imwrite(str(out/'first_zero_clearance.png'),image)
                # Independent actors observe actual ego motion and their own goal.
                remaining = crossing_at-progress
                gap = remaining/max(speed(ego),.1)
                if family == 'vehicle_follow':
                    target_speed = protocol['lead_speed_mps']
                else:
                    if 0 < remaining < protocol['crossing_trigger_distance_m'] and gap >= protocol['crossing_gap_s']:
                        other_active = True
                    target_speed = (protocol['walker_speed_mps'] if family=='pedestrian_cross' else protocol['bicycle_speed_mps']) if other_active else 0.
                    p = other.get_location()
                    side = (p.x-origin.x)*right.x+(p.y-origin.y)*right.y
                    if side <= -half_width:
                        target_speed = 0.
                if family == 'pedestrian_cross':
                    other.apply_control(carla.WalkerControl(
                        direction=carla.Vector3D(x=-right.x,y=-right.y),speed=target_speed))
                else:
                    difference = target_speed-speed(other)
                    other.apply_control(carla.VehicleControl(throttle=max(0.,min(.6,.5*difference)),
                        brake=max(0.,min(1.,-.5*difference))))
            ego.apply_control(control)
            row = {'step':step,'frame':frame,'simulation_time_s':snapshot.timestamp.elapsed_seconds,
                   'ego':actor_state(ego),'control':{'steer':control.steer,'throttle':control.throttle,'brake':control.brake},
                   'route_progress_m':progress,'lateral_offset_m':lateral,'inference_wall_ms_shared_gpu':inference_ms,
                   'other':actor_state(other) if other is not None else None,'other_active':other_active,
                   'footprint_clearance_m':separation,'min_footprint_clearance_m':clearance,
                   'geometry':geometry,'collisions':list(collisions),'other_collisions':list(other_collisions),
                   'action_applies_from_frame':frame+1}
            for key in ['route','speed_wps']:
                tensor = getattr(agent.model,key,None)
                row['predicted_'+key] = tensor.detach().float().cpu().tolist() if tensor is not None else None
            rows.write(json.dumps(row,allow_nan=False)+'\n')
            if step % protocol['progress_stride_frames'] == 0:
                rows.flush()
                atomic_json(out/'progress.json',{'stage':'running','step':step,
                    'route_progress_m':progress,'simulation_duration_s':step*dt})
            if collisions or other_collisions:
                status='collision'
                break
            if abs(lateral) > protocol['offroute_lateral_m']:
                status='offroute'
                break
            if progress >= protocol['route_length_m']-protocol['goal_tolerance_m']:
                status='completed'
                break
            if time.monotonic()-began > protocol['timeout_wall_s']:
                status='wall_timeout'
                break
        other_complete = None
        if other is not None and family in ['pedestrian_cross','bicycle_cross']:
            p = other.get_location()
            side = (p.x-origin.x)*right.x+(p.y-origin.y)*right.y
            other_complete = side <= -half_width
        result.update(status=status,ego_completion=status=='completed',collision=bool(collisions or other_collisions),
            route_progress_m=progress,min_footprint_clearance_m=clearance,
            first_zero_clearance_step=first_overlap,peak_footprint_intersection_area_m2=peak_overlap_area,
            ego_collision_events=list(collisions),other_collision_events=list(other_collisions),
            other_completion=other_complete,steps=step+1,simulation_duration_s=(step+1)*dt,
            wall_duration_s=time.monotonic()-began)
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc())
        (out/'error.txt').write_text(result['error'])
        atomic_json(out/'summary.json',result)
        raise
    finally:
        if rows is not None:
            rows.close()
        if writer is not None:
            writer.release()
        for actor in reversed(owned):
            if isinstance(actor,carla.Sensor) and actor.is_listening():
                actor.stop()
        client.apply_batch([carla.command.DestroyActor(actor.id) for actor in reversed(owned)])
        if agent is not None and hasattr(agent,'model'):
            # Upstream destroy() references an obsolete data_module.encoder key.
            # The harness owns the model and actors, so release them directly.
            import torch
            del agent.model
            torch.cuda.empty_cache()
        atomic_json(out/'summary.json',result)
        atomic_json(out/'progress.json', {'stage':result['status'],
            'steps':result.get('steps'), 'route_progress_m':result.get('route_progress_m'),
            'simulation_duration_s':result.get('simulation_duration_s')})
    return result


def contact_checks(protocol, out, client, world, carla):
    """Exercise both collision channels with deliberate physical contact."""
    route=select_route(world,protocol,carla)
    origin=route[0].transform
    forward=origin.get_forward_vector()
    results=[]
    for target_type in ['vehicle.diamondback.century','vehicle.tesla.model3']:
        owned=[]
        events={'ego':[],'target':[]}
        records=[]
        label=target_type.rsplit('.',1)[-1]
        try:
            lib=world.get_blueprint_library()
            ego=world.spawn_actor(lib.find(protocol['ego_blueprint']),
                carla.Transform(carla.Location(x=origin.location.x,y=origin.location.y,
                                              z=origin.location.z+.5),origin.rotation))
            owned.append(ego)
            target=world.spawn_actor(lib.find(target_type),
                carla.Transform(carla.Location(x=origin.location.x+8*forward.x,
                                              y=origin.location.y+8*forward.y,
                                              z=origin.location.z+.5),origin.rotation))
            owned.append(target)
            ego.apply_control(carla.VehicleControl(brake=1))
            target.apply_control(carla.VehicleControl(brake=1,hand_brake=True))
            for label_owner,owner in [('ego',ego),('target',target)]:
                sensor=world.spawn_actor(lib.find('sensor.other.collision'),carla.Transform(),attach_to=owner)
                owned.append(sensor)
                def on_collision(event, key=label_owner):
                    events[key].append({'frame':event.frame,'other_id':event.other_actor.id,
                        'other_type':event.other_actor.type_id,'impulse':[
                            event.normal_impulse.x,event.normal_impulse.y,event.normal_impulse.z]})
                sensor.listen(on_collision)
            for _ in range(20):
                world.tick(30)
            events['ego'].clear()
            events['target'].clear()
            for step in range(200):
                ego.apply_control(carla.VehicleControl(throttle=.6))
                frame=world.tick(30)
                records.append({'step':step,'frame':frame,'ego':actor_state(ego),
                                'target':actor_state(target)})
                if events['ego'] or events['target']:
                    ego.apply_control(carla.VehicleControl(brake=1))
                    for _ in range(3):
                        world.tick(30)
                    time.sleep(.1)
                    break
            result={'target_type':target_type,'steps':len(records),'events':events,
                'both_sensors_observed_contact':bool(events['ego']) and bool(events['target'])}
            check_dir=out/label
            check_dir.mkdir(parents=True,exist_ok=False)
            atomic_json(check_dir/'summary.json',result)
            with (check_dir/'states.jsonl').open('w') as stream:
                stream.writelines(json.dumps(row,allow_nan=False)+'\n' for row in records)
            results.append(result)
        finally:
            for actor in reversed(owned):
                if isinstance(actor,carla.Sensor) and actor.is_listening():
                    actor.stop()
            client.apply_batch_sync([carla.command.DestroyActor(actor.id) for actor in reversed(owned)],True)
    atomic_json(out/'contact_summary.json',{'checks':results})
    return results


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--config',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    cfg=json.loads(args.config.read_text())
    root=Path(cfg['remote_root'])
    repo=root/'upstream/simlingo'
    sys.path[:0]=[cfg['carla_python'],str(Path(cfg['carla_root'])/'PythonAPI/carla'),
                 str(repo),str(repo/'team_code'),str(repo/'Bench2Drive/leaderboard'),str(repo/'Bench2Drive/scenario_runner')]
    os.environ.update(HF_HUB_CACHE=str(root/'assets/hf-cache'),HF_HUB_OFFLINE='1',
                      TRANSFORMERS_OFFLINE='1',TOKENIZERS_PARALLELISM='false')
    import carla
    import numpy as np
    import cv2
    import torch
    import importlib.metadata
    atomic_json(args.out/'runtime_versions.json', {
        name:importlib.metadata.version(name) for name in
        ['numpy','scipy','torch','torchvision','transformers','pytorch-lightning','peft','huggingface-hub']})
    torch.set_num_threads(cfg['cpu_threads'])
    protocol=cfg['baseline_protocol']
    client=carla.Client('127.0.0.1',cfg['rpc_port'])
    client.set_timeout(120)
    world=client.get_world()
    if not world.get_map().name.endswith(protocol['map_suffix']):
        raise RuntimeError('Unexpected CARLA map for the frozen baseline protocol')
    original=world.get_settings()
    settings=world.get_settings()
    settings.synchronous_mode=True
    settings.no_rendering_mode=False
    settings.fixed_delta_seconds=cfg['simulation_dt_s']
    settings.substepping=True
    settings.max_substep_delta_time=.01
    settings.max_substeps=10
    world.apply_settings(settings)
    world.set_weather(carla.WeatherParameters.ClearNoon)
    summaries=[]
    repetitions=protocol.get('repetitions',1)
    variants=protocol.get('initial_variants',[{'id':'default'}])
    preflight=[]
    for variant in variants:
        effective={**protocol,**{k:v for k,v in variant.items() if k!='id'}}
        selected=select_route(world,effective,carla)
        preflight.append({'initial_variant':variant,'route_start':[
            selected[0].transform.location.x,selected[0].transform.location.y],
            'route_end':[selected[-1].transform.location.x,selected[-1].transform.location.y]})
    atomic_json(args.out/'route_preflight.json',preflight)
    expected=repetitions*len(variants)*len(protocol['seeds'])*len(protocol['families'])
    atomic_json(args.out/'pilot_summary.json',{'episodes':[],'completed':0,'expected':expected})
    try:
        for repeat in range(repetitions):
            for seed in protocol['seeds']:
                for variant in variants:
                    effective={**protocol,**{k:v for k,v in variant.items() if k!='id'}}
                    for family in protocol['families']:
                        name=f'{family}_s{seed}'
                        if 'initial_variants' in protocol:
                            name+=f'_v{variant["id"]}'
                        if repetitions>1:
                            name+=f'_r{repeat}'
                        result=episode(cfg,effective,family,seed,args.out/name,client,world,carla,np,cv2)
                        result.update(repeat=repeat,initial_variant=variant,episode_id=name)
                        atomic_json(args.out/name/'summary.json',result)
                        summaries.append(result)
                        atomic_json(args.out/'pilot_summary.json',{'episodes':summaries,
                            'completed':len(summaries),'expected':expected})
        if protocol.get('contact_checks',False):
            contact_checks(protocol,args.out/'contact_checks',client,world,carla)
    finally:
        world.apply_settings(original)


if __name__=='__main__':
    main()
