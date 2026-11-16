"""Configured ego intervention with goal-constrained references."""
from dataclasses import fields, replace
from collections.abc import Mapping
from fractions import Fraction
import hashlib
import itertools
import json
import math
from .contracts import (ActorCommand, ActuatorCommand, ActorState, ExecutionFeedback,
                        RecoveryControlReadback, RecoveryOwnEstimate, RecoveryRoadFrame, RecoverySensorStamp,
                        RecoveryVehicleGeometry, RecoveryObservation, RecoveryObject, RecoveryEvidenceReport,
                        RecoveryEvidenceItem, RecoveryEvidenceSubject,
                        MotionPlan, ReferenceSample, _recovery_canonical_sha256, _validate_recovery_control_link)
from .ego_planning import compare_predictions, recovery_speed
from .execution import MotionExecutor
from .motion import speed_plan
__all__=['FixedEgoProvider','ReactiveEgoProvider','EgoPlanningProvider','SimLingoEgoProvider','SimLingoBridgeProvider',
         'SimLingoRecoveryProvider','build_recovery_feedback']


def build_recovery_feedback(own: RecoveryOwnEstimate, control: RecoveryControlReadback, *, expected_source: str,
                            previous_command: ActuatorCommand | None, road_frame: RecoveryRoadFrame,
                            vehicle_geometry: RecoveryVehicleGeometry, expected_episode: str | None = None,
                            previous_encoding=None, application=None, expected_batch_anchor=None) -> ExecutionFeedback:
    """Validate same-frame feedback; independent release evidence remains the caller's gate."""
    def finite(x):
        return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)
    def vector(x, length):
        return isinstance(x, tuple) and len(x) == length and all(finite(v) for v in x)
    def digest(x):
        return isinstance(x, str) and len(x) == 64 and all(c in '0123456789abcdef' for c in x)
    def rigid(matrix):
        if not vector(matrix, 16) or any(abs(matrix[12+i]-v)>1e-6 for i,v in enumerate((0.,0.,0.,1.))):
            return False
        rotation = [[matrix[4*i+j] for j in range(3)] for i in range(3)]
        determinant = (rotation[0][0]*(rotation[1][1]*rotation[2][2]-rotation[1][2]*rotation[2][1])
                       - rotation[0][1]*(rotation[1][0]*rotation[2][2]-rotation[1][2]*rotation[2][0])
                       + rotation[0][2]*(rotation[1][0]*rotation[2][1]-rotation[1][1]*rotation[2][0]))
        return (finite(determinant) and abs(determinant-1.) <= 1e-6
                and all(abs(sum(rotation[i][k]*rotation[j][k] for k in range(3))-float(i==j)) <= 1e-6
                        for i in range(3) for j in range(3)))
    def transform(matrix, point):
        return tuple(sum(matrix[4*i+j]*point[j] for j in range(3))+matrix[4*i+3] for i in range(3))

    if (not isinstance(own, RecoveryOwnEstimate) or not isinstance(control, RecoveryControlReadback)
            or not isinstance(road_frame, RecoveryRoadFrame) or not isinstance(vehicle_geometry, RecoveryVehicleGeometry)):
        raise ValueError('recovery feedback requires typed own estimate and control readback')
    if expected_episode is None:
        if previous_encoding is not None or application is not None or expected_batch_anchor is not None:
            raise ValueError('recovery control evidence requires an expected episode')
    elif (not isinstance(expected_episode, str) or not expected_episode
          or own.episode_id != expected_episode or control.episode_id != expected_episode):
        raise ValueError('recovery feedback episode mismatch')
    if (expected_source not in ('onboard_estimate', 'simulator_own_diagnostic') or own.source != expected_source
            or not isinstance(own.actor_id, str) or not own.actor_id or own.actor_id != control.actor_id
            or type(own.frame) is not int or own.frame < 0 or type(control.frame) is not int
            or type(own.available_frame) is not int or control.frame != own.frame
            or own.available_frame != own.frame):
        raise ValueError('recovery feedback source, actor or frame mismatch')
    bounds = own.bounds_sl_m
    if (not vector(own.position_sl_m, 2) or not vector(own.velocity_sl_mps, 2) or not vector(own.velocity_world_xyz_mps, 3)
            or not vector(bounds, 4) or not bounds[0] < bounds[1] or not bounds[2] < bounds[3]
            or not finite(own.position_error_bound_m) or own.position_error_bound_m < 0
            or not finite(own.speed_mps) or own.speed_mps < 0 or not finite(own.heading_rad)
            or not finite(own.speed_error_bound_mps) or own.speed_error_bound_mps < 0
            or not finite(own.velocity_error_bound_mps) or own.velocity_error_bound_mps < 0
            or not finite(own.orientation_error_bound_rad) or own.orientation_error_bound_rad < 0
            or not vector(own.world_from_body_4x4, 16)):
        raise ValueError('recovery own estimate is incomplete or invalid')
    matrix = own.world_from_body_4x4
    if not rigid(matrix) or math.hypot(matrix[0],matrix[4])<1e-9:
        raise ValueError('recovery own pose transform is invalid')
    if (road_frame.frame_id != 'road_s_l_right_v1' or not vector(road_frame.origin_world_xy_m,2)
            or not finite(road_frame.axis_yaw_world_rad) or not finite(road_frame.origin_error_bound_m)
            or road_frame.origin_error_bound_m < 0 or not finite(road_frame.axis_yaw_error_bound_rad)
            or road_frame.axis_yaw_error_bound_rad < 0 or not digest(road_frame.reference_sha256)
            or not digest(road_frame.evidence_sha256)
            or road_frame.source not in ('public_navigation','simulator_geometry_diagnostic')
            or (expected_source == 'onboard_estimate' and road_frame.source != 'public_navigation')):
        raise ValueError('recovery road reference is invalid')
    reference = {f.name:getattr(road_frame,f.name) for f in fields(road_frame)
                 if f.name not in ('reference_sha256','evidence_sha256')}
    encoded = json.dumps(reference,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode('utf-8')
    if hashlib.sha256(encoded).hexdigest() != road_frame.reference_sha256 or own.road_frame_sha256 != road_frame.reference_sha256:
        raise ValueError('recovery road reference hash mismatch')
    axis = road_frame.axis_yaw_world_rad
    dx,dy = matrix[3]-road_frame.origin_world_xy_m[0], matrix[7]-road_frame.origin_world_xy_m[1]
    c,s = math.cos(axis),math.sin(axis)
    projected = (dx*c+dy*s,-dx*s+dy*c)
    expected_heading = (math.atan2(matrix[4],matrix[0])-axis+math.pi)%(2*math.pi)-math.pi
    heading_difference = (own.heading_rad-expected_heading+math.pi)%(2*math.pi)-math.pi
    if math.dist(projected,own.position_sl_m)>1e-4 or abs(heading_difference)>1e-6:
        raise ValueError('recovery own pose disagrees with road reference')
    velocity = own.velocity_world_xyz_mps
    road_velocity = (velocity[0]*c+velocity[1]*s,-velocity[0]*s+velocity[1]*c)
    longitudinal = abs(velocity[0]*matrix[0]+velocity[1]*matrix[4]+velocity[2]*matrix[8])
    velocity_norm = math.hypot(*velocity)
    speed_tolerance = (own.speed_error_bound_mps+own.velocity_error_bound_mps
                       +2*velocity_norm*math.sin(min(own.orientation_error_bound_rad,math.pi)/2)+.0001)
    if (not all(finite(v) for v in (*road_velocity,longitudinal,velocity_norm,speed_tolerance))
            or math.dist(own.velocity_sl_mps,road_velocity)>1e-4 or abs(own.speed_mps-longitudinal)>speed_tolerance):
        raise ValueError('recovery speed conflicts with projected velocity')
    geometry = vehicle_geometry
    if (geometry.actor_id != own.actor_id or not isinstance(geometry.geometry_id,str) or not geometry.geometry_id
            or geometry.source not in ('vehicle_specification','simulator_own_geometry_diagnostic')
            or (expected_source == 'onboard_estimate' and geometry.source != 'vehicle_specification')
            or not vector(geometry.half_extents_xyz_m,3) or any(v <= 0 for v in geometry.half_extents_xyz_m)
            or not rigid(geometry.body_from_box_4x4) or not finite(geometry.geometry_error_bound_m)
            or geometry.geometry_error_bound_m < 0 or not digest(geometry.geometry_sha256)
            or not digest(geometry.validation_evidence_sha256)):
        raise ValueError('recovery vehicle geometry is invalid')
    geometry_data = {f.name:getattr(geometry,f.name) for f in fields(geometry)
                     if f.name not in ('geometry_sha256','validation_evidence_sha256')}
    encoded_geometry = json.dumps(geometry_data,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode('utf-8')
    if hashlib.sha256(encoded_geometry).hexdigest() != geometry.geometry_sha256:
        raise ValueError('recovery vehicle geometry hash mismatch')
    corners = [transform(geometry.body_from_box_4x4,tuple(sign[i]*geometry.half_extents_xyz_m[i] for i in range(3)))
               for sign in itertools.product((-1.,1.),repeat=3)]
    radius = max(math.hypot(*point) for point in corners)
    world = [transform(matrix,point) for point in corners]
    projected_corners = [((point[0]-road_frame.origin_world_xy_m[0])*c+(point[1]-road_frame.origin_world_xy_m[1])*s,
                          -(point[0]-road_frame.origin_world_xy_m[0])*s+(point[1]-road_frame.origin_world_xy_m[1])*c)
                         for point in world]
    margin = (own.position_error_bound_m+geometry.geometry_error_bound_m
              +2*radius*math.sin(min(own.orientation_error_bound_rad+road_frame.axis_yaw_error_bound_rad,math.pi)/2))
    envelope = (min(p[0] for p in projected_corners)-margin,max(p[0] for p in projected_corners)+margin,
                min(p[1] for p in projected_corners)-margin,max(p[1] for p in projected_corners)+margin)
    if (not all(finite(v) for v in (radius,margin,*envelope)) or bounds[0] > envelope[0]+1e-4
            or bounds[1] < envelope[1]-1e-4 or bounds[2] > envelope[2]+1e-4 or bounds[3] < envelope[3]-1e-4):
        raise ValueError('recovery reported bounds do not contain reconstructed vehicle geometry')
    bounds = (min(bounds[0],envelope[0]),max(bounds[1],envelope[1]),
              min(bounds[2],envelope[2]),max(bounds[3],envelope[3]))
    if expected_source == 'onboard_estimate':
        stamps = own.sensor_stamps
        if (not isinstance(stamps, tuple) or len(stamps) != 3 or any(not isinstance(x, RecoverySensorStamp) for x in stamps)
                or {x.sensor_id for x in stamps} != {'gps', 'imu', 'speed'}):
            raise ValueError('recovery own sensor stamps are incomplete')
        for stamp in stamps:
            if (type(stamp.capture_frame) is not int or type(stamp.available_frame) is not int
                    or not 0 <= stamp.capture_frame <= own.frame
                    or not stamp.capture_frame <= stamp.available_frame <= own.available_frame
                    or own.frame-stamp.capture_frame > 2 or not digest(stamp.sha256)):
                raise ValueError('recovery own sensor stamp is invalid or stale')
    values = (control.throttle, control.brake, control.steer)
    mode_values = (control.hand_brake, control.reverse, control.manual_gear_shift, control.gear)
    if control.command_id is None:
        if (own.frame != 0 or previous_command is not None or control.applied_frame is not None
                or previous_encoding is not None or application is not None or expected_batch_anchor is not None
                or control.command_id_origin is not None or any(value is not None for value in (*values,*mode_values))):
            raise ValueError('initial recovery control readback must be empty')
        readback = {}
    else:
        if (not isinstance(control.command_id, str) or not control.command_id
                or control.command_id_origin not in ('adapter_pending_attribution','backend_independent_id')
                or type(control.applied_frame) is not int
                or control.applied_frame != own.frame
                or not all(finite(value) for value in values)
                or not 0 <= control.throttle <= 1 or not 0 <= control.brake <= 1 or not -1 <= control.steer <= 1
                or any(type(value) is not bool for value in mode_values[:3]) or type(control.gear) is not int):
            raise ValueError('recovery control readback is invalid')
        if (not isinstance(previous_command,ActuatorCommand) or previous_command.actor_id != own.actor_id
                or any(type(getattr(previous_command,name)) is not int for name in ('issued_frame','apply_frame','valid_through_frame'))
                or previous_command.command_id != control.command_id or previous_command.issued_frame != own.frame-1
                or previous_command.apply_frame != own.frame or previous_command.valid_through_frame != own.frame
                or previous_command.control_type != 'vehicle'):
            raise ValueError('recovery readback does not match previous command')
        if expected_episode is not None:
            _validate_recovery_control_link(previous_command, previous_encoding, application, control,
                                            episode_id=expected_episode, actor_id=own.actor_id, frame=own.frame,
                                            expected_batch_anchor=expected_batch_anchor)
        previous_values = previous_command.control_values if expected_episode is None else previous_encoding.values
        for name,actual in zip(('throttle','brake','steer'),values):
            expected = previous_values.get(name)
            if not finite(expected) or abs(expected-actual)>1e-5:
                raise ValueError('recovery readback value does not match previous command')
        for name in ('hand_brake','reverse','manual_gear_shift'):
            expected, actual = previous_values.get(name), getattr(control,name)
            if type(expected) is not bool or expected != actual:
                raise ValueError('recovery readback mode does not match previous command')
        gear = previous_values.get('gear')
        if (type(gear) is not int or control.reverse or control.hand_brake
                or (control.manual_gear_shift and (gear <= 0 or gear != control.gear))
                or (not control.manual_gear_shift and (gear < 0 or control.gear <= 0))):
            raise ValueError('recovery readback does not show a forward gear')
        readback = {name:getattr(control,name) for name in ('throttle','brake','steer','hand_brake','reverse','manual_gear_shift','gear')}
    s0,s1,l0,l1 = bounds
    speed = math.hypot(*own.velocity_sl_mps)
    motion_heading = math.atan2(own.velocity_sl_mps[1], own.velocity_sl_mps[0]) if speed > 1e-9 else None
    state = ActorState(own.actor_id, own.position_sl_m, own.velocity_sl_mps, own.heading_rad, motion_heading,
                       ((s0,l0),(s1,l0),(s1,l1),(s0,l1)))
    return ExecutionFeedback(own.actor_id, own.frame, state, control.command_id, readback, {})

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


def _recovery_digest(value):
    return isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value)


def _recovery_number(value):
    try:
        return type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        return False


def _recovery_clearance(frame, observation, own, feedback, road_frame, coverage_hash):
    """Conservatively check a typed diagnostic observation over a continuous 3 s horizon."""
    if not isinstance(observation, RecoveryObservation):
        return False, 'observation_missing'
    if (observation.episode_id != own.episode_id or observation.actor_id != own.actor_id
            or type(observation.frame) is not int or observation.frame != frame or observation.own != own
            or type(observation.observed_frame) is not int or type(observation.available_frame) is not int
            or not 0 <= observation.observed_frame <= observation.available_frame <= frame):
        return False, 'observation_identity_or_time_invalid'
    if frame-observation.observed_frame > 2:
        return False, 'observation_stale'
    if (observation.source != 'simulator_geometry_diagnostic'
            or observation.road_frame_sha256 != road_frame.reference_sha256
            or observation.input_frame_hashes != ()
            or observation.coverage != 'complete' or observation.inventory != 'complete'
            or observation.coverage_evidence_sha256 != coverage_hash
            or not _recovery_digest(observation.inventory_evidence_sha256)
            or not _recovery_digest(observation.yielding_evidence_sha256)):
        return False, 'coverage_or_evidence_unknown'
    if observation.yielding != 'clear':
        return False, 'yielding_or_unknown'
    if not isinstance(observation.objects, tuple):
        return False, 'object_invalid'
    box = feedback.own_state.box_vertices_sl_m
    corridor = (min(p[0] for p in box), max(p[0] for p in box)+10.,
                min(p[1] for p in box)-.5, max(p[1] for p in box)+.5)
    if not all(_recovery_number(value) for value in corridor):
        return False, 'geometry_invalid'
    age = Fraction(frame-observation.observed_frame, 20)
    end = age+3
    ids = []
    for item in observation.objects:
        if (not isinstance(item, RecoveryObject) or not isinstance(item.track_id, str) or not item.track_id
                or item.kind not in ('pedestrian', 'bicycle', 'vehicle', 'static', 'unknown')
                or not isinstance(item.bounds_sl_m, tuple) or len(item.bounds_sl_m) != 4
                or not all(_recovery_number(value) for value in item.bounds_sl_m)
                or not item.bounds_sl_m[0] < item.bounds_sl_m[1] or not item.bounds_sl_m[2] < item.bounds_sl_m[3]
                or not isinstance(item.velocity_sl_mps, tuple) or len(item.velocity_sl_mps) != 2
                or not all(_recovery_number(value) for value in item.velocity_sl_mps)
                or not _recovery_number(item.position_error_bound_m) or item.position_error_bound_m < 0
                or not _recovery_number(item.velocity_error_bound_mps) or item.velocity_error_bound_mps < 0
                or not _recovery_number(item.motion_bound_horizon_s)
                or Fraction(str(item.motion_bound_horizon_s)) < end):
            return False, 'object_invalid'
        ids.append(item.track_id)
        s0,s1,l0,l1 = map(Fraction,item.bounds_sl_m)
        vs,vl = map(Fraction,item.velocity_sl_mps)
        cs0,cs1,cl0,cl1 = map(Fraction,corridor)
        p,w = Fraction(item.position_error_bound_m),Fraction(item.velocity_error_bound_mps)
        tolerance = Fraction(1, 1_000_000_000)
        low, high = age, end
        for a,b in ((-(vs+w),s1+p-cs0+tolerance),(vs-w,cs1-s0+p+tolerance),
                    (-(vl+w),l1+p-cl0+tolerance),(vl-w,cl1-l0+p+tolerance)):
            if a == 0:
                if b < 0:
                    low,high = 1,0
                    break
                continue
            if a > 0: high = min(high,b/a)
            else: low = max(low,b/a)
            if low > high: break
        if low <= high:
            return False, 'occupied_or_predicted'
    if ids != sorted(ids) or len(ids) != len(set(ids)):
        return False, 'object_invalid'
    return True, 'clear'


class SimLingoRecoveryProvider(SimLingoEgoProvider):
    """Episode-bound G/O diagnostic arbitration with a per-actor shadow PI.

    This registered implementation admits only simulator-geometry diagnostics;
    visual production and physical assembly require their separate release path.
    """
    def __init__(self, clock, model_control, *, mode, observer, road_frame, vehicle_geometry,
                 evidence_subject, evidence_report, frozen_registry_sha256, shadow_target_mps=1.5):
        super().__init__(clock, model_control)
        if (mode not in ('G','O') or not callable(observer)
                or (clock.physics_step_ns,clock.behavior_period_frames,clock.control_application_lag_frames)
                   != (50_000_000,5,1)
                or not isinstance(road_frame, RecoveryRoadFrame)
                or not isinstance(vehicle_geometry, RecoveryVehicleGeometry)
                or not isinstance(evidence_subject, RecoveryEvidenceSubject)
                or evidence_subject.source != 'simulator_geometry_diagnostic'
                or evidence_subject.coordinate_version != 'road_s_l_right_v1'
                or evidence_subject.coverage_rule_version != 'conservative_swept_v2'
                or evidence_subject.road_frame_sha256 != road_frame.reference_sha256
                or evidence_subject.vehicle_geometry_id != vehicle_geometry.geometry_id
                or evidence_subject.vehicle_geometry_source != vehicle_geometry.source
                or evidence_subject.vehicle_geometry_sha256 != vehicle_geometry.geometry_sha256
                or not isinstance(evidence_report, RecoveryEvidenceReport)
                or evidence_report.verified is not True or not _recovery_digest(frozen_registry_sha256)
                or evidence_report.registry_sha256 != frozen_registry_sha256
                or evidence_report.subject_sha256 != _recovery_canonical_sha256(evidence_subject)
                or not _recovery_number(shadow_target_mps) or not 0 < shadow_target_mps <= 1.5):
            raise ValueError('invalid diagnostic recovery configuration or release')
        pairs = [(item.kind,item.sensor_id) for item in evidence_report.items
                 if isinstance(item, RecoveryEvidenceItem)]
        required = {('coverage',None),('error_bounds',None),('navigation_reference',None),('vehicle_geometry',None)}
        if (len(pairs) != len(evidence_report.items) or len(pairs) != len(set(pairs)) or not required.issubset(pairs)
                or any(item.status != 'verified' or not _recovery_digest(item.file_sha256)
                       for item in evidence_report.items)):
            raise ValueError('incomplete diagnostic recovery release')
        self.mode,self.observer,self.road_frame,self.vehicle_geometry = mode,observer,road_frame,vehicle_geometry
        self.coverage_hash = next(item.file_sha256 for item in evidence_report.items if item.kind=='coverage')
        self.shadow_target_mps = shadow_target_mps
        self._episode_id = None

    def reset(self, actor_spec):
        super().reset(actor_spec)
        if (actor_spec.actor_id != self.vehicle_geometry.actor_id
                or self.shadow_target_mps > actor_spec.motion.max_speed_mps):
            raise ValueError('recovery actor or target mismatch')
        self.shadow = MotionExecutor(self.clock)
        self.shadow.reset(actor_spec)
        self._episode_id = None
        self._last_recovery_frame = None
        self._shadow_reset_required = False
        self._clear_recovery()

    def bind_recovery_episode(self, episode_id):
        if not isinstance(episode_id, str) or not episode_id or self._episode_id is not None:
            raise ValueError('recovery episode must be bound exactly once after reset')
        self._episode_id = episode_id

    def _clear_recovery(self):
        self.active = False
        self.stall_count = self.clear_count = self.takeover_count = 0

    def _record_result(self, command, reason, **values):
        evidence = dict(command.evidence, recovery=dict(mode=self.mode, reason=reason, active=self.active,
            stall_count=self.stall_count, clear_count=self.clear_count, takeover_count=self.takeover_count, **values))
        return replace(command, evidence=evidence)

    def command(self, context, *, expected_episode=None, previous_command=None, control_evidence=None,
                expected_batch_anchor=None):
        frame = context.frame
        if type(frame) is not int or frame < 0 or (self._last_recovery_frame is not None and frame <= self._last_recovery_frame):
            raise ValueError('recovery frames must increase strictly')
        gap = self._last_recovery_frame is not None and frame != self._last_recovery_frame+1
        self._last_recovery_frame = frame
        if gap:
            self._clear_recovery()
            self._shadow_reset_required = True
        original = super().command(context)
        if original.evidence.get('reason') in ('task_terminal','route_exit'):
            self._clear_recovery()
            self._shadow_reset_required = True
            return self._record_result(original,'task_inactive')
        if (not isinstance(expected_episode, str) or not expected_episode or expected_episode != self._episode_id
                or context.actor_id != self.actor.actor_id):
            self._clear_recovery()
            self._shadow_reset_required = True
            return self._record_result(original,'episode_or_actor_mismatch')
        try:
            own, observation = self.observer(expected_episode,self.actor.actor_id,frame)
            if frame == 0:
                if (previous_command is not None or expected_batch_anchor is not None
                        or control_evidence not in (None,(None,None,None))):
                    raise ValueError('first frame has prior control evidence')
                control = RecoveryControlReadback(self.actor.actor_id,0,None,None,None,None,None,None,None,None,None,None,
                                                  expected_episode)
                encoding = application = None
            else:
                if not isinstance(control_evidence, tuple) or len(control_evidence) != 3:
                    raise ValueError('control evidence unavailable')
                backend_command,encoding,application = control_evidence
                if (not isinstance(previous_command,ActuatorCommand) or not isinstance(backend_command,ActuatorCommand)
                        or _recovery_canonical_sha256(previous_command) != _recovery_canonical_sha256(backend_command)):
                    raise ValueError('runner and backend previous command mismatch')
                control = application.readback if application is not None else None
            feedback = build_recovery_feedback(own,control,expected_source='simulator_own_diagnostic',
                previous_command=previous_command,road_frame=self.road_frame,vehicle_geometry=self.vehicle_geometry,
                expected_episode=expected_episode,previous_encoding=encoding,application=application,
                expected_batch_anchor=expected_batch_anchor)
        except Exception as exc:
            self._clear_recovery()
            self._shadow_reset_required = True
            return self._record_result(original,'feedback_unavailable',detail=type(exc).__name__+': '+str(exc))
        if frame == 0:
            self._clear_recovery()
            return self._record_result(original,'initial_no_readback',shadow_integral=self.shadow.integral)
        if self._shadow_reset_required:
            self.shadow.reset(self.actor)
            self._shadow_reset_required = False
        apply = frame+self.clock.control_application_lag_frames
        plan = MotionPlan(self.actor.actor_id,f'{self.actor.actor_id}.shadow.{frame}',
            f'{self.actor.actor_id}.shadow', 'road_s_l_right_v1',frame,apply,apply,'recovery_shadow',
            (ReferenceSample(apply,own.position_sl_m,self.shadow_target_mps,own.heading_rad),))
        try:
            shadow = self.shadow.command(plan,feedback,frame,measured_speed_mps=own.speed_mps)
        except Exception as exc:
            self._clear_recovery()
            self._shadow_reset_required = True
            return self._record_result(original,'shadow_control_invalid',detail=type(exc).__name__+': '+str(exc))
        shadow_values = dict(shadow.control_values)
        metadata = {'shadow_integral_before':shadow.saturation['integral_before'],
                    'shadow_integral_after':shadow.saturation['integral_after'],
                    'shadow_control':shadow_values,'shadow_speed_mps':own.speed_mps}
        native = original.evidence.get('original_control')
        if (not isinstance(native, Mapping) or any(name not in native for name in
            ('throttle','brake','steer','hand_brake','reverse','manual_gear_shift','gear'))
            or not all(_recovery_number(native[name]) for name in ('throttle','brake','steer'))
            or not 0 <= native['throttle'] <= 1 or not 0 <= native['brake'] <= 1 or not -1 <= native['steer'] <= 1
            or any(type(native[name]) is not bool for name in ('hand_brake','reverse','manual_gear_shift'))
            or type(native['gear']) is not int):
            self._clear_recovery()
            return self._record_result(original,'native_control_invalid',**metadata)
        if native['throttle'] > 0 and native['brake'] > 0:
            self._clear_recovery()
            return self._record_result(original,'native_longitudinal_conflict',**metadata)
        prior = encoding.values
        if (any(native[name] != prior[name] or native[name] != getattr(control,name)
                for name in ('hand_brake','reverse','manual_gear_shift'))
                or native['reverse'] or native['hand_brake']
                or (native['manual_gear_shift'] and (native['gear'] <= 0 or native['gear'] != prior['gear']
                                                       or native['gear'] != control.gear))
                or (not native['manual_gear_shift'] and (native['gear'] < 0 or prior['gear'] < 0 or control.gear <= 0))):
            self._clear_recovery()
            return self._record_result(original,'control_mode_invalid',**metadata)
        proposal = original.evidence.get('model_speed_proposal_mps')
        if not _recovery_number(proposal) or proposal < 0:
            self._clear_recovery()
            return self._record_result(original,'model_or_speed_invalid',**metadata)
        try:
            clear,reason = _recovery_clearance(frame,observation,own,feedback,self.road_frame,self.coverage_hash)
        except (ValueError,TypeError,OverflowError,ZeroDivisionError):
            clear,reason = False,'observation_invalid'
        if not clear or own.speed_mps > 1.7:
            self._clear_recovery()
            return self._record_result(original,reason if not clear else 'overspeed',**metadata)
        self.clear_count += 1
        if self.active:
            self.takeover_count = self.takeover_count+1 if proposal >= 1.5 else 0
            if self.takeover_count >= 20:
                self._clear_recovery()
                return self._record_result(original,'native_takeover',**metadata)
        else:
            self.stall_count = self.stall_count+1 if proposal < .4 and own.speed_mps < .1 else 0
            origin = self.actor.behavior['native_start_frame']
            if frame >= origin and (frame-origin)%5 == 0 and self.stall_count >= 40 and self.clear_count >= 20:
                self.active = True
        if not self.active or original.control_mode != 'vehicle_control':
            return self._record_result(original,'frame_gap' if gap else 'warming',**metadata)
        values = dict(native)
        values['brake'] = max(native['brake'],shadow_values['brake']) if self.mode == 'G' else shadow_values['brake']
        values['throttle'] = 0. if values['brake'] > 0 else shadow_values['throttle']
        direct = replace(original.direct_control,control_values=values)
        return self._record_result(replace(original,direct_control=direct),'active',**metadata)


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
