"""Closed-loop raw-model and shared-planner comparison in reactive CARLA scenes."""
from __future__ import annotations
from dataclasses import asdict,replace
import argparse
import json
import math
from pathlib import Path
import random
import sys
import time
import traceback
from trajectory_game.response_rules import Observation as ParticipantObservation,Participant,parameters,vehicle_control,target_heading_deg
from trajectory_game.carla_support import select_route,actor_state
from trajectory_game.model_adapter import SimLingoAdapter
from planning import Scene,choose
from history import History,Snapshot
from goals import GoalSpec,Checkpoint
from handoff import Handoff,participant_settings
from option_clock import OptionClock
from resource_cleanup import cleanup as cleanup_resources


def atomic_json(path,value):
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(value,indent=2,allow_nan=False))
    temp.replace(path)


def episode(cfg,protocol,family,seed,condition,method,variant_id,out,client,world,carla,np,cv2):
    from shapely.geometry import MultiPoint
    out.mkdir(exist_ok=False)
    dt=cfg['simulation_dt_s']
    handoff=Handoff.from_protocol(protocol,dt)
    option_clock=OptionClock(protocol['planning'],dt)
    planner_delay=protocol.get('planner_observation_delay_s',0.)
    reaction_delay=protocol.get('npc_observation_delay_s',0.)
    if min(planner_delay,reaction_delay)<0 or max(planner_delay,reaction_delay)>20*dt:
        raise ValueError('Delay exceeds the physical warmup history')
    history=History()
    goal=Checkpoint(GoalSpec(protocol['ego_goal_mode'],protocol['ego_goal_s_m'],
        protocol['ego_exit_s_m'],protocol['post_completion_sim_s']))
    if protocol['ego_exit_s_m']+5.>protocol['route_length_m']:
        raise ValueError('Route exit requires at least five metres of route margin')
    route=select_route(world,protocol,carla)
    start=route[0].transform;forward=start.get_forward_vector();right=start.get_right_vector()
    origin=start.location;yaw=start.rotation.yaw
    conflict=protocol['conflict_s_m']
    if family=='vehicle_merge':conflict=protocol['merge_conflict_s_m']
    if condition=='low_conflict' and family!='vehicle_merge':conflict=-8.
    settings=participant_settings(parameters(family,seed),protocol.get('npc_parameter_overrides',{}))
    settings['merge_goal_s_m']=protocol['other_goal_s_m']
    npc=Participant(family,condition,conflict,settings)
    owned=[];events={'ego':[],'other':[]};rows=None;writer=None;plans=None;adapter=None
    inputs='official RGB, GNSS, IMU, speed and navigation' if method=='simlingo' else 'current ego odometry and model proposal; shared delayed other state, age and road geometry'
    result={'family':family,'seed':seed,'condition':condition,'method':method,'initial_variant':variant_id,'status':'initializing',
            'policy_inputs':inputs,'npc_parameters':settings,'conflict_s_m':conflict,
            'upstream_metric_file_logging':False,'planner_observation_delay_s':planner_delay,
            'npc_observation_delay_s':reaction_delay}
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
    def capture(frame,time_s):
        es,ey,ev=local(ego);other_s,other_y,other_speed=local(other);velocity=other.get_velocity()
        sample=Snapshot(frame,time_s,es,ey,ev,other_s,other_y,
            velocity.x*forward.x+velocity.y*forward.y,
            velocity.x*right.x+velocity.y*right.y,other_speed)
        history.push(sample)
        return sample
    try:
        import torch
        random.seed(seed);np.random.seed(seed);torch.manual_seed(seed);world.set_pedestrians_seed(seed)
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
        world.tick(30)
        atomic_json(out/'progress.json',{'stage':'loading_model','method':method})
        adapter=SimLingoAdapter(cfg,out,world,client,route,ego,out.name,carla,np)
        result['sensor_specifications']=adapter.specifications
        width,height=adapter.camera_spec['width'],adapter.camera_spec['height']
        warmup=[asdict(capture(world.tick(30),(k-20)*dt)) for k in range(20)]
        atomic_json(out/'warmup_history.json',warmup)
        for e in events.values():e.clear()
        adapter.flush()
        atomic_json(out/'initial_state.json',{'ego':actor_state(ego),'other':actor_state(other),
            'route_start':[origin.x,origin.y],'family':family,'seed':seed,'condition':condition,
            'npc_parameters':settings,'protocol':protocol,'method':method,'initial_variant':variant_id})
        rows=(out/'steps.jsonl').open('w')
        plans=(out/'plans.jsonl').open('w')
        writer=cv2.VideoWriter(str(out/'front.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),1/(dt*4),(width,height))
        if not writer.isOpened():raise RuntimeError('Video writer failed')
        entered=None;cleared=None;started=None;finished=None;ego_done=None;minimum=None;peak=0.
        first_overlap=None
        selected_target=None;selected_name=None;planning_times=[];inference_times=[];choice_counts={};plan_count=0
        began=time.monotonic();status='timeout'
        for step in range(round(protocol['timeout_sim_s']/dt)):
            frame=world.tick(30)
            snapshot=world.get_snapshot()
            original_control,proposal_speed,prediction,image,inference_ms=adapter.step(frame,snapshot.timestamp.elapsed_seconds,cfg['sensor_timeout_s'])
            applied=ego.get_control()
            applied_ego_control={'steer':applied.steer,'throttle':applied.throttle,'brake':applied.brake}
            applied=other.get_control()
            applied_other_control={'speed':applied.speed,'direction':[applied.direction.x,applied.direction.y,applied.direction.z]} if family=='pedestrian_cross' else {'steer':applied.steer,'throttle':applied.throttle,'brake':applied.brake}
            inference_times.append(inference_ms)
            if step%4==0:writer.write(image)
            if step==0:cv2.imwrite(str(out/'front_first.png'),image)
            t=step*dt;current=capture(frame,t)
            prefix=handoff.uses_prefix(step)
            if step==handoff.frame:
                atomic_json(out/'handoff_state.json',{'step':step,'time_s':t,'frame':frame,
                    'executed_snapshot':asdict(current),'ego':actor_state(ego),'other':actor_state(other),
                    'npc_committed_before_tick':npc.committed})
            ego_s,ego_y,ego_v=current.ego_s_m,current.ego_lateral_m,current.ego_speed_mps
            other_s,other_y,other_v=current.other_s_m,current.other_lateral_m,current.other_speed_mps
            perceived=history.observe(t,planner_delay);reaction=history.observe(t,reaction_delay)
            if perceived is None or reaction is None:raise RuntimeError('Physical history missing at decision time')
            for observation in [perceived,reaction]:
                if not (observation.requested_delay_s-1e-8<=observation.age_s<observation.requested_delay_s+dt+1e-8):
                    raise RuntimeError('Observation age violates the requested delay')
            obs=ParticipantObservation(t,reaction.sample.ego_s_m,reaction.sample.ego_speed_mps,other_s,other_y,other_v)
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
            goal.update(t,ego_s,finished);ego_done=goal.ego_goal_time_s
            planning_ms=0.
            if method!='simlingo' and handoff.should_plan(step,protocol['planning_interval_frames']):
                ego_box=ego.bounding_box;other_box=other.bounding_box;sample=perceived.sample
                scene=Scene(family,ego_s,ego_v,sample.other_s_m,sample.other_lateral_m,
                    sample.other_v_s_mps,sample.other_v_lateral_mps,conflict,
                    ego_box.extent.x,ego_box.extent.y,other_box.extent.x,other_box.extent.y,perceived.age_s)
                clock_input=option_clock.begin(step)
                scene=replace(scene,**clock_input)
                decision_started=time.monotonic()
                selected,options=choose(scene,method,protocol['planning'],proposal_speed)
                clock_after=option_clock.commit(selected['candidate'].name,step)
                planning_ms=(time.monotonic()-decision_started)*1000;planning_times.append(planning_ms)
                selected_target=selected['candidate'].target_speed_mps;selected_name=selected['candidate'].name
                choice_counts[selected_name]=choice_counts.get(selected_name,0)+1;plan_count+=1
                plans.write(json.dumps({'step':step,'frame':frame,'scene':asdict(scene),'method':method,
                    'model_proposal_speed_mps':proposal_speed,'selected':selected_name,'planning_ms':planning_ms,
                    'observation':{'frame':sample.frame,'time_s':sample.time_s,'age_s':perceived.age_s},
                    'planner_metadata':selected.get('metadata',{}),
                    'option_clock':{'input':clock_input,'after_selection':clock_after},
                    'options':[{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],
                                'cost':o['cost']} for o in options]},allow_nan=False)+'\n')
            target_ego=handoff.target_speed_mps if prefix else (proposal_speed if method=='simlingo' else selected_target)
            brake_reason=goal.brake_reason()
            if brake_reason is not None:
                target_ego=0.
                ego_control={'steer':0.,'throttle':0.,'brake':1.};ego.apply_control(carla.VehicleControl(**ego_control))
            elif prefix:
                ego_control=control(ego,target_ego,ego_s+6.,0.)
            elif method=='simlingo' or step==0:
                ego_control=original_control;ego.apply_control(carla.VehicleControl(**ego_control))
            else:
                ego_control=control(ego,target_ego,ego_s+6.,0.)
            if family=='pedestrian_cross':
                speed=0. if other_done else decision.target_speed_mps
                other.apply_control(carla.WalkerControl(direction=carla.Vector3D(x=-right.x,y=-right.y),speed=speed))
                other_control={'target_speed_mps':speed,'direction':[-right.x,-right.y,0.]}
            else:
                desired=decision.target_speed_mps
                if family=='vehicle_merge' and other_s>=protocol.get('npc_exit_s_m',45.):desired=0.
                if family=='vehicle_merge':
                    other_control=control(other,desired,other_s+5.,decision.target_lateral_m)
                else:
                    c=vehicle_control(other_v,desired,other.get_transform().rotation.yaw,yaw-90.)
                    other.apply_control(carla.VehicleControl(**c));other_control=c
            states={'ego':actor_state(ego),'other':actor_state(other)}
            polygons=[MultiPoint([(p[0],p[1]) for p in s['bounding_box_world_vertices_m']]).convex_hull for s in states.values()]
            distance=float(polygons[0].distance(polygons[1]));area=float(polygons[0].intersection(polygons[1]).area)
            minimum=distance if minimum is None else min(minimum,distance);peak=max(peak,area)
            if area>0 and first_overlap is None:
                first_overlap=step;cv2.imwrite(str(out/'first_footprint_overlap.png'),image)
            row={'step':step,'frame':frame,'time_s':t,'action_applies_from_frame':frame+1,**states,
                'executed_snapshot':asdict(current),'ego_control_at_frame':applied_ego_control,
                'other_control_at_frame':applied_other_control,
                'ego_progress_m':ego_s,'other_progress_m':other_s,'other_lateral_m':other_y,
                'ego_speed_mps':ego_v,'other_speed_mps':other_v,'ego_target_speed_mps':target_ego,
                'ego_control':ego_control,'other_control':other_control,'npc_decision':asdict(decision),
                'method':method,'model_control':original_control,'model_proposal_speed_mps':proposal_speed,
                'ego_goal_mode':goal.spec.mode,'goal_brake_reason':brake_reason,
                'control_phase':'common_prefix' if prefix else 'planner',
                'ego_exit_time_s':goal.exit_reached_time_s,
                'both_goals_time_s':goal.both_goals_time_s,'post_completion_observed_s':goal.safety_observation_s(),
                'planner_observation':{'frame':perceived.sample.frame,'time_s':perceived.sample.time_s,'age_s':perceived.age_s},
                'npc_ego_observation':{'frame':reaction.sample.frame,'time_s':reaction.sample.time_s,'age_s':reaction.age_s},
                'model_prediction':prediction,'selected_candidate':selected_name,
                'inference_ms':inference_ms,'planning_ms':planning_ms,
                'footprint_clearance_m':distance,'footprint_intersection_area_m2':area,
                'collisions':{key:list(values) for key,values in events.items()}}
            rows.write(json.dumps(row,allow_nan=False)+'\n')
            if step%20==0:
                rows.flush();plans.flush();atomic_json(out/'progress.json',{'stage':'running','step':step,'ego_progress_m':ego_s,'npc_mode':decision.mode,'method':method,'selected_candidate':selected_name})
            if events['ego'] or events['other']:status='collision';break
            if abs(ego_y)>3.5:status='offroute';break
            if goal.ready():status='completed';break
            if time.monotonic()-began>protocol['timeout_wall_s']:status='wall_timeout';break
        result.update(status=status,steps=step+1,simulation_duration_s=(step+1)*dt,
            ego_completion=ego_done is not None,other_completion=finished is not None,
            ego_goal_time_s=ego_done,other_start_time_s=started,other_enter_shared_time_s=entered,
            other_clear_shared_time_s=cleared,other_goal_time_s=finished,
            ego_progress_m=ego_s,other_progress_m=other_s,other_lateral_m=other_y,
            collision=bool(events['ego'] or events['other']),collision_events=events,
            min_footprint_clearance_m=minimum,peak_footprint_intersection_area_m2=peak,
            first_footprint_overlap_step=first_overlap,
            plan_count=plan_count,candidate_choice_counts=choice_counts,
            inference_mean_ms=float(np.mean(inference_times)),
            ego_goal_mode=goal.spec.mode,both_goals_time_s=goal.both_goals_time_s,
            planner_handoff_step=handoff.frame,ego_prefix_duration_s=handoff.frame*dt,
            ego_prefix_target_speed_mps=handoff.target_speed_mps,
            ego_exit_time_s=goal.exit_reached_time_s,
            post_completion_required_s=goal.spec.safety_tail_s,post_completion_observed_s=goal.safety_observation_s(),
            planning_mean_ms=float(np.mean(planning_times)) if planning_times else 0.,
            planning_p95_ms=float(np.percentile(planning_times,95)) if planning_times else 0.,
            wall_duration_s=time.monotonic()-began)
    except Exception:
        result.update(status='infrastructure_failure',error=traceback.format_exc())
        atomic_json(out/'summary.json',result)
        raise
    finally:
        primary_error_active=sys.exc_info()[0] is not None
        if rows is not None:rows.close()
        if plans is not None:plans.close()
        if writer is not None:writer.release()
        atomic_json(out/'summary.json',result)
        receipt=cleanup_resources(client,carla,owned,adapter)
        result['resource_cleanup']=receipt
        atomic_json(out/'cleanup_receipt.json',receipt)
        atomic_json(out/'summary.json',result);atomic_json(out/'progress.json',{'stage':result['status']})
        if receipt['status']!='passed' and not primary_error_active:
            raise RuntimeError('Resource cleanup failed after the episode record was saved')
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();cfg=json.loads(args.config.read_text());protocol=cfg['baseline_protocol']
    sys.path[:0]=[cfg['carla_python']]
    import carla
    import numpy as np
    import cv2
    import torch
    import importlib.metadata
    torch.set_num_threads(cfg['cpu_threads'])
    client=carla.Client('127.0.0.1',cfg['rpc_port']);client.set_timeout(120);world=client.get_world()
    if not world.get_map().name.endswith(protocol['map_suffix']):raise RuntimeError('Unexpected CARLA map')
    atomic_json(args.out/'runtime_versions.json',{'python':sys.version,'numpy':np.__version__,
        'opencv':cv2.__version__,'carla_client':client.get_client_version(),'carla_server':client.get_server_version(),
        **{name:importlib.metadata.version(name) for name in ['torch','transformers','peft','pytorch-lightning']}})
    original=world.get_settings();settings=world.get_settings();settings.synchronous_mode=True
    settings.fixed_delta_seconds=cfg['simulation_dt_s'];settings.no_rendering_mode=False
    settings.substepping=True;settings.max_substep_delta_time=.01;settings.max_substeps=10
    world.apply_settings(settings);world.set_weather(carla.WeatherParameters.ClearNoon)
    summaries=[]
    variants=protocol['initial_variants']
    expected=len(protocol['families'])*len(protocol['seeds'])*len(protocol['conditions'])*len(protocol['methods'])*len(variants)
    atomic_json(args.out/'pilot_summary.json',{'episodes':[],'completed':0,'expected':expected})
    try:
        for family in protocol['families']:
            for seed in protocol['seeds']:
                for condition in protocol['conditions']:
                    for variant in variants:
                        effective={**protocol,**{k:v for k,v in variant.items() if k!='id'}}
                        for method in protocol['methods']:
                            name=f'{family}_s{seed}_{condition}_v{variant["id"]}_{method}'
                            result=episode(cfg,effective,family,seed,condition,method,variant['id'],args.out/name,client,world,carla,np,cv2)
                            result['episode_id']=name;atomic_json(args.out/name/'summary.json',result)
                            summaries.append(result);atomic_json(args.out/'pilot_summary.json',{'episodes':summaries,'completed':len(summaries),'expected':expected})
    finally:world.apply_settings(original)


if __name__=='__main__':main()
