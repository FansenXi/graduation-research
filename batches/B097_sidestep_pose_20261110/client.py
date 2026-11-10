"""Compare side-step pose and pedestrian camera synchronization."""

import argparse
import json
import math
from pathlib import Path
from queue import Queue
import sys

import numpy as np

from retarget import Retarget, xyz
from trajectory_game.carla_support import matching_frame, select_route


def yaw_matrix(angle):
    c, s = math.cos(angle), math.sin(angle)
    return np.array([[c,-s,0.],[s,c,0.],[0.,0.,1.]])


def batch_walker(carla, client, walker, velocity, cap):
    speed = float(np.linalg.norm(velocity))
    direction = velocity/max(speed,1e-9)
    control = carla.WalkerControl(direction=carla.Vector3D(*map(float,direction),0.),speed=min(speed,cap))
    (receipt,) = client.apply_batch_sync([carla.command.ApplyWalkerControl(walker.id,control)],False)
    if receipt.error or receipt.actor_id != walker.id:
        raise RuntimeError(f'walker control rejected: {receipt.error}')
    return control


def reference(positions, initial_velocity, dt, blend_s):
    increments = np.diff(positions[:,:2],axis=0)
    if blend_s:
        weight = np.clip(1.-np.arange(len(increments))*dt/blend_s,0.,1.)**2
        increments = (1.-weight[:,None])*increments+weight[:,None]*initial_velocity*dt
    return np.vstack((np.zeros(2),np.cumsum(increments,axis=0)))


