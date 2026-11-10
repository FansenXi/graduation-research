"""Two-actor forecasts and one common cost under image-gated state observations."""
from dataclasses import asdict,dataclass,replace,is_dataclass
import math
import time
from joint_prediction import Actor,Settings,approach,cv,pair_risk
from observer import observed_actor
from visibility import Observation


def encode(value):
    if is_dataclass(value):return encode(asdict(value))
    if isinstance(value,dict):return {k:encode(v) for k,v in value.items()}
    if isinstance(value,(list,tuple)):return [encode(v) for v in value]
    return value


@dataclass(frozen=True)
class Scene:
    ego: Actor
    other: Actor
    cross_conflict_s_m: float
    ego_goal_s_m: float
    cross_goal_y_m: float

    def __post_init__(self):
        if self.ego.role!='ego' or self.ego.kind!='vehicle' or self.other.role!='crosser' or self.other.kind not in ['pedestrian','bicycle']:raise ValueError('Ego and observed crossing actor required')
        if not all(type(v) in [int,float] and math.isfinite(v) for v in [self.cross_conflict_s_m,self.ego_goal_s_m,self.cross_goal_y_m]) or not 0<self.cross_conflict_s_m<self.ego_goal_s_m or self.cross_goal_y_m>=0:raise ValueError('Invalid public crossing geometry')


def predict(scene,targets,mode,settings):
    if mode not in ['cv','response'] or not isinstance(targets,tuple) or len(targets)!=settings.horizon_steps or any(type(v) not in [int,float] or not math.isfinite(v) or not 0<=v<=settings.maximum_speed_mps for v in targets):raise ValueError('Invalid pair prediction request')
    margins=(None,) if mode=='cv' else settings.gap_margins_s;result=[]
    for margin in margins:
        ego,other=scene.ego,scene.other;committed=other.lateral_m<3.8 or other.v_lateral_mps<-.2;trajectory=[]
        for i,target in enumerate(targets):
            speed=approach(max(0.,ego.v_s_mps),target,settings);following_ego=replace(ego,s_m=ego.s_m+speed*settings.dt_s,v_s_mps=speed,v_lateral_mps=0.)
            if mode=='cv':following_other=cv(scene.other,(i+1)*settings.dt_s)
            else:
                desired=settings.pedestrian_speed_prior_mps if other.kind=='pedestrian' else settings.bicycle_speed_prior_mps
                eta=max(0.,scene.cross_conflict_s_m-ego.s_m-ego.half_s_m)/max(.2,ego.speed_mps)
                passed=ego.s_m>scene.cross_conflict_s_m+ego.half_s_m+other.half_s_m+.5
                required=max(0.,other.lateral_m-ego.lateral_m+ego.half_lateral_m+other.half_lateral_m)/max(.3,.55*desired,other.speed_mps)+margin
                accepted=passed or eta>required;committed=committed or accepted
                hurry=not accepted and abs(other.lateral_m-ego.lateral_m)<ego.half_lateral_m+other.half_lateral_m+.3
                requested=desired*(1.2 if hurry else 1.) if committed else 0.
                if other.lateral_m<=scene.cross_goal_y_m:requested=0.
                cross_speed=approach(max(0.,-other.v_lateral_mps),requested,settings)
                following_other=replace(other,lateral_m=other.lateral_m-cross_speed*settings.dt_s,v_s_mps=0.,v_lateral_mps=-cross_speed)
            ego,other=following_ego,following_other;trajectory.append({'time_s':(i+1)*settings.dt_s,'ego':ego,'other':other,'risk':pair_risk(ego,other)})
        result.append({'weight':1./len(margins),'gap_hypothesis_s':margin,'trajectory':trajectory})
    return result


def evaluate(scene,targets,mode,settings):
    forecasts=predict(scene,targets,mode,settings);costs=[]
    for branch in forecasts:
        collision=clearance=waiting=comfort=0.;previous=scene.ego.v_s_mps
        for row in branch['trajectory']:
            ego=row['ego'];collision+=float(row['risk']['intersection_area_m2']>0)*settings.dt_s;clearance+=math.exp(-row['risk']['clearance_m'])*settings.dt_s
            waiting+=float(ego.speed_mps<.2 and ego.s_m<scene.ego_goal_s_m)*settings.dt_s
            comfort+=((ego.v_s_mps-previous)/settings.dt_s)**2*settings.dt_s;previous=ego.v_s_mps
        last=branch['trajectory'][-1]
        ego_progress=max(0.,min(scene.ego_goal_s_m,last['ego'].s_m)-min(scene.ego_goal_s_m,scene.ego.s_m))
        other_progress=max(0.,max(scene.cross_goal_y_m,scene.other.lateral_m)-max(scene.cross_goal_y_m,last['other'].lateral_m))
        terms={'collision':settings.collision_weight*collision,'clearance':settings.clearance_weight*clearance,'ego_progress':-settings.ego_progress_weight*ego_progress,'other_progress':-settings.peer_progress_weight*other_progress,'comfort':settings.comfort_weight*comfort,'waiting':settings.waiting_weight*waiting}
        costs.append({'weight':branch['weight'],'terms':terms,'total':sum(terms.values())})
    expected=sum(c['weight']*c['total'] for c in costs);worst=max(c['total'] for c in costs)
    return {'cost':expected+settings.tail_risk_weight*worst,'expected_cost':expected,'worst_cost':worst,'hypothesis_costs':costs,'forecasts':forecasts}


