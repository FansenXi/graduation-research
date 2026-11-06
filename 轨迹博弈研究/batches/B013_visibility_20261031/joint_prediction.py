"""Finite three-party response forecasts from current executed states only."""
from dataclasses import dataclass, replace
import itertools
import math


ROLES=('ego','merger','crosser')


def finite(value):return type(value) in [int,float] and math.isfinite(value)


@dataclass(frozen=True)
class Actor:
    role: str
    kind: str
    s_m: float
    lateral_m: float
    v_s_mps: float
    v_lateral_mps: float
    half_s_m: float
    half_lateral_m: float

    def __post_init__(self):
        if self.role not in ROLES or self.kind not in ['vehicle','pedestrian','bicycle']:raise ValueError('Invalid actor')
        values=[self.s_m,self.lateral_m,self.v_s_mps,self.v_lateral_mps,self.half_s_m,self.half_lateral_m]
        if not all(finite(v) for v in values) or min(self.half_s_m,self.half_lateral_m)<=0:raise ValueError('Invalid current state')

    @property
    def speed_mps(self):return math.hypot(self.v_s_mps,self.v_lateral_mps)


@dataclass(frozen=True)
class Scene:
    actors: tuple
    merge_conflict_s_m: float=16.
    cross_conflict_s_m: float=26.
    ego_goal_s_m: float=40.
    merger_goal_s_m: float=20.
    cross_goal_lateral_m: float=-6.

    def __post_init__(self):
        if not isinstance(self.actors,tuple) or len(self.actors)!=3 or any(not isinstance(a,Actor) for a in self.actors):raise ValueError('Three current actors required')
        if {a.role for a in self.actors}!=set(ROLES):raise ValueError('Unique actor roles required')
        if any(self.actor(r).kind!='vehicle' for r in ['ego','merger']) or self.actor('crosser').kind not in ['pedestrian','bicycle']:raise ValueError('Invalid scene types')
        if not all(finite(v) for v in [self.merge_conflict_s_m,self.cross_conflict_s_m,self.ego_goal_s_m,self.merger_goal_s_m,self.cross_goal_lateral_m]):raise ValueError('Invalid road geometry')
        if not 0<self.merge_conflict_s_m<self.cross_conflict_s_m<self.ego_goal_s_m or self.merger_goal_s_m<=0 or self.cross_goal_lateral_m>=0:raise ValueError('Invalid goal ordering')

    def actor(self,role):return next(a for a in self.actors if a.role==role)


@dataclass(frozen=True)
class Settings:
    dt_s: float=.2
    horizon_steps: int=30
    maximum_speed_mps: float=6.
    acceleration_mps2: float=2.
    braking_mps2: float=4.
    merger_speed_prior_mps: float=3.
    pedestrian_speed_prior_mps: float=1.3
    bicycle_speed_prior_mps: float=3.
    merge_duration_prior_s: float=2.5
    gap_margins_s: tuple=(.6,1.,1.6)
    collision_weight: float=500.
    clearance_weight: float=5.
    ego_progress_weight: float=1.
    peer_progress_weight: float=2.
    comfort_weight: float=.05
    waiting_weight: float=.2
    tail_risk_weight: float=.25

    def __post_init__(self):
        positives=[self.dt_s,self.maximum_speed_mps,self.acceleration_mps2,self.braking_mps2,self.merger_speed_prior_mps,
            self.pedestrian_speed_prior_mps,self.bicycle_speed_prior_mps,self.merge_duration_prior_s]
        weights=[self.collision_weight,self.clearance_weight,self.ego_progress_weight,self.peer_progress_weight,self.comfort_weight,self.waiting_weight,self.tail_risk_weight]
        if not all(finite(v) and v>0 for v in positives) or not all(finite(v) and v>=0 for v in weights):raise ValueError('Invalid dynamics or costs')
        if type(self.horizon_steps) is not int or not 1<=self.horizon_steps<=100 or self.maximum_speed_mps>6.:raise ValueError('Invalid rollout budget')
        if not isinstance(self.gap_margins_s,tuple) or len(self.gap_margins_s)!=3 or len(set(self.gap_margins_s))!=3 or not all(finite(v) and v>0 for v in self.gap_margins_s):raise ValueError('Three gap hypotheses required')
        if max(self.merger_speed_prior_mps,self.pedestrian_speed_prior_mps*1.2,self.bicycle_speed_prior_mps*1.2)>self.maximum_speed_mps:raise ValueError('Prior exceeds speed cap')


