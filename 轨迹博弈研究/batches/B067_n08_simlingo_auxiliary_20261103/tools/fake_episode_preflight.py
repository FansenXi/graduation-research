"""Run the actual B067 episode loop against a deterministic CPU-only fake backend."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np

sys.dont_write_bytecode = True
BATCH = Path(__file__).resolve().parents[1]
RELEASE = BATCH/'release'
sys.path.insert(0, str(RELEASE))
import method_loop as loop


class Vec:
    def __init__(self, x=0., y=0., z=0.): self.x,self.y,self.z = x,y,z


class Transform:
    def __init__(self, location=None, rotation=None):
        self.location = location or Vec(); self.rotation = rotation or SimpleNamespace(yaw=0.)
    def get_forward_vector(self): return Vec(1.,0.,0.)
    def get_right_vector(self): return Vec(0.,1.,0.)


class Blueprint:
    def __init__(self, name): self.name = name
    def set_attribute(self, key, value): pass


class Control:
    def __init__(self, steer=0., throttle=0., brake=0., **kwargs):
        self.steer,self.throttle,self.brake = steer,throttle,brake
        self.gear,self.reverse,self.hand_brake,self.manual_gear_shift = 0,False,False,False


class FakeActor:
    def __init__(self, identifier, role):
        self.id,self.role = identifier,role
        self.type_id = 'vehicle.fake'; self.is_alive = True
        self.bounding_box = SimpleNamespace(extent=SimpleNamespace(x=2.4,y=.95))
        self.current = Control(brake=1.); self.pending = self.current
    def get_control(self): return self.current
    def get_physics_control(self): return None
    def get_acceleration(self): return Vec()


class FakeSensor:
    def __init__(self, identifier): self.id,self.is_alive = identifier,True
    def listen(self, callback): self.callback = callback


class FakeWorld:
    def __init__(self): self.frame,self.actors,self.next_id = 0,{},10
    def set_pedestrians_seed(self, seed): pass
    def get_blueprint_library(self): return SimpleNamespace(find=lambda name: Blueprint(name))
    def spawn_actor(self, blueprint, transform, attach_to=None):
        self.next_id += 1
        if blueprint.name == 'sensor.other.collision': return FakeSensor(self.next_id)
        role = 'ego' if not self.actors else 'other'
        actor = FakeActor(self.next_id, role); self.actors[role] = actor
        return actor
    def tick(self, timeout):
        self.frame += 1
        for actor in self.actors.values(): actor.current = actor.pending
        return self.frame
    def get_snapshot(self): return SimpleNamespace(frame=self.frame,timestamp=SimpleNamespace(elapsed_seconds=self.frame*.05))


class FakeClient:
    def __init__(self, world): self.world = world
    def apply_batch_sync(self, batch, do_tick):
        assert not do_tick
        result = []
        for identifier, command in batch:
            actor = next(a for a in self.world.actors.values() if a.id == identifier)
            actor.pending = command
            result.append(SimpleNamespace(actor_id=identifier,error=''))
        return result


class FakeAdapter:
    def __init__(self,cfg,out,world,client,route,ego,episode_id,carla,np_module):
        self.world,self.method,self.calls = world,out.name,0
        self.owned=[]; self.camera_spec={'id':'rgb_0','width':1,'height':1}; self.specifications=[self.camera_spec]
        self.agent=SimpleNamespace(control=None)
    def flush(self): pass
    def step(self, frame, timestamp, timeout):
        step=self.calls; self.calls+=1
        raw={'steer':.2,'throttle':.3,'brake':0.}
        missing=(self.method=='native_after_prefix' or self.method.endswith('_missing')) and step==124
        self.last_proposal_status={'status':'unavailable' if missing else 'ok','reason':'synthetic_missing' if missing else None}
        self.last_prediction_nonfinite={'route':0,'speed_wps':0}
        self.last_sensor_metadata={name:{'frame':frame,'timestamp':timestamp} for name in ('rgb_0','imu','gps')}
        self.last_sensor_metadata['speed']={'frame':frame,'source':'fake'}
        self.agent.control=SimpleNamespace(**raw)
        return raw,None if missing else 4.2,{'route':None,'speed_wps':None if missing else [[[0.,0.],[1.,0.],[2.1,0.]]]},np.zeros((1,1,3),np.uint8),1.0


class FakeNPC:
    def __init__(self,p,seed,style,dt): self.config={};self.committed=False
    def advance(self,step,states,origin,yaw):
        return {'mode':'fake','target_speed_mps':0.,'target_lateral_m':-3.5}, {'steer':0.,'throttle':0.,'brake':1.}, {'mode':'fake'}


class FakeVideo:
    def isOpened(self): return True
    def write(self,image): pass
    def release(self): pass


def fake_capture(actors, actor_state, members, extent):
    states,availability={},{}
    frame=FAKE_WORLD.frame
    for role, actor in actors.items():
        x,y = ((40.,0.) if frame>=184 else (0.,0.)) if role=='ego' else ((20.,0.) if frame>=183 else (8.,-3.5))
        states[role]={'id':actor.id,'type':actor.type_id,'position_m':[x,y,0.], 'rotation_deg':[0.,0.,0.],
                      'velocity_mps':[0.,0.,0.], 'bounding_box_world_vertices_m':[[x,y,0.]]*8}
        availability[role]={'status':'live'}
    return states,availability


def fake_cleanup(client,carla,owned,adapter):
    if adapter is not None: adapter.cleanup_receipt={'status':'passed'}
    return {'status':'passed','errors':[],'requested_world_tick':False}


def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',default='cpu_fake_v1')
    parser.add_argument('--result-out',type=Path,default=BATCH/'results/fake_episode_preflight.json');args=parser.parse_args()
    if not args.run_id.replace('_','').isalnum(): raise ValueError('simple local run ID required')
    root=BATCH/'runs'/args.run_id;root.mkdir(parents=True,exist_ok=False)
    protocol=json.loads((RELEASE/'configs/three_arm.json').read_text(encoding='utf-8'))
    variant=protocol['initial_variants'][0];p={**protocol,**{k:v for k,v in variant.items() if k!='id'}}
    cfg={'simulation_dt_s':.05,'sensor_timeout_s':1}
    carla=SimpleNamespace(Location=Vec,Transform=Transform,VehicleControl=Control,
         command=SimpleNamespace(ApplyVehicleControl=lambda identifier,command:(identifier,command)))
    cv2=SimpleNamespace(VideoWriter=lambda *args:FakeVideo(),VideoWriter_fourcc=lambda *args:0,imwrite=lambda *args:True)
    sys.modules['torch']=SimpleNamespace(manual_seed=lambda seed:None)
    loop.select_route=lambda world,p,carla:[SimpleNamespace(transform=Transform())]
    loop.capture=fake_capture;loop.snapshot_membership=lambda snapshot,actors:[a.id for a in actors.values()]
    loop.geometry=lambda states:{'clearance_m':1.,'intersection_area_m2':0.}
    loop.physics_record=lambda value:{};loop.SimLingoAdapter=FakeAdapter;loop.IndependentParticipant=FakeNPC;loop.cleanup=fake_cleanup
    results=[]; archived_plans={}
    global FAKE_WORLD
    for method in ('native_after_prefix','proposal_pi','response_pi'):
        FAKE_WORLD=FakeWorld();client=FakeClient(FAKE_WORLD)
        result=loop.episode(cfg,p,97,method,'pi_hold','approach6',p['npc_styles'][0],root/method,client,FAKE_WORLD,carla,np,cv2)
        rows=[json.loads(x) for x in (root/method/'steps.jsonl').read_text(encoding='utf-8').splitlines()]
        plans=[json.loads(x) for x in (root/method/'plans.jsonl').read_text(encoding='utf-8').splitlines()]
        assert result['status']=='completed' and len(rows)>125 and all(x['ego_control_source']=='shared_pi_prefix' for x in rows[:120])
        for prev,current in zip(rows,rows[1:]):
            assert max(abs(prev['ego_control'][k]-current['ego_control_at_frame'][k]) for k in ('steer','throttle','brake'))<1e-8
        assert rows[120]['ego_control_source']==('native_official' if method=='native_after_prefix' else 'shared_pi')
        assert plans[0]['step']==120 and plans[0]['shadow_status']=='ok'
        if method=='native_after_prefix':
            assert rows[120]['ego_control']==rows[120]['model_control']
            assert rows[124]['model_proposal_status']['status']=='unavailable' and rows[124]['ego_control_source']=='native_official'
            assert next(x for x in plans if x['step']==124)['shadow_status']=='proposal_unavailable'
        archived_plans[method]=plans[0]['options']
        results.append({'method':method,'status':result['status'],'frames':len(rows),'planning_queries':len(plans),
             'handoff_source':rows[120]['ego_control_source'],'last_frame':rows[-1]['frame'],
             'steps_sha256':digest(root/method/'steps.jsonl'),'plans_sha256':digest(root/method/'plans.jsonl')})
    assert archived_plans['native_after_prefix']==archived_plans['proposal_pi']==archived_plans['response_pi']
    expected_failures=[]
    for method in ('proposal_pi','response_pi'):
        FAKE_WORLD=FakeWorld();client=FakeClient(FAKE_WORLD);outdir=root/(method+'_missing')
        try:
            loop.episode(cfg,p,97,method,'pi_hold','approach6',p['npc_styles'][0],outdir,client,FAKE_WORLD,carla,np,cv2)
        except RuntimeError as error:
            assert 'proposal unavailable' in str(error)
        else:
            raise AssertionError('PI path continued without its required proposal')
        failed=json.loads((outdir/'summary.json').read_text(encoding='utf-8'))
        failure=json.loads((outdir/'proposal_failure.json').read_text(encoding='utf-8'))
        assert failed['status']=='infrastructure_failure' and failure['step']==124
        expected_failures.append({'method':method,'frame':failure['frame'],'status':failed['status']})
    out={'schema':'n08.fake_episode_preflight.v1','status':'passed','backend':'deterministic_fake_cpu',
         'scope':'actual B067 episode loop, fake model and physics; no CARLA/GPU or performance claim',
         'run_id':args.run_id,'groups':results,'native_missing_proposal_continued':True,
         'pi_missing_proposal_faults':expected_failures,
         'shared_candidate_forecast_cost_equal_at_handoff':True}
    args.result_out.parent.mkdir(parents=True,exist_ok=True)
    args.result_out.write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(out,ensure_ascii=False))


if __name__=='__main__':main()
