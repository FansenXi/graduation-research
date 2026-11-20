"""Track a passage checkpoint, subsequent control and the safety observation tail."""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class GoalSpec:
    mode: str
    checkpoint_s_m: float
    exit_s_m: float
    safety_tail_s: float

    def __post_init__(self):
        if self.mode not in ['pass_through','legacy_checkpoint_brake']:raise ValueError('Unknown goal execution mode')
        if not all(math.isfinite(v) for v in [self.checkpoint_s_m,self.exit_s_m,self.safety_tail_s]):raise ValueError('Non-finite goal')
        if not 0<self.checkpoint_s_m<self.exit_s_m or self.safety_tail_s<0:raise ValueError('Invalid checkpoint/exit/tail')


class Checkpoint:
    def __init__(self,spec):
        self.spec=spec;self.ego_goal_time_s=None;self.both_goals_time_s=None;self.last_time_s=None;self.exit_reached_time_s=None

    def update(self,time_s,ego_s_m,other_goal_time_s):
        if not math.isfinite(time_s) or time_s<0 or not math.isfinite(ego_s_m):raise ValueError('Invalid actual state')
        if self.last_time_s is not None and time_s<=self.last_time_s:raise ValueError('Goal clock must advance')
        if other_goal_time_s is not None and (not math.isfinite(other_goal_time_s) or other_goal_time_s>time_s+1e-8):raise ValueError('Invalid other goal timestamp')
        self.last_time_s=time_s
        if self.ego_goal_time_s is None and ego_s_m>=self.spec.checkpoint_s_m:self.ego_goal_time_s=time_s
        if self.exit_reached_time_s is None and ego_s_m>=self.spec.exit_s_m:self.exit_reached_time_s=time_s
        if self.both_goals_time_s is None and self.ego_goal_time_s is not None and other_goal_time_s is not None:
            self.both_goals_time_s=max(self.ego_goal_time_s,other_goal_time_s)

    def brake_reason(self):
        if self.exit_reached_time_s is not None:return 'route_exit_boundary'
        if self.spec.mode=='legacy_checkpoint_brake' and self.ego_goal_time_s is not None:return 'legacy_checkpoint_brake'
        return None

    def safety_observation_s(self):
        return 0. if self.both_goals_time_s is None else max(0.,self.last_time_s-self.both_goals_time_s)

    def ready(self):
        return self.both_goals_time_s is not None and self.safety_observation_s()+1e-8>=self.spec.safety_tail_s

    def advance_unavailable(self,time_s):
        if not math.isfinite(time_s) or time_s<0 or self.last_time_s is not None and time_s<=self.last_time_s:raise ValueError('Terminal goal clock must advance')
        self.last_time_s=time_s
