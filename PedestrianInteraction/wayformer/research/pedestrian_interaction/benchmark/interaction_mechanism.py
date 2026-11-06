"""Causal state/plan/response interfaces for a deterministic paired crossing probe."""
from dataclasses import dataclass
import numpy as np
from numba import njit

ACTIONS=('maintain','yield','proceed')
PREDICTORS=('history_cv','independent_response','plan_conditioned_response')
PARAMETER_NAMES=('dt','ego_half_length','ego_half_width','pedestrian_radius','curb_clearance','ego_goal_x','pedestrian_goal_y','pedestrian_speed',
                 'maximum_acceleration','maximum_deceleration','command_jerk','velocity_relaxation','proceed_increment','maximum_speed',
                 'brake_cue_threshold','stopping_margin','stationary_speed','epsilon')


def pack_parameters(config):
    g,c,r=config['geometry'],config['ego_control'],config['execution_rules']
    return np.array([config['dt_s'],g['ego_length_m']/2,g['ego_width_m']/2,g['pedestrian_radius_m'],g['curb_clearance_m'],g['ego_goal_x_m'],g['pedestrian_goal_y_m'],config['pedestrian_speed_mps'],
                     c['maximum_acceleration_mps2'],c['maximum_deceleration_mps2'],c['command_jerk_limit_mps3'],c['velocity_relaxation_s'],c['proceed_speed_increment_mps'],c['maximum_speed_mps'],
                     r['observed_braking_threshold_mps2'],r['stopping_margin_m'],r['stationary_ego_speed_mps'],r['numeric_epsilon']],float)


@dataclass(frozen=True)
class WorldSnapshot:
    time_s: float
    ego: np.ndarray # x,y,velocity,commanded_acceleration,observed_acceleration
    pedestrian: np.ndarray # x,y,vx,vy; private response parameters are absent
    ego_history: np.ndarray # time followed by the five ego state fields
    pedestrian_history: np.ndarray # time followed by the four visible pedestrian fields
    cruise_speed_mps: float
    route_overlap: bool


@dataclass(frozen=True)
class EgoPlanSet:
    generated_at_s: float
    states: np.ndarray # action,time,ego field; includes current state at index zero


@dataclass(frozen=True)
class PedestrianResponseSet:
    observed_through_s: float
    trajectories: np.ndarray # action,type,time,xy; includes current state
    probabilities: np.ndarray
    predictor: str


@njit(cache=False)
def ego_step(state,action,cruise,p):
    target=0. if action==1 else min(cruise+p[12],p[13]) if action==2 else cruise
    desired=min(p[8],max(-p[9],(target-state[2])/p[11]))
    command=min(state[3]+p[10]*p[0],max(state[3]-p[10]*p[0],desired))
    speed=min(p[13],max(0.,state[2]+command*p[0]))
    return np.array([state[0]+.5*(state[2]+speed)*p[0],state[1],speed,command,(speed-state[2])/p[0]])


@njit(cache=False)
def ego_rollout(state,action,cruise,steps,p):
    result=np.empty((steps+1,5));result[0]=state
    for i in range(steps):result[i+1]=ego_step(result[i],action,cruise,p)
    return result


@njit(cache=False)
def constant_velocity_ego(state,steps,p):
    result=np.empty((steps+1,5));result[0]=state
    for i in range(1,steps+1):result[i]=np.array([state[0]+state[2]*p[0]*i,state[1],state[2],0.,0.])
    return result


@njit(cache=False)
def usable_gap(ego,ped_x,ped_y,margin,p):
    front_gap=ped_x-ego[0]-p[1]-p[3]
    if ego[0]-p[1]>ped_x+p[3]+p[4]:return True
    if front_gap<=0:return False
    clear_time=max(0.,ego[1]+p[2]+p[3]+p[4]-ped_y)/p[7]
    arrival=front_gap/max(ego[2],.1)
    if arrival>clear_time+margin:return True
    if ego[2]<=p[16] and front_gap>=p[15]:return True
    if ego[4]<=-p[14] and ego[2]*ego[2]/max(-2*ego[4],1e-12)<=front_gap-p[15]:return True
    return False


@njit(cache=False)
def inferred_phase(ped_y,ego_y,overlap,p):
    if ped_y>=p[6]-p[17]:return 3
    curb=ego_y-p[2]-p[3]-p[4]
    if not overlap or ped_y<curb-p[17]:return 0
    if ped_y>curb+p[17]:return 2
    return 1


