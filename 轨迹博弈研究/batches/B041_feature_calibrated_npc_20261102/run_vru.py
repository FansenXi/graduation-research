"""Physical crossing interventions with a frozen learned stochastic participant."""
import argparse,hashlib,itertools,json,math,queue,sys,time,traceback
from pathlib import Path
import numpy as np
from npc_policy import Policy
from speed_control import SpeedController
from control_delivery import apply_controls
from measurements import route_projection,control_record,physics_record
from trajectory_game.carla_support import select_route,actor_state,matching_frame
from trajectory_game.actor_lifecycle import capture,snapshot_membership,drain_events
from trajectory_game.resource_cleanup import cleanup


def atomic(path,value):
    temp=path.with_suffix('.tmp');temp.write_text(json.dumps(value,indent=2,allow_nan=False));temp.replace(path)


def episode(cfg,p,family,seed,method,variant,version,out,client,world,carla,cv2):
    from shapely.geometry import MultiPoint
    out.mkdir();dt=p['simulation_dt_s'];prefix=round(p['ego_prefix_duration_s']/dt);interval=round(p['NPC_decision_interval_s']/dt)
    route=select_route(world,p,carla);start=route[0].transform;forward=start.get_forward_vector();right=start.get_right_vector()
    origin=[start.location.x,start.location.y];yaw=start.rotation.yaw;conflict=variant['conflict_s_m']
    initial_y=p['initial_other_lateral_m']
    goal=np.asarray([conflict,-5.6],float)
    policy=Policy(Path(__file__).parent,family,seed,version,[conflict,initial_y],goal)
    controllers={r:SpeedController('pi_hold') for r in ['ego','other']};owned=[];actors={};events={r:[] for r in controllers}
    camera=None;writer=None;stream=None;rows=[];begin=time.monotonic();pending=None;pending_signed=0.;previous=None
    ego_goal=npc_goal=both_goal=None;minimum=None;peak=0.;status='timeout';decision_tick=0;pending_heading=-math.pi/2
    summary={'family':family,'seed':seed,'method':method,'initial_variant':variant['id'],'status':'initializing',
             'policy_sha256':policy.sha256,'private_state':policy.private,'model_inference':False,'NPC_version':version,
             'policy_inputs':p['policy_inputs'],'training_domain':p['training_domain']}
    def location(s,y=0.,z=.5):return carla.Location(x=start.location.x+s*forward.x+y*right.x,y=start.location.y+s*forward.y+y*right.y,z=start.location.z+z)
    def vector(sign=-1.):return [sign*right.x,sign*right.y,0.]
    def heading_vector(angle):return [math.cos(angle)*forward.x+math.sin(angle)*right.x,math.cos(angle)*forward.y+math.sin(angle)*right.y,0.]
    def read():
        snap=world.get_snapshot();states,availability=capture(actors,actor_state,snapshot_membership(snap,actors),1e-5)
        if len(states)!=2:raise RuntimeError('Invalid measured actor state: '+json.dumps(availability))
        return snap,states,availability
    def commands_stop():return {'ego':{'steer':0.,'throttle':0.,'brake':1.},'other':{'speed':0.,'direction':vector()} if family=='pedestrian_cross' else {'steer':0.,'throttle':0.,'brake':1.}}
    def send(commands):
        value=apply_controls(client,carla,actors,commands)
        if value['status']!='passed':raise RuntimeError('Control acknowledgement failed: '+json.dumps(value))
        return value
    try:
        world.set_pedestrians_seed(seed);lib=world.get_blueprint_library()
        ego=world.spawn_actor(lib.find('vehicle.lincoln.mkz_2020'),carla.Transform(location(0.),start.rotation));owned.append(ego);actors['ego']=ego
        if family=='bicycle_cross':
            other=world.spawn_actor(lib.find(p['two_wheeler_blueprint']),carla.Transform(location(conflict,initial_y),carla.Rotation(yaw=yaw-90)))
        else:
            bp=sorted(lib.filter('walker.pedestrian.*'),key=lambda x:x.id)[0]
            if bp.has_attribute('is_invincible'):bp.set_attribute('is_invincible','false')
            other=world.spawn_actor(bp,carla.Transform(location(conflict,initial_y,1.),carla.Rotation(yaw=yaw-90)))
        owned.append(other);actors['other']=other
        for role,actor in actors.items():
            sensor=world.spawn_actor(lib.find('sensor.other.collision'),carla.Transform(),attach_to=actor);owned.append(sensor)
            def callback(event,key=role):
                events[key].append({'frame':event.frame,'other_id':event.other_actor.id,'other_type':event.other_actor.type_id,
                                    'impulse':[event.normal_impulse.x,event.normal_impulse.y,event.normal_impulse.z]})
            sensor.listen(callback)
        send(commands_stop())
        for _ in range(p['warmup_frames']):world.tick(30)
        # Fresh post-spawn frame and body validation precede every recorded state.
        world.tick(30);_,initial,availability=read()
        bp=lib.find('sensor.camera.rgb')
        for key,value in [('image_size_x',640),('image_size_y',480),('fov',90),('sensor_tick',0)]:bp.set_attribute(key,str(value))
        buffer=queue.Queue();camera=world.spawn_actor(bp,carla.Transform(location(conflict-3.,0.,22.),carla.Rotation(pitch=-90,yaw=yaw)))
        owned.append(camera);camera.listen(buffer.put);writer=cv2.VideoWriter(str(out/'top.mp4'),cv2.VideoWriter_fourcc(*'mp4v'),20,(640,480))
        if not writer.isOpened():raise RuntimeError('Video writer unavailable')
        world.tick(30);snap,states,availability=read();first_frame=snap.frame
        atomic(out/'initial_state.json',{'actors':states,'origin':origin,'road_yaw_deg':yaw,'conflict_s_m':conflict,'protocol':p,'variant':variant,
          'policy_private_state':policy.private,'policy_sha256':policy.sha256,'first_frame':first_frame,
          'physics':{r:physics_record(a.get_physics_control()) for r,a in actors.items() if family!='pedestrian_cross' or r=='ego'}})
        stream=(out/'steps.jsonl').open('w');previous=commands_stop()
        for step in range(round(p['timeout_sim_s']/dt)):
            if step:world.tick(30)
            snap,states,availability=read();frame=snap.frame
            image=matching_frame(buffer,frame,25);assert abs(image.timestamp-snap.timestamp.elapsed_seconds)<1e-6
            pixels=np.frombuffer(image.raw_data,np.uint8).reshape(480,640,4)[:,:,:3];writer.write(pixels)
            if step in [0,40,80,120,200]:cv2.imwrite(str(out/f'top_{step:04d}.png'),pixels)
            own=route_projection(states['ego'],origin,yaw);otherstate=route_projection(states['other'],origin,yaw)
            v=states['other']['velocity_mps'];signed=-(v[0]*right.x+v[1]*right.y)
            polygons=[MultiPoint([(v[0],v[1]) for v in states[r]['bounding_box_world_vertices_m']]).convex_hull for r in ['ego','other']]
            clearance=float(polygons[0].distance(polygons[1]));overlap=float(polygons[0].intersection(polygons[1]).area)
            minimum=clearance if minimum is None else min(minimum,clearance);peak=max(peak,overlap)
            t=step*dt
            if ego_goal is None and own['s_m']>=p['ego_goal_s_m']:ego_goal=t
            npc_position=np.asarray([otherstate['s_m'],otherstate['lateral_m']])
            goal_distance=float(np.linalg.norm(npc_position-goal))
            if npc_goal is None and goal_distance<=p['goal_radius_m']:npc_goal=t
            if both_goal is None and ego_goal is not None and npc_goal is not None:both_goal=max(ego_goal,npc_goal)
            if step<prefix:
                target=p['ego_prefix_target_mps'];npc_target=0.;decision=None
            else:
                elapsed=(step-prefix)*dt
                target=0. if method=='yield' and elapsed<p['ego_yield_duration_s'] else p['ego_hold_target_mps']
                if (step-prefix)%interval==0:
                    pending=policy.decide(decision_tick,elapsed,conflict-own['s_m'],own['speed_mps'],npc_position,otherstate['speed_mps'],pending_heading);decision_tick+=1
                decision=pending;npc_target=decision['target_speed_mps']
            if own['s_m']>=65.:target=0.
            if npc_goal is not None:npc_target=0.
            command,ego_control_state=controllers['ego'].advance(own['speed_mps'],target,dt)
            command['steer']=max(-.3,min(.3,-own['lateral_m']*.08+((yaw-states['ego']['rotation_deg'][2]+180)%360-180)*.015))
            if family=='pedestrian_cross':
                limit=p['NPC_motor_limits']['pedestrian_target_rate_mps2']*dt
                pending_signed+=max(-limit,min(limit,npc_target-pending_signed))
                desired_heading=pending_heading if decision is None else decision['target_heading_rad']
                turn=(desired_heading-pending_heading+math.pi)%(2*math.pi)-math.pi
                max_turn=math.radians(p['NPC_heading_rate_deg_s'][family])*dt
                pending_heading+=max(-max_turn,min(max_turn,turn))
                npc_command={'speed':abs(pending_signed),'direction':heading_vector(pending_heading)}
                npc_control_state={'limited_target_mps':pending_signed,'limited_heading_rad':pending_heading}
            else:
                limit=p['NPC_motor_limits']['bicycle_target_rate_mps2']*dt
                pending_signed+=max(-limit,min(limit,max(0.,npc_target)-pending_signed))
                npc_command,npc_control_state=controllers['other'].advance(otherstate['speed_mps'],pending_signed,dt)
                npc_control_state['limited_target_mps']=pending_signed
                desired_heading=pending_heading if decision is None else decision['target_heading_rad']
                turn=(desired_heading-pending_heading+math.pi)%(2*math.pi)-math.pi
                max_turn=math.radians(p['NPC_heading_rate_deg_s'][family])*dt
                pending_heading+=max(-max_turn,min(max_turn,turn))
                desired_yaw=yaw+math.degrees(pending_heading)
                npc_control_state['limited_heading_rad']=pending_heading
                angle=(desired_yaw-states['other']['rotation_deg'][2]+180)%360-180
                npc_command['steer']=max(-.5,min(.5,angle/45))
            applied={}
            for role,a in actors.items():
                c=a.get_control()
                applied[role]=({'speed':c.speed,'direction':[c.direction.x,c.direction.y,c.direction.z]} if role=='other' and family=='pedestrian_cross' else control_record(c))
            # Actor control cache is refreshed by the physical frame. Compare it
            # with the previous frame's command, then acknowledge new commands.
            for role,issued in previous.items():
                for key in ['speed'] if role=='other' and family=='pedestrian_cross' else ['throttle','brake','steer']:
                    if abs(applied[role][key]-issued[key])>=1e-5:
                        atomic(out/'control_readback_failure.json',{'step':step,'role':role,'field':key,'expected':issued,'applied':applied[role]})
                        raise RuntimeError('Next-frame control cache differs from acknowledged previous command')
            if family=='pedestrian_cross' and np.linalg.norm(np.asarray(applied['other']['direction'])-np.asarray(previous['other']['direction']))>1e-5:
                raise RuntimeError('Previous walker direction was not applied')
            commands={'ego':command,'other':npc_command};delivery=send(commands)
            if both_goal is not None or step==round(p['timeout_sim_s']/dt)-1:
                drain_events(events,lambda e:any(e.values()),.02)
            pair_contacts={r:[e for e in values if e['other_id']==actors['other' if r=='ego' else 'ego'].id] for r,values in events.items()}
            row={'step':step,'time_s':t,'frame':frame,'world_elapsed_seconds':snap.timestamp.elapsed_seconds,
                 'camera_frame':image.frame,'camera_timestamp':image.timestamp,'actors':states,'actor_availability':availability,
                 'ego_projection':own,'NPC_projection':otherstate,'NPC_signed_speed_mps':signed,'NPC_decision':decision,
                 'NPC_version':version,'NPC_goal_distance_m':goal_distance,'NPC_final_goal':goal.tolist(),'ego_target_mps':target,'NPC_target_mps':npc_target,'issued_controls':commands,'applied_controls':applied,
                 'previous_controls':previous,'control_delivery':delivery,'action_applies_from_frame':frame+1,
                 'controller_state':{'ego':ego_control_state,'other':npc_control_state},'clearance_m':clearance,'overlap_m2':overlap,
                 'contact_events':pair_contacts,'all_collision_events':{r:list(v) for r,v in events.items()},
                 'ego_goal_time_s':ego_goal,'NPC_goal_time_s':npc_goal,'both_goals_time_s':both_goal}
            stream.write(json.dumps(row,allow_nan=False)+'\n');stream.flush();rows.append(row);previous=commands
            if step%40==0:atomic(out/'progress.json',{'stage':'running','step':step,'time_s':t,'ego_s_m':own['s_m'],'NPC_y_m':otherstate['lateral_m']})
            if any(pair_contacts.values()):status='collision';break
            if overlap>1e-5:status='overlap';break
            if abs(own['lateral_m'])>2.5 or abs(otherstate['s_m']-conflict)>p['max_other_longitudinal_deviation_m']:status='offroute';break
            if both_goal is not None and t-both_goal>=p['safety_tail_s']-1e-8:status='completed';break
        summary.update(status=status,steps=len(rows),ego_completion=ego_goal is not None,other_completion=npc_goal is not None,
                       ego_goal_time_s=ego_goal,other_goal_time_s=npc_goal,both_goals_time_s=both_goal,
                       minimum_clearance_m=minimum,peak_overlap_m2=peak,wall_s=time.monotonic()-begin,
                       collision=any(rows[-1]['contact_events'].values()),NPC_decisions=decision_tick,
                       final_NPC_lateral_m=rows[-1]['NPC_projection']['lateral_m'])
    except BaseException:
        summary.update(status='infrastructure_failure',error=traceback.format_exc());raise
    finally:
        if stream:stream.close()
        if writer:writer.release()
        receipt=cleanup(client,carla,owned);atomic(out/'cleanup_receipt.json',receipt)
        summary['resource_cleanup']=receipt;atomic(out/'summary.json',summary);atomic(out/'progress.json',{'stage':summary['status']})
        if receipt['status']!='passed' and sys.exc_info()[0] is None:raise RuntimeError('Cleanup failed')
    return summary


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--config',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args()
    cfg=json.loads(args.config.read_text());p=cfg['baseline_protocol'];assert cfg['gpu_index']==4 and p['simulation_dt_s']==.05
    assert len(p['families'])*len(p['seeds'])*len(p['methods'])*len(p['initial_variants'])*len(p['versions'])==p['expected_episodes']
    sys.path.insert(0,cfg['carla_python']);import carla,cv2
    client=carla.Client('127.0.0.1',cfg['rpc_port']);client.set_timeout(120);world=client.get_world()
    assert world.get_map().name.endswith(p['map_suffix']);original=world.get_settings();settings=world.get_settings()
    settings.synchronous_mode=True;settings.fixed_delta_seconds=.05;settings.substepping=True;settings.max_substep_delta_time=.01;settings.max_substeps=10
    world.apply_settings(settings);world.set_weather(carla.WeatherParameters.ClearNoon);results=[]
    atomic(args.out/'runtime_versions.json',{'python':sys.version,'numpy':np.__version__,'carla_client':client.get_client_version(),'carla_server':client.get_server_version(),'NPC_inference':'NumPy CPU','ego_model_inference':False})
    try:
        atomic(args.out/'pilot_summary.json',{'episodes':results,'completed':0,'expected':p['expected_episodes']})
        for family,variant,seed,method,version in itertools.product(p['families'],p['initial_variants'],p['seeds'],p['methods'],p['versions']):
            name=f'{family}_v{variant["id"]}_s{seed}_{method}_{version}'
            result=episode(cfg,p,family,seed,method,variant,version,args.out/name,client,world,carla,cv2);result['episode_id']=name
            atomic(args.out/name/'summary.json',result);results.append(result)
            atomic(args.out/'pilot_summary.json',{'episodes':results,'completed':len(results),'expected':p['expected_episodes']})
    finally:world.apply_settings(original)


if __name__=='__main__':main()
