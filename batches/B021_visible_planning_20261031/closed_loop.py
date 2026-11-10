"""Moving-camera calibration and shared planning from visibility-gated measurements."""
from dataclasses import asdict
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
from trajectory_game.resource_cleanup import cleanup as cleanup_resources
from trajectory_game.actor_lifecycle import capture,snapshot_membership,contact_covers,drain_events
from trajectory_game.response_rules import Participant,Observation as NPCObservation,parameters,vehicle_control,target_heading_deg
from visibility import VisibleTrack,visible_pixels
from observer import project_actor,measure_visible
from pair_model import Controller,encode
from goals import GoalSpec,Checkpoint
from control_delivery import apply_controls
from settlement import StabilitySettings,evaluate_window,acknowledge_spawn


def atomic_json(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,indent=2,allow_nan=False));temporary.replace(path)


def validate(p,dt):
    if dt!=.05 or p['mode'] not in ['calibration','planning']:raise ValueError('Expected20Hz calibration or planning')
    if p.get('control_delivery')!='sync_batch':raise ValueError('Synchronous acknowledged control delivery required')
    if p['mode']=='calibration' and p['methods']!=['scripted']:raise ValueError('Calibration requires scripted ego')
    if p['mode']=='planning' and not set(p['methods'])<={'cv','cv_compensated','response','response_compensated'}:raise ValueError('Invalid planner grid')
    for key in ['cases','seeds','crossing_kinds','methods']:
        if not isinstance(p[key],list) or not p[key] or len(p[key])!=len(set(p[key])):raise ValueError('Missing or duplicate case axis')
    if not set(p['cases'])<={'clear','static','blink'} or not set(p['crossing_kinds'])<={'pedestrian','bicycle'} or any(type(s) is not int or not 0<=s<2**31 for s in p['seeds']):raise ValueError('Invalid scene grid')
    if p['expected_episodes']!=math.prod(len(p[k]) for k in ['cases','seeds','crossing_kinds','methods']):raise ValueError('Grid count differs')
    if not 0<p['blink_start_s']<p['blink_end_s']<p['duration_s']<=p['timeout_sim_s']:raise ValueError('Invalid event ordering')
    for kind in p['crossing_kinds']:
        if any(type(p[key][kind]) not in [int,float] or not math.isfinite(p[key][kind]) for key in ['calibration_start_by_kind','calibration_speed_by_kind','npc_decision_start_by_kind']):raise ValueError('Non-finite participant schedule')
        if not 0<p['calibration_start_by_kind'][kind]<p['blink_start_s'] or not 0<p['calibration_speed_by_kind'][kind]<=6 or not 0<=p['npc_decision_start_by_kind'][kind]<p['timeout_sim_s']:raise ValueError('Invalid participant schedule')
    if any(type(p[key]) is not int or p[key]<1 for key in ['minimum_calibration_frames','blink_minimum_hidden_frames','minimum_hidden_moving_frames']):raise ValueError('Invalid evidence counts')
    for key in ['blink_start_s','blink_end_s','crosser_start_s','duration_s','prefix_duration_s']:
        if abs(round(p[key]/dt)*dt-p[key])>1e-8:raise ValueError('Events must align with physical frames')
    stability=StabilitySettings.from_protocol(p)
    if type(p['occluder_settle_frames']) is not int or not stability.required_frames<=p['occluder_settle_frames']<=120:raise ValueError('Invalid settlement interval')
    if p['occluder_spawn_mode']!='reuse_settled_pose' or p['settling_records']!='continuous_grounded_fixture_v1':raise ValueError('Grounded continuous fixture required')
    if p['grounded_spawn_ack']!='next_physical_frame':raise ValueError('Grounded spawn requires the next physical frame')
    if not 0<p['maximum_settling_speed_mps']<=.1 or not 0<p['minimum_actor_extent_m']<.1 or not 0<p['collision_event_drain_timeout_s']<=1:raise ValueError('Invalid capture limits')
    if len(p['image_size'])!=2 or any(type(v) is not int or not 64<=v<=1920 for v in p['image_size']):raise ValueError('Invalid image size')
    if not 1<=p['fov_deg']<180 or len(p['camera_location_m'])!=3 or not all(type(v) in [int,float] and math.isfinite(v) for v in p['camera_location_m']):raise ValueError('Invalid camera geometry')
    if not 0<p['ego_goal_s_m']<p['ego_exit_s_m']<=p['route_length_m']-5 or p['planning']['ego_goal_s_m']!=p['ego_goal_s_m'] or p['planning']['cross_conflict_s_m']!=p['crosser_s_m'] or p['planning']['cross_goal_y_m']!=p['crosser_goal_y_m']:raise ValueError('Physical and planning geometry differ')
    GoalSpec(p['ego_goal_mode'],p['ego_goal_s_m'],p['ego_exit_s_m'],p['post_completion_sim_s']);VisibleTrack(p['minimum_visible_pixels'],p['maximum_track_age_s'])
    for method in ['cv','response_compensated']:Controller(p['planning'],method,dt,p['prefix_duration_s'],p['prefix_target_speed_mps'],p['cold_start_target_speed_mps'])


