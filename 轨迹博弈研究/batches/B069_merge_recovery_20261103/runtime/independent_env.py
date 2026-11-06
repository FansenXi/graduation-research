"""Independent traffic participant using only measured public body states."""
from copy import deepcopy
from dataclasses import asdict
import math
from handoff import Handoff, participant_settings
from measurements import route_projection
from npc_policies.mobil import Vehicle, MOBILPolicy
from speed_control import Settings, SpeedController
from trajectory_game.response_rules import Observation, Participant, parameters, target_heading_deg, vehicle_control


def public_vehicle(role, state, origin, yaw_deg):
    """Conservative route-aligned body rectangle, including its physical offset."""
    angle = math.radians(yaw_deg); c, s = math.cos(angle), math.sin(angle)
    projected = [((v[0]-origin[0])*c+(v[1]-origin[1])*s,
                  -(v[0]-origin[0])*s+(v[1]-origin[1])*c)
                 for v in state['bounding_box_world_vertices_m']]
    if len(projected) != 8:
        raise ValueError('Eight measured physical body corners required')
    lo_s, hi_s = min(v[0] for v in projected), max(v[0] for v in projected)
    lo_y, hi_y = min(v[1] for v in projected), max(v[1] for v in projected)
    vx, vy = state['velocity_mps'][:2]
    return Vehicle(role, (lo_s+hi_s)*.5, (lo_y+hi_y)*.5, max(0., vx*c+vy*s),
                   (hi_s-lo_s)*.5, (hi_y-lo_y)*.5)


class IndependentParticipant:
    def __init__(self, protocol, seed, style, dt_s=.05):
        self.protocol = protocol; self.dt_s = dt_s; self.handoff = Handoff.from_protocol(protocol, dt_s)
        prefix = participant_settings(parameters('vehicle_merge', seed), protocol['npc_parameter_overrides'])
        prefix['merge_goal_s_m'] = protocol['other_goal_s_m']
        self.prefix = Participant('vehicle_merge', 'responsive', protocol['merge_conflict_s_m'], prefix)
        config = deepcopy(protocol['npc_policy']); config['idm'].update(style['idm']); config['politeness'] = style['politeness']
        config['decision_start_s'] = protocol['npc_parameter_overrides']['decision_start_s']
        config['goal_s_m'] = protocol['other_goal_s_m']
        self.config = config; self.style_id = style['id']; self.policy = MOBILPolicy(config, dt_s)
        self.controller = SpeedController(protocol['npc_controller'], Settings(**{
            k: v for k, v in protocol['controller_settings'].items() if k != 'anti_windup'}))
        self.previous_step = -1

    @property
    def committed(self):
        return self.policy.commit_time_s is not None

    def advance(self, step, actors, origin, yaw_deg):
        if type(step) is not int or step != self.previous_step+1 or set(actors) != {'ego', 'other'}:
            raise ValueError('Consecutive two-actor measured snapshots required')
        own, ego = [route_projection(actors[role], origin, yaw_deg) for role in ['other', 'ego']]
        t = step*self.dt_s
        if self.handoff.uses_prefix(step):
            value = self.prefix.decide(Observation(t, ego['s_m'], ego['speed_mps'], own['s_m'], own['lateral_m'], own['speed_mps']))
            if self.prefix.committed:
                raise RuntimeError('Common approach committed before independent participant handoff')
            decision = {**asdict(value), 'committed': False, 'commit_time_s': None, 'policy_family': 'common_approach'}
            desired = value.target_speed_mps
            heading = target_heading_deg(own['s_m'], own['lateral_m'], own['s_m']+5., value.target_lateral_m, yaw_deg)
            command = vehicle_control(own['speed_mps'], desired, actors['other']['rotation_deg'][2], heading)
            control_state = {'mode': 'common_approach_P', 'target_speed_mps': desired}
        else:
            observation = {role: public_vehicle(role, actors[role], origin, yaw_deg) for role in ['ego', 'other']}
            decision = self.policy.decide(t, observation['other'], [observation['ego']])
            decision['policy_family'] = 'independent_IDM_MOBIL'
            desired = 0. if own['s_m'] >= self.protocol['npc_exit_s_m'] else decision['target_speed_mps']
            command, control_state = self.controller.advance(own['speed_mps'], desired, self.dt_s)
            heading = target_heading_deg(own['s_m'], own['lateral_m'], own['s_m']+5., decision['target_lateral_m'], yaw_deg)
            command['steer'] = vehicle_control(own['speed_mps'], desired, actors['other']['rotation_deg'][2], heading)['steer']
        self.previous_step = step
        return decision, command, {**control_state, 'phase': decision['policy_family'], 'executed_target_speed_mps': desired}
