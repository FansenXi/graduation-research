"""Reference generator and profile-aware physical calibration measurements."""
import math
from npc_policies.idm import IDMParameters, SpeedReference, acceleration


class Reference:
    def __init__(self, profile, protocol):
        self.profile = profile; self.protocol = protocol; self.last_step = -1
        self.idm = IDMParameters(**{**protocol['NPC_IDM'], 'desired_speed_mps': profile['maximum_speed_mps']})
        self.reference = SpeedReference(profile['maximum_speed_mps'], protocol['reference_maximum_braking_mps2'], protocol['reference_braking_preview_s'])

    def advance(self, step, speed, progress, half_length):
        if step != self.last_step+1:
            raise ValueError('Consecutive physical reference steps required')
        self.last_step = step; p = self.protocol; t = step*p['simulation_dt_s']; profile = self.profile
        forced_stop = profile['id'] != 'idm_stop' and t >= p['target_step_down_s']
        if forced_stop:
            target = 0.; detail = {'phase': 'forced_stop', 'IDM_acceleration_mps2': None, 'bumper_gap_m': None, 'reference': None}
        elif profile['kind'] == 'step':
            target = profile['maximum_speed_mps']; detail = {'phase': 'speed_step', 'IDM_acceleration_mps2': None, 'bumper_gap_m': None, 'reference': None}
        else:
            gap = None if profile['virtual_stop_s_m'] is None else profile['virtual_stop_s_m']-progress-half_length
            a = acceleration(speed, self.idm, gap, None if gap is None else 0.)
            target, state = self.reference.advance(speed, a, p['simulation_dt_s'])
            detail = {'phase': 'IDM', 'IDM_acceleration_mps2': a, 'bumper_gap_m': gap, 'reference': state}
        return target, {'profile_id': profile['id'], **detail}


def summarize(rows, protocol, profile):
    errors = [r['projection']['speed_mps']-r['target_speed_mps'] for r in rows]
    steady = [r for r in rows if protocol['metrics']['steady_window_s'][0] <= r['time_s'] < protocol['metrics']['steady_window_s'][1]]
    last = rows[-20:]; gaps = [r['reference_state']['physical_bumper_gap_m'] for r in rows if r['reference_state']['physical_bumper_gap_m'] is not None]
    stop = [r for r in rows if r['time_s'] >= protocol['target_step_down_s']]
    mean = lambda values: sum(values)/len(values)
    return {'recorded_frames': len(rows), 'reference_tracking_MAE_mps': mean([abs(x) for x in errors]),
            'steady_reference_MAE_mps': mean([abs(r['projection']['speed_mps']-r['target_speed_mps']) for r in steady]),
            'steady_speed_mean_mps': mean([r['projection']['speed_mps'] for r in steady]),
            'maximum_speed_mps': max(r['projection']['speed_mps'] for r in rows),
            'final_speed_mps': rows[-1]['projection']['speed_mps'], 'last_second_speed_max_mps': max(r['projection']['speed_mps'] for r in last),
            'final_progress_m': rows[-1]['projection']['s_m'], 'maximum_absolute_lateral_m': max(abs(r['projection']['lateral_m']) for r in rows),
            'minimum_stopline_bumper_gap_m': min(gaps) if gaps else None,
            'stopline_overshoot_m': max(0., -min(gaps)) if gaps else None,
            'stop_advance_m': max(r['projection']['s_m'] for r in stop)-stop[0]['projection']['s_m'],
            'stop_rollback_from_peak_m': max(r['projection']['s_m'] for r in stop)-rows[-1]['projection']['s_m'],
            'profile_id': profile['id']}
