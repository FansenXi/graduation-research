"""IDM acceleration, nonnegative ballistic motion and a physical speed reference."""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class IDMParameters:
    desired_speed_mps: float = 3.
    acceleration_mps2: float = 1.5
    comfortable_braking_mps2: float = 2.
    minimum_gap_m: float = 1.
    time_headway_s: float = 1.
    speed_exponent: float = 4.

    def __post_init__(self):
        if any(type(v) not in [int, float] or not math.isfinite(v) or v <= 0 for v in vars(self).values()):
            raise ValueError('Positive finite IDM parameters required')


def acceleration(speed_mps, parameters, gap_m=None, leader_speed_mps=None):
    if not isinstance(parameters, IDMParameters) or not math.isfinite(speed_mps) or speed_mps < 0:
        raise ValueError('Typed IDM parameters and nonnegative speed required')
    p = parameters; braking = 0.
    if gap_m is not None:
        if leader_speed_mps is None or not math.isfinite(gap_m) or not math.isfinite(leader_speed_mps) or leader_speed_mps < 0:
            raise ValueError('Finite bumper gap and nonnegative leader speed required')
        if gap_m <= 0:
            return -1e6
        closing = speed_mps-leader_speed_mps
        desired_gap = p.minimum_gap_m+max(0., speed_mps*p.time_headway_s+speed_mps*closing/(2.*math.sqrt(p.acceleration_mps2*p.comfortable_braking_mps2)))
        braking = (desired_gap/gap_m)**2
    value = p.acceleration_mps2*(1.-(speed_mps/p.desired_speed_mps)**p.speed_exponent-braking)
    return max(-1e6, value)


def ballistic(position_m, speed_mps, acceleration_mps2, dt_s):
    if not all(math.isfinite(v) for v in [position_m, speed_mps, acceleration_mps2, dt_s]) or speed_mps < 0 or dt_s <= 0:
        raise ValueError('Finite forward motion and positive step required')
    if speed_mps+acceleration_mps2*dt_s < 0:
        return position_m-.5*speed_mps**2/acceleration_mps2, 0.
    return position_m+speed_mps*dt_s+.5*acceleration_mps2*dt_s**2, speed_mps+acceleration_mps2*dt_s


class SpeedReference:
    def __init__(self, maximum_speed_mps, maximum_braking_mps2=6., braking_preview_s=.5):
        if not all(math.isfinite(v) and v > 0 for v in [maximum_speed_mps, maximum_braking_mps2, braking_preview_s]):
            raise ValueError('Positive finite reference limits required')
        self.maximum = maximum_speed_mps; self.braking = maximum_braking_mps2; self.preview = braking_preview_s; self.value = None

    def advance(self, measured_speed_mps, desired_acceleration_mps2, dt_s):
        if not all(math.isfinite(v) for v in [measured_speed_mps, desired_acceleration_mps2, dt_s]) or measured_speed_mps < 0 or dt_s <= 0:
            raise ValueError('Finite measured state and forward reference step required')
        if self.value is None:
            self.value = min(self.maximum, measured_speed_mps)
        before = self.value; a = max(-self.braking, desired_acceleration_mps2)
        if a < 0:
            self.value = max(0., min(self.value, measured_speed_mps+a*self.preview))
        else:
            self.value = min(self.maximum, max(self.value, measured_speed_mps)+a*dt_s)
        command = 0. if self.value <= .05 else self.value
        return command, {'reference_before_mps': before, 'reference_after_mps': self.value, 'command_target_mps': command,
                            'IDM_acceleration_mps2': desired_acceleration_mps2, 'bounded_acceleration_mps2': a}
