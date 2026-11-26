"""Configured ego intervention with goal-constrained references."""
from dataclasses import replace
import math
from .contracts import ActorCommand, ActuatorCommand
from .ego_planning import compare_predictions, recovery_speed
from .motion import speed_plan
__all__=['FixedEgoProvider','ReactiveEgoProvider','EgoPlanningProvider','SimLingoEgoProvider','SimLingoBridgeProvider']

class FixedEgoProvider:
    def __init__(self,clock):self.clock=clock
    def reset(self,actor_spec):
        self.actor=actor_spec;self.plan=None
        self.motion_goal = actor_spec.task.final_goal
        if actor_spec.task.completion_rule == 'past_goal_line':
            _, lane = self.motion_goal.region['center_sl_m']
            self.motion_goal = replace(self.motion_goal, region=dict(self.motion_goal.region,
                                       center_sl_m=(actor_spec.task.runout_s_m, lane)))
    def _scheduled_speed(self,context):
        matches=[s for s in self.actor.ego_segments if s['from_frame']<=context.frame<s['until_frame']]
        if len(matches)!=1:raise ValueError('ego segment coverage must be unique')
        return matches[0]['target_speed_mps']
    def _command_at_speed(self, context, target, evidence=None):
        if context.task.own_task_status in ['complete','terminated']:target=0.
        if context.own_feedback.own_state.position_sl_m[0]>=self.motion_goal.region['center_sl_m'][0]:target=0.
        feedback=context.own_feedback
        if self.plan is not None:
            previous=next((s for s in self.plan.samples if s.frame==context.frame),None)
            if previous:
                velocity=(previous.speed_mps*math.cos(previous.heading_rad),previous.speed_mps*math.sin(previous.heading_rad))
                feedback=replace(feedback,own_state=replace(feedback.own_state,velocity_sl_m=velocity,motion_heading_rad=previous.heading_rad))
        self.plan=speed_plan(self.actor.actor_id,feedback,target,self.motion_goal,context.frame,self.actor.motion,self.clock)
        if evidence is not None:
            evidence = dict(evidence, target_speed_mps=target)
        return ActorCommand(self.actor.actor_id,'trajectory',self.plan,evidence or {})

    def command(self, context):
        return self._command_at_speed(context, self._scheduled_speed(context))


class ReactiveEgoProvider(FixedEgoProvider):
    """A held-out yielding driver using only its delivered crossing observation."""
    def command(self, context):
        spec = self.actor.behavior
        observation = context.observation
        visible = observation is not None and context.frame-observation.observed_frame <= self.actor.feature_spec.max_age_frames
        vehicle = context.own_feedback.own_state
        scheduled = self._scheduled_speed(context)
        if observation is None:
            return self._command_at_speed(context, 0., {'kind': 'reactive_yield', 'reason': 'waiting_for_observation'})
        geometry = observation.public_map
        front = max(point[0] for point in vehicle.box_vertices_sl_m)
        distance = geometry.conflict_s_m-front
        lane_lo, lane_hi = geometry.ego_lane_lateral_bounds_m
        margin = spec['lateral_margin_m']
        half_length = spec['crosswalk_half_length_m']
        occupied = False
        for actor in observation.observed_actors:
            if not actor.valid:
                continue
            s, lateral = zip(*actor.box_vertices_sl_m)
            occupied = occupied or (max(s) >= geometry.conflict_s_m-half_length
                                    and min(s) <= geometry.conflict_s_m+half_length
                                    and max(lateral) >= lane_lo-margin and min(lateral) <= lane_hi+margin)
        approach = 0. < distance <= spec['approach_distance_m']
        yielding = approach and (occupied or not visible)
        reason = 'stale_crossing_observation' if yielding and not visible else 'occupied_crossing' if yielding else 'cruise'
        return self._command_at_speed(context, 0. if yielding else scheduled,
                                      {'kind': 'reactive_yield', 'reason': reason,
                                       'observation_id': observation.observation_id,
                                       'observed_frame': observation.observed_frame,
                                       'available_frame': observation.available_frame,
                                       'crossing_occupied': occupied, 'front_gap_m': distance})


class EgoPlanningProvider(FixedEgoProvider):
    def reset(self, actor_spec):
        super().reset(actor_spec)
        self.selected_action = 'stop'
        self.decision_frame = None

    def command(self, context):
        cfg = self.actor.behavior
        method = cfg['method']
        frame = context.frame
        evidence = {'kind': 'predictive_ego', 'method': method}
        if context.task.own_task_status in ('complete', 'terminated'):
            return self._command_at_speed(context, 0., dict(evidence, reason='task_terminal'))
        if frame < cfg['planning_start_frame']:
            return self._command_at_speed(context, self._scheduled_speed(context), dict(evidence, reason='prefix'))

        observation = context.observation
        settings = cfg.get('follow_recovery')
        observed = {a.actor_id for a in observation.observed_actors if a.valid} if observation else set()
        expected = {settings['merger_id'], settings['crosser_id']}-{None} if settings is not None else None
        valid = (observation is not None and observation.observed_frame <= observation.available_frame <= frame
                 and frame-observation.observed_frame <= cfg['max_observation_age_frames']
                 and (observed == expected if expected is not None else len(observed) == 1))
        if not valid:
            self.selected_action = 'stop'
            evidence.update(reason='observation_unavailable', selected_action='stop', decision_frame=self.decision_frame)
            return self._command_at_speed(context, 0., evidence)

        evidence.update(observation_id=observation.observation_id, observed_frame=observation.observed_frame,
                        available_frame=observation.available_frame, reason='carry')
        if (frame-cfg['planning_start_frame']) % self.clock.behavior_period_frames == 0:
            comparisons = compare_predictions(context, self.actor, self.clock)
            self.selected_action = comparisons[method]['selected_action']
            self.decision_frame = frame
            evidence.update(reason='planned', comparisons=comparisons)
        phase = int(frame >= cfg['recovery_frame'])
        if self.selected_action == 'follow':
            target = recovery_speed(context, self.actor, self.clock)
        elif self.selected_action == 'separate':
            target = cfg['close_separation']['speed_mps']
        else:
            target = cfg['target_speeds_mps'][self.selected_action][phase]
        evidence.update(selected_action=self.selected_action, decision_frame=self.decision_frame)
        return self._command_at_speed(context, target, evidence)