def approach(value,target,settings):
    delta=max(-settings.braking_mps2*settings.dt_s,min(settings.acceleration_mps2*settings.dt_s,target-value))
    return max(0.,min(settings.maximum_speed_mps,value+delta))


def cv(actor,time_s):
    return replace(actor,s_m=actor.s_m+time_s*actor.v_s_mps,lateral_m=actor.lateral_m+time_s*actor.v_lateral_mps)


def pair_risk(a,b):
    """Axis-aligned projected boxes; physical evaluation uses instantaneous polygons."""
    dx=abs(a.s_m-b.s_m)-a.half_s_m-b.half_s_m
    dy=abs(a.lateral_m-b.lateral_m)-a.half_lateral_m-b.half_lateral_m
    return {'clearance_m':math.hypot(max(0.,dx),max(0.,dy)),
        'intersection_area_m2':max(0.,-dx)*max(0.,-dy)}


def merger_command(scene,actors,peer,margin,committed,settings):
    car,ego=actors['merger'],actors['ego']
    eta=max(0.,scene.merge_conflict_s_m-ego.s_m-ego.half_s_m)/max(.2,ego.speed_mps)
    passed=ego.s_m>scene.merge_conflict_s_m+ego.half_s_m
    committed=committed or passed or eta>settings.merge_duration_prior_s+margin
    target=settings.merger_speed_prior_mps if committed or car.s_m<scene.merge_conflict_s_m-5. else 0.
    for other in [ego,peer]:
        corridor=abs(other.lateral_m-car.lateral_m)<other.half_lateral_m+car.half_lateral_m+.35
        ahead=other.s_m+other.half_s_m>car.s_m-car.half_s_m
        if corridor and ahead:
            gap=other.s_m-car.s_m-other.half_s_m-car.half_s_m
            target=min(target,max(0.,.8*(gap-1.)))
    lateral_speed=max(-1.4,min(1.4,-car.lateral_m/1.2)) if committed else 0.
    return target,lateral_speed,committed


def crossing_command(scene,actors,peer,margin,committed,settings):
    cross=actors['crosser'];desired=settings.pedestrian_speed_prior_mps if cross.kind=='pedestrian' else settings.bicycle_speed_prior_mps
    accepted=[];near_danger=[]
    for vehicle in [actors['ego'],peer]:
        eta=max(0.,scene.cross_conflict_s_m-vehicle.s_m-vehicle.half_s_m)/max(.2,vehicle.speed_mps)
        passed=vehicle.s_m>scene.cross_conflict_s_m+vehicle.half_s_m+cross.half_s_m+.5
        distance=max(0.,cross.lateral_m-vehicle.lateral_m+vehicle.half_lateral_m+cross.half_lateral_m)
        enough=passed or eta>distance/max(.3,.55*desired,cross.speed_mps)+margin
        accepted.append(enough)
        near_danger.append(not enough and abs(cross.lateral_m-vehicle.lateral_m)<vehicle.half_lateral_m+cross.half_lateral_m+.3)
    committed=committed or all(accepted)
    speed=desired*(1.2 if any(near_danger) else 1.) if committed else 0.
    if cross.lateral_m<=scene.cross_goal_lateral_m:speed=0.
    return speed,committed


