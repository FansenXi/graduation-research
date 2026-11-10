"""Physical RGB/instance visibility calibration with a stationary ego vehicle."""
from dataclasses import asdict
import argparse
import json
import math
from pathlib import Path
import queue
import random
import sys
import time
import traceback
from trajectory_game.carla_support import select_route,actor_state,matching_frame
from trajectory_game.resource_cleanup import cleanup as cleanup_resources
from visibility import Measurement,VisibleTrack,visible_pixels


def atomic_json(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,indent=2,allow_nan=False));temporary.replace(path)


def validate(protocol,dt):
    if dt!=.05 or protocol['cases']!=['clear','static','blink'] or protocol['expected_episodes']!=3:raise ValueError('Visibility calibration requires three20Hz cases')
    if len(protocol['seeds'])!=1 or type(protocol['seeds'][0]) is not int:raise ValueError('One seed required for paired calibration')
    if not 0<protocol['blink_start_s']<protocol['crosser_start_s']<protocol['blink_end_s']<protocol['duration_s']:raise ValueError('Invalid calibration event ordering')
    if not 0<protocol['duration_s']<=20. or protocol['crosser_speed_mps']<=0 or protocol['crosser_goal_y_m']>=0:raise ValueError('Invalid crossing configuration')
    if len(protocol['image_size'])!=2 or any(type(n) is not int or not 64<=n<=1920 for n in protocol['image_size']):raise ValueError('Invalid image size')
    if any(type(protocol[k]) is not int or protocol[k]<1 for k in ['minimum_calibration_frames','blink_minimum_hidden_frames']):raise ValueError('Invalid visibility evidence count')
    if type(protocol['occluder_settle_frames']) is not int or not 1<=protocol['occluder_settle_frames']<=40 or not 0<protocol['maximum_settling_speed_mps']<=.1:raise ValueError('Invalid occluder settling limit')
    if protocol['blink_start_s']+protocol['occluder_settle_frames']*dt>=protocol['blink_end_s']:raise ValueError('Occluder must settle before removal')
    VisibleTrack(protocol['minimum_visible_pixels'],protocol['maximum_track_age_s'])


