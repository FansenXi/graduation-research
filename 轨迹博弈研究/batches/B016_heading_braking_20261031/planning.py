"""Common forecasts with explicit observation ages and isolated motion estimates."""
from dataclasses import dataclass,replace,asdict
import math
import base_planning as base


@dataclass(frozen=True)
class Scene(base.Scene):
    other_observation_age_s: float = 0.


def observed_axis_response(scene,candidate,config):
    forecasts=base.response_forecast(scene,candidate,config)
    committed=(abs(scene.other_lateral_m)<3.1 or abs(scene.other_v_lateral_mps)>.2) if scene.family=='vehicle_merge' else (scene.other_lateral_m<3.8 or abs(scene.other_v_lateral_mps)>.2)
    if not committed:return forecasts
    updated=[];dt=config['dt_s']
    for forecast in forecasts:
        states=[forecast.states[0]]
        for k,(s,y) in enumerate(forecast.states[1:],1):
            if scene.family=='vehicle_merge':s=scene.other_s_m+max(0.,scene.other_v_s_mps)*k*dt
            else:y=max(-4.2,scene.other_lateral_m-max(0.,-scene.other_v_lateral_mps)*k*dt)
            states.append((s,y))
        updated.append(base.Forecast(forecast.weight,tuple(states),'observed_axis_'+forecast.hypothesis))
    return updated


def choose(scene,method,config=None,proposal_speed_mps=None):
    cfg={**base.DEFAULTS,**(config or {})}
    cap=cfg['maximum_candidate_speed_mps']
    threshold=cfg.get('heading_displacement_threshold_m',1e-6)
    if type(threshold) not in [int,float] or not math.isfinite(threshold) or not 0<threshold<=1.:
        raise ValueError('Invalid forecast heading displacement threshold')
    if not 0<cap<=10 or cfg['cruise_speed_mps']>cap or cfg['slow_speed_mps']>cap:
        raise ValueError('Invalid common candidate speed limit')
    used_proposal=None if proposal_speed_mps is None else max(0.,min(cap,proposal_speed_mps))
    methods={'cv':('cv',False),'response':('response',False),
        'cv_compensated':('cv',True),'response_compensated':('response',True),
        'response_observed':('observed',False)}
    predictor,compensated=methods[method];effective=scene
    if compensated and scene.other_observation_age_s>0.:
        age=scene.other_observation_age_s
        effective=replace(scene,other_s_m=scene.other_s_m+scene.other_v_s_mps*age,
            other_lateral_m=scene.other_lateral_m+scene.other_v_lateral_mps*age)
    candidate_factory=base.candidates
    library=cfg.get('candidate_library','constant')
    if library not in ['constant','braking']:raise ValueError('Unknown candidate library')
    if library=='braking':
        from segment_candidates import candidates as candidate_factory
        if cfg.get('goal_braking_candidates',False):raise ValueError('Overlapping braking candidate generators')
    if cfg.get('goal_braking_candidates',False):
        from prototypes.terminal_candidates import terminal_candidates
        candidate_factory=terminal_candidates
    predict={'cv':base.constant_velocity,'response':base.response_forecast,'observed':observed_axis_response}[predictor]
    options=[]
    for candidate in candidate_factory(effective,cfg,used_proposal):
        forecasts=predict(effective,candidate,cfg)
        options.append({'candidate':candidate,'forecasts':forecasts,'cost':base.cost(effective,candidate,forecasts,cfg)})
    selected=min(options,key=lambda x:x['cost']['total'])
    return {**selected,'metadata':{'observation_compensation':compensated,
        'other_observation_age_s':scene.other_observation_age_s,'effective_scene':asdict(effective),
        'predictor':predictor,'goal_braking_candidates':cfg.get('goal_braking_candidates',False),
        'candidate_library':library,'heading_displacement_threshold_m':threshold,
        'maximum_candidate_speed_mps':cap,'proposal_speed_used_mps':used_proposal}},options
