"""Capture independently rendered synchronous stereo RGB and evaluation depth."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import queue
import sys
import time


def _sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _transform(t):
    return {'location_m':[t.location.x,t.location.y,t.location.z],
            'rotation_deg':[t.rotation.roll,t.rotation.pitch,t.rotation.yaw]}


def _route(world,carla,length):
    for spawn in sorted(world.get_map().get_spawn_points(),key=lambda p:(p.location.x,p.location.y)):
        first=world.get_map().get_waypoint(spawn.location,project_to_road=True,lane_type=carla.LaneType.Driving)
        if first is None or first.is_junction:continue
        current=first
        for _ in range(math.ceil(length/2)):
            nxt=current.next(2.)
            if len(nxt)!=1:break
            current=nxt[0]
            dyaw=abs((current.transform.rotation.yaw-first.transform.rotation.yaw+180)%360-180)
            if current.is_junction or dyaw>3:break
        else:return first.transform
    raise RuntimeError('No straight road long enough for the probe')


def _read(q,frame,timeout):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        try:image=q.get(timeout=min(1.,max(.01,deadline-time.monotonic())))
        except queue.Empty:continue
        if image.frame==frame:return image
        if image.frame>frame:raise RuntimeError(f'Camera frame {image.frame} exceeds tick {frame}')
    raise TimeoutError(f'Missing sensor frame {frame}')


def main():
    p=argparse.ArgumentParser();p.add_argument('--config',type=Path,required=True);p.add_argument('--out',type=Path,required=True);args=p.parse_args()
    cfg=json.loads(args.config.read_text());camera=cfg['camera'];clock=cfg['clock'];scene=cfg['scene'];resource=cfg['resources']
    sys.path.insert(0,resource['carla_python'])
    import carla
    import cv2
    import numpy as np
    client=carla.Client('127.0.0.1',resource['rpc_port']);client.set_timeout(60)
    world=client.load_world(scene['map']);settings=world.get_settings();original=world.get_settings()
    settings.synchronous_mode=True;settings.fixed_delta_seconds=clock['dt_s'];settings.no_rendering_mode=False
    world.apply_settings(settings)
    visual=args.out/'visual';labels=args.out/'labels';visual.mkdir(parents=True);labels.mkdir(parents=True)
    actors=[];sensors=[];samples=[];truth=[]
    try:
        start=_route(world,carla,scene['straight_route_m']);forward=start.get_forward_vector();right=start.get_right_vector()
        eye=carla.Location(x=start.location.x,y=start.location.y,z=start.location.z+camera['eye_height_m'])
        rotation=carla.Rotation(pitch=0.,yaw=start.rotation.yaw,roll=0.)
        lib=world.get_blueprint_library();qs={}
        for name,kind,offset in [('left','sensor.camera.rgb',-.5*camera['baseline_m']),('right','sensor.camera.rgb',.5*camera['baseline_m']),('depth','sensor.camera.depth',-.5*camera['baseline_m'])]:
            bp=lib.find(kind)
            for key,value in {'image_size_x':camera['width'],'image_size_y':camera['height'],'fov':camera['fov_deg'],'sensor_tick':0,'enable_postprocess_effects':'false'}.items():
                if bp.has_attribute(key):bp.set_attribute(key,str(value))
            loc=carla.Location(x=eye.x+offset*right.x,y=eye.y+offset*right.y,z=eye.z)
            sensor=world.spawn_actor(bp,carla.Transform(loc,rotation));actors.append(sensor);sensors.append(sensor)
            q=queue.Queue();qs[name]=q;sensor.listen(q.put)
        bp=lib.find(scene['vehicle_blueprint'])
        first_case=scene['cases'][0];distance=first_case['center_distance_m']
        def position(distance):
            return carla.Location(x=start.location.x+distance*forward.x,y=start.location.y+distance*forward.y,z=start.location.z+.5)
        target=world.spawn_actor(bp,carla.Transform(position(distance),rotation));actors.append(target);target.set_simulate_physics(False)
        for case in scene['cases']:
            target.set_transform(carla.Transform(position(case['center_distance_m']),rotation))
            for _ in range(clock['warmup_ticks']):
                frame=world.tick(30)
                for q in qs.values():_read(q,frame,clock['sensor_timeout_s'])
            for index in range(clock['saved_frames_per_case']):
                frame=world.tick(30);snap=world.get_snapshot()
                images={name:_read(q,frame,clock['sensor_timeout_s']) for name,q in qs.items()}
                timestamps={name:float(image.timestamp) for name,image in images.items()}
                if snap.frame!=frame or any(image.frame!=frame for image in images.values()):raise RuntimeError('Sensor frame mismatch')
                if any(abs(t-snap.timestamp.elapsed_seconds)>1e-6 for t in timestamps.values()):raise RuntimeError('Sensor timestamp mismatch')
                poses={name:_transform(image.transform) for name,image in images.items()}
                def gap(x,y):return math.dist(poses[x]['location_m'],poses[y]['location_m'])
                if abs(gap('left','right')-camera['baseline_m'])>1e-4 or gap('left','depth')>1e-5:raise RuntimeError('Stereo baseline or evaluation pose mismatch')
                token=f"{case['sample']}_{index:02d}"
                paths={'left':visual/f'{token}_left.png','right':visual/f'{token}_right.png','depth':labels/f'{token}_depth.png'}
                for name,image in images.items():
                    data=np.frombuffer(image.raw_data,dtype=np.uint8).reshape((camera['height'],camera['width'],4))
                    if not cv2.imwrite(str(paths[name]),data):raise RuntimeError('PNG write failed')
                samples.append({'id':token,'frame':frame,'simulation_time_s':snap.timestamp.elapsed_seconds,
                    'left':paths['left'].name,'right':paths['right'].name,
                    'left_sha256':_sha(paths['left']),'right_sha256':_sha(paths['right'])})
                truth.append({'id':token,'center_distance_m':case['center_distance_m'],'depth':paths['depth'].name,'depth_sha256':_sha(paths['depth']),
                    'target_transform':_transform(target.get_transform()),'camera_transforms':poses,'camera_baseline_m':gap('left','right'),
                    'world_frame':frame,'sensor_frames':{name:image.frame for name,image in images.items()},
                    'world_time_s':snap.timestamp.elapsed_seconds,'sensor_timestamps_s':timestamps})
        focal=camera['width']/(2*math.tan(math.radians(camera['fov_deg'])/2))
        manifest={'camera':{'width':camera['width'],'height':camera['height'],'fov_deg':camera['fov_deg'],'focal_px':focal,'baseline_m':camera['baseline_m']},
            'samples':samples,'input_permission':'paired RGB, same-frame time and fixed camera parameters','target_localization':'manual left-image ROI'}
        (visual/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
        (labels/'ground_truth.json').write_text(json.dumps({'samples':truth,'depth_encoding':'CARLA RGB 24-bit 0..1000m'},indent=2)+'\n')
        (args.out/'capture_summary.json').write_text(json.dumps({'status':'passed','samples':len(samples),'map':world.get_map().name,
            'client_version':client.get_client_version(),'server_version':client.get_server_version(),'opencv_version':cv2.__version__,
            'visual_manifest':str(visual/'manifest.json'),'labels':str(labels/'ground_truth.json'),'training_performed':False},indent=2)+'\n')
    finally:
        for sensor in sensors:
            try:sensor.stop()
            except RuntimeError:pass
        for actor in reversed(actors):
            try:actor.destroy()
            except RuntimeError:pass
        world.apply_settings(original)


if __name__=='__main__':main()
