"""Continuous pose stability for a grounded visibility fixture."""
from dataclasses import dataclass
import itertools
import math


@dataclass(frozen=True)
class StabilitySettings:
    required_frames: int
    maximum_speed_mps: float
    maximum_position_span_m: float
    maximum_rotation_span_deg: float

    @classmethod
    def from_protocol(cls, protocol):
        value = cls(protocol['settling_required_frames'], protocol['maximum_settling_speed_mps'],
                    protocol['maximum_settling_position_span_m'], protocol['maximum_settling_rotation_span_deg'])
        if type(value.required_frames) is not int or not 3 <= value.required_frames <= 20:
            raise ValueError('Invalid stability window')
        for field in [value.maximum_speed_mps, value.maximum_position_span_m, value.maximum_rotation_span_deg]:
            if type(field) not in [int, float] or not math.isfinite(field) or field <= 0:
                raise ValueError('Invalid stability threshold')
        return value


def evaluate_window(trace, settings):
    window = trace[-settings.required_frames:]
    if len(window) < settings.required_frames:
        return {'accepted': False, 'reason': 'insufficient_frames', 'frames': len(window)}
    for i, entry in enumerate(window):
        if type(entry['world_frame']) is not int or i and entry['world_frame'] != window[i - 1]['world_frame'] + 1:
            raise ValueError('Nonconsecutive stability frames')
        for key in ['position_m', 'rotation_deg', 'velocity_mps']:
            values = entry['state'][key]
            if len(values) != 3 or any(type(v) not in [int, float] or not math.isfinite(v) for v in values):
                raise ValueError('Invalid stability state')
    speeds = [math.sqrt(sum(v * v for v in row['state']['velocity_mps'])) for row in window]
    position_span = max(math.dist(a['state']['position_m'], b['state']['position_m'])
                        for a, b in itertools.combinations(window, 2))
    rotation_span = max(abs((x - y + 180) % 360 - 180)
                        for a, b in itertools.combinations(window, 2)
                        for x, y in zip(a['state']['rotation_deg'], b['state']['rotation_deg']))
    checks = {'speed': max(speeds) <= settings.maximum_speed_mps,
              'position': position_span <= settings.maximum_position_span_m,
              'rotation': rotation_span <= settings.maximum_rotation_span_deg}
    return {'accepted': all(checks.values()), 'reason': 'stable' if all(checks.values()) else 'moving',
            'frames': len(window), 'first_world_frame': window[0]['world_frame'],
            'last_world_frame': window[-1]['world_frame'], 'maximum_speed_mps': max(speeds),
            'position_span_m': position_span, 'rotation_span_deg': rotation_span, 'checks': checks}


def acknowledge_spawn(receipt, state, world_frame, maximum_speed_mps):
    target = receipt['target_state']
    for value in [target, state]:
        for field in ['position_m', 'rotation_deg', 'velocity_mps']:
            if len(value[field]) != 3 or any(type(v) not in [int, float] or not math.isfinite(v) for v in value[field]):
                raise ValueError('Invalid grounded pose state')
    position_error = math.dist(state['position_m'], target['position_m'])
    rotation_error = max(abs((x - y + 180) % 360 - 180) for x, y in zip(state['rotation_deg'], target['rotation_deg']))
    speed = math.sqrt(sum(v * v for v in state['velocity_mps']))
    checks = {'first_physical_frame': world_frame == receipt['requested_world_frame'] + 1,
              'actor_id': state['id'] == receipt['actor_id'], 'position': position_error <= 1e-4,
              'rotation': rotation_error <= 1e-4, 'speed': speed <= maximum_speed_mps}
    return {**receipt, 'status': 'passed' if all(checks.values()) else 'failed', 'acknowledged_world_frame': world_frame,
            'position_error_m': position_error, 'rotation_error_deg': rotation_error,
            'speed_mps': speed, 'checks': checks, 'state': state}
