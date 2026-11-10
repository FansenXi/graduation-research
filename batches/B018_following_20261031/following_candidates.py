"""Generate shared speed sequences from the currently observed forward vehicle."""
from dataclasses import dataclass
import math

from joint_prediction import Scene, Settings


@dataclass(frozen=True)
class FollowingSettings:
    enabled: bool=False
    aligned_lateral_limit_m: float=.5
    minimum_lead_speed_mps: float=.2
    before_target_mps: float=6.
    switch_times_s: tuple=(.4,.8,1.6)
    duplicate_tolerance_mps: float=1e-8

    @classmethod
    def from_config(cls,config=None):
        if config is None:return cls()
        if not isinstance(config,dict) or set(config)-set(cls.__dataclass_fields__):raise ValueError('Unknown following configuration')
        values=dict(config)
        if 'switch_times_s' in values:
            if not isinstance(values['switch_times_s'],(list,tuple)):raise ValueError('Switch sequence required')
            values['switch_times_s']=tuple(values['switch_times_s'])
        return cls(**values)

    def __post_init__(self):
        if type(self.enabled) is not bool:raise ValueError('Following enable flag must be Boolean')
        values=[self.aligned_lateral_limit_m,self.minimum_lead_speed_mps,self.before_target_mps,self.duplicate_tolerance_mps]
        if any(type(v) not in [int,float] or not math.isfinite(v) or v<=0 for v in values):raise ValueError('Positive finite following settings required')
        if self.duplicate_tolerance_mps>.01:raise ValueError('Following duplicate tolerance too large')
        if not isinstance(self.switch_times_s,tuple) or not 1<=len(self.switch_times_s)<=6 or len(set(self.switch_times_s))!=len(self.switch_times_s):raise ValueError('Unique following switch times required')
        if any(type(v) not in [int,float] or not math.isfinite(v) or v<=0 for v in self.switch_times_s):raise ValueError('Positive finite following switch times required')


def candidates(scene,base,settings,config):
    if not isinstance(scene,Scene) or not isinstance(settings,Settings) or not isinstance(config,FollowingSettings):raise ValueError('Typed following inputs required')
    if not isinstance(base,dict) or not base or any(not isinstance(k,str) or not k for k in base):raise ValueError('Named base candidates required')
    if any(not isinstance(v,tuple) or len(v)!=settings.horizon_steps or any(type(x) not in [int,float] or not math.isfinite(x) or not 0<=x<=settings.maximum_speed_mps for x in v) for v in base.values()):raise ValueError('Valid base speed sequences required')
    if config.before_target_mps>settings.maximum_speed_mps:raise ValueError('Following pre-target exceeds speed cap')
    switches=[round(t/settings.dt_s) for t in config.switch_times_s]
    if any(abs(k*settings.dt_s-t)>1e-8 or not 0<k<settings.horizon_steps for k,t in zip(switches,config.switch_times_s)):raise ValueError('Following switches must align inside the horizon')
    result=dict(base);record={'enabled':config.enabled,'eligible':False,'reason':'disabled','added_names':[]}
    if not config.enabled:return result,record
    lead,ego=scene.actor('merger'),scene.actor('ego')
    if lead.s_m<=ego.s_m or abs(lead.lateral_m)>config.aligned_lateral_limit_m:
        record['reason']='no_aligned_forward_vehicle';return result,record
    if lead.v_s_mps<config.minimum_lead_speed_mps:
        record['reason']='lead_below_minimum_speed';return result,record
    speed=min(settings.maximum_speed_mps,max(0.,lead.v_s_mps))
    record.update(eligible=True,reason='observed_forward_vehicle',observed_lead_speed_mps=lead.v_s_mps,following_target_mps=speed)
    proposals=[('follow_observed',(speed,)*settings.horizon_steps)]
    proposals += [(f'fast{t:g}_then_follow',tuple(config.before_target_mps if i<k else speed for i in range(settings.horizon_steps))) for t,k in zip(config.switch_times_s,switches)]
    for name,sequence in proposals:
        if any(all(abs(a-b)<=config.duplicate_tolerance_mps for a,b in zip(sequence,existing)) for existing in result.values()):continue
        if name in result:raise ValueError('Following candidate name collides with base candidate')
        result[name]=sequence;record['added_names'].append(name)
    return result,record
