"""Physical pair-contact coverage and post-contact actor lifecycle calibration."""
from dataclasses import asdict
from trajectory_game.resource_cleanup import cleanup as cleanup_resources
from trajectory_game.actor_lifecycle import contact_covers,drain_events
import itertools
import json
import math
import random
import sys
import traceback
from trajectory_game.carla_support import select_route,matching_frame
from trajectory_game.response_rules import vehicle_control
from mixed_rules import parameters
from ledger import snapshot_from_states
from physical import ROLES,spawn_actors,attach_collision_sensors,camera,route_location,pair_geometry,capture_states,contact_spec,contact_proof


def atomic_json(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,indent=2,allow_nan=False));temporary.replace(path)


def fixture(cfg,protocol,kind,seed,case,out,client,world,carla,np,cv2):
    out.mkdir(exist_ok=False);settings=parameters(kind,seed);start=select_route(world,protocol,carla)[0].transform
    owned=[];actors={};events={r:[] for r in ROLES};writer=None;rows_file=None;last=None
    driver,pair,observers,layout=contact_spec(case,kind)
    result={'purpose':'physical pair-contact and lifecycle gate','crossing_kind':kind,'seed':seed,'geometry_case':case,
        'status':'initializing','geometry_passed':False,'model_inference':False,'collision_evidence_protocol':protocol['collision_evidence_protocol']}
    try:
        random.seed(seed);np.random.seed(seed);world.set_pedestrians_seed(seed)
        actors=spawn_actors(world,carla,start,kind,seed,settings,owned,layout)
        events,registered=attach_collision_sensors(world,carla,actors,owned)
        width,height=protocol.get('top_image_size',[800,480])
        top,images=camera(world,carla,width,height,90.,carla.Transform(route_location(carla,start,32.,-1.,45.),
            carla.Rotation(pitch=-90.,yaw=start.rotation.yaw-90.)),owned)
        for _ in range(20):world.tick(30)
        initial,lifecycle=capture_states(world,actors,protocol['minimum_actor_extent_m'])
        if lifecycle['missing_actor_roles']:raise RuntimeError('Initial actors unavailable')
        pairs=pair_geometry(initial)
        if any(p['intersection_area_m2']>1e-6 for p in pairs.values()):raise RuntimeError('Geometry fixture starts with overlapping actors')
        atomic_json(out/'initial_state.json',{'actors':initial,'protocol':protocol,'layout_overrides':layout,
            'route_start':[start.location.x,start.location.y],'road_yaw_deg':start.rotation.yaw,
            'private_NPC_settings':settings,'crossing_kind':kind,'seed':seed,'case':case})
        atomic_json(out/'initial_geometry.json',{'pairs':pairs,'warmup_events':events})
        atomic_json(out/'collision_sensor_registration.json',registered)
        for values in events.values():values.clear()
        while not images.empty():images.get_nowait()
        writer=cv2.VideoWriter(str(out/'top.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),1/(cfg['simulation_dt_s']*4),(width,height))
        if not writer.isOpened():raise RuntimeError('Geometry video writer failed')
        rows_file=(out/'steps.jsonl').open('w');dt=cfg['simulation_dt_s'];goal_time=None;first_event=None;first_unavailable=None
        status='geometry_failed';last_valid=None;last_valid_frame=None
        for step in range(round(protocol['geometry_timeout_sim_s']/dt)):
            frame=world.tick(30);image=matching_frame(images,frame,cfg['sensor_timeout_s'])
            image=np.frombuffer(image.raw_data,np.uint8).reshape(height,width,4)[:,:,:3].copy()
            if step%4==0:writer.write(image)
            if step==0:cv2.imwrite(str(out/'top_initial.png'),image)
            raw,lifecycle=capture_states(world,actors,protocol['minimum_actor_extent_m'])
            if lifecycle['world_snapshot_frame']!=frame:raise RuntimeError('Actor and camera frames differ')
            missing=lifecycle['missing_actor_roles'];snapshot=snapshot_from_states(step*dt,raw,[start.location.x,start.location.y],start.rotation.yaw,kind) if len(raw)==3 else None
            if snapshot is not None:last_valid=snapshot;last_valid_frame=frame
            captured={r:list(v) for r,v in events.items()};drain=None
            if missing and not contact_covers(missing,captured):
                drain=drain_events(events,lambda e:contact_covers(missing,e),protocol['collision_event_drain_timeout_s']);captured=drain['events']
            proof=contact_proof(captured,pair,observers,protocol['minimum_collision_impulse'])
            target_events=[e for r in observers for e in captured[r] if e['other_role'] in pair and math.sqrt(sum(x*x for x in e['impulse']))>=protocol['minimum_collision_impulse']]
            if first_event is None and target_events:first_event=min(e['frame'] for e in target_events)
            if missing and first_unavailable is None:first_unavailable=frame
            commands={}
            for role in raw:
                actor=actors[role]
                if role=='crosser' and kind=='pedestrian':
                    speed=settings['cross']['desired_speed_mps'] if case=='crossing_traverse' and goal_time is None else 0.
                    right=start.get_right_vector();command={'speed':speed,'direction':[-right.x,-right.y,0.]}
                    actor.apply_control(carla.WalkerControl(speed=speed,direction=carla.Vector3D(x=-right.x,y=-right.y)))
                else:
                    speed=3. if role==driver and first_event is None else 0.
                    if role=='crosser' and case=='crossing_traverse' and goal_time is None:speed=settings['cross']['desired_speed_mps']
                    heading=start.rotation.yaw-90. if role=='crosser' else start.rotation.yaw
                    actual_speed=math.hypot(raw[role]['velocity_mps'][0],raw[role]['velocity_mps'][1])
                    command=vehicle_control(actual_speed,speed,raw[role]['rotation_deg'][2],heading)
                    actor.apply_control(carla.VehicleControl(**command))
                commands[role]=command
            if snapshot is not None and snapshot.actor('crosser').lateral_m<=-settings['cross']['crossing_half_width_m'] and goal_time is None:goal_time=step*dt
            row={'step':step,'frame':frame,'time_s':step*dt,'actors':raw,**lifecycle,
                'executed_snapshot':asdict(snapshot) if snapshot is not None else None,
                'last_valid_executed_snapshot':asdict(last_valid) if last_valid is not None else None,'last_valid_snapshot_frame':last_valid_frame,
                'controls':commands,'action_applies_from_frame':frame+1,'collisions':captured,'target_contact_roles':list(pair),
                'required_sensor_observers':list(observers),'positive_sensor_proof':proof,'crossing_destination_time_s':goal_time,'collision_event_drain':drain}
            rows_file.write(json.dumps(row,allow_nan=False)+'\n');last=row
            if step%20==0:
                rows_file.flush();atomic_json(out/'progress.json',{'stage':'running','step':step,'geometry_case':case,
                    'missing_actor_roles':missing,'sensor_proof':proof})
            if missing and not contact_covers(missing,captured):raise RuntimeError('Actor loss without a related contact')
            if case=='post_contact_lifecycle':
                if 'crosser' in missing and all(proof.values()) and first_unavailable is not None and frame>=first_unavailable+protocol['lifecycle_guard_frames']:
                    status='geometry_passed';break
            elif pair:
                if missing:raise RuntimeError('Contact fixture lost an actor before its sensor guard')
                if all(proof.values()) and first_event is not None and frame>=first_event+protocol['contact_guard_frames']:status='geometry_passed';break
            else:
                if missing or any(captured.values()):break
                if goal_time is not None and step*dt>=goal_time+.1-1e-8:status='geometry_passed';break
        cv2.imwrite(str(out/'top_final.png'),image)
        result.update(status=status,geometry_passed=status=='geometry_passed',steps=step+1,simulation_duration_s=(step+1)*dt,
            crossing_destination_time_s=goal_time,target_contact_roles=list(pair),required_sensor_observers=list(observers),positive_sensor_proof=last['positive_sensor_proof'],
            collision_events=last['collisions'],first_target_event_frame=first_event,last_observed_frame=frame,
            first_unavailable_frame=first_unavailable,missing_actor_roles=last['missing_actor_roles'],
            final_valid_executed_snapshot=asdict(last_valid) if last_valid is not None else None,
            final_valid_snapshot_frame=last_valid_frame,terminal_actor_availability=last['actor_availability'])
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc())
        atomic_json(out/'summary.json',result)
        raise
    finally:
        primary_error_active=sys.exc_info()[0] is not None
        if rows_file is not None:rows_file.close()
        if writer is not None:writer.release()
        atomic_json(out/'summary.json',result)
        receipt=cleanup_resources(client,carla,owned)
        result['resource_cleanup']=receipt
        atomic_json(out/'cleanup_receipt.json',receipt)
        atomic_json(out/'summary.json',result);atomic_json(out/'progress.json',{'stage':result['status']})
        if receipt['status']!='passed' and not primary_error_active:
            raise RuntimeError('Resource cleanup failed after saving the physical episode')
    return result


def run_geometry(cfg,protocol,out,client,world,carla,np,cv2):
    combinations=list(itertools.product(protocol['crossing_kinds'],protocol['seeds'],protocol['geometry_cases']))
    assert len(combinations)==protocol['expected_episodes'];summaries=[]
    atomic_json(out/'pilot_summary.json',{'episodes':[],'completed':0,'expected':len(combinations)})
    for kind,seed,case in combinations:
        name=f'geometry_{kind}_s{seed}_{case}';result=fixture(cfg,protocol,kind,seed,case,out/name,client,world,carla,np,cv2)
        result['episode_id']=name;atomic_json(out/name/'summary.json',result);summaries.append(result)
        atomic_json(out/'pilot_summary.json',{'episodes':summaries,'completed':len(summaries),'expected':len(combinations)})
    atomic_json(out/'geometry_gate.json',{'status':'passed' if all(s['geometry_passed'] for s in summaries) else 'failed',
        'evidence_protocol':protocol['collision_evidence_protocol'],
        'cases':[{k:s[k] for k in ['episode_id','geometry_case','geometry_passed']} for s in summaries]})
    if not all(s['geometry_passed'] for s in summaries):raise RuntimeError('Mixed-scene physical geometry gate failed')
