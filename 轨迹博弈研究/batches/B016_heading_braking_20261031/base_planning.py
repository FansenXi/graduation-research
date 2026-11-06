"""Shared candidate evaluation with constant-velocity or causal response forecasts."""
from __future__ import annotations
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Scene:
    family: str
    ego_s_m: float
    ego_speed_mps: float
    other_s_m: float
    other_lateral_m: float
    other_v_s_mps: float
    other_v_lateral_mps: float
    conflict_s_m: float
    ego_half_length_m: float = 2.45
    ego_half_width_m: float = .92
    other_half_length_m: float | None = None
    other_half_width_m: float | None = None


@dataclass(frozen=True)
class Candidate:
    name: str
    target_speed_mps: float
    states: tuple  # (progress_m, speed_mps, acceleration_mps2), including t=0


@dataclass(frozen=True)
class Forecast:
    weight: float
    states: tuple  # (progress_m, lateral_m), including t=0
    hypothesis: str


DEFAULTS={'dt_s':.2,'horizon_steps':30,'cruise_speed_mps':6.,'slow_speed_mps':1.5,
    'maximum_acceleration_mps2':2.,'maximum_braking_mps2':4.,'collision_weight':500.,
    'clearance_weight':5.,'ego_progress_weight':1.,'other_progress_weight':2.,
    'comfort_weight':.05,'waiting_weight':.2,'tail_risk_weight':.25}


def candidates(scene,config,proposal_speed_mps=None):
    profiles=[('cruise',config['cruise_speed_mps']),('slow',config['slow_speed_mps']),('wait',0.)]
    if proposal_speed_mps is not None:
        profiles.append(('model_proposal',max(0.,min(10.,proposal_speed_mps))))
    result=[];dt=config['dt_s']
    for name,target in profiles:
        s=scene.ego_s_m;speed=scene.ego_speed_mps;states=[(s,speed,0.)]
        for _ in range(config['horizon_steps']):
            a=max(-config['maximum_braking_mps2'],min(config['maximum_acceleration_mps2'],(target-speed)/dt))
            updated=max(0.,speed+a*dt);s+=(speed+updated)*.5*dt;speed=updated
            states.append((s,speed,a))
        result.append(Candidate(name,target,tuple(states)))
    return result


def constant_velocity(scene,candidate,config):
    dt=config['dt_s'];states=[]
    for k in range(len(candidate.states)):
        s=scene.other_s_m+scene.other_v_s_mps*k*dt
        y=scene.other_lateral_m+scene.other_v_lateral_mps*k*dt
        if scene.family=='vehicle_merge':y=min(0.,max(-3.5,y))
        else:y=max(-4.2,y)
        states.append((s,y))
    return [Forecast(1.,tuple(states),'constant_velocity')]


def response_forecast(scene,candidate,config):
    """Each response step sees the current simulated ego state, preserving prefix causality."""
    dt=config['dt_s'];result=[]
    specs=[(.25,0.,.8),(.5,1.,1.2),(.25,2.,1.8)]
    desired={'vehicle_merge':3.,'pedestrian_cross':1.3,'bicycle_cross':1.9}[scene.family]
    for weight,delay,margin in specs:
        s=scene.other_s_m;y=scene.other_lateral_m;states=[(s,y)]
        committed=(abs(y)<3.1 or abs(scene.other_v_lateral_mps)>.2) if scene.family=='vehicle_merge' else (y<3.8 or abs(scene.other_v_lateral_mps)>.2)
        for k,(ego_s,ego_speed,_) in enumerate(candidate.states[:-1]):
            eta=max(0.,scene.conflict_s_m-ego_s-2.5)/max(.2,ego_speed)
            passed=ego_s>scene.conflict_s_m+3.
            required=2.8+margin if scene.family=='vehicle_merge' else max(0.,y+1.3)/desired+margin
            if not committed and k*dt>=delay and (passed or eta>required):committed=True
            if scene.family=='vehicle_merge':
                if committed:s+=desired*dt;y=min(0.,y+1.3*dt)
                elif s<scene.conflict_s_m-5.:s=min(scene.conflict_s_m-5.,s+desired*dt)
            elif committed:y=max(-4.2,y-desired*dt)
            states.append((s,y))
        result.append(Forecast(weight,tuple(states),f'response_delay_{delay:g}_margin_{margin:g}'))
    return result


