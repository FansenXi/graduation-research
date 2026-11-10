"""Common physical approach and planner handoff; private NPC settings stay separate."""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Handoff:
    frame: int
    target_speed_mps: float

    def __post_init__(self):
        if type(self.frame) is not int or self.frame<1:
            raise ValueError('A common prefix needs at least one physical frame')
        if type(self.target_speed_mps) not in [int,float] or not math.isfinite(self.target_speed_mps) or not 0<self.target_speed_mps<=6:
            raise ValueError('Prefix speed must be finite and within the common speed cap')

    @classmethod
    def from_protocol(cls,protocol,dt):
        duration=protocol['ego_prefix_duration_s']
        if type(dt) not in [int,float] or not math.isfinite(dt) or dt<=0:
            raise ValueError('Simulation timestep must be positive and finite')
        if type(duration) not in [int,float] or not math.isfinite(duration) or not 0<duration<=10:
            raise ValueError('Prefix duration must be positive, finite and at most ten seconds')
        frame=round(duration/dt)
        if abs(frame*dt-duration)>1e-8:
            raise ValueError('Handoff must align with a physical simulation frame')
        return cls(frame,protocol['ego_prefix_target_speed_mps'])

    def uses_prefix(self,step):
        if type(step) is not int or step<0:raise ValueError('Invalid physical step')
        return step<self.frame

    def should_plan(self,step,interval_frames):
        self.uses_prefix(step)
        if type(interval_frames) is not int or interval_frames<1:raise ValueError('Invalid planning interval')
        return step>=self.frame and (step-self.frame)%interval_frames==0


def participant_settings(defaults,overrides):
    """Validate scene-generator parameters; the planner never receives this mapping."""
    bounds={'desired_speed_mps':(.5,6.),'time_margin_s':(.2,3.),
        'decision_start_s':(0.,10.),'merge_time_s':(1.,6.)}
    if not isinstance(overrides,dict) or set(overrides)-set(bounds):
        raise ValueError('Unsupported NPC parameter override')
    for key,value in overrides.items():
        lo,hi=bounds[key]
        if type(value) not in [int,float] or not math.isfinite(value) or not lo<=value<=hi:
            raise ValueError('Invalid NPC parameter: '+key)
    return {**defaults,**overrides}