def fixture(cfg,protocol,case,seed,out,client,world,carla,np,cv2):
    out.mkdir(exist_ok=False);(out/'instances').mkdir();dt=cfg['simulation_dt_s'];start=select_route(world,protocol,carla)[0].transform
    origin=start.location;forward=start.get_forward_vector();right=start.get_right_vector();owned=[];actors={};occluder=None;rows_file=None;writers={}
    events={'ego':[],'crosser':[]};settlements=[];result={'case':case,'seed':seed,'status':'initializing','model_inference':False,'ego_policy':'stationary brake visibility calibration'}
    def location(s,y,z=.5):return carla.Location(x=origin.x+s*forward.x+y*right.x,y=origin.y+s*forward.y+y*right.y,z=origin.z+z)
    def spawn_occluder():
        bp=world.get_blueprint_library().find(protocol['occluder_blueprint'])
        a=world.spawn_actor(bp,carla.Transform(location(protocol['occluder_s_m'],protocol['occluder_y_m']),start.rotation));owned.append(a);actors['occluder']=a
        a.apply_control(carla.VehicleControl(brake=1.));return a
    def freeze_occluder(stage,time_s):
        state=actor_state(occluder);speed=math.sqrt(sum(v*v for v in state['velocity_mps']))
        if speed>protocol['maximum_settling_speed_mps']:raise RuntimeError('Occluder has not settled before freezing: '+str(speed))
        occluder.set_simulate_physics(False)
        settlements.append({'stage':stage,'requested_at_relative_time_s':time_s,'observed_world_frame':world.get_snapshot().frame,'speed_before_freeze_mps':speed,'settled_state':state})
    try:
        random.seed(seed);np.random.seed(seed);world.set_pedestrians_seed(seed);lib=world.get_blueprint_library()
        bp=lib.find('vehicle.lincoln.mkz_2020');bp.set_attribute('role_name','hero');ego=world.spawn_actor(bp,carla.Transform(location(0.,0.),start.rotation));actors['ego']=ego;owned.append(ego);ego.apply_control(carla.VehicleControl(brake=1.))
        walkers=sorted(lib.filter('walker.pedestrian.*'),key=lambda b:b.id);bp=walkers[seed%len(walkers)]
        if bp.has_attribute('is_invincible'):bp.set_attribute('is_invincible','false')
        crosser=world.spawn_actor(bp,carla.Transform(location(protocol['crosser_s_m'],protocol['crosser_y_m'],1.),carla.Rotation(yaw=start.rotation.yaw-90.)));actors['crosser']=crosser;owned.append(crosser)
        if not 0<crosser.id<=65535:raise RuntimeError('Crosser ID exceeds the instance camera encoding range')
        registration={}
        for role in ['ego','crosser']:
            sensor=world.spawn_actor(lib.find('sensor.other.collision'),carla.Transform(),attach_to=actors[role]);owned.append(sensor)
            def callback(event,key=role):events[key].append({'frame':event.frame,'other_id':event.other_actor.id,'other_type':event.other_actor.type_id})
            sensor.listen(callback);registration[role]={'actor_id':actors[role].id,'sensor_id':sensor.id}
        if case=='static':occluder=spawn_occluder()
        buffers={};width,height=protocol['image_size']
        for name,blueprint in [('rgb','sensor.camera.rgb'),('instance','sensor.camera.instance_segmentation')]:
            bp=lib.find(blueprint)
            for key,value in [('image_size_x',width),('image_size_y',height),('fov',protocol['fov_deg']),('sensor_tick',0),('lens_k',0),('lens_kcube',0)]:bp.set_attribute(key,str(value))
            pose=protocol['camera_location_m'];sensor=world.spawn_actor(bp,carla.Transform(carla.Location(x=pose[0],y=pose[1],z=pose[2])),attach_to=ego);owned.append(sensor)
            buffer=queue.Queue();buffers[name]=buffer;sensor.listen(buffer.put)
        for _ in range(protocol['occluder_settle_frames']):world.tick(30)
        if case=='static':freeze_occluder('initial_settlement',0.)
        initial={r:actor_state(a) for r,a in actors.items()};atomic_json(out/'initial_state.json',{'actors':initial,'route_start':[origin.x,origin.y],'road_yaw_deg':start.rotation.yaw,'protocol':protocol,'case':case})
        atomic_json(out/'collision_sensor_registration.json',registration)
        for values in events.values():values.clear()
        for buffer in buffers.values():
            while not buffer.empty():buffer.get_nowait()
        writer=cv2.VideoWriter(str(out/'rgb.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),1/(4*dt),(width,height))
        if not writer.isOpened():raise RuntimeError('RGB video writer failed')
        writers['rgb']=writer;track=VisibleTrack(protocol['minimum_visible_pixels'],protocol['maximum_track_age_s']);rows_file=(out/'steps.jsonl').open('w')
        samples=[];reader_calls=0;previous_visible=None;changes=[];started=time.monotonic();result['status']='running'
        for step in range(round(protocol['duration_s']/dt)):
            t=step*dt
            if case=='blink' and step==round(protocol['blink_start_s']/dt):occluder=spawn_occluder()
            if case=='blink' and step==round(protocol['blink_start_s']/dt)+protocol['occluder_settle_frames']:freeze_occluder('blink_settlement',t)
            if case=='blink' and step==round(protocol['blink_end_s']/dt):
                if not occluder.destroy():raise RuntimeError('Blink occluder removal failed')
                actors.pop('occluder');occluder=None
            frame=world.tick(30);images={};sensor_metadata={}
            for name,buffer in buffers.items():
                im=matching_frame(buffer,frame,cfg['sensor_timeout_s']);images[name]=np.frombuffer(im.raw_data,np.uint8).reshape(height,width,4).copy()
                tr=im.transform;sensor_metadata[name]={'frame':im.frame,'timestamp':im.timestamp,'position_m':[tr.location.x,tr.location.y,tr.location.z],'rotation_deg':[tr.rotation.roll,tr.rotation.pitch,tr.rotation.yaw]}
            assert abs(sensor_metadata['rgb']['timestamp']-sensor_metadata['instance']['timestamp'])<1e-8
            assert math.dist(sensor_metadata['rgb']['position_m'],sensor_metadata['instance']['position_m'])<1e-6
            pixels=visible_pixels(images['instance'],crosser.id,tuple(protocol['crosser_semantic_tags']))
            def read_visible():
                nonlocal reader_calls
                reader_calls+=1;p=crosser.get_location();v=crosser.get_velocity()
                return Measurement(frame,t,(p.x-origin.x)*forward.x+(p.y-origin.y)*forward.y,(p.x-origin.x)*right.x+(p.y-origin.y)*right.y,v.x*forward.x+v.y*forward.y,v.x*right.x+v.y*right.y)
            observation=track.update(frame,t,pixels['pixel_count'],read_visible)
            # Truth is captured for evaluation only after the visibility-gated observation is constructed.
            truth={r:actor_state(a) for r,a in actors.items()};p=crosser.get_location();y=(p.x-origin.x)*right.x+(p.y-origin.y)*right.y
            crossing_speed=protocol['crosser_speed_mps'] if t>=protocol['crosser_start_s'] and y>protocol['crosser_goal_y_m'] else 0.
            crosser.apply_control(carla.WalkerControl(speed=crossing_speed,direction=carla.Vector3D(x=-right.x,y=-right.y)));ego.apply_control(carla.VehicleControl(brake=1.))
            instance_file='instances/'+str(frame)+'.png'
            if not cv2.imwrite(str(out/instance_file),images['instance']):raise RuntimeError('Instance frame save failed')
            if step%4==0:writer.write(images['rgb'][:,:,:3])
            if previous_visible is None or observation.visible!=previous_visible:
                cv2.imwrite(str(out/('rgb_visibility_'+str(frame)+'.png')),images['rgb'][:,:,:3]);changes.append({'frame':frame,'time_s':t,'visible':observation.visible,'pixel_count':pixels['pixel_count']})
            previous_visible=observation.visible
            row={'step':step,'frame':frame,'time_s':t,'sensor_metadata':sensor_metadata,'instance_frame':instance_file,'pixel_measurement':pixels,'observation':asdict(observation),
                'measurement_reader_calls':reader_calls,'actors':truth,'crosser_target_speed_mps':crossing_speed,'action_applies_from_frame':frame+1,
                'occluder_present':occluder is not None,'collisions':{r:list(v) for r,v in events.items()}}
            rows_file.write(json.dumps(row,allow_nan=False)+'\n');samples.append(row)
            if step%20==0:rows_file.flush();atomic_json(out/'progress.json',{'stage':'running','step':step,'visible':observation.visible,'pixel_count':pixels['pixel_count'],'track_age_s':observation.age_s})
            if any(row['collisions'].values()):raise RuntimeError('Visibility calibration had a physical collision')
        visible_count=sum(r['observation']['visible'] for r in samples);early=[r for r in samples if r['time_s']<protocol['blink_start_s']]
        middle=[r for r in samples if protocol['blink_start_s']<=r['time_s']<protocol['crosser_start_s']]
        late=[r for r in samples if r['time_s']>=protocol['blink_end_s']]
        minimum=protocol['minimum_calibration_frames']
        if case=='clear':passed=all(r['observation']['visible'] for r in early)
        elif case=='static':passed=sum(not r['observation']['visible'] for r in early)>=minimum and sum(r['observation']['visible'] for r in late)>=minimum
        else:passed=sum(r['observation']['visible'] for r in early)>=minimum and sum(not r['observation']['visible'] for r in middle)>=protocol['blink_minimum_hidden_frames'] and sum(r['observation']['visible'] for r in late)>=minimum
        assert reader_calls==visible_count
        result.update(status='calibration_passed' if passed else 'calibration_failed',calibration_passed=passed,steps=len(samples),visible_frames=visible_count,
            hidden_frames=len(samples)-visible_count,measurement_reader_calls=reader_calls,visibility_changes=changes,occluder_settlements=settlements,wall_duration_s=time.monotonic()-started)
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc())
        raise
    finally:
        primary_error_active=sys.exc_info()[0] is not None
        if rows_file is not None:rows_file.close()
        for writer in writers.values():writer.release()
        atomic_json(out/'summary.json',result)
        receipt=cleanup_resources(client,carla,owned)
        result['resource_cleanup']=receipt;atomic_json(out/'cleanup_receipt.json',receipt);atomic_json(out/'summary.json',result)
        if receipt['status']!='passed' and not primary_error_active:raise RuntimeError('Cleanup failed after saving calibration')
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args();cfg=json.loads(args.config.read_text());p=cfg['baseline_protocol'];validate(p,cfg['simulation_dt_s']);sys.path.insert(0,cfg['carla_python'])
    import carla
    import numpy as np
    import cv2
    client=carla.Client('127.0.0.1',cfg['rpc_port']);client.set_timeout(120);world=client.get_world()
    if not world.get_map().name.endswith(p['map_suffix']):raise RuntimeError('Unexpected map')
    original=world.get_settings();settings=world.get_settings();settings.synchronous_mode=True;settings.fixed_delta_seconds=cfg['simulation_dt_s'];settings.no_rendering_mode=False
    settings.substepping=True;settings.max_substep_delta_time=.01;settings.max_substeps=10;world.apply_settings(settings);world.set_weather(carla.WeatherParameters.ClearNoon)
    atomic_json(args.out/'runtime_versions.json',{'python':sys.version,'carla_client':client.get_client_version(),'carla_server':client.get_server_version(),'numpy':np.__version__,'opencv':cv2.__version__,'model_inference':False})
    results=[];atomic_json(args.out/'pilot_summary.json',{'episodes':results,'completed':0,'expected':p['expected_episodes']})
    try:
        for case in p['cases']:
            name='visibility_'+case+'_s'+str(p['seeds'][0]);summary=fixture(cfg,p,case,p['seeds'][0],args.out/name,client,world,carla,np,cv2);summary['episode_id']=name;atomic_json(args.out/name/'summary.json',summary);results.append(summary)
            atomic_json(args.out/'pilot_summary.json',{'episodes':results,'completed':len(results),'expected':p['expected_episodes']})
        if not all(r['calibration_passed'] for r in results):raise RuntimeError('Physical visibility calibration failed')
    finally:world.apply_settings(original)


if __name__=='__main__':main()
