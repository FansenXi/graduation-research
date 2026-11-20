"""Executed-state history with explicit sampling time and causal age alignment."""
from bisect import bisect_right
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Snapshot:
    frame: int
    time_s: float
    ego_s_m: float
    ego_lateral_m: float
    ego_speed_mps: float
    other_s_m: float
    other_lateral_m: float
    other_v_s_mps: float
    other_v_lateral_mps: float
    other_speed_mps: float


@dataclass(frozen=True)
class Observation:
    sample: Snapshot
    age_s: float
    requested_delay_s: float


class History:
    def __init__(self,window_s=3.):
        self.window_s=window_s;self.samples=[];self.times=[]

    def push(self,sample):
        if not all(math.isfinite(v) for v in vars(sample).values()):raise ValueError('Non-finite executed state')
        if self.samples and (sample.frame<=self.samples[-1].frame or sample.time_s<=self.times[-1]):
            raise ValueError('Executed states must advance in frame and time')
        self.samples.append(sample);self.times.append(sample.time_s)
        while self.times and self.times[0]<sample.time_s-self.window_s-1e-9:
            self.times.pop(0);self.samples.pop(0)

    def observe(self,now_s,delay_s):
        if not math.isfinite(now_s) or not math.isfinite(delay_s) or delay_s<0:raise ValueError('Invalid observation time')
        if delay_s>self.window_s:raise ValueError('Delay exceeds the retained history')
        index=bisect_right(self.times,now_s-delay_s+1e-9)-1
        if index<0:return None
        sample=self.samples[index]
        return Observation(sample,now_s-sample.time_s,delay_s)


def align_other(observation):
    """Estimate the current position from this old sample and its recorded age."""
    sample=observation.sample;age=observation.age_s
    return {'s_m':sample.other_s_m+sample.other_v_s_mps*age,
        'lateral_m':sample.other_lateral_m+sample.other_v_lateral_mps*age,
        'v_s_mps':sample.other_v_s_mps,'v_lateral_mps':sample.other_v_lateral_mps,
        'sample_frame':sample.frame,'sample_time_s':sample.time_s,'extrapolation_s':age}
