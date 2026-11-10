"""Continuous, action-conditioned references shared with candidate previews."""
from __future__ import annotations
import math
from .contracts import ActionCandidate, MotionPlan, ReferenceSample, ReferenceTrajectory
from .merge import assess_merge, merge_lateral_reference, observed_merge_bodies, speed_reference_step
from .scenario import inside_goal
__all__=['MotionGenerator','preview_candidate','speed_plan','MergeMotionGenerator']

def _wrap(angle):return (angle+math.pi)%(2*math.pi)-math.pi
def _speed(state):return math.hypot(*state.velocity_sl_m)
def _heading(state):return state.motion_heading_rad if state.motion_heading_rad is not None else state.body_heading_rad
def _bearing(position,goal,fallback):
    delta=(goal.region['center_sl_m'][0]-position[0],goal.region['center_sl_m'][1]-position[1])
    return math.atan2(delta[1],delta[0]) if math.hypot(*delta)>1e-9 else fallback
def _target(position,goal,desired,spec,anticipation_distance_m=0.):
    remaining=max(0.,math.dist(position,goal.region['center_sl_m'])-anticipation_distance_m)
    return min(desired,spec.max_speed_mps,math.sqrt(2*spec.deceleration_limit*remaining))
def _step(position,speed,heading,target,bearing,spec,dt):
    speed=max(0.,min(spec.max_speed_mps,speed+spec.acceleration_limit*dt,max(speed-spec.deceleration_limit*dt,target)))
    heading=_wrap(heading+max(-spec.heading_rate_limit*dt,min(spec.heading_rate_limit*dt,_wrap(bearing-heading))))
    return (position[0]+speed*math.cos(heading)*dt,position[1]+speed*math.sin(heading)*dt),speed,heading

def _motion_step(position, speed, heading, target, bearing, spec, dt):
    next_position, requested, next_heading = _step(position, speed, heading, target, bearing, spec, dt)
    gain = spec.walker_acceleration_gain
    if gain is None:
        return next_position, requested, next_heading, None
    predicted = min(requested, speed + gain * requested)
    next_position = (position[0] + predicted * math.cos(next_heading) * dt,
                     position[1] + predicted * math.sin(next_heading) * dt)
    return next_position, predicted, next_heading, requested

def _initial_phase(action,position,speed,heading,goal,spec):
    if action in ['WAIT','STOP']:return 'DECELERATE' if speed>spec.stop_speed_epsilon else 'DWELL'
    if inside_goal(position,goal) and speed<=spec.stop_speed_epsilon:return 'DWELL'
    angle=abs(_wrap(_bearing(position,goal,heading)-heading))
    if spec.kind=='pedestrian' and angle>spec.heading_tolerance_rad:
        return 'DECELERATE' if action=='RETREAT' and speed>spec.stop_speed_epsilon else 'TURN'
    return 'RETREAT' if action=='RETREAT' else 'ACCELERATE'

def _advance_phase(phase,action,position,speed,heading,goal,spec,desired):
    if phase == 'BLOCKED':
        return phase
    if action in ['PROCEED','RETREAT','SIDE_LEFT','SIDE_RIGHT'] and inside_goal(position,goal):return 'DWELL' if speed<=spec.stop_speed_epsilon else 'DECELERATE'
    if phase=='DECELERATE' and speed<=spec.stop_speed_epsilon:
        return 'TURN' if action=='RETREAT' else 'DWELL'
    if phase=='TURN' and speed>=spec.motion_heading_min_speed_mps and abs(_wrap(_bearing(position,goal,heading)-heading))<=spec.heading_tolerance_rad:
        return 'RETREAT' if action=='RETREAT' else 'ACCELERATE'
    if phase=='ACCELERATE' and speed>=desired-spec.stop_speed_epsilon:return 'MOVE'
    return phase

