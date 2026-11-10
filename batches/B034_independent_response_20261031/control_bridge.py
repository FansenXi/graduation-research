"""A shared physical PI approach followed by a declared P/PI control factor."""
from speed_control import Settings, SpeedController
from handoff import Handoff
from trajectory_game.response_rules import vehicle_control, target_heading_deg


class ControlBridge:
    def __init__(self, protocol, dt_s, post_mode):
        if post_mode not in protocol['ego_post_handoff_controllers']:
            raise ValueError('Post-handoff controller absent from the registered grid')
        self.handoff = Handoff.from_protocol(protocol, dt_s)
        self.controller = SpeedController(protocol['ego_prefix_controller'], Settings(**{
            key: value for key, value in protocol['controller_settings'].items() if key != 'anti_windup'}))
        self.post_mode = post_mode; self.dt_s = dt_s; self.previous_step = -1

    def advance(self, step, speed, selected_target, s_m, lateral_m, yaw_deg, road_yaw_deg, brake_reason=None):
        if type(step) is not int or step != self.previous_step + 1:
            raise ValueError('Controller requires consecutive physical frames')
        prefix = self.handoff.uses_prefix(step); switch = step == self.handoff.frame
        if switch: self.controller.mode = self.post_mode
        target = self.handoff.target_speed_mps if prefix else selected_target
        if brake_reason is not None: target = 0.
        command, metadata = self.controller.advance(speed, target, self.dt_s)
        heading = target_heading_deg(s_m, lateral_m, s_m + 6., 0., road_yaw_deg)
        command['steer'] = 0. if brake_reason is not None else vehicle_control(speed, target, yaw_deg, heading)['steer']
        self.previous_step = step
        return target, command, {**metadata, 'phase': 'common_prefix' if prefix else 'planner',
                                  'post_handoff_mode': self.post_mode, 'handoff_switch': switch}
