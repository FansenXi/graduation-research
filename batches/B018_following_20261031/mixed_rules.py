"""Three-party traffic rules consume one immutable executed-state snapshot."""
from dataclasses import dataclass
import copy
import math
from trajectory_game.response_rules import Observation,Participant,parameters as base_parameters


@dataclass(frozen=True)
class Actor:
    role: str
    kind: str
    s_m: float
    lateral_m: float
    v_s_mps: float
    v_lateral_mps: float
    half_s_m: float
    half_lateral_m: float

    def __post_init__(self):
        if self.role not in ['ego','merger','crosser'] or self.kind not in ['vehicle','pedestrian','bicycle']:
            raise ValueError('Invalid participant role or kind')
        values=[self.s_m,self.lateral_m,self.v_s_mps,self.v_lateral_mps,self.half_s_m,self.half_lateral_m]
        if any(type(v) not in [int,float] or not math.isfinite(v) for v in values):raise ValueError('Invalid executed actor state')
        if self.half_s_m<=0 or self.half_lateral_m<=0:raise ValueError('Invalid projected bounding-box extents')

    @property
    def speed_mps(self):return math.hypot(self.v_s_mps,self.v_lateral_mps)


@dataclass(frozen=True)
class Snapshot:
    time_s: float
    actors: tuple

    def __post_init__(self):
        if type(self.time_s) not in [int,float] or not math.isfinite(self.time_s) or self.time_s<0:raise ValueError('Invalid observation time')
        if not isinstance(self.actors,tuple) or len(self.actors)!=3 or any(not isinstance(a,Actor) for a in self.actors):raise ValueError('Exactly three immutable actors are required')
        if {a.role for a in self.actors}!={'ego','merger','crosser'}:raise ValueError('Participant roles must be unique')
        if any(self.actor(role).kind!='vehicle' for role in ['ego','merger']) or self.actor('crosser').kind not in ['pedestrian','bicycle']:
            raise ValueError('Expected two vehicles and one crossing participant')

    def actor(self,role):return next(a for a in self.actors if a.role==role)


@dataclass(frozen=True)
class GapLimit:
    role: str
    bumper_gap_m: float
    target_cap_mps: float


@dataclass(frozen=True)
class MergeDecision:
    mode: str
    target_speed_mps: float
    target_lateral_m: float
    ego_eta_s: float
    required_gap_s: float
    limits: tuple


@dataclass(frozen=True)
class CrossingGap:
    role: str
    arrival_s: float
    required_gap_s: float
    vehicle_passed: bool
    accepted: bool


@dataclass(frozen=True)
class CrossDecision:
    mode: str
    target_speed_mps: float
    committed: bool
    gaps: tuple


def parameters(kind,seed):
    if kind not in ['pedestrian','bicycle']:raise ValueError('Unknown crosser kind')
    car=base_parameters('vehicle_merge',seed);car.update(decision_start_s=3.,merge_goal_s_m=20.)
    cross=base_parameters('pedestrian_cross' if kind=='pedestrian' else 'bicycle_cross',seed+17)
    cross.update(decision_start_s=6.,crossing_half_width_m=6.)
    return {'merge_conflict_s_m':16.,'cross_conflict_s_m':26.,'NPC_exit_s_m':75.,
        'merge':car,'cross':cross,'standstill_gap_m':1.,'gap_speed_gain_per_s':.8,
        'corridor_margin_m':.35,'cross_hurry_multiplier':1.2}


def validate(settings):
    for key in ['merge_conflict_s_m','cross_conflict_s_m','NPC_exit_s_m','standstill_gap_m','gap_speed_gain_per_s','corridor_margin_m','cross_hurry_multiplier']:
        value=settings[key]
        if type(value) not in [int,float] or not math.isfinite(value) or value<=0:raise ValueError('Invalid mixed-rule setting: '+key)
    if not settings['merge_conflict_s_m']<settings['cross_conflict_s_m']<settings['NPC_exit_s_m']:
        raise ValueError('Conflict and exit positions must be ordered')
    for role in ['merge','cross']:
        for key in ['desired_speed_mps','time_margin_s','merge_time_s','crossing_half_width_m','merge_goal_s_m']:
            value=settings[role][key]
            if type(value) not in [int,float] or not math.isfinite(value) or value<=0:raise ValueError('Invalid participant setting')
        for key in ['decision_start_s','fixed_start_s']:
            value=settings[role][key]
            if type(value) not in [int,float] or not math.isfinite(value) or value<0:raise ValueError('Invalid decision gate')
    if settings['cross_hurry_multiplier']>1.5 or settings['merge']['desired_speed_mps']>6. or settings['cross']['desired_speed_mps']*settings['cross_hurry_multiplier']>6.:
        raise ValueError('Mixed participant speed cap exceeded')