def _reference_step(position,speed,heading,phase,candidate,spec,dt,turn_command_heading=None):
    phase=_advance_phase(phase,candidate.action,position,speed,heading,candidate.goal,spec,candidate.desired_speed_mps)
    if phase in ['DWELL','DECELERATE','BLOCKED']:target=0.;bearing=heading
    elif phase=='TURN':
        target=min(spec.turn_speed_mps,spec.max_speed_mps);bearing=_bearing(position,candidate.goal,heading)
        if spec.walker_acceleration_gain is not None:
            if turn_command_heading is not None:
                heading = turn_command_heading
            if abs(_wrap(bearing-heading)) > spec.heading_tolerance_rad:
                target = 0.
    else:
        target=_target(position,candidate.goal,candidate.desired_speed_mps,spec);bearing=_bearing(position,candidate.goal,heading) if target>0 else heading
    position, speed, heading, requested = _motion_step(position, speed, heading, target, bearing, spec, dt)
    return position, speed, heading, phase, requested

def _plan_sample(plan,frame):
    if plan is None:return None
    for sample in plan.samples:
        if sample.frame>=frame:return sample
    return None

class MotionGenerator:
    def __init__(self,clock):self.clock=clock
    def reset(self,actor_spec):
        self.actor=actor_spec;self.spec=actor_spec.motion;self.plan=None;self.intent_id=None;self.phase='DWELL';self.phase_frame=0
        self.goals={g.goal_ref:g for g in (actor_spec.task.final_goal,*actor_spec.task.temporary_goals)}
        self.stalled_turn_frames = 0
    def generate(self,active,feedback,obs,frame):
        if feedback.frame!=frame or feedback.actor_id!=self.actor.actor_id:raise ValueError('motion feedback mismatch')
        intent=active.intent
        if intent.actor_id!=self.actor.actor_id:raise ValueError('motion intent/goal mismatch')
        if intent.goal_snapshot is None:
            if intent.goal_ref not in self.goals:raise ValueError('motion intent/goal mismatch')
            goal=self.goals[intent.goal_ref]
        else:
            goal=intent.goal_snapshot
            center=goal.region.get('center_sl_m',())
            radius=goal.region.get('radius_m')
            if (intent.action not in ('SIDE_LEFT','SIDE_RIGHT') or goal.kind!='temporary'
                    or goal.owner_actor_id!=self.actor.actor_id or goal.goal_ref!=intent.goal_ref
                    or goal.goal_ref in self.goals or len(center)!=2
                    or not all(math.isfinite(x) for x in center)
                    or not isinstance(radius,(int,float)) or not math.isfinite(radius) or radius<=0):
                raise ValueError('invalid dynamic side-step goal')
        state=feedback.own_state;speed=_speed(state);heading=_heading(state)
        candidate=ActionCandidate(intent.intent_id,intent.action,goal,intent.desired_speed_mps)
        changed=intent.intent_id!=self.intent_id
        previous=self.phase
        if changed:
            self.phase=_initial_phase(intent.action,state.position_sl_m,speed,heading,goal,self.spec)
            self.intent_id=intent.intent_id;self.phase_frame=frame
            self.stalled_turn_frames = 0
        self.phase=_advance_phase(self.phase,intent.action,state.position_sl_m,speed,heading,goal,self.spec,intent.desired_speed_mps)
        if self.phase == 'TURN' and self.spec.walker_acceleration_gain is not None:
            readback = feedback.control_readback
            requested_heading = readback.get('heading_rad')
            stalled = (requested_heading is not None and readback.get('speed_mps', 0.) > .05 and speed <= .01
                       and abs(_wrap(_bearing(state.position_sl_m,goal,heading)-requested_heading)) <= self.spec.heading_tolerance_rad)
            self.stalled_turn_frames = self.stalled_turn_frames+1 if stalled else 0
            if self.stalled_turn_frames*self.clock.physics_step_ns >= 1_000_000_000:
                self.phase = 'BLOCKED'
        else:
            self.stalled_turn_frames = 0
        if self.phase!=previous:self.phase_frame=frame
        if self.phase in ['DECELERATE','TURN'] and frame-self.phase_frame>self.spec.transition_timeout_frames:
            raise RuntimeError('motion transition timeout: '+self.phase)
        due=(self.spec.walker_acceleration_gain is not None or changed or self.phase!=previous
             or self.plan is None or frame-self.plan.generated_frame>=self.clock.motion_period_frames)
        if not due:return self.plan
        count=self.clock.motion_period_frames+self.clock.control_application_lag_frames
        position=state.position_sl_m;phase=self.phase;values=[];dt=self.clock.physics_step_ns/1e9
        for step in range(1,count+1):
            turn_command_heading = feedback.control_readback.get('heading_rad') if step == 1 else None
            position, speed, heading, phase, requested = _reference_step(
                position, speed, heading, phase, candidate, self.spec, dt, turn_command_heading)
            values.append(ReferenceSample(frame+step, position, speed, heading, requested))
        self.plan=MotionPlan(self.actor.actor_id,f'{self.actor.actor_id}.plan.{frame}',intent.intent_id,'road_s_l_right_v1',frame,frame+1,frame+count,self.phase,tuple(values))
        return self.plan