def geometry(states):
    from shapely.geometry import MultiPoint
    polygons={role:MultiPoint([(v[0],v[1]) for v in s['bounding_box_world_vertices_m']]).convex_hull for role,s in states.items()}
    return {'_'.join(pair):{'clearance_m':float(polygons[pair[0]].distance(polygons[pair[1]])),'intersection_area_m2':float(polygons[pair[0]].intersection(polygons[pair[1]]).area)} for pair in itertools.combinations(states,2)}


def fixture(cfg,p,case,seed,kind,method,out,client,world,carla,np,cv2):
    out.mkdir(exist_ok=False);(out/'instances').mkdir();dt=cfg['simulation_dt_s'];start=select_route(world,p,carla)[0].transform
    origin=[start.location.x,start.location.y];yaw=start.rotation.yaw;forward=start.get_forward_vector();right=start.get_right_vector();owned=[];actors={};occluder=None;writers={};rows_file=plans_file=None
    events={'ego':[],'crosser':[]};role_by_id={};settlements=[];other_goal=None;guard=None;plan_count=0;times=[];reader_calls=0;changes=[];previous_visible=None;last=None;setup_deliveries=[];grounded_state=None
    family='pedestrian_cross' if kind=='pedestrian' else 'bicycle_cross';settings=parameters(family,seed);settings.update(decision_start_s=p['npc_decision_start_by_kind'][kind],crossing_half_width_m=-p['crosser_goal_y_m'])
    npc=Participant(family,'responsive',p['crosser_s_m'],settings);goals=Checkpoint(GoalSpec(p['ego_goal_mode'],p['ego_goal_s_m'],p['ego_exit_s_m'],p['post_completion_sim_s']))
    planner=None if method=='scripted' else Controller(p['planning'],method,dt,p['prefix_duration_s'],p['prefix_target_speed_mps'],p['cold_start_target_speed_mps'])
    result={'case':case,'seed':seed,'crossing_kind':kind,'method':method,'mode':p['mode'],'status':'initializing','model_inference':False,'npc_parameters':settings}
    def location(s,y,z=.5):return carla.Location(x=start.location.x+s*forward.x+y*right.x,y=start.location.y+s*forward.y+y*right.y,z=start.location.z+z)
    def deliver(controlled,commands,stage):
        receipt=apply_controls(client,carla,controlled,commands)
        if receipt['status']!='passed':
            atomic_json(out/'control_delivery_failure.json',{'stage':stage,'receipt':receipt})
            raise RuntimeError('Synchronous control delivery failed')
        if stage!='closed_loop':
            setup_deliveries.append({'stage':stage,'receipt':receipt})
            atomic_json(out/'setup_control_deliveries.json',setup_deliveries)
        return receipt
    def spawn_occluder(reuse_grounded=False):
        spawn_transform=carla.Transform(location(p['occluder_s_m'],p['occluder_y_m']),start.rotation);transform=spawn_transform
        if reuse_grounded:
            if grounded_state is None:raise RuntimeError('Grounded fixture is unavailable')
            xyz=grounded_state['position_m'];rpy=grounded_state['rotation_deg']
            transform=carla.Transform(carla.Location(x=xyz[0],y=xyz[1],z=xyz[2]),carla.Rotation(roll=rpy[0],pitch=rpy[1],yaw=rpy[2]))
        a=world.spawn_actor(world.get_blueprint_library().find(p['occluder_blueprint']),spawn_transform);owned.append(a);actors['occluder']=a;role_by_id[a.id]='occluder';deliver({'occluder':a},{'occluder':{'steer':0.,'throttle':0.,'brake':1.}},'occluder_setup')
        if reuse_grounded:
            a.set_simulate_physics(False);a.set_transform(transform)
            atomic_json(out/'grounded_spawn_receipt.json',{'status':'requested','source_actor_id':grounded_state['id'],'actor_id':a.id,'requested_world_frame':world.get_snapshot().frame,'physics_enabled':False,'target_state':grounded_state})
        return a
    def freeze_occluder(stage,t):
        s=actor_state(occluder);speed=math.sqrt(sum(v*v for v in s['velocity_mps']))
        stability=evaluate_window(settling_trace,StabilitySettings.from_protocol(p))
        if not settling_trace or settling_trace[-1]['state']!=s:raise RuntimeError('Freeze state differs from stability trace')
        attempt={'stage':stage,'time_s':t,'world_frame':world.get_snapshot().frame,'speed_mps':speed,
                 'maximum_settling_speed_mps':p['maximum_settling_speed_mps'],'accepted':stability['accepted'],'stability':stability,'state':s}
        target=out/'occluder_freeze_attempts.json';attempts=json.loads(target.read_text()) if target.exists() else [];attempts.append(attempt);atomic_json(target,attempts)
        if not stability['accepted']:raise RuntimeError('Occluder not continuously settled')
        occluder.set_simulate_physics(False);settlements.append({'stage':stage,'time_s':t,'world_frame':world.get_snapshot().frame,'speed_before_freeze_mps':speed,'state':s,'stability':stability});return s
    try:
        random.seed(seed);np.random.seed(seed);world.set_pedestrians_seed(seed);lib=world.get_blueprint_library()
        bp=lib.find('vehicle.lincoln.mkz_2020');bp.set_attribute('role_name','hero');ego=world.spawn_actor(bp,carla.Transform(location(0.,0.),start.rotation));owned.append(ego);actors['ego']=ego;deliver({'ego':ego},{'ego':{'steer':0.,'throttle':0.,'brake':1.}},'ego_setup')
        if kind=='bicycle':other=world.spawn_actor(lib.find('vehicle.diamondback.century'),carla.Transform(location(p['crosser_s_m'],p['crosser_y_m']),carla.Rotation(yaw=yaw-90.)))
        else:
            choices=sorted(lib.filter('walker.pedestrian.*'),key=lambda b:b.id);bp=choices[seed%len(choices)]
            if bp.has_attribute('is_invincible'):bp.set_attribute('is_invincible','false')
            other=world.spawn_actor(bp,carla.Transform(location(p['crosser_s_m'],p['crosser_y_m'],1.),carla.Rotation(yaw=yaw-90.)))
        owned.append(other);actors['crosser']=other;role_by_id.update({a.id:r for r,a in actors.items()});registration={}
        direction=[-right.x,-right.y,0.]
        setup={'speed':0.,'direction':direction} if kind=='pedestrian' else {'steer':0.,'throttle':0.,'brake':1.}
        deliver({'crosser':other},{'crosser':setup},'crosser_setup')
        if not 0<other.id<=65535:raise RuntimeError('Actor exceeds16bit instance ID range')
        for role in ['ego','crosser']:
            sensor=world.spawn_actor(lib.find('sensor.other.collision'),carla.Transform(),attach_to=actors[role]);owned.append(sensor)
            def callback(event,key=role):events[key].append({'frame':event.frame,'other_id':event.other_actor.id,'other_role':role_by_id.get(event.other_actor.id,'environment'),'other_type':event.other_actor.type_id,'impulse':[event.normal_impulse.x,event.normal_impulse.y,event.normal_impulse.z]})
            sensor.listen(callback);registration[role]={'actor_id':actors[role].id,'sensor_id':sensor.id}
        occluder=spawn_occluder()
        buffers={};width,height=p['image_size']
        for name,blueprint in [('rgb','sensor.camera.rgb'),('instance','sensor.camera.instance_segmentation')]:
            bp=lib.find(blueprint)
            for key,value in [('image_size_x',width),('image_size_y',height),('fov',p['fov_deg']),('sensor_tick',0),('lens_k',0),('lens_kcube',0)]:bp.set_attribute(key,str(value))
            pose=p['camera_location_m'];sensor=world.spawn_actor(bp,carla.Transform(carla.Location(x=pose[0],y=pose[1],z=pose[2])),attach_to=ego);owned.append(sensor);buffer=queue.Queue();buffers[name]=buffer;sensor.listen(buffer.put)
        settling_trace=[]
        for setup_step in range(p['occluder_settle_frames']):
            setup_frame=world.tick(30)
            if occluder is not None:
                state=actor_state(occluder);settling_trace.append({'setup_step':setup_step,'world_frame':setup_frame,'state':state,'speed_mps':math.sqrt(sum(v*v for v in state['velocity_mps']))})
        atomic_json(out/'occluder_settling_trace.json',settling_trace)
        grounded_state=freeze_occluder('preparation',0.)
        fixture_record={'source_actor_id':occluder.id,'state':grounded_state,'stability':settlements[-1]['stability'],'removed_before_episode':case!='static'}
        if case!='static':
            if not occluder.destroy():raise RuntimeError('Prepared fixture removal failed')
            actors.pop('occluder');occluder=None
        atomic_json(out/'occluder_fixture.json',fixture_record)
        tags=tuple(int(v) for v in other.semantic_tags)
        if not tags:raise RuntimeError('No actual semantic tags on crossing actor')
        initial={r:actor_state(a) for r,a in actors.items()}
        if any(v['intersection_area_m2']>1e-6 for v in geometry(initial).values()):raise RuntimeError('Initial footprints overlap')
        atomic_json(out/'initial_state.json',{'actors':initial,'route_start':origin,'road_yaw_deg':yaw,'protocol':p,'case':case,'seed':seed,'crossing_kind':kind,'method':method,'semantic_tags':tags,'npc_parameters':settings})
        atomic_json(out/'collision_sensor_registration.json',registration)
        for values in events.values():values.clear()
        for buffer in buffers.values():
            while not buffer.empty():buffer.get_nowait()
        writer=cv2.VideoWriter(str(out/'rgb.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),1/(4*dt),(width,height))
        if not writer.isOpened():raise RuntimeError('Video writer failed')
        writers['rgb']=writer;track=VisibleTrack(p['minimum_visible_pixels'],p['maximum_track_age_s']);rows_file=(out/'steps.jsonl').open('w');plans_file=(out/'plans.jsonl').open('w');started=time.monotonic();samples=[];minimum=None;peak=0.;first_overlap=None;status='timeout'
        budget=p['duration_s'] if p['mode']=='calibration' else p['timeout_sim_s']
        for step in range(round(budget/dt)):
            t=step*dt
            if case=='blink' and step==round(p['blink_start_s']/dt):occluder=spawn_occluder(True)
            if case=='blink' and step==round(p['blink_end_s']/dt):
                if not occluder.destroy():raise RuntimeError('Occluder removal failed')
                actors.pop('occluder');occluder=None
            frame=world.tick(30);images={};metadata={}
            for name,buffer in buffers.items():
                im=matching_frame(buffer,frame,cfg['sensor_timeout_s']);images[name]=np.frombuffer(im.raw_data,np.uint8).reshape(height,width,4).copy();tr=im.transform
                metadata[name]={'frame':im.frame,'timestamp':im.timestamp,'position_m':[tr.location.x,tr.location.y,tr.location.z],'rotation_deg':[tr.rotation.roll,tr.rotation.pitch,tr.rotation.yaw]}
            if metadata['rgb']['frame']!=metadata['instance']['frame'] or abs(metadata['rgb']['timestamp']-metadata['instance']['timestamp'])>1e-8 or math.dist(metadata['rgb']['position_m'],metadata['instance']['position_m'])>1e-6 or max(abs(x-y) for x,y in zip(metadata['rgb']['rotation_deg'],metadata['instance']['rotation_deg']))>1e-6:raise RuntimeError('RGB and instance views differ')
            pixels=visible_pixels(images['instance'],other.id,tags);observation=None;measurement_error=None
            def read_visible():
                nonlocal reader_calls
                reader_calls+=1;return measure_visible(actor_state(other),frame,t,origin,yaw,kind)
            try:observation=track.update(frame,t,pixels['pixel_count'],read_visible)
            except Exception:measurement_error=traceback.format_exc()
            snapshot=world.get_snapshot();present=snapshot_membership(snapshot,actors);truth,availability=capture(actors,actor_state,present,p['minimum_actor_extent_m'])
            if snapshot.frame!=frame:raise RuntimeError('Truth snapshot frame differs')
            if case=='blink' and step==round(p['blink_start_s']/dt):
                target=out/'grounded_spawn_receipt.json';receipt=acknowledge_spawn(json.loads(target.read_text()),truth['occluder'],frame,p['maximum_settling_speed_mps']);atomic_json(target,receipt)
                if receipt['status']!='passed':raise RuntimeError('Grounded pose acknowledgement failed')
                settlements.append({'stage':'grounded_reuse','time_s':t,'world_frame':frame,'speed_before_freeze_mps':receipt['speed_mps'],'state':truth['occluder']})
            missing=[r for r,v in availability.items() if v['status']!='live'];captured={r:list(v) for r,v in events.items()};drain=None
            if missing and not contact_covers(missing,captured):drain=drain_events(events,lambda e:contact_covers(missing,e),p['collision_event_drain_timeout_s']);captured=drain['events']
            pair_values=geometry(truth);clearance=min((v['clearance_m'] for v in pair_values.values()),default=None);overlap=max((v['intersection_area_m2'] for v in pair_values.values()),default=None)
            if clearance is not None:minimum=clearance if minimum is None else min(minimum,clearance);peak=max(peak,overlap)
            if overlap is not None and overlap>0 and first_overlap is None:first_overlap=step
            if 'crosser' in truth and project_actor(truth['crosser'],origin,yaw,'crosser',kind).lateral_m<=p['crosser_goal_y_m'] and other_goal is None:other_goal=t
            if 'ego' in truth:ego_state=project_actor(truth['ego'],origin,yaw,'ego','vehicle');goals.update(t,ego_state.s_m,other_goal)
            else:goals.advance_unavailable(t)
            instance_file='instances/'+str(frame)+'.png'
            if not cv2.imwrite(str(out/instance_file),images['instance']):raise RuntimeError('Lossless instance save failed')
            if step%4==0:writer.write(images['rgb'][:,:,:3])
            if step==0:cv2.imwrite(str(out/'rgb_initial.png'),images['rgb'][:,:,:3])
            if observation is not None and (previous_visible is None or observation.visible!=previous_visible):
                cv2.imwrite(str(out/('rgb_visibility_'+str(frame)+'.png')),images['rgb'][:,:,:3]);changes.append({'frame':frame,'time_s':t,'visible':observation.visible,'pixel_count':pixels['pixel_count']})
            if observation is not None:previous_visible=observation.visible
            row={'step':step,'frame':frame,'time_s':t,'sensor_metadata':metadata,'instance_frame':instance_file,'pixel_measurement':pixels,'observation':asdict(observation) if observation is not None else None,'measurement_reader_calls':reader_calls,'measurement_error':measurement_error,
                'actors':truth,'actor_availability':availability,'missing_actor_roles':missing,'world_snapshot_frame':snapshot.frame,'present_actor_ids':present,'occluder_present':occluder is not None,'collisions':captured,'collision_event_drain':drain,'pair_geometry':pair_values,
                'footprint_clearance_m':clearance,'footprint_intersection_area_m2':overlap,'ego_goal_time_s':goals.ego_goal_time_s,'other_goal_time_s':other_goal,'both_goals_time_s':goals.both_goals_time_s,'ego_exit_time_s':goals.exit_reached_time_s,'safety_observed_s':goals.safety_observation_s()}
            if missing or measurement_error is not None or any(captured.values()):
                justified=(not missing or contact_covers(missing,captured)) and any(captured.values());row.update(terminal_without_actions=True,controls={},NPC_decision=None,ego_target_speed_mps=None,action_applies_from_frame=None)
                rows_file.write(json.dumps(row,allow_nan=False)+'\n');rows_file.flush();samples.append(row);last=row
                if not justified:raise RuntimeError('Unavailable actor or measurement without related contact')
                status='collision';break
            applied={}
            for role in ['ego','crosser']:
                command=actors[role].get_control();applied[role]={'speed':command.speed,'direction':[command.direction.x,command.direction.y,command.direction.z]} if role=='crosser' and kind=='pedestrian' else {'steer':command.steer,'throttle':command.throttle,'brake':command.brake}
            other_state=project_actor(truth['crosser'],origin,yaw,'crosser',kind)
            if p['mode']=='calibration':target=p['calibration_target_speed_mps'];plan=None;phase='calibration';decision=None;other_target=p['calibration_speed_by_kind'][kind] if t>=p['calibration_start_by_kind'][kind] and other_goal is None else 0.
            else:
                decision=npc.decide(NPCObservation(t,ego_state.s_m,ego_state.speed_mps,other_state.s_m,other_state.lateral_m,other_state.speed_mps));other_target=decision.target_speed_mps
                if goals.brake_reason() is None:target,plan,phase=planner.advance(ego_state,observation,step,frame)
                else:target=0.;plan=None;phase='exit'
            if plan is not None:plans_file.write(json.dumps(encode(plan),allow_nan=False)+'\n');plans_file.flush();plan_count+=1;times.append(plan['wall_duration_s'])
            heading=target_heading_deg(ego_state.s_m,ego_state.lateral_m,ego_state.s_m+6.,0.,yaw);commands={'ego':vehicle_control(ego_state.speed_mps,target,truth['ego']['rotation_deg'][2],heading)}
            if goals.brake_reason() is not None:target=0.;commands['ego']={'steer':0.,'throttle':0.,'brake':1.}
            if kind=='pedestrian':commands['crosser']={'speed':other_target,'direction':[-right.x,-right.y,0.]}
            else:commands['crosser']=vehicle_control(other_state.speed_mps,other_target,truth['crosser']['rotation_deg'][2],yaw-90.)
            delivery=deliver({'ego':ego,'crosser':other},commands,'closed_loop')
            row.update(applied_controls_at_frame=applied,controls=commands,control_delivery=delivery,NPC_decision=asdict(decision) if decision is not None else None,ego_target_speed_mps=target,crosser_target_speed_mps=other_target,planning_phase=phase,planner_plan_step=planner.plan_step if planner is not None else None,action_applies_from_frame=frame+1)
            row['collisions']={r:list(v) for r,v in events.items()}
            if step==round(budget/dt)-1 or p['mode']=='planning' and guard is not None and frame>guard:
                final_drain=drain_events(events,lambda e:any(e.values()),p['collision_event_drain_timeout_s']);row['collisions']=final_drain['events'];row['final_contact_drain']=final_drain
            rows_file.write(json.dumps(row,allow_nan=False)+'\n');samples.append(row);last=row
            if step%20==0:rows_file.flush();atomic_json(out/'progress.json',{'stage':'running','step':step,'ego_progress_m':ego_state.s_m,'visible':observation.visible,'track_age_s':observation.age_s,'planning_phase':phase})
            if any(row['collisions'].values()):status='collision';break
            if p['mode']=='planning':
                if goals.ready() and guard is None:guard=frame
                if guard is not None and frame>guard:status='completed';break
                if abs(ego_state.lateral_m)>3.5:status='offroute';break
            if time.monotonic()-started>p['timeout_wall_s']:status='wall_timeout';break
        cv2.imwrite(str(out/'rgb_final.png'),images['rgb'][:,:,:3]);visible_count=sum(bool(r['observation'] and r['observation']['visible']) for r in samples);calibration_passed=None
        if p['mode']=='calibration':
            early=[r for r in samples if r['time_s']<p['blink_start_s']];middle=[r for r in samples if p['blink_start_s']<=r['time_s']<p['blink_end_s']];late=[r for r in samples if r['time_s']>=p['blink_end_s']]
            first_ego=project_actor(samples[0]['actors']['ego'],origin,yaw,'ego','vehicle');last_ego=project_actor(last['actors']['ego'],origin,yaw,'ego','vehicle')
            valid=len(samples)==round(p['duration_s']/dt) and not any(last['collisions'].values()) and last_ego.s_m-first_ego.s_m>=p['minimum_ego_calibration_progress_m']
            if case=='clear':valid=valid and all(r['observation']['visible'] for r in early)
            elif case=='static':valid=valid and sum(not r['observation']['visible'] for r in early)>=p['minimum_calibration_frames'] and sum(r['observation']['visible'] for r in late)>=p['minimum_calibration_frames']
            else:valid=valid and sum(r['observation']['visible'] for r in early)>=p['minimum_calibration_frames'] and sum(not r['observation']['visible'] for r in middle)>=p['blink_minimum_hidden_frames'] and sum(r['observation']['visible'] for r in late)>=p['minimum_calibration_frames'] and sum(not r['observation']['visible'] and r['observation']['valid_for_planning'] and r['observation']['sample'] is not None and math.hypot(r['observation']['sample']['v_s_mps'],r['observation']['sample']['v_lateral_mps'])>p['movement_threshold_mps'] for r in middle)>=p['minimum_hidden_moving_frames']
            calibration_passed=valid;status='calibration_passed' if valid else 'calibration_failed'
        result.update(status=status,steps=len(samples),simulation_duration_s=len(samples)*dt,calibration_passed=calibration_passed,visible_frames=visible_count,hidden_frames=len(samples)-visible_count,measurement_reader_calls=reader_calls,visibility_changes=changes,occluder_settlements=settlements,
            ego_goal_time_s=goals.ego_goal_time_s,other_goal_time_s=other_goal,both_goals_time_s=goals.both_goals_time_s,safety_observed_s=goals.safety_observation_s(),collision=any(last['collisions'].values()),collision_events=last['collisions'],minimum_clearance_m=minimum,peak_overlap_m2=peak,first_overlap_step=first_overlap,planning_calls=plan_count,planning_mean_wall_s=sum(times)/len(times) if times else None,wall_duration_s=time.monotonic()-started)
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc());raise
    finally:
        primary_error_active=sys.exc_info()[0] is not None
        if rows_file is not None:rows_file.close()
        if plans_file is not None:plans_file.close()
        for writer in writers.values():writer.release()
        atomic_json(out/'summary.json',result);receipt=cleanup_resources(client,carla,owned);result['resource_cleanup']=receipt;atomic_json(out/'cleanup_receipt.json',receipt);atomic_json(out/'summary.json',result)
        if receipt['status']!='passed' and not primary_error_active:raise RuntimeError('Cleanup failed after episode saved')
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args();cfg=json.loads(args.config.read_text());p=cfg['baseline_protocol'];validate(p,cfg['simulation_dt_s']);sys.path.insert(0,cfg['carla_python'])
    import carla
    import numpy as np
    import cv2
    client=carla.Client('127.0.0.1',cfg['rpc_port']);client.set_timeout(120);world=client.get_world()
    if not world.get_map().name.endswith(p['map_suffix']):raise RuntimeError('Unexpected map')
    original=world.get_settings();settings=world.get_settings();settings.synchronous_mode=True;settings.fixed_delta_seconds=cfg['simulation_dt_s'];settings.no_rendering_mode=False;settings.substepping=True;settings.max_substep_delta_time=.01;settings.max_substeps=10
    world.apply_settings(settings);world.set_weather(carla.WeatherParameters.ClearNoon);atomic_json(args.out/'runtime_versions.json',{'python':sys.version,'carla_client':client.get_client_version(),'carla_server':client.get_server_version(),'numpy':np.__version__,'opencv':cv2.__version__,'model_inference':False})
    results=[];atomic_json(args.out/'pilot_summary.json',{'episodes':results,'completed':0,'expected':p['expected_episodes']})
    try:
        for case,seed,kind,method in itertools.product(p['cases'],p['seeds'],p['crossing_kinds'],p['methods']):
            name=f'visible_{case}_{kind}_s{seed}_{method}';summary=fixture(cfg,p,case,seed,kind,method,args.out/name,client,world,carla,np,cv2);summary['episode_id']=name;atomic_json(args.out/name/'summary.json',summary);results.append(summary);atomic_json(args.out/'pilot_summary.json',{'episodes':results,'completed':len(results),'expected':p['expected_episodes']})
        if p['mode']=='calibration' and not all(r['calibration_passed'] for r in results):raise RuntimeError('Moving-camera calibration failed')
    finally:world.apply_settings(original)


if __name__=='__main__':main()