class Controller:
    def __init__(self,config,method,physics_dt,prefix_duration_s,prefix_target_mps,cold_start_target_mps):
        if set(config)!={'prediction','candidate_speeds_mps','cross_conflict_s_m','ego_goal_s_m','cross_goal_y_m'}:raise ValueError('Unknown planning inputs')
        if method not in ['cv','cv_compensated','response','response_compensated']:raise ValueError('Unknown visible planner')
        values=dict(config['prediction']);values['gap_margins_s']=tuple(values['gap_margins_s']);self.settings=Settings(**values)
        if type(physics_dt) not in [int,float] or not math.isfinite(physics_dt) or physics_dt<=0:raise ValueError('Invalid physical time step')
        self.ratio=round(self.settings.dt_s/physics_dt);self.prefix_steps=round(prefix_duration_s/physics_dt)
        if self.ratio<1 or abs(self.ratio*physics_dt-self.settings.dt_s)>1e-8 or abs(self.prefix_steps*physics_dt-prefix_duration_s)>1e-8:raise ValueError('Physical and planner clocks must align')
        speeds=config['candidate_speeds_mps']
        if not isinstance(speeds,dict) or not speeds or any(not isinstance(k,str) or not k or type(v) not in [int,float] or not math.isfinite(v) or not 0<=v<=self.settings.maximum_speed_mps for k,v in speeds.items()):raise ValueError('Invalid shared candidates')
        if any(type(v) not in [int,float] or not math.isfinite(v) or not 0<=v<=self.settings.maximum_speed_mps for v in [prefix_target_mps,cold_start_target_mps]):raise ValueError('Invalid common fallback targets')
        self.geometry={k:config[k] for k in ['cross_conflict_s_m','ego_goal_s_m','cross_goal_y_m']}
        if not all(type(v) in [int,float] and math.isfinite(v) for v in self.geometry.values()) or not 0<self.geometry['cross_conflict_s_m']<self.geometry['ego_goal_s_m'] or self.geometry['cross_goal_y_m']>=0:raise ValueError('Invalid shared geometry')
        self.candidates={k:(v,)*self.settings.horizon_steps for k,v in speeds.items()};self.method=method;self.compensated=method.endswith('_compensated');self.mode='cv' if method.startswith('cv') else 'response'
        self.physics_dt=physics_dt;self.prefix_target=prefix_target_mps;self.fallback=cold_start_target_mps;self.last_step=None;self.last_frame=None;self.plan_step=None;self.target=None

    def advance(self,ego,observation,step,frame):
        if not isinstance(ego,Actor) or ego.role!='ego' or not isinstance(observation,Observation):raise ValueError('Own odometry and gated observation required')
        if type(step) is not int or step<0 or type(frame) is not int or frame<0 or self.last_step is None and step!=0 or self.last_step is not None and step!=self.last_step+1 or self.last_frame is not None and frame!=self.last_frame+1:raise ValueError('Planner frames must advance consecutively')
        if observation.current_frame!=frame or abs(observation.current_time_s-step*self.physics_dt)>1e-8:raise ValueError('Observation clock differs from current physical frame')
        self.last_step=step;self.last_frame=frame
        if step<self.prefix_steps:return self.prefix_target,None,'prefix'
        if not observation.valid_for_planning:
            self.plan_step=None;self.target=self.fallback
            return self.target,None,'cold_start' if observation.sample is None else 'track_expired'
        if self.plan_step is not None and step-self.plan_step<self.ratio:return self.target,None,'held'
        scene=Scene(ego,observed_actor(observation.sample,observation.age_s,self.compensated),**self.geometry);started=time.perf_counter()
        options=[{'candidate':name,**evaluate(scene,targets,self.mode,self.settings)} for name,targets in self.candidates.items()];selected=min(options,key=lambda o:o['cost']);elapsed=time.perf_counter()-started
        self.target=self.candidates[selected['candidate']][0];self.plan_step=step
        plan={'step':step,'frame':frame,'time_s':observation.current_time_s,'action_applies_from_frame':frame+1,'method':self.method,'observation':asdict(observation),'scene':asdict(scene),'candidates':self.candidates,
            'selected':selected['candidate'],'selected_cost':selected['cost'],'target_speed_mps':self.target,'options':options,'wall_duration_s':elapsed}
        return self.target,plan,'planned'
