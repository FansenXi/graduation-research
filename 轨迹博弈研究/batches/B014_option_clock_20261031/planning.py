"""Common forecasts with explicit observation ages and isolated motion estimates."""
from dataclasses import dataclass,replace,asdict
import math
import base_planning as base


@dataclass(frozen=True)
class Scene(base.Scene):
    other_observation_age_s: float = 0.
    option_name: str | None = None
    option_elapsed_s: float = 0.

    def __post_init__(self):
        if self.option_name is not None and (not isinstance(self.option_name,str) or not self.option_name):
            raise ValueError('Invalid active option name')
        if type(self.option_elapsed_s) not in [int,float] or not math.isfinite(self.option_elapsed_s) or self.option_elapsed_s<0:
            raise ValueError('Invalid option elapsed time')
        if self.option_name is None and self.option_elapsed_s!=0:
            raise ValueError('Elapsed phase requires an active option')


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
    if not 0<cap<=10 or cfg['cruise_speed_mps']>cap or cfg['slow_speed_mps']>cap:
        raise ValueError('Invalid common candidate speed limit')
    used_proposal=None if proposal_speed_mps is None else max(0.,min(cap,proposal_speed_mps))
    methods={'cv':('cv',False),'response':('response',False),
        'cv_compensated':('cv',True),'response_compensated':('response',True),
        'response_observed':('observed',False),'response_unconditioned':('unconditioned',False)}
    predictor,compensated=methods[method];effective=scene
    if compensated and scene.other_observation_age_s>0.:
        age=scene.other_observation_age_s
        effective=replace(scene,other_s_m=scene.other_s_m+scene.other_v_s_mps*age,
            other_lateral_m=scene.other_lateral_m+scene.other_v_lateral_mps*age)
    library=cfg.get('candidate_library','constant')
    if library not in ['constant','segmented']:raise ValueError('Unknown candidate library')
    clock_mode=cfg.get('option_clock_mode','reset')
    if clock_mode not in ['reset','preserve']:raise ValueError('Unknown option clock mode')
    if clock_mode=='reset' and scene.option_name is not None:raise ValueError('Reset mode starts candidates at zero age')
    if scene.option_name is not None and (library!='segmented' or scene.option_name not in {p['name'] for p in cfg['segment_profiles']}):
        raise ValueError('Active option must belong to the candidate library')
    from segment_candidates import candidates as segment_candidates
    candidate_factory=base.candidates if library=='constant' else segment_candidates
    if cfg.get('goal_braking_candidates',False):
        from prototypes.terminal_candidates import terminal_candidates
        candidate_factory=terminal_candidates
    reference=base.Candidate('observed_ego_velocity',effective.ego_speed_mps,
        tuple((effective.ego_s_m+effective.ego_speed_mps*k*cfg['dt_s'],effective.ego_speed_mps,0.)
            for k in range(cfg['horizon_steps']+1)))
    def unconditioned(s,c,config):return base.response_forecast(s,reference,config)
    predict={'unconditioned':unconditioned,'cv':base.constant_velocity,'response':base.response_forecast,'observed':observed_axis_response}[predictor]
    options=[]
    for candidate in candidate_factory(effective,cfg,used_proposal):
        forecasts=predict(effective,candidate,cfg)
        options.append({'candidate':candidate,'forecasts':forecasts,'cost':base.cost(effective,candidate,forecasts,cfg)})
    selected=min(options,key=lambda x:x['cost']['total'])
    return {**selected,'metadata':{'observation_compensation':compensated,
        'other_observation_age_s':scene.other_observation_age_s,'effective_scene':asdict(effective),
        'predictor':predictor,'candidate_library':library,'option_clock_mode':clock_mode,'goal_braking_candidates':cfg.get('goal_braking_candidates',False),
        'maximum_candidate_speed_mps':cap,'proposal_speed_used_mps':used_proposal}},options
