"""Official SimLingo sensors, model output and original PID control adapter."""
from pathlib import Path
import math
import os
import queue
import sys
import time
from trajectory_game.carla_support import matching_frame
from trajectory_game.model_trace import ModelInputTrace
from trajectory_game.model_navigation import GpsMapFrame
from trajectory_game.model_sensors import sensor_attributes


def official_speed_proposal(np,points,config):
    points=np.asarray(points,dtype=np.float32)
    one=int(config.carla_fps//(config.wp_dilation*config.data_save_freq));half=one//2
    desired=float(np.linalg.norm(points[half-2]-points[one-2])*2.)
    if not math.isfinite(desired):raise ValueError('Non-finite model speed proposal')
    return desired


class SimLingoAdapter:
    def __init__(self,cfg,out,world,client,route,ego,episode_id,carla,np,*,register_sensor=None,
                 capture_recovery_inputs=False):
        if type(capture_recovery_inputs) is not bool:
            raise ValueError('capture_recovery_inputs must be boolean')
        self.owned=[];self.buffers={};self.np=np;self.ego=ego;self.carla=carla;self.cfg=cfg
        self.capture_recovery_inputs=capture_recovery_inputs;self.last_recovery_payload=None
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
        self.trace = ModelInputTrace(out,cfg['model_input_audit'],self.agent.model) if cfg.get('model_input_audit') else None
        self.first_input_frame = None
        self.last_audit_receipt = None
        # The harness retains per-frame evidence; disable the upstream growing metric file.
        self.agent.save_path_metric=None
        gps=[];route_world=[]
        for wp in route:
            g=world.get_map().transform_to_geolocation(wp.transform.location)
            gps.append(({'lat':g.latitude,'lon':g.longitude,'z':g.altitude},RoadOption.LANEFOLLOW))
            route_world.append((wp.transform,RoadOption.LANEFOLLOW))
        self.agent.set_global_plan(gps,route_world)
        self.navigation=None
        if cfg.get('calibrate_gps_frame',True):
            from dataclasses import asdict
            origin=route[0].transform.location
            points=[(origin.x,origin.y,origin.z),(origin.x+10.,origin.y,origin.z),(origin.x,origin.y+10.,origin.z)]
            def geolocation(p):
                value=world.get_map().transform_to_geolocation(carla.Location(x=p[0],y=p[1],z=p[2]))
                return (value.latitude,value.longitude,value.altitude)
            self.navigation=GpsMapFrame.from_points(points,[geolocation(p) for p in points])
            checks=[]
            for dx,dy in ((0.,0.),(40.,0.),(80.,0.),(0.,15.),(80.,-15.),(-10.,-15.)):
                expected=(origin.x+dx,origin.y+dy,origin.z)
                converted=self.navigation.to_world(geolocation(expected))
                checks.append({'world':expected,'converted':converted,'error_m':math.dist(expected,converted)})
            if max(c['error_m'] for c in checks)>.02:raise ValueError('GNSS map calibration exceeds 2 cm validation tolerance')
            (Path(out)/'model_navigation.json').write_text(__import__('json').dumps({'mode':'map_calibrated',
                'calibration':asdict(self.navigation),'validation':checks},indent=2)+'\n')
            original_init=self.agent._init
            def map_frame_init():
                original_init()
                self.agent._route_planner.convert_gps_to_carla=lambda p:np.asarray(self.navigation.to_world(p),dtype=np.float64)
                self.agent._route_planner.route_distances.clear()
                self.agent._route_planner.set_route(self.agent._global_plan,True)
            self.agent._init=map_frame_init
        if self.trace:
            (self.trace.output/'route.json').write_text(__import__('json').dumps({
                'world_route':[{'xyz':[wp.transform.location.x,wp.transform.location.y,wp.transform.location.z],
                                'yaw':wp.transform.rotation.yaw} for wp in route],
                'global_plan':self.agent._global_plan,
                'sensor_specifications':self.agent.sensors(),
                'config':{key:getattr(self.agent.config,key) for key in
                          ('carla_fps','data_save_freq','wp_dilation','eval_route_as','brake_speed','brake_ratio','inital_frames_delay')},
                'weights':str(resources/'assets/simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt')},
                default=lambda x:int(x) if hasattr(x,'value') else str(x),indent=2)+'\n')
        self.specifications=self.agent.sensors();self.camera_spec=next(s for s in self.specifications if s['type']=='sensor.camera.rgb')
        lib=world.get_blueprint_library();sensor_records=[]
        profile=cfg.get('model_sensor_profile','bench2drive')
        for spec in self.specifications:
            if spec['type']=='sensor.speedometer':continue
            bp=lib.find(spec['type'])
            attributes=sensor_attributes(spec,profile)
            for key,value in attributes.items():bp.set_attribute(key,value)
            if bp.has_attribute('sensor_tick'):bp.set_attribute('sensor_tick','0')
            transform=carla.Transform(carla.Location(x=spec['x'],y=spec['y'],z=spec['z']),
                carla.Rotation(roll=spec['roll'],pitch=spec['pitch'],yaw=spec['yaw']))
            sensor=world.spawn_actor(bp,transform,attach_to=ego);self.owned.append(sensor)
            sensor_records.append({'id':spec['id'],'type':spec['type'],'specification':spec,
                                   'configured_attributes':attributes,'actual_attributes':dict(sensor.attributes)})
            if register_sensor is not None:register_sensor(sensor)
            self.buffers[spec['id']]=queue.Queue();sensor.listen(self.buffers[spec['id']].put)
        (Path(out)/'model_sensors.json').write_text(__import__('json').dumps({'profile':profile,'sensors':sensor_records},indent=2)+'\n')

    def flush(self):
        self.last_recovery_payload=None
        for buffer in self.buffers.values():
            while not buffer.empty():buffer.get_nowait()

    def step(self,frame,timestamp,timeout,*,native_control=False):
        np=self.np;observations={};self.last_recovery_payload=None
        for name,buffer in self.buffers.items():
            m=matching_frame(buffer,frame,timeout)
            if name.startswith('rgb'):value=np.frombuffer(m.raw_data,np.uint8).reshape(m.height,m.width,4).copy()
            elif name=='gps':value=np.array([m.latitude,m.longitude,m.altitude],dtype=np.float64)
            elif name=='imu':value=np.array([m.accelerometer.x,m.accelerometer.y,m.accelerometer.z,
                m.gyroscope.x,m.gyroscope.y,m.gyroscope.z,m.compass])
            else:raise ValueError('Unexpected upstream sensor '+name)
            observations[name]=(frame,value)
        v=self.ego.get_velocity();f=self.ego.get_transform().get_forward_vector()
        observations['speed']=(frame,{'speed':abs(v.x*f.x+v.y*f.y+v.z*f.z)})
        recovery_payload=None
        if getattr(self,'capture_recovery_inputs',False):
            try:
                gps=tuple(float(x) for x in observations['gps'][1])
                imu=tuple(float(x) for x in observations['imu'][1])
                own_speed=float(observations['speed'][1]['speed'])
                if (len(gps)==3 and len(imu)==7 and own_speed>=0
                        and all(math.isfinite(x) for x in (*gps,*imu,own_speed))):
                    recovery_payload=(frame,gps,imu,own_speed)
            except (KeyError,TypeError,ValueError):
                pass
        if self.first_input_frame is None:self.first_input_frame=frame
        actual=self.ego.get_control();prior=getattr(self.agent,'control',None)
        if self.cfg.get('sync_filter_control',True):self.agent.control=actual
        if self.trace:
            transform=self.ego.get_transform()
            control_fields=lambda c:None if c is None else {k:float(getattr(c,k)) for k in ('steer','throttle','brake')}
            self.trace.before(frame,{'episode_frame':frame-self.first_input_frame,'timestamp':timestamp,'sensors':observations,
                'world_ego':{'xyz':[transform.location.x,transform.location.y,transform.location.z],
                             'yaw_deg':transform.rotation.yaw,'velocity_xyz':[v.x,v.y,v.z]},
                'applied_control':control_fields(actual),'agent_previous_control':control_fields(prior),
                'agent_filter_control':control_fields(getattr(self.agent,'control',None))})
        self.provider.on_carla_tick();began=time.monotonic()
        control=self.agent.run_step(observations,timestamp)
        inference_ms=(time.monotonic()-began)*1000
        prediction={}
        for key in ['route','speed_wps']:
            tensor=getattr(self.agent.model,key,None)
            prediction[key]=None if tensor is None else tensor.detach().float().cpu().tolist()
        desired=None
        if prediction['speed_wps'] is not None:
            desired=official_speed_proposal(np,prediction['speed_wps'][0],self.agent.config)
        raw_control={'steer':float(control.steer),'throttle':float(control.throttle),'brake':float(control.brake)}
        if not all(math.isfinite(x) for x in raw_control.values()):raise ValueError('Non-finite original model control')
        if native_control:
            raw_control.update(hand_brake=bool(control.hand_brake),reverse=bool(control.reverse),
                               manual_gear_shift=bool(control.manual_gear_shift),gear=int(control.gear))
        if self.trace:
            planner=getattr(self.agent,'_route_planner',None)
            context={'prompt':getattr(self.agent,'prompt',None),'prompt_tp':getattr(self.agent,'prompt_tp',None),
                     'model_language':getattr(self.agent.model,'language',None),
                     'ukf_state':getattr(getattr(self.agent,'ukf',None),'x',None),
                     'route_remaining':None if planner is None else len(planner.route),
                     'near_route':[] if planner is None else [{'xyz':p,'command':int(c.value)} for p,c in list(planner.route)[:5]],
                     'lat_ref':getattr(self.agent,'lat_ref',None),'lon_ref':getattr(self.agent,'lon_ref',None),
                     'custom_prompt':self.agent.custom_prompt,'user_flag':self.agent.user_flag}
            self.last_audit_receipt=self.trace.after({'model':prediction,'agent_context':context},raw_control)
        image=observations[self.camera_spec['id']][1][:,:,:3]
        self.last_recovery_payload=recovery_payload
        return raw_control,desired,prediction,image,inference_ms

    def recovery_sensor_payload(self,native_frame):
        payload=getattr(self,'last_recovery_payload',None)
        return payload if type(native_frame) is int and getattr(self,'capture_recovery_inputs',False) and payload is not None and payload[0]==native_frame else None

    def close(self,client):
        for sensor in self.owned:
            if sensor.is_listening():sensor.stop()
        if self.owned:client.apply_batch_sync([self.carla.command.DestroyActor(s.id) for s in self.owned],False)
        self.owned.clear()
        self.release_model()

    def release_model(self):
        self.buffers.clear()
        self.last_recovery_payload=None
        if self.trace is not None:self.trace.close();self.trace=None
        if hasattr(self.agent,'model'):
            import torch
            del self.agent.model;torch.cuda.empty_cache()
