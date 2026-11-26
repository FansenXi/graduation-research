"""Estimate motion phases from timestamped actor observations already received."""
from dataclasses import dataclass
import math

from joint_prediction import Actor, ROLES


@dataclass(frozen=True)
class PhaseSettings:
    history_window_s: float = .8
    minimum_stable_span_s: float = .6
    physics_dt_s: float = .05
    maximum_observation_gap_s: float = .075
    moving_threshold_mps: float = .2
    component_speed_range_mps: float = .18
    alignment_velocity_limit_mps: float = .12
    merger_alignment_lateral_m: float = .5
    response_braking_margin_mps: float = .1
    hurry_prior_multiplier: float = 1.15

    @classmethod
    def from_config(cls, config):
        names=set(cls.__dataclass_fields__)
        if not isinstance(config,dict) or set(config)-names-{'status','input_fields','purpose'}:
            raise ValueError('Unknown phase configuration field')
        return cls(**{k:v for k,v in config.items() if k in names})

    def __post_init__(self):
        if any(type(v) not in [int, float] or not math.isfinite(v) or v <= 0 for v in self.__dict__.values()):
            raise ValueError('Positive finite motion settings required')
        if not self.physics_dt_s <= self.maximum_observation_gap_s <= self.minimum_stable_span_s <= self.history_window_s <= 5.:
            raise ValueError('Invalid history clock or window')
        if not 1. < self.hurry_prior_multiplier <= 2.:
            raise ValueError('Invalid hurry trigger')


@dataclass(frozen=True)
class Phase:
    role: str
    label: str
    samples: int
    observed_span_s: float
    maximum_component_range_mps: float


@dataclass(frozen=True)
class PhaseDecision:
    frame: int
    time_s: float
    actors: tuple
    phases: tuple

    def phase(self, role):
        return next(v for v in self.phases if v.role == role)


def canonical(actors):
    if not isinstance(actors, tuple) or len(actors) != 3 or any(not isinstance(v, Actor) for v in actors):
        raise ValueError('Three typed actor observations required')
    if {a.role for a in actors} != set(ROLES):
        raise ValueError('Unique current actor roles required')
    result = tuple(next(a for a in actors if a.role == role) for role in ROLES)
    if any(result[i].kind != 'vehicle' for i in [0, 1]) or result[2].kind not in ['pedestrian', 'bicycle']:
        raise ValueError('Invalid observed actor classes')
    return result


class MotionHistory:
    def __init__(self, settings=PhaseSettings()):
        if not isinstance(settings, PhaseSettings):
            raise ValueError('Typed phase settings required')
        self.settings = settings
        self.entries = []

    def observe(self, frame, time_s, actors):
        p = self.settings
        current = canonical(actors)
        if type(frame) is not int or frame < 0 or type(time_s) not in [int, float] or not math.isfinite(time_s) or time_s < 0:
            raise ValueError('Valid observation frame and time required')
        if self.entries:
            last_frame, last_time, _ = self.entries[-1]
            if frame <= last_frame or time_s <= last_time or abs((frame - last_frame) * p.physics_dt_s - (time_s - last_time)) > 1e-7:
                raise ValueError('Observation frames and physical clock must advance together')
        self.entries.append((frame, time_s, current))
        self.entries = [e for e in self.entries if e[1] >= time_s - p.history_window_s - 1e-8]
        span = time_s - self.entries[0][1]
        gaps = [b[1] - a[1] for a, b in zip(self.entries, self.entries[1:])]
        covered = span + 1e-8 >= p.minimum_stable_span_s and max(gaps, default=0.) <= p.maximum_observation_gap_s + 1e-8
        phases = []
        for role in ['merger', 'crosser']:
            track = [next(a for a in e[2] if a.role == role) for e in self.entries]
            vs, vy = [a.v_s_mps for a in track], [a.v_lateral_mps for a in track]
            component_range = max(max(vs) - min(vs), max(vy) - min(vy))
            if not covered:
                label = 'insufficient_history'
            elif all(a.speed_mps <= p.moving_threshold_mps for a in track):
                label = 'stationary'
            else:
                aligned = all(v >= p.moving_threshold_mps for v in vs) and all(abs(v) <= p.alignment_velocity_limit_mps for v in vy) and all(abs(a.lateral_m) <= p.merger_alignment_lateral_m for a in track) if role == 'merger' else all(v <= -p.moving_threshold_mps for v in vy) and all(abs(v) <= p.alignment_velocity_limit_mps for v in vs)
                label = 'stable_motion' if aligned and component_range <= p.component_speed_range_mps else 'transition'
            phases.append(Phase(role, label, len(track), span, component_range))
        return PhaseDecision(frame, time_s, current, tuple(phases))