@njit(cache=False)
def pedestrian_step(state,ego,margin,hold,overlap,p):
    # x,y,vx,vy,private phase,private accumulated safe evidence
    out=state.copy();dt=p[0];curb=ego[1]-p[2]-p[3]-p[4];phase=int(state[4])
    if phase==3:
        out[2]=0.;out[3]=0.
        return out
    if not overlap:
        out[1]=min(p[6],state[1]+p[7]*dt)
    elif phase==0:
        out[1]=min(curb,state[1]+p[7]*dt)
        if out[1]>=curb-p[17]:out[4]=1.;out[5]=0.
    elif phase==1:
        out[5]=state[5]+dt if usable_gap(ego,state[0],state[1],margin,p) else 0.
        if out[5]>0 and out[5]+p[17]>=hold:out[4]=2.;out[1]=min(p[6],state[1]+p[7]*dt)
    else:out[1]=min(p[6],state[1]+p[7]*dt)
    out[2]=0.;out[3]=(out[1]-state[1])/dt
    if out[1]>=p[6]-p[17]:out[4]=3.
    return out


@njit(cache=False)
def pedestrian_rollout(ego,ped,margin,hold,overlap,p):
    result=np.empty((len(ego),6));result[0]=ped
    for i in range(1,len(ego)):result[i]=pedestrian_step(result[i-1],ego[i],margin,hold,overlap,p)
    return result


def validate_snapshot(snapshot):
    e,h=snapshot.ego_history,snapshot.pedestrian_history
    if e.ndim!=2 or h.ndim!=2 or e.shape[1]!=6 or h.shape[1]!=5 or len(e)!=len(h) or not len(e):raise ValueError('Unaligned visible history')
    if not np.isfinite(e).all() or not np.isfinite(h).all() or not np.array_equal(e[:,0],h[:,0]) or (np.diff(e[:,0])<=0).any():raise ValueError('Invalid visible clock')
    if e[-1,0]!=snapshot.time_s or not np.array_equal(e[-1,1:],snapshot.ego) or not np.array_equal(h[-1,1:],snapshot.pedestrian):raise ValueError('Snapshot is not the last observed state')
    if (e[:,0]>snapshot.time_s).any():raise ValueError('Future observation in causal snapshot')


def generate_ego_plans(snapshot,steps,p):
    validate_snapshot(snapshot)
    return EgoPlanSet(snapshot.time_s,np.stack([ego_rollout(snapshot.ego,a,snapshot.cruise_speed_mps,steps,p) for a in range(3)]))


def visible_safe_evidence(snapshot,margin,p):
    curb=snapshot.ego[1]-p[2]-p[3]-p[4];history=snapshot.pedestrian_history
    if abs(snapshot.pedestrian[1]-curb)>p[17] or len(history)<2:return 0.
    duration=0.
    for j in range(len(history)-1,0,-1):
        if abs(history[j,2]-curb)>p[17] or abs(history[j-1,2]-curb)>p[17]:break
        if not usable_gap(snapshot.ego_history[j,1:],history[j,1],history[j,2],margin,p):break
        duration+=history[j,0]-history[j-1,0]
    return duration


def predict_responses(snapshot,plans,predictor,config,p):
    validate_snapshot(snapshot)
    if predictor not in PREDICTORS:raise ValueError('Unknown response interface')
    if plans.generated_at_s!=snapshot.time_s or not np.allclose(plans.states[:,0],snapshot.ego):raise ValueError('Plan was not generated from this snapshot')
    if np.any(snapshot.ego_history[:,0]>snapshot.time_s+1e-10) or np.any(snapshot.pedestrian_history[:,0]>snapshot.time_s+1e-10):raise ValueError('Future observation in causal snapshot')
    r=config['response_model'];margins=r['prediction_gap_margins_s'];weights=np.array(r['prediction_type_probabilities'],float);steps=plans.states.shape[1]-1
    result=np.empty((3,len(margins),steps+1,2));phase=inferred_phase(snapshot.pedestrian[1],snapshot.ego[1],snapshot.route_overlap,p)
    independent=constant_velocity_ego(snapshot.ego,steps,p)
    for a in range(3):
        for k,margin in enumerate(margins):
            if predictor=='history_cv':
                result[a,k,:,0]=snapshot.pedestrian[0]+snapshot.pedestrian[2]*np.arange(steps+1)*p[0]
                result[a,k,:,1]=np.minimum(p[6],snapshot.pedestrian[1]+snapshot.pedestrian[3]*np.arange(steps+1)*p[0])
            else:
                initial=np.r_[snapshot.pedestrian,float(phase),visible_safe_evidence(snapshot,margin,p)]
                path=pedestrian_rollout(plans.states[a] if predictor=='plan_conditioned_response' else independent,initial,margin,r['prediction_safe_evidence_duration_s'],snapshot.route_overlap,p)
                result[a,k]=path[:,:2]
    if not np.isfinite(result).all() or not np.isclose(weights.sum(),1):raise ValueError('Invalid response distribution')
    return PedestrianResponseSet(snapshot.time_s,result,weights,predictor)


