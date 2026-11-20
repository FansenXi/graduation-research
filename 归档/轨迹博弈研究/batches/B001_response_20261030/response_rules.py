"""NPC behavior reads executed observations; intervention schedules are separate."""
from __future__ import annotations
from dataclasses import dataclass
import math
import random


@dataclass(frozen=True)
class Observation:
    time_s: float
    ego_s_m: float
    ego_speed_mps: float
    other_s_m: float
    other_lateral_m: float
    other_speed_mps: float


@dataclass(frozen=True)
class Decision:
    mode: str
    target_speed_mps: float
    ego_eta_s: float
    required_gap_s: float
    target_lateral_m: float


def parameters(family,seed):
    rng=random.Random(seed)
    desired={'vehicle_merge':3.0,'pedestrian_cross':1.3,'bicycle_cross':3.0}[family]
    return {'desired_speed_mps':desired*rng.uniform(.96,1.04),
            'time_margin_s':rng.uniform(.8,1.2),'decision_start_s':2.0,
            'fixed_start_s':8.0,'merge_time_s':2.5,'crossing_half_width_m':4.2,
            'merge_goal_s_m':22.}


class Participant:
    def __init__(self,family,condition,conflict_s_m,settings):
        self.family=family
        self.condition=condition
        self.conflict=conflict_s_m
        self.settings=settings
        self.committed=False
        self.commit_time=None

    def decide(self,obs):
        p=self.settings
        ego_eta=max(0.,self.conflict-obs.ego_s_m-2.5)/max(.2,obs.ego_speed_mps)
        passed=obs.ego_s_m>self.conflict+3.
        if self.family=='vehicle_merge':
            required=p['merge_time_s']+p['time_margin_s']
            other_done=obs.other_s_m>=p['merge_goal_s_m'] and (self.condition=='low_conflict' or abs(obs.other_lateral_m)<.5)
        else:
            effective=max(p['desired_speed_mps']*.55,obs.other_speed_mps,.3)
            required=max(0.,obs.other_lateral_m+1.3)/effective+p['time_margin_s']
            other_done=obs.other_lateral_m<=-p['crossing_half_width_m']
        if other_done:
            continued_speed=p['desired_speed_mps'] if self.family=='vehicle_merge' else 0.
            return Decision('finished',continued_speed,ego_eta,required,-3.5 if self.condition=='low_conflict' else 0.)
        if self.family=='vehicle_merge' and self.condition=='low_conflict':
            return Decision('parallel',p['desired_speed_mps'],ego_eta,required,-3.5)
        ready=obs.time_s>=p['decision_start_s']
        if self.condition=='fixed':
            allowed=obs.time_s>=p['fixed_start_s']
        else:
            allowed=ready and (passed or ego_eta>required)
        if not self.committed and allowed:
            self.committed=True
            self.commit_time=obs.time_s
        if self.family=='vehicle_merge':
            if self.committed:
                fraction=max(0.,min(1.,(obs.time_s-self.commit_time)/p['merge_time_s']))
                smooth=fraction*fraction*(3-2*fraction)
                lateral=-3.5*(1-smooth)
                return Decision('merge',p['desired_speed_mps'],ego_eta,required,lateral)
            # Approach the merge from the adjacent lane and wait before its entry.
            approach_speed=p['desired_speed_mps'] if obs.other_s_m<self.conflict-5. else 0.
            return Decision('approach' if approach_speed else 'wait',approach_speed,ego_eta,required,-3.5)
        if not self.committed:
            return Decision('wait',0.,ego_eta,required,0.)
        hurry=self.condition!='fixed' and not passed and ego_eta<required and abs(obs.other_lateral_m)<1.5
        return Decision('hurry' if hurry else 'cross',p['desired_speed_mps']*(1.2 if hurry else 1.),ego_eta,required,0.)


def intervention_speed(time_s,action,settings):
    if action=='yield' and settings['intervention_start_s']<=time_s<settings['intervention_end_s']:
        return settings['yield_speed_mps']
    return settings['cruise_speed_mps']


def vehicle_control(speed,target_speed,yaw_deg,target_yaw_deg):
    error=target_speed-speed
    heading=(target_yaw_deg-yaw_deg+180)%360-180
    return {'throttle':max(0.,min(.7,.55*error)),
            'brake':max(0.,min(1.,-.6*error)),
            'steer':max(-.6,min(.6,heading/45.))}


def target_heading_deg(s,lateral,target_s,target_lateral,road_yaw_deg):
    return road_yaw_deg+math.degrees(math.atan2(target_lateral-lateral,max(.5,target_s-s)))
