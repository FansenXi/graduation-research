"""Run matched native and retargeted walker poses in CARLA."""

import argparse
from collections import deque
import json
import math
from pathlib import Path
from queue import Queue
import sys
import time

import numpy as np
import cv2

from retarget import Retarget, xyz
from trajectory_game.carla_support import select_route


def yaw_matrix(angle):
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c,-s,0.],[s,c,0.],[0.,0.,1.]])


def receive(queue, frame):
    while True:
        image = queue.get(timeout=20.)
        if image.frame >= frame:
            if image.frame != frame:
                raise RuntimeError(f'camera skipped native frame {frame}')
            return image


def run_case(carla, client, world, route, case, clip, protocol, folder):
    folder.mkdir()
    rgb_folder = folder/'rgb'
    rgb_folder.mkdir()
    library = world.get_blueprint_library()
    start = route[0].transform
    yaw = math.radians(start.rotation.yaw)
    road = yaw_matrix(yaw)
    origin = xyz(start.location)
    dt = clip['dt']
    motion_yaw = yaw + math.radians(case['motion_yaw_deg'])
    aligned = yaw_matrix(motion_yaw-clip['heading_rad'])
    poses = {name:np.asarray(track)@aligned.T for name,track in clip['joints'].items()}
    owned, sensors = [], []

    def location(position):
        return carla.Location(*map(float,position))

    def spawn(blueprint, transform, parent=None, listen=None):
        attach = {} if parent is None else {'attach_to':parent}
        actor = world.spawn_actor(blueprint,transform,**attach)
        owned.append(actor)
        if listen:
            actor.listen(listen)
            sensors.append(actor)
        return actor

    def camera(ego, queue):
        bp = library.find('sensor.camera.rgb')
        for key,value in {'image_size_x':640,'image_size_y':360,'fov':78,'sensor_tick':0}.items():
            bp.set_attribute(key,str(value))
        mount = carla.Transform(carla.Location(x=.64,y=-.34,z=1.42),carla.Rotation(pitch=-5.))
        spawn(bp,mount,ego,queue.put)

    def contact(event):
        if event.other_actor.id in participants:
            contacts.append({'native_frame':event.frame,'observer':event.actor.type_id,
                             'other':event.other_actor.type_id,'impulse':xyz(event.normal_impulse).tolist()})

    try:
        car = spawn(library.find(protocol['car_blueprint']),carla.Transform(
            location(origin+np.array([0.,0.,.5])),start.rotation))
        car.apply_control(carla.VehicleControl(brake=1.))
        car_speed = case['car_speed_mps']
        rgb = Queue()
        camera(car,rgb)
        for _ in range(protocol['warmup_frames']):
            background = receive(rgb,world.tick())
        background = np.frombuffer(background.raw_data,dtype=np.uint8).reshape((360,640,4))[:,:,:3].copy()
        print(case['id'], 'RGB ready', flush=True)
        walker_bp = library.find(protocol['walker_blueprint'])
        walker_bp.set_attribute('is_invincible','false')
        spawn_sl = [case['walker_s_m'],case['walker_l_m'],1.]
        walker = spawn(walker_bp,carla.Transform(location(origin+road@spawn_sl),
                       carla.Rotation(yaw=math.degrees(motion_yaw))))
        participants = {car.id,walker.id}
        contacts = deque()
        for actor in (car,walker):
            spawn(library.find('sensor.other.collision'),carla.Transform(),actor,contact)
        for _ in range(protocol['warmup_frames']):
            receive(rgb,world.tick())
        print(case['id'], 'walker ready', flush=True)
        retarget = Retarget(carla,walker) if case['pose'] == 'mocap' else None
        if retarget:
            walker.blend_pose(1.)
        vehicle_velocity = carla.Vector3D(*map(float,road@[car_speed,0.,0.]))
        start_walker = xyz(walker.get_location())
        targets = start_walker+poses['Hips']
        rows = []
        for index in range(1,len(targets)):
            current = xyz(walker.get_location())
            velocity = (targets[index,:2]-targets[index-1,:2])/dt
            velocity += protocol['tracking_gain']*(targets[index-1,:2]-current[:2])
            speed = float(np.linalg.norm(velocity))
            direction = velocity/max(speed,1e-9)
            control = carla.WalkerControl(direction=carla.Vector3D(*map(float,direction),0.),
                                          speed=min(protocol['speed_cap_mps'],speed))
            commands = [carla.command.ApplyWalkerControl(walker.id,control)]
            actors = [walker.id]
            if car_speed > 0:
                commands.extend([carla.command.ApplyVehicleControl(car.id,carla.VehicleControl()),
                                 carla.command.ApplyTargetVelocity(car.id,vehicle_velocity)])
                actors.extend([car.id,car.id])
            receipts = client.apply_batch_sync(commands,False)
            if len(receipts) != len(actors) or any(receipt.error or receipt.actor_id != actor
                                                   for actor,receipt in zip(actors,receipts)):
                raise RuntimeError(f'control batch rejected at {index}')
            if retarget:
                retarget.apply(walker,{key:value[index] for key,value in poses.items()})
            frame = world.tick()
            image = receive(rgb,frame)
            image.save_to_disk(str(rgb_folder/f'{index:03d}.png'))
            mask = np.zeros((image.height,image.width),dtype=np.uint8)
            if car_speed == 0.:
                pixels = np.frombuffer(image.raw_data,dtype=np.uint8).reshape((image.height,image.width,4))[:,:,:3]
                changed = (cv2.absdiff(pixels,background).max(axis=2)>36).astype(np.uint8)
                changed[:130],changed[289:],changed[:,:165],changed[:,480:] = 0,0,0,0
                count, labels, stats, _ = cv2.connectedComponentsWithStats(changed)
                if count>1:
                    label = 1+np.argmax(stats[1:,cv2.CC_STAT_AREA])
                    mask = labels==label
            yy,xx = np.nonzero(mask)
            bbox = None if not len(xx) else [int(xx.min()),int(yy.min()),int(xx.max()),int(yy.max())]
            applied = walker.get_control()
            if abs(applied.speed-control.speed) > 1e-5 or not np.allclose(xyz(applied.direction),xyz(control.direction),atol=1e-5):
                raise RuntimeError(f'walker readback at {index}: speed {applied.speed} vs {control.speed}, '
                                   f'direction {applied.direction} vs {control.direction}')
            bones = {bone.name:bone for bone in walker.get_bones().bone_transforms}
            if not bones and car_speed == 0.:
                raise RuntimeError('walker pose readback vanished during motion case')
            rows.append({'frame':index,'native_frame':frame,'source_frame':clip['source_frames'][index],
                         'time_s':index*dt,'walker_xyz':xyz(walker.get_location()).tolist(),
                         'walker_velocity':xyz(walker.get_velocity()).tolist(),
                         'walker_yaw_deg':walker.get_transform().rotation.yaw,
                         'target_xyz':targets[index].tolist(),'car_xyz':xyz(car.get_location()).tolist(),
                         'car_velocity':xyz(car.get_velocity()).tolist(),
                         'speed_request_mps':applied.speed,'mask_pixels':len(xx),'mask_bbox':bbox,
                         'actor_box_extent_xyz':xyz(walker.bounding_box.extent).tolist(),
                         'bones':{name:xyz(bones[name].world.location).tolist() for name in (
                             'crl_hips__C','crl_toeEnd__L','crl_toeEnd__R','crl_Head__C','crl_arm__L','crl_arm__R') if name in bones}})
            if car_speed > 0. and (contacts or not bones):
                break
        time.sleep(.25)
        if car_speed > 0. and not contacts:
            raise RuntimeError('contact probe did not return a vehicle–walker contact receipt')
        trace = {'case':case,'clip':clip['source'],'bvh_sha256':clip['bvh_sha256'],'support':clip['support'],
                 'walker_start_xyz':start_walker.tolist(),'rows':rows,'contacts':list(contacts)}
        (folder/'trace.json').write_text(json.dumps(trace,indent=2)+'\n')
        return {'id':case['id'],'frames':len(rows),'contacts':len(contacts),'walker':walker.type_id}
    finally:
        for sensor in sensors:
            sensor.stop()
        if owned:
            client.apply_batch_sync([carla.command.DestroyActor(actor.id) for actor in reversed(owned)],False)
            world.tick()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    config = json.loads(args.config.read_text())
    sys.path.insert(0,config['carla_python'])
    import carla

    protocol = config['baseline_protocol']
    clips = json.loads((Path(__file__).parent/'configs/clips.json').read_text())
    client = carla.Client('127.0.0.1',config['rpc_port'])
    client.set_timeout(90.)
    existing = client.get_world()
    settings = existing.get_settings()
    settings.synchronous_mode, settings.fixed_delta_seconds = True, config['simulation_dt_s']
    settings.substepping, settings.max_substep_delta_time, settings.max_substeps = True,.01,10
    existing.apply_settings(settings)
    world = client.load_world(protocol['map']['name'],reset_settings=False)
    client.set_timeout(20.)
    world.set_weather(carla.WeatherParameters.ClearNoon)
    world.set_pedestrians_seed(protocol['seed'])
    route = select_route(world,protocol['map'],carla)
    results = []
    for case in protocol['cases']:
        outcome = run_case(carla,client,world,route,case,clips[case['clip']],protocol,args.out/case['id'])
        results.append(outcome)
        print(json.dumps(outcome),flush=True)
    (args.out/'pilot_summary.json').write_text(json.dumps({'status':'passed','cases':results,
        'server_version':client.get_server_version(),'client_version':client.get_client_version()},indent=2)+'\n')


if __name__ == '__main__':
    main()
