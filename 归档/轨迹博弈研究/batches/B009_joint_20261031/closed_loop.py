"""Three-party closed-loop comparison with shared candidates and controllers."""
from dataclasses import asdict
from trajectory_game.resource_cleanup import cleanup as cleanup_resources
from trajectory_game.actor_lifecycle import contact_covers,drain_events
import argparse
import itertools
import json
import math
from pathlib import Path
import queue
import random
import sys
import time
import traceback
from trajectory_game.carla_support import select_route,actor_state,matching_frame
from trajectory_game.response_rules import vehicle_control,target_heading_deg
from mixed_rules import MixedPolicy,parameters
from ledger import snapshot_from_states,Goals
from planning_bridge import Controller,validate_planning_protocol,encode
from physical import spawn_actors,attach_collision_sensors,pair_geometry,capture_states,applied_controls


ROLES=['ego','merger','crosser']


def atomic_json(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,indent=2,allow_nan=False));temporary.replace(path)


def episode(cfg,protocol,kind,seed,condition,method,out,client,world,carla,np,cv2):
    out.mkdir(exist_ok=False);dt=cfg['simulation_dt_s'];route=select_route(world,protocol,carla)
    start=route[0].transform;origin=start.location;yaw=start.rotation.yaw
    forward=start.get_forward_vector();right=start.get_right_vector()
    settings=parameters(kind,seed);policy=MixedPolicy(condition,settings);goals=Goals(protocol,settings)
    planner=Controller(protocol['planning'],method,dt,protocol['prefix_duration_s'],protocol['prefix_target_speed_mps']);plans_file=None;plan_count=0;plan_times=[]
    owned=[];actors={};events={r:[] for r in ROLES};writers={};rows_file=None;last_row=None
    result={'family':'vehicle_'+kind+'_mix','crossing_kind':kind,'seed':seed,'condition':condition,'method':method,
        'status':'initializing','ego_policy':'common state planner','NPC_inputs':'immutable executed three-actor snapshot',
        'private_NPC_settings':settings,'model_inference':False}
    def location(s,y=0.,z=.5):
        return carla.Location(x=origin.x+s*forward.x+y*right.x,y=origin.y+s*forward.y+y*right.y,z=origin.z+z)
    def states():return {r:actor_state(a) for r,a in actors.items()}
    geometry=pair_geometry
    def command_vehicle(role,speed,target_y,snapshot,raw):
        a=snapshot.actor(role);lookahead=6. if role=='ego' else 5.
        heading=target_heading_deg(a.s_m,a.lateral_m,a.s_m+lookahead,target_y,yaw)
        return vehicle_control(a.speed_mps,speed,raw[role]['rotation_deg'][2],heading)
    try:
        random.seed(seed);np.random.seed(seed);world.set_pedestrians_seed(seed);lib=world.get_blueprint_library()
        actors=spawn_actors(world,carla,start,kind,seed,settings,owned)
        events,registered=attach_collision_sensors(world,carla,actors,owned)
        atomic_json(out/'collision_sensor_registration.json',registered)
        front_size=protocol['video_image_size'];top_size=protocol.get('top_image_size',[800,480])
        specifications={'front':{'size':front_size,'fov':110.,'attachment':'ego','location_m':[.8,0.,2.4],'rotation_deg':[0.,0.,0.]},
            'top':{'size':top_size,'fov':90.,'world_reference_s_m':32.,'world_reference_lateral_m':-1.,'height_m':45.,'pitch_deg':-90.,'yaw_deg':yaw-90.}}
        image_queues={};cameras={}
        for name,spec in specifications.items():
            bp=lib.find('sensor.camera.rgb')
            for key,value in [('image_size_x',spec['size'][0]),('image_size_y',spec['size'][1]),('fov',spec['fov']),('sensor_tick',0)]:bp.set_attribute(key,str(value))
            if name=='front':camera=world.spawn_actor(bp,carla.Transform(carla.Location(x=.8,z=2.4)),attach_to=actors['ego'])
            else:camera=world.spawn_actor(bp,carla.Transform(location(32.,-1.,45.),carla.Rotation(pitch=-90.,yaw=yaw-90.)))
            owned.append(camera);cameras[name]=camera;buffer=queue.Queue();image_queues[name]=buffer;camera.listen(buffer.put)
        for _ in range(20):world.tick(30)
        for name,camera in cameras.items():
            transform=camera.get_transform()
            specifications[name]['actual_world_position_m']=[transform.location.x,transform.location.y,transform.location.z]
            specifications[name]['actual_world_rotation_deg']=[transform.rotation.roll,transform.rotation.pitch,transform.rotation.yaw]
        initial=states();initial_pairs=geometry(initial)
        atomic_json(out/'initial_geometry.json',{'pairs':initial_pairs,'warmup_events':events})
        if any(p['intersection_area_m2']>1e-6 for p in initial_pairs.values()):raise RuntimeError('Initial actor footprints overlap')
        for values in events.values():values.clear()
        for buffer in image_queues.values():
            while not buffer.empty():buffer.get_nowait()
        atomic_json(out/'initial_state.json',{'actors':initial,'route_start':[origin.x,origin.y],'road_yaw_deg':yaw,
            'crossing_kind':kind,'seed':seed,'condition':condition,'method':method,'private_NPC_settings':settings,'protocol':protocol})
        atomic_json(out/'camera_specifications.json',specifications)
        rows_file=(out/'steps.jsonl').open('w');plans_file=(out/'plans.jsonl').open('w')
        for name,spec in specifications.items():
            writer=cv2.VideoWriter(str(out/(name+'.mp4')),cv2.VideoWriter_fourcc(*'mp4v'),1/(dt*4),tuple(spec['size']))
            if not writer.isOpened():raise RuntimeError('Video writer failed: '+name)
            writers[name]=writer
        first_overlap=None;minimum=None;peak=0.;guard_frame=None;started=time.monotonic();status='timeout';last_images={};last_valid_snapshot=None;last_valid_frame=None
        for step in range(round(protocol['timeout_sim_s']/dt)):
            frame=world.tick(30);images={}
            for name,buffer in image_queues.items():
                image=matching_frame(buffer,frame,cfg['sensor_timeout_s']);width,height=specifications[name]['size']
                images[name]=np.frombuffer(image.raw_data,np.uint8).reshape(height,width,4)[:,:,:3].copy()
                if step%4==0:writers[name].write(images[name])
                if step==0:cv2.imwrite(str(out/(name+'_initial.png')),images[name])
            last_images=images;raw,lifecycle=capture_states(world,actors,protocol['minimum_actor_extent_m'])
            if lifecycle['world_snapshot_frame']!=frame:raise RuntimeError('Actor snapshot and camera frame differ')
            snapshot=snapshot_from_states(step*dt,raw,[origin.x,origin.y],yaw,kind) if len(raw)==3 else None
            if snapshot is not None:last_valid_snapshot=snapshot;last_valid_frame=frame
            applied,control_errors=applied_controls(actors,raw,kind);unavailable=set(lifecycle['missing_actor_roles'])|set(control_errors)
            captured={r:list(v) for r,v in events.items()};drain=None
            if unavailable and not contact_covers(unavailable,captured):
                drain=drain_events(events,lambda e:contact_covers(unavailable,e),protocol['collision_event_drain_timeout_s']);captured=drain['events']
            if unavailable or any(captured.values()):
                if snapshot is None:goals.advance_unavailable(step*dt)
                else:goals.update(snapshot)
                if goals.ready() and guard_frame is None:guard_frame=frame
                pairs=geometry(raw) if len(raw)==3 else {};clearance=min((v['clearance_m'] for v in pairs.values()),default=None);overlap=max((v['intersection_area_m2'] for v in pairs.values()),default=None)
                if clearance is not None:minimum=clearance if minimum is None else min(minimum,clearance);peak=max(peak,overlap)
                if overlap is not None and overlap>0 and first_overlap is None:first_overlap=step
                justified=not unavailable or contact_covers(unavailable,captured)
                row={'step':step,'frame':frame,'time_s':step*dt,'action_applies_from_frame':None,'actors':raw,**lifecycle,
                    'executed_snapshot':asdict(snapshot) if snapshot is not None else None,
                    'last_valid_executed_snapshot':asdict(last_valid_snapshot) if last_valid_snapshot is not None else None,'last_valid_snapshot_frame':last_valid_frame,
                    'applied_controls_at_frame':applied,'applied_control_read_errors':control_errors,'controls':{},'ego_target_speed_mps':None,'NPC_decisions':None,
                    **goals.record(),'completion_guard_frame':guard_frame,'pair_geometry':pairs,'pair_geometry_complete':len(raw)==3,
                    'footprint_clearance_m':clearance,'footprint_intersection_area_m2':overlap,'collisions':captured,
                    'terminal_without_actions':True,'terminal_reason':'collision' if justified and any(captured.values()) else 'actor_unavailable_without_related_contact','collision_event_drain':drain}
                rows_file.write(json.dumps(row,allow_nan=False)+'\n');rows_file.flush();last_row=row
                for name,img in images.items():cv2.imwrite(str(out/(name+'_terminal.png')),img)
                if not justified or not any(captured.values()):raise RuntimeError('Actor unavailable without a matching physical contact')
                status='collision';break
            merger,crosser=policy.decide(snapshot);goals.update(snapshot)
            if goals.ready() and guard_frame is None:guard_frame=frame
            if goals.exit_time is None:
                target,plan,planning_phase=planner.advance(snapshot,step,frame)
                if plan is not None:
                    plans_file.write(json.dumps(encode(plan),allow_nan=False)+'\n');plans_file.flush();plan_count+=1;plan_times.append(plan['wall_duration_s'])
            else:target=0.;plan=None;planning_phase='exit'
            commands={'ego':command_vehicle('ego',target,0.,snapshot,raw),
                'merger':command_vehicle('merger',merger.target_speed_mps,merger.target_lateral_m,snapshot,raw)}
            if goals.exit_time is not None:target=0.;commands['ego']={'steer':0.,'throttle':0.,'brake':1.}
            if kind=='pedestrian':commands['crosser']={'speed':crosser.target_speed_mps,'direction':[-right.x,-right.y,0.]}
            else:commands['crosser']=vehicle_control(snapshot.actor('crosser').speed_mps,crosser.target_speed_mps,raw['crosser']['rotation_deg'][2],yaw-90.)
            for role,command in commands.items():
                if role=='crosser' and kind=='pedestrian':actors[role].apply_control(carla.WalkerControl(speed=command['speed'],direction=carla.Vector3D(x=command['direction'][0],y=command['direction'][1])))
                else:actors[role].apply_control(carla.VehicleControl(**command))
            pairs=geometry(raw);clearance=min(v['clearance_m'] for v in pairs.values());overlap=max(v['intersection_area_m2'] for v in pairs.values())
            minimum=clearance if minimum is None else min(minimum,clearance);peak=max(peak,overlap)
            if overlap>0 and first_overlap is None:
                first_overlap=step
                for name,img in images.items():cv2.imwrite(str(out/(name+'_first_overlap.png')),img)
            row={'step':step,'frame':frame,'time_s':snapshot.time_s,'action_applies_from_frame':frame+1,
                'actors':raw,**lifecycle,'executed_snapshot':asdict(snapshot),'last_valid_snapshot_frame':last_valid_frame,'applied_controls_at_frame':applied,'controls':commands,
                'ego_target_speed_mps':target,'planning_phase':planning_phase,'planner_plan_step':planner.plan_step,'planner_plan_frame':planner.plan_frame,'NPC_decisions':{'merger':asdict(merger),'crosser':asdict(crosser)},
                **goals.record(),'completion_guard_frame':guard_frame,'pair_geometry':pairs,
                'footprint_clearance_m':clearance,'footprint_intersection_area_m2':overlap,
                'collisions':{r:list(v) for r,v in events.items()}}
            rows_file.write(json.dumps(row,allow_nan=False)+'\n');last_row=row
            if step%20==0:
                rows_file.flush();atomic_json(out/'progress.json',{'stage':'running','step':step,'ego_progress_m':snapshot.actor('ego').s_m,
                    'merger_mode':merger.mode,'crosser_mode':crosser.mode,'method':method,'planning_phase':planning_phase})
            if any(row['collisions'].values()):status='collision';break
            if abs(snapshot.actor('ego').lateral_m)>3.5 or abs(snapshot.actor('merger').lateral_m)>4.5:status='offroute';break
            if guard_frame is not None and frame>guard_frame:status='completed';break
            if time.monotonic()-started>protocol['timeout_wall_s']:status='wall_timeout';break
        for name,img in last_images.items():cv2.imwrite(str(out/(name+'_final.png')),img)
        result.update(status=status,steps=step+1,simulation_duration_s=(step+1)*dt,**goals.record(),
            post_completion_required_s=goals.required_tail,all_completion=all(v is not None for v in goals.times.values()),
            collision=bool(any(last_row['collisions'].values())),collision_events=last_row['collisions'],
            min_footprint_clearance_m=minimum,peak_footprint_intersection_area_m2=peak,first_footprint_overlap_step=first_overlap,
            final_executed_snapshot=asdict(snapshot) if snapshot is not None else None,
            final_valid_executed_snapshot=asdict(last_valid_snapshot) if last_valid_snapshot is not None else None,
            final_valid_snapshot_frame=last_valid_frame,terminal_actor_availability=last_row['actor_availability'],planning_calls=plan_count,planning_mean_wall_s=sum(plan_times)/len(plan_times) if plan_times else None,planning_max_wall_s=max(plan_times) if plan_times else None,wall_duration_s=time.monotonic()-started)
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc())
        atomic_json(out/'summary.json',result)
        raise
    finally:
        primary_error_active=sys.exc_info()[0] is not None
        if rows_file is not None:rows_file.close()
        if plans_file is not None:plans_file.close()
        for writer in writers.values():writer.release()
        atomic_json(out/'summary.json',result)
        receipt=cleanup_resources(client,carla,owned)
        result['resource_cleanup']=receipt
        atomic_json(out/'cleanup_receipt.json',receipt)
        atomic_json(out/'summary.json',result);atomic_json(out/'progress.json',{'stage':result['status']})
        if receipt['status']!='passed' and not primary_error_active:
            raise RuntimeError('Resource cleanup failed after saving the physical episode')
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();cfg=json.loads(args.config.read_text());protocol=cfg['baseline_protocol'];validate_planning_protocol(protocol,cfg['simulation_dt_s']);sys.path[:0]=[cfg['carla_python']]
    import carla
    import numpy as np
    import cv2
    client=carla.Client('127.0.0.1',cfg['rpc_port']);client.set_timeout(120);world=client.get_world()
    if not world.get_map().name.endswith(protocol['map_suffix']):raise RuntimeError('Unexpected CARLA map')
    original=world.get_settings();settings=world.get_settings();settings.synchronous_mode=True;settings.fixed_delta_seconds=cfg['simulation_dt_s']
    settings.no_rendering_mode=False;settings.substepping=True;settings.max_substep_delta_time=.01;settings.max_substeps=10
    world.apply_settings(settings);world.set_weather(carla.WeatherParameters.ClearNoon)
    atomic_json(args.out/'runtime_versions.json',{'python':sys.version,'numpy':np.__version__,'opencv':cv2.__version__,
        'carla_client':client.get_client_version(),'carla_server':client.get_server_version(),'model_inference':False})
    try:
        combinations=list(itertools.product(protocol['crossing_kinds'],protocol['seeds'],protocol['conditions'],protocol['methods']))
        assert len(combinations)==protocol['expected_episodes'];summaries=[]
        atomic_json(args.out/'pilot_summary.json',{'episodes':[],'completed':0,'expected':len(combinations)})
        for kind,seed,condition,method in combinations:
            name=f'planned_{kind}_s{seed}_{condition}_{method}'
            result=episode(cfg,protocol,kind,seed,condition,method,args.out/name,client,world,carla,np,cv2)
            result['episode_id']=name;atomic_json(args.out/name/'summary.json',result);summaries.append(result)
            atomic_json(args.out/'pilot_summary.json',{'episodes':summaries,'completed':len(summaries),'expected':len(combinations)})
    finally:world.apply_settings(original)


if __name__=='__main__':main()
