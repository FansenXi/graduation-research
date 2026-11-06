"""Piecewise target speeds share the original dynamics, forecasts and cost functions."""
import math
import base_planning as base


def positive_number(value,name):
    if type(value) not in [int,float] or not math.isfinite(value) or value<=0:
        raise ValueError(name+' must be positive and finite')
    return value


def candidates(scene,config,proposal_speed_mps=None):
    dt=positive_number(config['dt_s'],'Candidate timestep')
    horizon=config['horizon_steps'];cap=positive_number(config['maximum_candidate_speed_mps'],'Speed cap')
    if type(horizon) is not int or horizon<1:raise ValueError('Invalid candidate horizon')
    acceleration=positive_number(config['maximum_acceleration_mps2'],'Acceleration')
    braking=positive_number(config['maximum_braking_mps2'],'Braking')
    profiles=config['segment_profiles']
    if not isinstance(profiles,list) or not 1<=len(profiles)<=12:raise ValueError('Invalid segmented candidate count')
    if not math.isfinite(scene.ego_s_m) or not math.isfinite(scene.ego_speed_mps) or scene.ego_speed_mps<0:
        raise ValueError('Invalid observed ego state')
    result=base.candidates(scene,config,proposal_speed_mps);names={c.name for c in result}
    for profile in profiles:
        if set(profile)!={'name','switch_time_s','before_speed_mps','after_speed_mps'}:
            raise ValueError('Invalid candidate profile fields')
        name=profile['name'];switch=positive_number(profile['switch_time_s'],'Switch time')
        if not isinstance(name,str) or not name or name in names:raise ValueError('Duplicate or invalid candidate name')
        names.add(name);switch_step=round(switch/dt)
        if abs(switch_step*dt-switch)>1e-8 or not 0<switch_step<horizon:
            raise ValueError('Switch must align within the prediction horizon')
        targets=[profile[k] for k in ['before_speed_mps','after_speed_mps']]
        if any(type(v) not in [int,float] or not math.isfinite(v) or not 0<=v<=cap for v in targets):
            raise ValueError('Candidate target outside the common speed cap')
        s=scene.ego_s_m;speed=scene.ego_speed_mps;states=[(s,speed,0.)]
        elapsed=scene.option_elapsed_s if scene.option_name==name else 0.
        for k in range(horizon):
            target=targets[0 if elapsed+k*dt<switch-1e-8 else 1]
            a=max(-braking,min(acceleration,(target-speed)/dt))
            updated=max(0.,speed+a*dt);s+=(speed+updated)*.5*dt;speed=updated
            states.append((s,speed,a))
        first_target=targets[0 if elapsed<switch-1e-8 else 1]
        result.append(base.Candidate(name,first_target,tuple(states)))
    return result
