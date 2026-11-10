"""Causal scalar speed smoothing with a duration-based stationary observation."""
import math


class AxisSpeed:
    def __init__(self,tau_s=.25,stop_threshold_mps=.1,stop_duration_s=.15):
        self.tau=tau_s;self.threshold=stop_threshold_mps;self.stop_duration=stop_duration_s
        self.time=None;self.speed=None;self.low_since=None

    def update(self,time_s,observed_speed_mps):
        if not math.isfinite(time_s) or not math.isfinite(observed_speed_mps):raise ValueError('Non-finite observation')
        raw=max(0.,observed_speed_mps)
        if self.time is not None and time_s<=self.time:raise ValueError('Observation times must increase')
        if self.time is None:self.speed=raw
        else:
            alpha=1.-math.exp(-(time_s-self.time)/self.tau)
            self.speed+=alpha*(raw-self.speed)
        if raw<self.threshold:
            if self.low_since is None:self.low_since=time_s
            if time_s-self.low_since>=self.stop_duration-1e-9:self.speed=0.
        else:self.low_since=None
        self.time=time_s
        return self.speed
