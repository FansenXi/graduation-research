"""CARLA paired interventions with independent reactive traffic participants."""
from __future__ import annotations
from dataclasses import asdict
import argparse
import json
import math
import os
from pathlib import Path
import queue
import random
import sys
import time
import traceback
from response_rules import Observation,Participant,parameters,intervention_speed,vehicle_control,target_heading_deg
from carla_support import select_route,actor_state,matching_frame


def atomic_json(path,value):
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(value,indent=2,allow_nan=False))
    temp.replace(path)


def episode(cfg,protocol,family,seed,condition,action,out,client,world,carla,np,cv2):
    from shapely.geometry import MultiPoint
    out.mkdir(exist_ok=False)
    route=select_route(world,protocol,carla)
    start=route[0].transform;forward=start.get_forward_vector();right=start.get_right_vector()
    origin=start.location;yaw=start.rotation.yaw
    conflict=protocol['conflict_s_m']
    if family=='vehicle_merge':conflict=protocol['merge_conflict_s_m']
    if condition=='low_conflict' and family!='vehicle_merge':conflict=-8.
    settings=parameters(family,seed)
    settings['merge_goal_s_m']=protocol['other_goal_s_m']
    npc=Participant(family,condition,conflict,settings)
    owned=[];events={'ego':[],'other':[]};rows=None;writer=None
    result={'family':family,'seed':seed,'condition':condition,'action':action,'status':'initializing',
            'policy_inputs':'executed CARLA state and time','npc_parameters':settings,'conflict_s_m':conflict}
    def location(s,y=0.,z=.5):
        return carla.Location(x=origin.x+s*forward.x+y*right.x,y=origin.y+s*forward.y+y*right.y,z=origin.z+z)
    def local(actor):
        p=actor.get_location();v=actor.get_velocity()
        return ((p.x-origin.x)*forward.x+(p.y-origin.y)*forward.y,
                (p.x-origin.x)*right.x+(p.y-origin.y)*right.y,
                math.hypot(v.x,v.y))
    def control(actor,desired,target_s,target_y):
        s,y,v=local(actor)
        heading=target_heading_deg(s,y,target_s,target_y,yaw)
        c=vehicle_control(v,desired,actor.get_transform().rotation.yaw,heading)
        actor.apply_control(carla.VehicleControl(**c))
        return c
    try:
        random.seed(seed);np.random.seed(seed);world.set_pedestrians_seed(seed)
        lib=world.get_blueprint_library()
        ego_bp=lib.find('vehicle.lincoln.mkz_2020');ego_bp.set_attribute('role_name','hero')
        ego=world.spawn_actor(ego_bp,carla.Transform(location(0.),start.rotation));owned.append(ego)
        ego.apply_control(carla.VehicleControl(brake=1.))
        if family=='vehicle_merge':
            other=world.spawn_actor(lib.find('vehicle.tesla.model3'),carla.Transform(location(8.,-3.5),start.rotation))
        elif family=='bicycle_cross':
            other=world.spawn_actor(lib.find('vehicle.diamondback.century'),carla.Transform(location(conflict,4.2),carla.Rotation(yaw=yaw-90)))
        else:
            bp=sorted(lib.filter('walker.pedestrian.*'),key=lambda b:b.id)[seed%len(lib.filter('walker.pedestrian.*'))]
            if bp.has_attribute('is_invincible'):bp.set_attribute('is_invincible','false')
            other=world.spawn_actor(bp,carla.Transform(location(conflict,4.2,1.),carla.Rotation(yaw=yaw-90)))
        owned.append(other)
        if family!='pedestrian_cross':other.apply_control(carla.VehicleControl(brake=1.))
        for role,actor in [('ego',ego),('other',other)]:
            sensor=world.spawn_actor(lib.find('sensor.other.collision'),carla.Transform(),attach_to=actor)
            owned.append(sensor)
            def callback(event,key=role):
                events[key].append({'frame':event.frame,'other_id':event.other_actor.id,
                    'other_type':event.other_actor.type_id,'impulse':[event.normal_impulse.x,event.normal_impulse.y,event.normal_impulse.z]})
            sensor.listen(callback)
        bp=lib.find('sensor.camera.rgb');width,height=protocol['video_image_size']
        for name,value in [('image_size_x',width),('image_size_y',height),('fov',110),('sensor_tick',0)]:bp.set_attribute(name,str(value))
        camera=world.spawn_actor(bp,carla.Transform(carla.Location(x=.8,z=2.4)),attach_to=ego)
        owned.append(camera);images=queue.Queue();camera.listen(images.put)
        for _ in range(20):world.tick(30)
        for e in events.values():e.clear()
        while not images.empty():images.get_nowait()
        atomic_json(out/'initial_state.json',{'ego':actor_state(ego),'other':actor_state(other),
            'route_start':[origin.x,origin.y],'family':family,'seed':seed,'condition':condition,
            'npc_parameters':settings,'protocol':protocol})
        dt=cfg['simulation_dt_s'];rows=(out/'steps.jsonl').open('w')
        writer=cv2.VideoWriter(str(out/'front.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),1/(dt*4),(width,height))
        if not writer.isOpened():raise RuntimeError('Video writer failed')
        entered=None;cleared=None;started=None;finished=None;ego_done=None;minimum=None;peak=0.
        began=time.monotonic();status='timeout'
        for step in range(round(protocol['timeout_sim_s']/dt)):
            frame=world.tick(30)
            image=matching_frame(images,frame)
            image=np.frombuffer(image.raw_data,np.uint8).reshape(height,width,4)[:,:,:3].copy()
            if step%4==0:writer.write(image)
            if step==0:cv2.imwrite(str(out/'front_first.png'),image)
            ego_s,ego_y,ego_v=local(ego);other_s,other_y,other_v=local(other);t=step*dt
            obs=Observation(t,ego_s,ego_v,other_s,other_y,other_v)
            decision=npc.decide(obs)
            if npc.committed and started is None:started=t
            if family=='vehicle_merge':
                in_shared=abs(other_y)<1.75
                other_done=other_s>=protocol['other_goal_s_m'] and (condition=='low_conflict' or abs(other_y)<.5)
            else:
                in_shared=abs(other_y)<1.8
                other_done=other_y<=-settings['crossing_half_width_m']
            if in_shared and entered is None:entered=t
            if entered is not None and not in_shared and cleared is None:cleared=t
            if other_done and finished is None:finished=t
            if ego_s>=protocol['ego_goal_s_m'] and ego_done is None:ego_done=t
            target_ego=0. if ego_done is not None else intervention_speed(t,action,protocol)
            ego_control=control(ego,target_ego,ego_s+6.,0.)
            if family=='pedestrian_cross':
                speed=0. if other_done else decision.target_speed_mps
                other.apply_control(carla.WalkerControl(direction=carla.Vector3D(x=-right.x,y=-right.y),speed=speed))
                other_control={'target_speed_mps':speed}
            else:
                desired=decision.target_speed_mps
                if family=='vehicle_merge':
                    other_control=control(other,desired,other_s+5.,decision.target_lateral_m)
                else:
                    c=vehicle_control(other_v,desired,other.get_transform().rotation.yaw,yaw-90.)
                    other.apply_control(carla.VehicleControl(**c));other_control=c
            states={'ego':actor_state(ego),'other':actor_state(other)}
            polygons=[MultiPoint([(p[0],p[1]) for p in s['bounding_box_world_vertices_m']]).convex_hull for s in states.values()]
            distance=float(polygons[0].distance(polygons[1]));area=float(polygons[0].intersection(polygons[1]).area)
            minimum=distance if minimum is None else min(minimum,distance);peak=max(peak,area)
            row={'step':step,'frame':frame,'time_s':t,'action_applies_from_frame':frame+1,**states,
                'ego_progress_m':ego_s,'other_progress_m':other_s,'other_lateral_m':other_y,
                'ego_speed_mps':ego_v,'other_speed_mps':other_v,'ego_target_speed_mps':target_ego,
                'ego_control':ego_control,'other_control':other_control,'npc_decision':asdict(decision),
                'footprint_clearance_m':distance,'footprint_intersection_area_m2':area,
                'collisions':{key:list(values) for key,values in events.items()}}
            rows.write(json.dumps(row,allow_nan=False)+'\n')
            if step%20==0:
                rows.flush();atomic_json(out/'progress.json',{'stage':'running','step':step,'ego_progress_m':ego_s,'npc_mode':decision.mode})
            if events['ego'] or events['other']:status='collision';break
            if abs(ego_y)>3.5:status='offroute';break
            if ego_done is not None and finished is not None:status='completed';break
            if time.monotonic()-began>protocol['timeout_wall_s']:status='wall_timeout';break
        result.update(status=status,steps=step+1,simulation_duration_s=(step+1)*dt,
            ego_completion=ego_done is not None,other_completion=finished is not None,
            ego_goal_time_s=ego_done,other_start_time_s=started,other_enter_shared_time_s=entered,
            other_clear_shared_time_s=cleared,other_goal_time_s=finished,
            ego_progress_m=ego_s,other_progress_m=other_s,other_lateral_m=other_y,
            collision=bool(events['ego'] or events['other']),collision_events=events,
            min_footprint_clearance_m=minimum,peak_footprint_intersection_area_m2=peak,
            wall_duration_s=time.monotonic()-began)
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc())
        raise
    finally:
        if rows is not None:rows.close()
        if writer is not None:writer.release()
        for actor in reversed(owned):
            if isinstance(actor,carla.Sensor) and actor.is_listening():actor.stop()
        if owned:client.apply_batch_sync([carla.command.DestroyActor(a.id) for a in reversed(owned)],True)
        atomic_json(out/'summary.json',result);atomic_json(out/'progress.json',{'stage':result['status']})
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();cfg=json.loads(args.config.read_text());protocol=cfg['baseline_protocol']
    sys.path[:0]=[cfg['carla_python']]
    import carla
    import numpy as np
    import cv2
    client=carla.Client('127.0.0.1',cfg['rpc_port']);client.set_timeout(120);world=client.get_world()
    if not world.get_map().name.endswith(protocol['map_suffix']):raise RuntimeError('Unexpected CARLA map')
    atomic_json(args.out/'runtime_versions.json',{'python':sys.version,'numpy':np.__version__,
        'opencv':cv2.__version__,'carla_client':client.get_client_version(),'carla_server':client.get_server_version()})
    original=world.get_settings();settings=world.get_settings();settings.synchronous_mode=True
    settings.fixed_delta_seconds=cfg['simulation_dt_s'];settings.no_rendering_mode=False
    settings.substepping=True;settings.max_substep_delta_time=.01;settings.max_substeps=10
    world.apply_settings(settings);world.set_weather(carla.WeatherParameters.ClearNoon)
    summaries=[]
    expected=len(protocol['families'])*len(protocol['seeds'])*len(protocol['conditions'])*len(protocol['actions'])
    try:
        for family in protocol['families']:
            for seed in protocol['seeds']:
                for condition in protocol['conditions']:
                    for action in protocol['actions']:
                        name=f'{family}_s{seed}_{condition}_{action}'
                        result=episode(cfg,protocol,family,seed,condition,action,args.out/name,client,world,carla,np,cv2)
                        result['episode_id']=name;atomic_json(args.out/name/'summary.json',result)
                        summaries.append(result);atomic_json(args.out/'pilot_summary.json',{'episodes':summaries,'completed':len(summaries),'expected':expected})
    finally:world.apply_settings(original)


if __name__=='__main__':main()
