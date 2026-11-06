"""Official SimLingo sensors, model output and original PID control adapter."""
from pathlib import Path
import math
import os
import queue
import sys
import time
from trajectory_game.carla_support import matching_frame


def json_finite(value):
    """Retain invalid model-output positions as null and count them for the log."""
    if isinstance(value,list):
        items=[json_finite(item) for item in value]
        return [item for item,_ in items],sum(count for _,count in items)
    if isinstance(value,float) and not math.isfinite(value):
        return None,1
    return value,0


def official_speed_proposal(np,points,config):
    points=np.asarray(points,dtype=np.float32)
    one=int(config.carla_fps//(config.wp_dilation*config.data_save_freq));half=one//2
    desired=float(np.linalg.norm(points[half-2]-points[one-2])*2.)
    if not math.isfinite(desired):raise ValueError('Non-finite model speed proposal')
    return desired


class SimLingoAdapter:
    def __init__(self,cfg,out,world,client,route,ego,episode_id,carla,np):
        self.owned=[];self.buffers={};self.np=np;self.ego=ego;self.carla=carla
        resources=Path(cfg['resources_root']);repo=resources/'upstream/simlingo'
        sys.path[:0]=[cfg['carla_python'],str(Path(cfg['carla_root'])/'PythonAPI/carla'),str(repo),
            str(repo/'team_code'),str(repo/'Bench2Drive/leaderboard'),str(repo/'Bench2Drive/scenario_runner')]
        os.environ.update(HF_HUB_CACHE=str(resources/'assets/hf-cache'),HF_HUB_OFFLINE='1',
            TRANSFORMERS_OFFLINE='1',TOKENIZERS_PARALLELISM='false',SAVE_PATH=str(out/'agent')+'/',ROUTES=episode_id+'.xml')
        from agents.navigation.local_planner import RoadOption
        from srunner.scenariomanager.carla_data_provider import CarlaDataProvider
        from team_code.agent_simlingo import LingoAgent
        self.provider=CarlaDataProvider;self.provider.set_client(client);self.provider.set_world(world)
        self.agent=LingoAgent('127.0.0.1',cfg['rpc_port'],False);self.agent.hero_actor=ego
        self.agent.setup(str(resources/'assets/simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt')+'+'+episode_id,route_index=None)
        self.agent.model.eval()
        # The harness retains per-frame evidence; disable the upstream growing metric file.
        self.agent.save_path_metric=None
        gps=[];route_world=[]
        for wp in route:
            g=world.get_map().transform_to_geolocation(wp.transform.location)
            gps.append(({'lat':g.latitude,'lon':g.longitude,'z':g.altitude},RoadOption.LANEFOLLOW))
            route_world.append((wp.transform,RoadOption.LANEFOLLOW))
        self.agent.set_global_plan(gps,route_world)
        self.specifications=self.agent.sensors();self.camera_spec=next(s for s in self.specifications if s['type']=='sensor.camera.rgb')
        lib=world.get_blueprint_library()
        for spec in self.specifications:
            if spec['type']=='sensor.speedometer':continue
            bp=lib.find(spec['type'])
            if spec['type'].startswith('sensor.camera'):
                for key,value in [('image_size_x',spec['width']),('image_size_y',spec['height']),('fov',spec['fov'])]:bp.set_attribute(key,str(value))
            if bp.has_attribute('sensor_tick'):bp.set_attribute('sensor_tick','0')
            transform=carla.Transform(carla.Location(x=spec['x'],y=spec['y'],z=spec['z']),
                carla.Rotation(roll=spec['roll'],pitch=spec['pitch'],yaw=spec['yaw']))
            sensor=world.spawn_actor(bp,transform,attach_to=ego);self.owned.append(sensor)
            self.buffers[spec['id']]=queue.Queue();sensor.listen(self.buffers[spec['id']].put)

    def flush(self):
        for buffer in self.buffers.values():
            while not buffer.empty():buffer.get_nowait()

    def step(self,frame,timestamp,timeout):
        np=self.np;observations={};self.last_sensor_metadata={}
        for name,buffer in self.buffers.items():
            m=matching_frame(buffer,frame,timeout)
            self.last_sensor_metadata[name]={"frame":m.frame,"timestamp":m.timestamp}
            if name.startswith('rgb'):value=np.frombuffer(m.raw_data,np.uint8).reshape(m.height,m.width,4).copy()
            elif name=='gps':value=np.array([m.latitude,m.longitude,m.altitude],dtype=np.float64)
            elif name=='imu':value=np.array([m.accelerometer.x,m.accelerometer.y,m.accelerometer.z,
                m.gyroscope.x,m.gyroscope.y,m.gyroscope.z,m.compass])
            else:raise ValueError('Unexpected upstream sensor '+name)
            observations[name]=(frame,value)
        v=self.ego.get_velocity();f=self.ego.get_transform().get_forward_vector()
        observations['speed']=(frame,{'speed':abs(v.x*f.x+v.y*f.y+v.z*f.z)})
        self.last_sensor_metadata['speed']={'frame':frame,'source':'ego velocity projected onto forward vector'}
        self.provider.on_carla_tick();began=time.monotonic()
        control=self.agent.run_step(observations,timestamp)
        inference_ms=(time.monotonic()-began)*1000
        prediction={}
        for key in ['route','speed_wps']:
            tensor=getattr(self.agent.model,key,None)
            prediction[key]=None if tensor is None else tensor.detach().float().cpu().tolist()
        desired=None;self.last_proposal_status={'status':'unavailable','reason':'speed_waypoints_missing'}
        if prediction['speed_wps'] is not None:
            try:
                desired=official_speed_proposal(np,prediction['speed_wps'][0],self.agent.config)
                self.last_proposal_status={'status':'ok','reason':None}
            except (ValueError,TypeError,IndexError,OverflowError) as error:
                self.last_proposal_status={'status':'invalid','reason':str(error),'error_type':type(error).__name__}
        raw_control={'steer':float(control.steer),'throttle':float(control.throttle),'brake':float(control.brake)}
        if not all(math.isfinite(x) for x in raw_control.values()):raise ValueError('Non-finite original model control')
        self.last_prediction_nonfinite={}
        for key,value in prediction.items():
            prediction[key],self.last_prediction_nonfinite[key]=json_finite(value)
        image=observations[self.camera_spec['id']][1][:,:,:3]
        return raw_control,desired,prediction,image,inference_ms

    def close(self,client):
        identifiers=[sensor.id for sensor in self.owned]
        live=[];absent=[];errors=[];stop_errors={}
        for sensor in self.owned:
            if getattr(sensor,'is_alive',True) is False:
                absent.append(sensor.id);continue
            live.append(sensor)
            try:
                if sensor.is_listening():sensor.stop()
            except Exception as error:stop_errors[sensor.id]=repr(error)
        responses=[]
        if live:
            try:
                actual=client.apply_batch_sync([self.carla.command.DestroyActor(sensor.id) for sensor in live],False)
                if len(actual)!=len(live):errors.append({'stage':'response_count','requested':len(live),'received':len(actual)})
                for sensor,response in zip(live,actual):
                    item={'requested_actor_id':sensor.id,'actor_id':response.actor_id,'error':response.error}
                    if response.error=='unable to destroy actor: not found':
                        absent.append(sensor.id);item['already_absent_acknowledged']=True
                    elif response.error or response.actor_id!=sensor.id:errors.append({'stage':'destroy_response',**item})
                    responses.append(item)
            except Exception as error:errors.append({'stage':'destroy_RPC','error':repr(error)})
        errors.extend({'stage':'stop_sensor','actor_id':identifier,'error':error} for identifier,error in stop_errors.items() if identifier not in absent)
        self.cleanup_receipt={'status':'failed' if errors else 'passed','requested_world_tick':False,'owned_actor_ids':identifiers,
                              'already_absent_actor_ids':absent,'responses':responses,'errors':errors}
        if errors:raise RuntimeError('Model sensor cleanup acknowledgement failed')
        self.owned.clear()
        if hasattr(self.agent,'model'):
            import torch
            del self.agent.model;torch.cuda.empty_cache()
