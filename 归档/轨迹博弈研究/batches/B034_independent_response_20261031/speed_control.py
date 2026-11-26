"""Matched P and PI speed control with an explicit stationary holding mode."""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Settings:
    throttle_gain: float = .55
    brake_gain: float = .6
    maximum_throttle: float = .7
    maximum_brake: float = 1.
    integral_gain: float = .2
    integral_limit: float = 3.
    stop_hold_target_limit_mps: float = .05
    stop_hold_brake: float = 1.
    maximum_target_mps: float = 6.

    def __post_init__(self):
        for value in self.__dict__.values():
            if type(value) not in [int, float] or not math.isfinite(value) or value <= 0:
                raise ValueError('Positive finite control settings required')
        if max(self.maximum_throttle, self.maximum_brake, self.stop_hold_brake) > 1.:
            raise ValueError('Actuator limits must lie within one')


class SpeedController:
    def __init__(self, mode, settings=Settings()):
        if mode not in ['p', 'p_hold', 'pi_hold'] or not isinstance(settings, Settings):
            raise ValueError('Typed controller mode required')
        self.mode = mode; self.settings = settings; self.integral = 0.

    def advance(self, speed, target, dt_s):
        cfg = self.settings
        if any(type(v) not in [int, float] or not math.isfinite(v) for v in [speed, target, dt_s]):
            raise ValueError('Finite control inputs required')
        if speed < 0 or not 0 <= target <= cfg.maximum_target_mps or dt_s <= 0:
            raise ValueError('Invalid control input range')
        error = target - speed; before = self.integral
        hold = self.mode.endswith('_hold') and target <= cfg.stop_hold_target_limit_mps
        if hold:
            self.integral = 0.; throttle = 0.; brake = cfg.stop_hold_brake; saturated = False
        else:
            saturated = False
            if self.mode == 'pi_hold':
                proposed = max(-cfg.integral_limit, min(cfg.integral_limit, self.integral + error * dt_s))
                effort = cfg.throttle_gain * error + cfg.integral_gain * proposed
                upper = cfg.maximum_throttle; lower = -cfg.maximum_brake * cfg.throttle_gain / cfg.brake_gain
                saturated = (effort > upper and error > 0) or (effort < lower and error < 0)
                if not saturated: self.integral = proposed
                effective_error = error + cfg.integral_gain / cfg.throttle_gain * self.integral
            else:
                self.integral = 0.; effective_error = error
            throttle = max(0., min(cfg.maximum_throttle, cfg.throttle_gain * effective_error))
            brake = max(0., min(cfg.maximum_brake, -cfg.brake_gain * effective_error))
        return {'throttle': throttle, 'brake': brake}, {'mode': self.mode, 'error_mps': error,
            'integral_before': before, 'integral_after': self.integral, 'stationary_hold': hold,
            'integration_blocked_by_saturation': saturated}
