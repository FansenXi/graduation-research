"""Preserve the B002 planner and ablate only the candidate dependence of forecasts."""
import base_planning as base

Scene=base.Scene
Candidate=base.Candidate
Forecast=base.Forecast
DEFAULTS=base.DEFAULTS


def constant_ego_reference(scene,config):
    dt=config['dt_s'];speed=scene.ego_speed_mps
    states=tuple((scene.ego_s_m+speed*k*dt,speed,0.) for k in range(config['horizon_steps']+1))
    return Candidate('observed_ego_velocity',speed,states)


def choose(scene,method,config=None,proposal_speed_mps=None):
    config={**DEFAULTS,**(config or {})}
    if method in ['cv','response']:return base.choose(scene,method,config,proposal_speed_mps)
    if method in ['cv_terminal','response_terminal']:
        from prototypes.terminal_candidates import choose as terminal_choose
        return terminal_choose(scene,{'cv_terminal':'cv','response_terminal':'response'}[method],config,proposal_speed_mps)
    if method!='response_unconditioned':raise ValueError('Unknown mechanism method: '+method)
    reference=constant_ego_reference(scene,config)
    forecasts=base.response_forecast(scene,reference,config)
    options=[{'candidate':candidate,'forecasts':forecasts,
              'cost':base.cost(scene,candidate,forecasts,config)}
             for candidate in base.candidates(scene,config,proposal_speed_mps)]
    return min(options,key=lambda x:x['cost']['total']),options