class MergeMotionGenerator:
    def __init__(self, clock, geometry):
        self.clock = clock
        self.geometry = geometry

    def reset(self, actor_spec):
        self.actor = actor_spec
        self.reference = None
        self.commit = None

    def generate(self, active, feedback, obs, frame):
        intent = active.intent
        if (feedback.frame != frame or feedback.actor_id != self.actor.actor_id
                or intent.actor_id != self.actor.actor_id or intent.goal_ref != self.actor.task.final_goal.goal_ref):
            raise ValueError('merge motion feedback or intent mismatch')
        cfg = self.actor.behavior['mobil']
        geometry = self.geometry
        state = feedback.own_state
        own, neighbors = observed_merge_bodies(feedback, obs, cfg['required_neighbor_id'],
                                               cfg['max_observation_age_frames'], frame)
        assessment = None if neighbors is None else assess_merge(own, neighbors, geometry, cfg)
        reason = 'lane_follow'
        if self.commit is None and intent.action == 'MERGE':
            if assessment is None:
                reason = 'missing_fresh_neighbor'
            elif obs.observed_frame <= intent.proposed_frame:
                reason = 'awaiting_post_proposal_observation'
            elif not geometry.start_s_m <= own.s_m <= geometry.end_s_m-cfg['merge_length_m']:
                reason = 'outside_merge_interval'
            elif not assessment['safe']:
                reason = 'unsafe_gap'
            else:
                reason = 'committed'
                self.commit = {'commit_frame': frame, 'commit_s_m': state.position_sl_m[0],
                               'commit_l_m': state.position_sl_m[1], 'commit_observation_id': obs.observation_id,
                               'commit_observed_frame': obs.observed_frame, 'commit_available_frame': obs.available_frame,
                               'commit_proposed_frame': intent.proposed_frame, 'commit_activated_frame': active.activated_frame}
        committed = self.commit is not None
        lane_acceleration = 'self_target_acceleration_mps2' if committed else 'self_current_acceleration_mps2'
        stop = intent.action in ('WAIT', 'STOP') or assessment is None
        dt = self.clock.physics_step_ns/1e9
        maximum = min(self.actor.motion.max_speed_mps, max(0., intent.desired_speed_mps))
        self.reference = 0. if stop else speed_reference_step(
            own.speed_mps, assessment[lane_acceleration], dt, maximum, cfg['reference_maximum_braking_mps2'],
            cfg['reference_braking_preview_s'], self.reference)
        runout = self.actor.task.runout_s_m
        remaining = max(0., runout-state.position_sl_m[0]-own.speed_mps*.5)
        request = min(self.reference, math.sqrt(2.*self.actor.motion.deceleration_limit*remaining))
        count = self.clock.motion_period_frames+self.clock.control_application_lag_frames
        samples = []
        for step in range(1, count+1):
            s = state.position_sl_m[0]+request*dt*step
            lateral, heading = geometry.source_lane_l_m, 0.
            if committed:
                lateral, heading = merge_lateral_reference(s, self.commit['commit_s_m'], self.commit['commit_l_m'],
                                                           geometry.target_lane_l_m, cfg['merge_length_m'])
            samples.append(ReferenceSample(frame+step, (s, lateral), request, heading))
        aligned = (committed and state.position_sl_m[0] >= self.commit['commit_s_m']+cfg['merge_length_m']
                   and abs(state.position_sl_m[1]-geometry.target_lane_l_m) <= cfg['alignment_tolerance_m']
                   and abs(state.body_heading_rad) <= cfg['alignment_heading_rad'])
        phase = ('MERGE_FOLLOW' if aligned else 'MERGE_TRACK') if committed else 'HOLD_LANE'
        evidence = dict(self.commit or {}, guard=reason, stopped=stop, assessment=assessment,
                        observation_id=obs.observation_id if obs is not None else None,
                        observed_frame=obs.observed_frame if obs is not None else None,
                        available_frame=obs.available_frame if obs is not None else None,
                        reference_speed_mps=request)
        return MotionPlan(self.actor.actor_id, f'{self.actor.actor_id}.plan.{frame}', intent.intent_id,
                          'road_s_l_right_v1', frame, frame+1, frame+count, phase, tuple(samples), evidence)