class MergeController:
    def __init__(self,condition,settings):
        self.condition=condition;self.settings=copy.deepcopy(settings)
        self.participant=Participant('vehicle_merge',condition,settings['merge_conflict_s_m'],self.settings['merge'])

    def decide(self,snapshot):
        ego=snapshot.actor('ego');car=snapshot.actor('merger');cross=snapshot.actor('crosser');p=self.settings
        raw=self.participant.decide(Observation(snapshot.time_s,ego.s_m,ego.speed_mps,car.s_m,car.lateral_m,car.speed_mps))
        speed=raw.target_speed_mps;limits=[]
        for peer in ([ego,cross] if self.condition=='responsive' else [cross]):
            corridor=abs(peer.lateral_m-car.lateral_m)<peer.half_lateral_m+car.half_lateral_m+p['corridor_margin_m']
            ahead=peer.s_m+peer.half_s_m>car.s_m-car.half_s_m
            if corridor and ahead:
                gap=peer.s_m-car.s_m-peer.half_s_m-car.half_s_m
                cap=max(0.,p['gap_speed_gain_per_s']*(gap-p['standstill_gap_m']))
                if cap<speed:speed=cap;limits.append(GapLimit(peer.role,gap,cap))
        if car.s_m>=p['NPC_exit_s_m']:speed=0.
        return MergeDecision(raw.mode,speed,raw.target_lateral_m,raw.ego_eta_s,raw.required_gap_s,tuple(limits))


class CrossingController:
    def __init__(self,condition,settings):
        self.condition=condition;self.settings=copy.deepcopy(settings);self.committed=False

    def decide(self,snapshot):
        p=self.settings;settings=p['cross'];cross=snapshot.actor('crosser');gaps=[]
        for role in ['ego','merger']:
            vehicle=snapshot.actor(role)
            eta=max(0.,p['cross_conflict_s_m']-vehicle.s_m-vehicle.half_s_m)/max(.2,vehicle.speed_mps)
            passed=vehicle.s_m>p['cross_conflict_s_m']+vehicle.half_s_m+cross.half_s_m+.5
            distance=max(0.,cross.lateral_m-vehicle.lateral_m+vehicle.half_lateral_m+cross.half_lateral_m)
            effective=max(settings['desired_speed_mps']*.55,cross.speed_mps,.3)
            required=distance/effective+settings['time_margin_s']
            gaps.append(CrossingGap(role,eta,required,passed,passed or eta>required))
        if cross.lateral_m<=-settings['crossing_half_width_m']:return CrossDecision('finished',0.,self.committed,tuple(gaps))
        allowed=(snapshot.time_s>=settings['fixed_start_s']) if self.condition=='fixed' else (snapshot.time_s>=settings['decision_start_s'] and all(g.accepted for g in gaps))
        if allowed:self.committed=True
        if not self.committed:return CrossDecision('wait',0.,False,tuple(gaps))
        hurry=self.condition=='responsive' and any(not gap.accepted and abs(cross.lateral_m-snapshot.actor(gap.role).lateral_m)<snapshot.actor(gap.role).half_lateral_m+cross.half_lateral_m+.3 for gap in gaps)
        speed=settings['desired_speed_mps']*(p['cross_hurry_multiplier'] if hurry else 1.)
        return CrossDecision('hurry' if hurry else 'cross',speed,True,tuple(gaps))


class MixedPolicy:
    def __init__(self,condition,settings):
        if condition not in ['responsive','fixed']:raise ValueError('Unknown scene condition')
        validate(settings);self.settings=copy.deepcopy(settings)
        self.merge=MergeController(condition,self.settings);self.cross=CrossingController(condition,self.settings);self.last_time=None

    def decide(self,snapshot):
        if not isinstance(snapshot,Snapshot):raise ValueError('Executed snapshot required')
        if self.last_time is not None and snapshot.time_s<=self.last_time:raise ValueError('Observation time must advance')
        self.last_time=snapshot.time_s
        return self.merge.decide(snapshot),self.cross.decide(snapshot)
