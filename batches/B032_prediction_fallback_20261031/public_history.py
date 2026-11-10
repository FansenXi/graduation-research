"""One-second response history containing measured public actor motion only."""
from dataclasses import dataclass
import math
import numpy as np


FAMILIES = ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']


@dataclass(frozen=True)
class PublicSample:
    frame: int
    time_s: float
    ego_s: float
    ego_v_s: float
    other_s: float
    other_y: float
    other_v_s: float
    other_v_y: float


def measured_sample(frame, time_s, actors, origin, yaw_deg):
    angle = math.radians(yaw_deg); c, s = math.cos(angle), math.sin(angle)
    values = []
    for role in ['ego', 'other']:
        state = actors[role]
        dx, dy = [state['position_m'][i]-origin[i] for i in range(2)]
        vx, vy = state['velocity_mps'][:2]
        values.append((dx*c+dy*s, -dx*s+dy*c, vx*c+vy*s, -vx*s+vy*c))
    own, other = values
    return PublicSample(frame, time_s, own[0], own[2], other[0], other[1], other[2], other[3])


class PublicHistory:
    def __init__(self):
        self.samples = []

    def push(self, sample):
        if type(sample.frame) is not int or not all(math.isfinite(v) for v in vars(sample).values()):
            raise ValueError('Finite frame-stamped public state required')
        if self.samples and (sample.frame != self.samples[-1].frame+1 or abs(sample.time_s-self.samples[-1].time_s-.05) > 1e-6):
            raise ValueError('Continuous acknowledged20Hz state history required')
        self.samples.append(sample)
        self.samples = self.samples[-25:]

    def features(self, family, conflict_s):
        if family not in FAMILIES or not math.isfinite(conflict_s) or len(self.samples) < 21:
            raise ValueError('Known family, conflict geometry and one second of history required')
        selected = [self.samples[-1+offset] for offset in [-20, -16, -12, -8, -4, 0]]
        values = [float(family == name) for name in FAMILIES]
        for sample in selected:
            values.extend([sample.ego_s-conflict_s, sample.ego_v_s, sample.other_s-conflict_s,
                           sample.other_y, sample.other_v_s, sample.other_v_y])
        return {'values': np.asarray(values, np.float32).tolist(),
                'sample_frames': [x.frame for x in selected], 'sample_times_s': [x.time_s for x in selected],
                'family': family, 'conflict_s_m': conflict_s,
                'source': 'Executed positions and signed velocities; six samples from the past one second.'}
