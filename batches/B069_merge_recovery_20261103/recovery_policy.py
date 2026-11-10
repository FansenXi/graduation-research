"""Apply a registered speed intervention from measured vehicle state."""

from independent_env import public_vehicle
from npc_policies.mobil import leader


METHODS = ('replay', 'slow', 'cruise', 'gap_limited')


def target_speed(method, step, handoff, protocol, reference, states, origin, yaw):
    if handoff.uses_prefix(step):
        return handoff.target_speed_mps, 'initial_approach', None

    recovery = protocol['recovery']
    if method == 'replay' or step < recovery['branch_frame']:
        return reference['targets_mps'][step-handoff.frame], 'recorded_targets', None

    if step < recovery['branch_frame'] + recovery['window_frames']:
        if method in recovery['fixed_targets_mps']:
            return recovery['fixed_targets_mps'][method], 'fixed_recovery', None

    ego = public_vehicle('ego', states['ego'], origin, yaw)
    other = public_vehicle('other', states['other'], origin, yaw)
    front = leader(ego, [other], 0., protocol['npc_policy']['lane_width_m'])
    cap = recovery['fixed_targets_mps']['cruise']
    if front is None:
        return cap, 'gap_limited_recovery', None

    target = front['speed_mps'] + recovery['gap_gain_per_s'] * (front['gap_m'] - recovery['desired_gap_m'])
    return max(0., min(cap, target)), 'gap_limited_recovery', front