class SimLingoEgoProvider(FixedEgoProvider):
    def __init__(self, clock, model_control):
        super().__init__(clock)
        self.model_control = model_control

    def command(self, context):
        frame, key = context.frame, self.actor.actor_id
        terminal = context.task.own_task_status in ('complete', 'terminated')
        at_exit = context.own_feedback.own_state.position_sl_m[0] >= self.actor.task.runout_s_m
        evidence = {'kind': self.actor.behavior['kind']}
        if terminal or at_exit:
            controls = {'steer': 0., 'throttle': 0., 'brake': 1.,
                        'hand_brake': False, 'reverse': False, 'manual_gear_shift': False, 'gear': 0}
            evidence['reason'] = 'task_terminal' if terminal else 'route_exit'
        else:
            controls, observed = self.model_control(key, frame)
            evidence.update(observed, original_control=controls)
            if frame < self.actor.behavior['native_start_frame']:
                return self._command_at_speed(context, self._scheduled_speed(context), dict(evidence, reason='prefix'))
            return self._after_handoff(context, controls, evidence)
        return self._direct_control(context, controls, evidence)

    def _after_handoff(self, context, controls, evidence):
        return self._direct_control(context, controls, dict(evidence, reason='original_control'))

    def _direct_control(self, context, controls, evidence):
        frame, key = context.frame, self.actor.actor_id
        apply = frame+self.clock.control_application_lag_frames
        command = ActuatorCommand(key, f'{key}.control.{frame}', None, None, frame, apply, apply, 'vehicle', controls)
        return ActorCommand(key, 'vehicle_control', None, evidence, command)


class SimLingoBridgeProvider(SimLingoEgoProvider):
    def reset(self, actor_spec):
        super().reset(actor_spec)
        self.target_speed = 0.
        self.selected = 'stop'

    def _after_handoff(self, context, controls, evidence):
        cfg = self.actor.behavior
        frame, mode = context.frame, cfg['selection']
        obs = context.observation
        valid = (obs is not None and obs.observed_frame <= obs.available_frame <= frame
                 and frame-obs.observed_frame <= cfg['planning']['max_observation_age_frames']
                 and sum(a.valid for a in obs.observed_actors) == 1)
        if valid:
            evidence.update(observation_id=obs.observation_id, observed_frame=obs.observed_frame)
        evidence.update(reason='bridge_carry', selection=mode)
        if mode != 'proposal' and not valid:
            self.target_speed, self.selected = 0., 'stop'
            evidence['reason'] = 'bridge_observation_unavailable'
        elif (frame-cfg['native_start_frame']) % self.clock.behavior_period_frames == 0:
            self._choose_speed(context, evidence, valid)
        evidence['selected_action'] = self.selected
        command = self._command_at_speed(context, self.target_speed, evidence)
        plan = replace(command.plan, evidence=dict(command.plan.evidence, model_steer=controls['steer']))
        self.plan = plan
        return replace(command, plan=plan)

    def _choose_speed(self, context, evidence, valid_observation):
        cfg = self.actor.behavior
        proposal = evidence['model_speed_proposal_mps']
        if proposal is None:
            self.target_speed, self.selected = 0., 'stop'
            evidence['reason'] = 'bridge_proposal_unavailable'
            return
        cap = self.actor.motion.max_speed_mps
        proposal = max(0.,min(cap,proposal))
        speeds = {'hold': proposal, 'slow': min(proposal,cfg['slow_speed_mps']), 'stop': 0.}
        if proposal < cfg['recover_below_mps']:
            speeds['recover'] = cfg['recover_speed_mps']
        comparisons = {}
        if valid_observation:
            planning = dict(cfg['planning'], recovery_frame=0, score_speed_mps=cap,
                            target_speeds_mps={k:(v,v) for k,v in speeds.items() if k!='recover'})
            if 'recover' in speeds:
                planning['recover_speed_mps'] = speeds['recover']
            comparisons = compare_predictions(context, replace(self.actor,behavior=planning), self.clock)
        mode = cfg['selection']
        self.selected = 'hold' if mode == 'proposal' else comparisons[mode]['selected_action']
        self.target_speed = speeds[self.selected]
        evidence.update(reason='bridge_planned',candidate_speeds_mps=speeds,comparisons=comparisons)