def run_case(carla, client, world, route, case, clips, protocol, folder):
    folder.mkdir()
    rgb_folder = folder/'rgb'
    rgb_folder.mkdir()
    role_folder = folder/'role_rgb'
    role_folder.mkdir()
    library = world.get_blueprint_library()
    start = route[0].transform
    road = yaw_matrix(math.radians(start.rotation.yaw))
    origin = xyz(start.location)
    clip = clips[case['clip']]
    dt = clip['dt']
    cap = protocol['speed_cap_mps']
    owned = []
    camera = None
    role_camera = None
    images = Queue()
    role_images = Queue()
    last_role_image = None
    head_yaw_offset = None

    def location(position):
        return carla.Location(*map(float,position))

    def spawn(blueprint, transform, **kwargs):
        actor = world.spawn_actor(blueprint,transform,**kwargs)
        owned.append(actor)
        return actor

    def tick(path=None):
        nonlocal last_role_image
        frame = world.tick()
        image = matching_frame(images,frame,20.)
        if role_camera is not None:
            last_role_image = matching_frame(role_images,frame,20.)
            snapshot = world.get_snapshot()
            if last_role_image.frame != snapshot.frame or abs(last_role_image.timestamp-snapshot.timestamp.elapsed_seconds)>1e-6:
                raise RuntimeError('role camera frame/time differs from the world snapshot')
        if path is not None:
            image.save_to_disk(str(path))
            if last_role_image is not None:last_role_image.save_to_disk(str(role_folder/path.name))
        return frame

    def update_role_camera():
        if role_camera is None or case['camera_mode']!='head':return
        bones = {bone.name:bone for bone in walker.get_bones().bone_transforms}
        head = bones['crl_Head__C'].world
        role_camera.set_transform(carla.Transform(head.location,carla.Rotation(
            pitch=-12.,yaw=head.rotation.yaw+head_yaw_offset,roll=0.)))

    def aligned(name):
        data = clips[name]
        heading = protocol['motion_yaw_deg'][name]+start.rotation.yaw
        rotation = yaw_matrix(math.radians(heading)-data['heading_rad'])
        return {key:np.asarray(track)@rotation.T for key,track in data['joints'].items()}

    def bounds(actor):
        vertices = [xyz(v) for v in actor.bounding_box.get_world_vertices(actor.get_transform())]
        lateral = ((np.asarray(vertices)-origin)@road)[:,1]
        return [float(lateral.min()),float(lateral.max())]

    try:
        car = spawn(library.find(protocol['car_blueprint']),carla.Transform(
            location(origin+np.array([0.,0.,.5])),start.rotation))
        car.apply_control(carla.VehicleControl(brake=1.))
        cam_bp = library.find('sensor.camera.rgb')
        for key,value in {'image_size_x':640,'image_size_y':360,'fov':78,'sensor_tick':0}.items():
            cam_bp.set_attribute(key,str(value))
        camera = spawn(cam_bp,carla.Transform(carla.Location(x=.64,y=-.34,z=1.42),
                       carla.Rotation(pitch=-5.)),attach_to=car)
        camera.listen(images.put)
        for _ in range(protocol['settle_frames']):
            tick()
        walker_bp = library.find(protocol['walker_blueprint'])
        walker_bp.set_attribute('is_invincible','false')
        walker = spawn(walker_bp,carla.Transform(
            location(origin+road@protocol['walker_spawn_slz_m']),start.rotation))
        for _ in range(protocol['settle_frames']):
            tick()
        retarget = Retarget(carla,walker)
        role_bp=library.find('sensor.camera.rgb')
        for key,value in {'image_size_x':640,'image_size_y':360,'fov':110,'sensor_tick':0}.items():
            role_bp.set_attribute(key,str(value))
        if case['camera_mode']=='root':
            role_camera=spawn(role_bp,carla.Transform(carla.Location(x=.2,y=0.,z=.65),
                              carla.Rotation(pitch=-12.,yaw=-55.)),attach_to=walker)
        else:
            head={bone.name:bone for bone in walker.get_bones().bone_transforms}['crl_Head__C'].world
            desired_yaw=walker.get_transform().rotation.yaw-55.
            head_yaw_offset=desired_yaw-head.rotation.yaw
            role_camera=spawn(role_bp,carla.Transform(head.location,carla.Rotation(pitch=-12.,yaw=desired_yaw)))
        role_camera.listen(role_images.put)
        poses = aligned(case['clip'])
        common_pose = {key:track[0] for key,track in aligned('turn').items()}
        prefix = []

        def snapshot(frame):
            bones = {bone.name:bone for bone in walker.get_bones().bone_transforms}
            head=bones['crl_Head__C'].world;torso=bones['crl_spine01__C'].world
            image_transform=last_role_image.transform
            return {'native_frame':frame,'walker_xyz':xyz(walker.get_location()).tolist(),
                    'walker_velocity_xyz':xyz(walker.get_velocity()).tolist(),
                    'walker_yaw_deg':walker.get_transform().rotation.yaw,
                    'torso_xyz':xyz(torso.location).tolist(),'torso_yaw_deg':torso.rotation.yaw,
                    'head_xyz':xyz(head.location).tolist(),'head_yaw_deg':head.rotation.yaw,
                    'camera_xyz':xyz(image_transform.location).tolist(),'camera_yaw_deg':image_transform.rotation.yaw,
                    'camera_native_frame':last_role_image.frame,'camera_timestamp_s':last_role_image.timestamp,
                    'right_toe_xyz':xyz(bones['crl_toeEnd__R'].world.location).tolist(),
                    'left_toe_xyz':xyz(bones['crl_toeEnd__L'].world.location).tolist(),
                    'walker_l_bounds_m':bounds(walker),'car_xyz':xyz(car.get_location()).tolist(),
                    'car_velocity_xyz':xyz(car.get_velocity()).tolist()}

        approach = road[:2,0]*clips['turn']['initial_speed_mps']
        if case['walking']:
            for _ in range(protocol['approach_frames']-1):
                update_role_camera()
                batch_walker(carla,client,walker,approach,cap)
                prefix.append(snapshot(tick()))
        retarget.apply(walker,common_pose)
        walker.blend_pose(1.)
        walker.get_bones()
        update_role_camera()
        batch_walker(carla,client,walker,approach if case['walking'] else np.zeros(2),cap)
        branch = snapshot(tick(rgb_folder/'000.png'))
        prefix.append(branch)
        strip = bounds(car)
        initial = np.asarray(branch['walker_xyz'])
        initial_velocity = np.asarray(branch['walker_velocity_xyz'])
        speed_blend = protocol['velocity_blend_s'] if case['walking'] else 0.
        targets = initial[:2]+reference(poses['Hips'],initial_velocity[:2],dt,speed_blend)
        anchor = np.asarray(branch['right_toe_xyz'])
        _, branch_toe_prediction = retarget.apply(walker,common_pose)
        toe_bias = anchor-branch_toe_prediction
        branch_toe_bias = toe_bias.copy()
        if case['pose_mode']=='native':walker.blend_pose(0.)
        rows, offset = [], np.zeros(3)
        for index in range(1,len(targets)):
            current = xyz(walker.get_location())
            velocity = (targets[index]-targets[index-1])/dt
            velocity += protocol['tracking_gain']*(targets[index-1]-current[:2])
            t = index*dt
            blend = min(1.,t/protocol['pose_blend_s']) if case['walking'] else 1.
            pose = {key:(1.-blend)*common_pose[key]+blend*track[index] for key,track in poses.items()}
            support_end = clip['support']['relative_s'][1]
            locking = case['lock'] and t <= support_end+1e-6
            if case['pose_mode']=='native':
                applied_offset=np.zeros(3);planned_toe=xyz(walker.get_location())
            elif locking:
                offset, planned_toe = retarget.apply(
                    walker,pose,anchor=anchor,shift=xyz(walker.get_velocity())*dt,toe_bias=toe_bias,
                    max_offset=protocol['max_hip_offset_m'])
                applied_offset = offset
            else:
                release = max(0.,1.-(t-support_end)/protocol['release_s']) if case['lock'] else 0.
                applied_offset, planned_toe = retarget.apply(walker,pose,prior_offset=offset,release=release)
            walker.get_bones()
            update_role_camera()
            request = batch_walker(carla,client,walker,velocity,cap)
            frame = tick(rgb_folder/f'{index:03d}.png')
            applied = walker.get_control()
            if abs(applied.speed-request.speed)>1e-5 or not np.allclose(xyz(applied.direction),xyz(request.direction),atol=1e-5):
                raise RuntimeError(f'walker command readback differs at frame {index}')
            measured = snapshot(frame)
            if locking:
                observed_bias = np.asarray(measured['right_toe_xyz'])-planned_toe-applied_offset
                toe_bias += .45*(observed_bias-toe_bias)
            rows.append(dict(measured,frame=index,t_s=t,reference_xy=targets[index].tolist(),
                             source_frame=clip['source_frames'][index],request_speed_mps=applied.speed,
                             hip_offset_xyz=applied_offset.tolist(),unlocked_toe_prediction_xyz=planned_toe.tolist(),
                             toe_bias_xyz=toe_bias.tolist(),locking=locking))
        trace = dict(case=case,clip=clip['source'],bvh_sha256=clip['bvh_sha256'],dt=dt,strip_l_m=strip,
                     origin_xyz=origin.tolist(),road_axes=road.tolist(),prefix=prefix,branch=branch,rows=rows,
                     branch_toe_bias_xyz=branch_toe_bias.tolist(),
                     support_end_s=support_end,initial_reference_velocity_xyz=[
                         *((targets[1]-targets[0])/dt).tolist(),0.])
        (folder/'trace.json').write_text(json.dumps(trace,indent=2,allow_nan=False)+'\n')
        return {'id':case['id'],'frames':len(rows),'branch_speed_mps':float(np.linalg.norm(initial_velocity[:2]))}
    finally:
        if camera is not None:
            camera.stop()
        if role_camera is not None:
            role_camera.stop()
        if owned:
            receipts = client.apply_batch_sync([carla.command.DestroyActor(actor.id) for actor in reversed(owned)],False)
            if any(receipt.error for receipt in receipts):
                raise RuntimeError('actor cleanup failed')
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
        result = run_case(carla,client,world,route,case,clips,protocol,args.out/case['id'])
        results.append(result)
        print(json.dumps(result),flush=True)
    (args.out/'pilot_summary.json').write_text(json.dumps({'status':'passed','cases':results,
        'server_version':client.get_server_version(),'client_version':client.get_client_version()},indent=2)+'\n')


if __name__ == '__main__':
    main()