@njit(cache=False)
def point_rectangle_distance(x,y,hx,hy):
    return np.hypot(max(abs(x)-hx,0.),max(abs(y)-hy,0.))


@njit(cache=False)
def swept_rectangle_clearance(x0,y0,x1,y1,hx,hy,radius):
    dx=x1-x0;dy=y1-y0;best=min(point_rectangle_distance(x0,y0,hx,hy),point_rectangle_distance(x1,y1,hx,hy))
    if best==0:return -radius
    if abs(dx)>1e-15:
        for edge in [-hx,hx]:
            u=(edge-x0)/dx
            if 0<=u<=1 and abs(y0+u*dy)<=hy:return -radius
    if abs(dy)>1e-15:
        for edge in [-hy,hy]:
            u=(edge-y0)/dy
            if 0<=u<=1 and abs(x0+u*dx)<=hx:return -radius
    length=dx*dx+dy*dy
    for x in [-hx,hx]:
        for y in [-hy,hy]:
            u=min(1.,max(0.,((x-x0)*dx+(y-y0)*dy)/length)) if length>0 else 0.
            best=min(best,np.hypot(x0+u*dx-x,y0+u*dy-y))
    return best-radius


@njit(cache=False)
def trajectory_clearances(ego,ped_xy,p):
    result=np.empty(len(ego)-1)
    for i in range(1,len(ego)):
        result[i-1]=swept_rectangle_clearance(ped_xy[i-1,0]-ego[i-1,0],ped_xy[i-1,1]-ego[i-1,1],ped_xy[i,0]-ego[i,0],ped_xy[i,1]-ego[i,1],p[1],p[2],p[3])
    return result


@njit(cache=False)
def crossing_time(values,threshold,dt):
    if values[0]>=threshold:return 0.
    for i in range(1,len(values)):
        if values[i]>=threshold:
            alpha=(threshold-values[i-1])/max(values[i]-values[i-1],1e-15)
            return (i-1+alpha)*dt
    return np.nan


def estimated_completion(values,goal,speed,dt):
    time=crossing_time(values,goal,dt)
    return float(time) if np.isfinite(time) else (len(values)-1)*dt+max(0.,goal-values[-1])/max(speed,.1)


def evaluate_plans(snapshot,plans,responses,config,p):
    if responses.observed_through_s!=snapshot.time_s:raise ValueError('Response observation cutoff differs')
    c=config['planning_cost'];scores=[];details=[];dt=p[0]
    free_ego=estimated_completion(plans.states[2,:,0],p[5],snapshot.cruise_speed_mps,dt)
    free_ped=np.minimum(p[6],snapshot.pedestrian[1]+p[7]*np.arange(plans.states.shape[1])*dt)
    free_ped_time=estimated_completion(free_ped,p[6],p[7],dt)
    for a in range(3):
        collision=soft=ped_delay=0.
        for k,w in enumerate(responses.probabilities):
            xy=responses.trajectories[a,k];clear=trajectory_clearances(plans.states[a],xy,p)
            collision+=w*float(clear.min()<=0);soft+=w*float(np.square(np.maximum(c['desired_clearance_m']-clear,0)).sum()*dt)
            ped_delay+=w*max(0.,estimated_completion(xy[:,1],p[6],p[7],dt)-free_ped_time)
        ego_delay=max(0.,estimated_completion(plans.states[a,:,0],p[5],snapshot.cruise_speed_mps,dt)-free_ego)
        acceleration=plans.states[a,:,4];energy=float(np.square(acceleration[1:]).sum()*dt);jerk=float(np.square(np.diff(acceleration)/dt).sum()*dt)
        score=c['collision_probability']*collision+c['soft_clearance_integral']*soft+c['ego_delay']*ego_delay+c['pedestrian_delay']*ped_delay+c['acceleration_squared_integral']*energy+c['jerk_squared_integral']*jerk
        scores.append(score);details.append(dict(collision_probability=float(collision),soft_clearance_integral=float(soft),ego_delay_proxy_s=ego_delay,pedestrian_delay_proxy_s=float(ped_delay),acceleration_squared_integral=energy,jerk_squared_integral=jerk))
    return np.asarray(scores),details