def preview_candidate(candidate,context,motion_spec,timing):
    if context.own_feedback.frame!=timing.decision_frame:raise ValueError('preview requires current own feedback')
    state=context.own_feedback.own_state;position=state.position_sl_m;speed=_speed(state);heading=_heading(state)
    active=context.active_intent.intent if context.active_intent is not None else None
    continuing=active is not None and (active.action,active.goal_ref,active.desired_speed_mps)==(candidate.action,candidate.goal.goal_ref,candidate.desired_speed_mps)
    values=[ReferenceSample(timing.decision_frame,position,speed,heading)];phase=context.active_plan.phase if continuing and context.active_plan else None;dt=timing.physics_step_ns/1e9
    for step in range(1,timing.horizon_frames+1):
        frame=timing.decision_frame+step
        old=_plan_sample(context.active_plan,frame)
        turn_command_heading = context.own_feedback.control_readback.get('heading_rad') if step == 1 else None
        if continuing and old is not None or not continuing and step<=timing.reaction_delay_frames:
            target = speed
            bearing = heading
            if old is not None:
                target = old.walker_command_speed_mps if old.walker_command_speed_mps is not None else old.speed_mps
                bearing = old.heading_rad
                if (motion_spec.walker_acceleration_gain is not None and context.active_plan.phase == 'TURN'
                        and turn_command_heading is not None):
                    heading = turn_command_heading
            position, speed, heading, requested = _motion_step(position, speed, heading, target, bearing, motion_spec, dt)
        else:
            if phase is None:phase=_initial_phase(candidate.action,position,speed,heading,candidate.goal,motion_spec)
            position, speed, heading, phase, requested = _reference_step(
                position, speed, heading, phase, candidate, motion_spec, dt, turn_command_heading)
        if step%timing.step_frames==0 or step==timing.horizon_frames:
            values.append(ReferenceSample(frame, position, speed, heading, requested))
    return ReferenceTrajectory('road_s_l_right_v1',timing.decision_frame,timing.decision_frame+timing.horizon_frames,tuple(values))

def speed_plan(actor_id,feedback,target_speed_mps,goal,frame,motion_spec,clock):
    position=feedback.own_state.position_sl_m;speed=_speed(feedback.own_state);heading=_heading(feedback.own_state);values=[]
    count=clock.motion_period_frames+clock.control_application_lag_frames
    for step in range(1,count+1):
        target=_target(position,goal,target_speed_mps,motion_spec,speed*clock.motion_period_frames*clock.physics_step_ns/1e9)
        bearing=_bearing(position,goal,heading) if target>0 else heading
        position,speed,heading=_step(position,speed,heading,target,bearing,motion_spec,clock.physics_step_ns/1e9)
        values.append(ReferenceSample(frame+step,position,speed,heading))
    phase='DWELL' if speed<=motion_spec.stop_speed_epsilon and target_speed_mps==0 else 'MOVE'
    return MotionPlan(actor_id,f'{actor_id}.plan.{frame}',f'{actor_id}.fixed','road_s_l_right_v1',frame,frame+1,frame+count,phase,tuple(values))