def rectangle_risk(dx,dy,ego_half,other_half,heading):
    """Oriented rectangle overlap and a conservative separation lower bound."""
    c,s=math.cos(heading),math.sin(heading)
    gaps=[]
    for ax,ay in [(1.,0.),(0.,1.),(c,s),(-s,c)]:
        radius_ego=ego_half[0]*abs(ax)+ego_half[1]*abs(ay)
        radius_other=other_half[0]*abs(ax*c+ay*s)+other_half[1]*abs(-ax*s+ay*c)
        gaps.append(abs(dx*ax+dy*ay)-radius_ego-radius_other)
    return max(gaps)<=0,max(0.,max(gaps))


def cost(scene,candidate,forecasts,config):
    dt=config['dt_s'];n=len(candidate.states)-1
    acceleration=sum(x[2]**2 for x in candidate.states[1:])*dt
    waiting=sum(x[1]<.2 for x in candidate.states[1:])*dt
    ego_gain=candidate.states[-1][0]-candidate.states[0][0]
    base=-config['ego_progress_weight']*ego_gain+config['comfort_weight']*acceleration+config['waiting_weight']*waiting
    terms=[]
    default_half=(2.4,.95) if scene.family=='vehicle_merge' else ((.3,.3) if scene.family=='pedestrian_cross' else (.83,.3))
    other_half=(scene.other_half_length_m or default_half[0],scene.other_half_width_m or default_half[1])
    ego_half=(scene.ego_half_length_m,scene.ego_half_width_m)
    for forecast in forecasts:
        risk=0.;clearance=0.
        heading=math.atan2(scene.other_v_lateral_mps,scene.other_v_s_mps) if math.hypot(scene.other_v_s_mps,scene.other_v_lateral_mps)>.1 else (0. if scene.family=='vehicle_merge' else -math.pi/2)
        for i,(ego,other) in enumerate(zip(candidate.states[1:],forecast.states[1:]),1):
            previous=forecast.states[i-1]
            ds,dy=other[0]-previous[0],other[1]-previous[1]
            if math.hypot(ds,dy)>config.get('heading_displacement_threshold_m',1e-6):heading=math.atan2(dy,ds)
            overlap,separation=rectangle_risk(other[0]-ego[0],other[1],ego_half,other_half,heading)
            if overlap:risk+=dt
            clearance+=max(0.,1.-separation)**2*dt
        gain=forecast.states[-1][0]-forecast.states[0][0] if scene.family=='vehicle_merge' else forecast.states[0][1]-forecast.states[-1][1]
        value=config['collision_weight']*risk+config['clearance_weight']*clearance-config['other_progress_weight']*gain
        terms.append({'hypothesis':forecast.hypothesis,'weight':forecast.weight,'collision_exposure_s':risk,
                      'clearance_cost':clearance,'other_progress_m':gain,'value':value})
    expected=sum(x['weight']*x['value'] for x in terms)
    tail=max(x['value'] for x in terms)
    total=base+expected+config['tail_risk_weight']*max(0.,tail-expected)
    return {'total':total,'ego_progress_m':ego_gain,'acceleration_integral':acceleration,
            'waiting_s':waiting,'hypotheses':terms}


def choose(scene,method,config=None,proposal_speed_mps=None):
    config={**DEFAULTS,**(config or {})}
    predict={'cv':constant_velocity,'response':response_forecast}[method]
    options=[]
    for candidate in candidates(scene,config,proposal_speed_mps):
        forecasts=predict(scene,candidate,config)
        options.append({'candidate':candidate,'forecasts':forecasts,'cost':cost(scene,candidate,forecasts,config)})
    selected=min(options,key=lambda x:x['cost']['total'])
    return selected,options