def predict(scene,ego_targets,mode,settings=Settings()):
    if not isinstance(scene,Scene) or not isinstance(settings,Settings):raise ValueError('Typed current observation and settings required')
    if mode not in ['cv','independent','joint']:raise ValueError('Unknown prediction mode')
    if not isinstance(ego_targets,tuple) or len(ego_targets)!=settings.horizon_steps or not all(finite(v) and 0<=v<=settings.maximum_speed_mps for v in ego_targets):raise ValueError('Invalid candidate speed sequence')
    hypotheses=[(None,None)] if mode=='cv' else list(itertools.product(settings.gap_margins_s,repeat=2))
    results=[];initial={a.role:a for a in scene.actors}
    for car_margin,cross_margin in hypotheses:
        actors=dict(initial);trajectory=[]
        car_committed=abs(actors['merger'].lateral_m)<3.1 or abs(actors['merger'].v_lateral_mps)>.2
        cross_committed=actors['crosser'].lateral_m<3.8 or actors['crosser'].v_lateral_mps<-.2
        for i,target in enumerate(ego_targets):
            current=actors
            ego=current['ego'];speed=approach(max(0.,ego.v_s_mps),target,settings)
            # Every command uses this step's states. Candidate changes affect NPCs after ego moves.
            following={'ego':replace(ego,s_m=ego.s_m+speed*settings.dt_s,v_s_mps=speed,v_lateral_mps=0.)}
            if mode=='cv':
                following.update({r:cv(initial[r],(i+1)*settings.dt_s) for r in ['merger','crosser']})
            else:
                car_peer=current['crosser'] if mode=='joint' else cv(initial['crosser'],i*settings.dt_s)
                cross_peer=current['merger'] if mode=='joint' else cv(initial['merger'],i*settings.dt_s)
                car_target,car_vy,car_committed=merger_command(scene,current,car_peer,car_margin,car_committed,settings)
                cross_target,cross_committed=crossing_command(scene,current,cross_peer,cross_margin,cross_committed,settings)
                car=current['merger'];car_speed=approach(max(0.,car.v_s_mps),car_target,settings)
                car_y=min(0.,car.lateral_m+car_vy*settings.dt_s)
                following['merger']=replace(car,s_m=car.s_m+car_speed*settings.dt_s,lateral_m=car_y,v_s_mps=car_speed,v_lateral_mps=(car_y-car.lateral_m)/settings.dt_s)
                cross=current['crosser'];cross_speed=approach(max(0.,-cross.v_lateral_mps),cross_target,settings)
                following['crosser']=replace(cross,lateral_m=cross.lateral_m-cross_speed*settings.dt_s,v_s_mps=0.,v_lateral_mps=-cross_speed)
            actors=following
            trajectory.append({'time_s':(i+1)*settings.dt_s,'actors':tuple(actors[r] for r in ROLES),
                'pair_risks':{'_'.join(pair):pair_risk(actors[pair[0]],actors[pair[1]]) for pair in itertools.combinations(ROLES,2)}})
        results.append({'weight':1./len(hypotheses),'gap_hypotheses_s':(car_margin,cross_margin),'trajectory':trajectory})
    return results


def evaluate(scene,ego_targets,mode,settings=Settings()):
    forecasts=predict(scene,ego_targets,mode,settings);costs=[]
    for branch in forecasts:
        collision=0.;clearance=0.;waiting=0.;comfort=0.;previous=scene.actor('ego').v_s_mps
        for row in branch['trajectory']:
            ego=row['actors'][0]
            for risk in row['pair_risks'].values():
                collision+=float(risk['intersection_area_m2']>0)*settings.dt_s
                clearance+=math.exp(-risk['clearance_m'])*settings.dt_s
            waiting+=float(ego.speed_mps<.2 and ego.s_m<scene.ego_goal_s_m)*settings.dt_s
            comfort+=((ego.v_s_mps-previous)/settings.dt_s)**2*settings.dt_s;previous=ego.v_s_mps
        last={a.role:a for a in branch['trajectory'][-1]['actors']}
        ego_progress=max(0.,min(scene.ego_goal_s_m,last['ego'].s_m)-min(scene.ego_goal_s_m,scene.actor('ego').s_m))
        car_progress=max(0.,min(scene.merger_goal_s_m,last['merger'].s_m)-min(scene.merger_goal_s_m,scene.actor('merger').s_m))
        cross_progress=max(0.,max(scene.cross_goal_lateral_m,scene.actor('crosser').lateral_m)-max(scene.cross_goal_lateral_m,last['crosser'].lateral_m))
        cost=settings.collision_weight*collision+settings.clearance_weight*clearance-settings.ego_progress_weight*ego_progress-settings.peer_progress_weight*(car_progress+cross_progress)+settings.comfort_weight*comfort+settings.waiting_weight*waiting
        costs.append({'weight':branch['weight'],'cost':cost,'collision_duration_sum_s':collision,'ego_progress_m':ego_progress,'peer_progress_m':car_progress+cross_progress})
    expected=sum(v['weight']*v['cost'] for v in costs)
    return {'mode':mode,'cost':expected+settings.tail_risk_weight*max(v['cost'] for v in costs),'expected_cost':expected,
        'worst_hypothesis_cost':max(v['cost'] for v in costs),'hypothesis_costs':costs,'forecasts':forecasts}


def choose(scene,candidates,mode,settings=Settings()):
    if not isinstance(candidates,dict) or not candidates or any(not isinstance(k,str) or not k for k in candidates):raise ValueError('Named candidates required')
    options=[{'candidate':name,**evaluate(scene,targets,mode,settings)} for name,targets in candidates.items()]
    selected=min(options,key=lambda x:x['cost'])
    return selected,options
