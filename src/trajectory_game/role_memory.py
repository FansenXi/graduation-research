"""Per-actor memory of scheduler activation and actual own feedback."""
from dataclasses import dataclass, replace
import math
from types import MappingProxyType
from typing import Any, Mapping

from .contracts import _Value


@dataclass(frozen=True)
class OwnActionEvent(_Value):
    actor_id: str
    action: str
    goal_ref: str
    desired_speed_mps: float
    intent_ids: tuple[str, ...]
    proposed_frame: int
    activated_frame: int
    activated_s: float
    duration_s: float
    status: str
    origin: str
    goal_owner_actor_id: str | None
    intent_activations: tuple[Mapping[str, Any], ...] = ()
    first_control_readback_frame: int | None = None
    first_motion_feedback_frame: int | None = None
    ended_frame: int | None = None
    ended_s: float | None = None
    end_status: str | None = None


@dataclass(frozen=True)
class OwnActionSnapshot(_Value):
    actor_id: str
    frame: int
    time_s: float
    action: str
    active_intent_id: str
    proposed_frame: int
    activated_frame: int
    elapsed_s: float
    status: str
    motion_phase: str | None
    speed_mps: float
    goal_ref: str
    distance_to_goal_m: float | None
    goal_radius_m: float | None
    arrived: bool | None
    applied_intent_id: str | None
    origin: str
    goal_owner_actor_id: str | None
    active_first_control_readback_frame: int | None
    active_first_motion_feedback_frame: int | None
    pending_intents: tuple[Mapping[str, Any], ...]


def _audit_snapshot(memory,frame,recent_choices):
    """Detach and validate the role's pre-decision memory for evidence capture."""
    if type(frame) is not int or frame<0:raise ValueError('invalid audit frame')
    current,history=memory.snapshot(frame)
    choices=tuple(recent_choices)
    actor=memory.actor_id
    def valid_frame(value,lower,upper):return type(value) is int and lower<=value<=upper
    def finite_nonnegative(value):return type(value) in (int,float) and math.isfinite(value) and value>=0
    def readbacks(first,feedback,lower,upper):
        return ((first is None and feedback is None) or
                (valid_frame(first,lower,upper) and valid_frame(feedback,first,upper)))
    statuses=('blocked','awaiting_control','stopped','decelerating','arrived','goal_unknown','executing')
    if (type(current) is not OwnActionSnapshot or current.actor_id!=actor or current.frame!=frame
            or current.goal_owner_actor_id not in (None,actor)
            or not valid_frame(current.proposed_frame,0,frame)
            or not valid_frame(current.activated_frame,current.proposed_frame,frame)
            or not readbacks(current.active_first_control_readback_frame,current.active_first_motion_feedback_frame,
                             current.activated_frame,frame)
            or current.origin not in ('initialization','policy_submission') or current.status not in statuses
            or any(not finite_nonnegative(value) for value in (current.time_s,current.elapsed_s,current.speed_mps))
            or any(value is not None and not finite_nonnegative(value) for value in (current.distance_to_goal_m,current.goal_radius_m))
            or (current.arrived is not None and type(current.arrived) is not bool)
            or not isinstance(current.action,str) or not current.action
            or not isinstance(current.active_intent_id,str) or not current.active_intent_id
            or not isinstance(current.goal_ref,str) or not current.goal_ref
            or (current.motion_phase is not None and (not isinstance(current.motion_phase,str) or not current.motion_phase))
            or (current.applied_intent_id is not None and
                (not isinstance(current.applied_intent_id,str) or not current.applied_intent_id))
            or abs(current.time_s-frame*memory.dt)>1e-9
            or abs(current.elapsed_s-(frame-current.activated_frame)*memory.dt)>1e-9):
        raise ValueError('invalid current role audit memory')
    if current.origin=='initialization' and (current.proposed_frame!=0 or current.activated_frame!=0):
        raise ValueError('invalid current initialization provenance')
    if current.origin=='policy_submission' and current.proposed_frame>=current.activated_frame:
        raise ValueError('current policy intent was not proposed before activation')
    if not isinstance(current.pending_intents,tuple):raise ValueError('invalid pending intent collection')
    pending_ids=set();pending_keys={'actor_id','intent_id','action','proposed_frame','eligible_frame','remaining_s'}
    for item in current.pending_intents:
        if (not isinstance(item,Mapping) or set(item)!=pending_keys or item['actor_id']!=actor
                or not isinstance(item['intent_id'],str) or not item['intent_id'] or item['intent_id'] in pending_ids
                or not isinstance(item['action'],str) or not item['action']
                or not valid_frame(item['proposed_frame'],0,frame-1)
                or type(item['eligible_frame']) is not int or item['eligible_frame']<=frame
                or not finite_nonnegative(item['remaining_s'])
                or abs(item['remaining_s']-(item['eligible_frame']-frame)*memory.dt)>1e-9):
            raise ValueError('invalid role audit pending intent')
        pending_ids.add(item['intent_id'])
    if not isinstance(history,tuple) or len(history)>5:raise ValueError('invalid role audit history')
    activation_keys={'intent_id','origin','proposed_frame','activated_frame',
                     'first_control_readback_frame','first_motion_feedback_frame'}
    previous_end=-1;previous_last_activation=-1
    for event in history:
        if (type(event) is not OwnActionEvent or event.actor_id!=actor or event.goal_owner_actor_id not in (None,actor)
                or not valid_frame(event.proposed_frame,0,frame)
                or not valid_frame(event.activated_frame,event.proposed_frame,frame)
                or not valid_frame(event.ended_frame,event.activated_frame,frame) or event.activated_frame<previous_end
                or event.activated_frame<=previous_last_activation
                or not readbacks(event.first_control_readback_frame,event.first_motion_feedback_frame,event.activated_frame,event.ended_frame)
                or event.origin not in ('initialization','policy_submission') or event.status not in statuses
                or event.end_status not in ('stopped','arrived','blocked','interrupted','episode_end')
                or any(not finite_nonnegative(value) for value in
                       (event.activated_s,event.duration_s,event.ended_s,event.desired_speed_mps))
                or event.ended_s>current.time_s+1e-9 or not isinstance(event.action,str) or not event.action
                or not isinstance(event.goal_ref,str) or not event.goal_ref
                or abs(event.activated_s-event.activated_frame*memory.dt)>1e-9
                or abs(event.ended_s-event.ended_frame*memory.dt)>1e-9
                or abs(event.duration_s-(event.ended_frame-event.activated_frame)*memory.dt)>1e-9
                or not isinstance(event.intent_ids,tuple) or not event.intent_ids
                or any(not isinstance(item,str) or not item for item in event.intent_ids)
                or len(set(event.intent_ids))!=len(event.intent_ids)
                or not isinstance(event.intent_activations,tuple) or len(event.intent_activations)!=len(event.intent_ids)):
            raise ValueError('invalid role audit event')
        if event.origin=='policy_submission' and event.proposed_frame>=event.activated_frame:
            raise ValueError('historical policy intent was not proposed before activation')
        previous_end=event.ended_frame;ids=[];last_activation=event.activated_frame-1
        for item in event.intent_activations:
            if (not isinstance(item,Mapping) or set(item)!=activation_keys
                    or not isinstance(item['intent_id'],str) or not item['intent_id']
                    or item['origin'] not in ('initialization','policy_submission')
                    or not valid_frame(item['proposed_frame'],0,event.ended_frame)
                    or not valid_frame(item['activated_frame'],max(item['proposed_frame'],last_activation+1),event.ended_frame)
                    or not readbacks(item['first_control_readback_frame'],item['first_motion_feedback_frame'],
                                     item['activated_frame'],event.ended_frame)):
                raise ValueError('invalid role audit activation')
            if item['origin']=='initialization' and (item['proposed_frame']!=0 or item['activated_frame']!=0):
                raise ValueError('invalid initialization provenance')
            if item['origin']=='policy_submission' and item['proposed_frame']>=item['activated_frame']:
                raise ValueError('historical policy activation was not proposed earlier')
            last_activation=item['activated_frame'];ids.append(item['intent_id'])
        first=event.intent_activations[0]
        if (tuple(ids)!=event.intent_ids or first['origin']!=event.origin
                or first['proposed_frame']!=event.proposed_frame or first['activated_frame']!=event.activated_frame):
            raise ValueError('role audit activation identity mismatch')
        previous_last_activation=last_activation
    if history and (history[-1].ended_frame>current.activated_frame or
                    previous_last_activation>=current.activated_frame):
        last=history[-1];activation=last.intent_activations[-1]
        end_status=current.status if current.status in ('stopped','arrived','blocked') else 'episode_end'
        terminal_current=(getattr(memory,'episode_ended',False) is True and getattr(memory,'events',None)
            and memory.events[-1] is last and last.ended_frame==frame and last.end_status==end_status
            and last.actor_id==current.actor_id and last.action==current.action
            and last.goal_ref==current.goal_ref and last.goal_owner_actor_id==current.goal_owner_actor_id
            and last.status==current.status and activation['intent_id']==current.active_intent_id
            and activation['origin']==current.origin and activation['proposed_frame']==current.proposed_frame
            and activation['activated_frame']==current.activated_frame
            and activation['first_control_readback_frame']==current.active_first_control_readback_frame
            and activation['first_motion_feedback_frame']==current.active_first_motion_feedback_frame)
        if not terminal_current:raise ValueError('completed history overlaps the current active intent')
    if len(choices)>5:raise ValueError('too many recent choices')
    previous=-1
    for item in choices:
        if (not isinstance(item,Mapping) or set(item)!={'frame','action'}
                or not valid_frame(item['frame'],previous+1,frame-1)
                or not isinstance(item['action'],str) or not item['action']):
            raise ValueError('invalid role audit recent choice')
        previous=item['frame']
    frozen_choices=tuple(MappingProxyType({'frame':item['frame'],'action':item['action']}) for item in choices)
    return MappingProxyType({'schema_version':'own_action_memory.v1','actor_id':actor,'frame':frame,
                             'current':current,'history':history,'recent_choices':frozen_choices})


class ActionMemory:
    """Observe every physical frame; retain only the role's own action history."""

    def __init__(self, actor_id, clock, stop_speed_epsilon):
        self.actor_id = actor_id
        self.dt = clock.physics_step_ns / 1e9
        self.stop_speed_epsilon = stop_speed_epsilon
        self.last_frame = None
        self.events = []
        self.current_intent = None
        self.current_phase = None
        self.current_snapshot = None
        self.episode_ended = False

    @staticmethod
    def _same_intent(left, right):
        return (left.action, left.goal_ref, left.desired_speed_mps, left.goal_snapshot) == (
            right.action, right.goal_ref, right.desired_speed_mps, right.goal_snapshot)

    def _goal(self, intent, context):
        goal = intent.goal_snapshot
        if goal is None:
            goal = next((g for g in (context.task.final_goal, *context.task.allowed_temporary_goals)
                         if g.goal_ref == intent.goal_ref), None)
        if goal is not None and (goal.owner_actor_id != self.actor_id or goal.goal_ref != intent.goal_ref):
            raise ValueError('action memory goal ownership mismatch')
        return goal

    @staticmethod
    def _mark_readback(event, intent_id, frame):
        records = []
        for item in event.intent_activations:
            entry = dict(item)
            if entry['intent_id'] == intent_id and entry['first_control_readback_frame'] is None:
                entry['first_control_readback_frame'] = frame
                entry['first_motion_feedback_frame'] = frame
            records.append(entry)
        return replace(event, intent_activations=tuple(records))

    @staticmethod
    def _activation(intent, active):
        return {'intent_id': intent.intent_id, 'origin': 'initialization' if intent.sequence == 0 else 'policy_submission',
                'proposed_frame': intent.proposed_frame,
                'activated_frame': active.activated_frame, 'first_control_readback_frame': None,
                'first_motion_feedback_frame': None}

    def _measure(self, intent, context, phase, applied):
        speed = math.hypot(*context.own_feedback.own_state.velocity_sl_m)
        goal = self._goal(intent, context)
        distance = radius = arrived = None
        if goal is not None:
            center = goal.region.get('center_sl_m')
            radius = goal.region.get('radius_m')
            if (center is None or len(center) != 2 or radius is None or radius <= 0
                    or not all(math.isfinite(v) for v in (*center, radius))):
                raise ValueError('invalid own goal in action memory')
            distance = math.dist(context.own_feedback.own_state.position_sl_m, center)
            if intent.action not in ('STOP', 'WAIT'):
                arrived = distance <= radius and speed <= self.stop_speed_epsilon
        if phase == 'BLOCKED':
            status = 'blocked'
        elif not applied:
            status = 'awaiting_control'
        elif intent.action in ('STOP', 'WAIT'):
            status = 'stopped' if speed <= self.stop_speed_epsilon else 'decelerating'
        elif arrived:
            status = 'arrived'
        elif goal is None:
            status = 'goal_unknown'
        else:
            status = 'executing'
        return status, speed, distance, radius, arrived

    def observe(self, context, *, episode_end=False):
        if self.episode_ended:raise ValueError('action memory episode has ended')
        if type(episode_end) is not bool:raise ValueError('episode_end must be boolean')
        snapshot = context.scheduler_snapshot
        if (context.actor_id != self.actor_id or context.own_feedback.actor_id != self.actor_id
                or context.own_feedback.own_state.actor_id != self.actor_id
                or context.own_feedback.frame != context.frame or context.task.actor_id != self.actor_id):
            raise ValueError('action memory actor or feedback mismatch')
        if context.observation is not None or context.features is not None or context.belief is not None:
            raise ValueError('pure visual action memory cannot consume world-derived observations')
        if snapshot is None or snapshot.actor_id != self.actor_id or snapshot.frame != context.frame:
            raise ValueError('action memory requires a current pre-decision scheduler snapshot')
        if self.last_frame is not None and context.frame != self.last_frame + 1:
            raise ValueError('action memory requires consecutive physical frames')
        active = snapshot.active_intent
        intent = active.intent
        if (context.active_intent != active or intent.actor_id != self.actor_id
                or intent.proposed_frame > context.frame or active.activated_frame > context.frame):
            raise ValueError('active intent is not causal or belongs to another actor')
        plan = context.active_plan
        if plan is not None and (plan.actor_id != self.actor_id or plan.intent_id != intent.intent_id
                                 or plan.generated_frame > context.frame):
            raise ValueError('action memory plan mismatch')
        for pending in snapshot.pending_intents:
            if (pending.intent.actor_id != self.actor_id or pending.intent.proposed_frame >= context.frame
                    or pending.eligible_frame <= context.frame):
                raise ValueError('invalid pre-decision pending intent')

        changed = self.current_intent is None or not self._same_intent(self.current_intent, intent)
        if self.events and context.applied_intent_id in self.events[-1].intent_ids:
            self.events[-1] = self._mark_readback(self.events[-1], context.applied_intent_id, context.frame)
        if changed and self.events:
            previous = self.events[-1]
            if context.applied_intent_id in previous.intent_ids:
                old_status, _, _, _, _ = self._measure(self.current_intent, context, self.current_phase, True)
                if previous.first_control_readback_frame is None:
                    previous = replace(previous, first_control_readback_frame=context.frame,
                                       first_motion_feedback_frame=context.frame)
            else:
                old_status = previous.status
            end_status = old_status if old_status in ('stopped', 'arrived', 'blocked') else 'interrupted'
            self.events[-1] = replace(previous, duration_s=(context.frame - previous.activated_frame) * self.dt,
                                      status=old_status, ended_frame=context.frame,
                                      ended_s=context.frame * self.dt, end_status=end_status)
        if changed:
            own_goal = self._goal(intent, context)
            self.events.append(OwnActionEvent(self.actor_id, intent.action, intent.goal_ref,
                               intent.desired_speed_mps, (intent.intent_id,), intent.proposed_frame,
                               active.activated_frame, active.activated_frame * self.dt, 0., 'awaiting_control',
                               'initialization' if intent.sequence == 0 else 'policy_submission',
                               own_goal.owner_actor_id if own_goal is not None else None,
                               (self._activation(intent, active),)))
        elif intent.intent_id not in self.events[-1].intent_ids:
            self.events[-1] = replace(self.events[-1], intent_ids=(*self.events[-1].intent_ids, intent.intent_id),
                intent_activations=(*self.events[-1].intent_activations, self._activation(intent, active)))

        current = self._mark_readback(self.events[-1], context.applied_intent_id, context.frame)
        phase = plan.phase if plan is not None else None
        applied = context.applied_intent_id == intent.intent_id
        status, speed, distance, radius, arrived = self._measure(intent, context, phase, applied)
        first_readback = current.first_control_readback_frame
        first_feedback = current.first_motion_feedback_frame
        if applied and first_readback is None:
            first_readback = context.frame
            first_feedback = context.frame
        self.events[-1] = replace(current, status=status, first_control_readback_frame=first_readback,
                                  first_motion_feedback_frame=first_feedback,
                                  duration_s=(context.frame - current.activated_frame) * self.dt)
        pending = tuple({'actor_id': p.intent.actor_id, 'intent_id': p.intent.intent_id, 'action': p.intent.action,
                         'proposed_frame': p.intent.proposed_frame, 'eligible_frame': p.eligible_frame,
                         'remaining_s': (p.eligible_frame - context.frame) * self.dt}
                        for p in snapshot.pending_intents)
        active_record = next(entry for entry in self.events[-1].intent_activations
                             if entry['intent_id'] == intent.intent_id)
        self.current_snapshot = OwnActionSnapshot(
            self.actor_id, context.frame, context.frame * self.dt, intent.action, intent.intent_id,
            intent.proposed_frame, active.activated_frame, (context.frame - active.activated_frame) * self.dt,
            status, phase, speed, intent.goal_ref, distance, radius, arrived,
            context.applied_intent_id, 'initialization' if intent.sequence == 0 else 'policy_submission',
            self.events[-1].goal_owner_actor_id, active_record['first_control_readback_frame'],
            active_record['first_motion_feedback_frame'], pending)
        self.current_intent = intent
        self.current_phase = phase
        self.last_frame = context.frame
        if episode_end:
            end_status = status if status in ('stopped', 'arrived', 'blocked') else 'episode_end'
            self.events[-1] = replace(self.events[-1], ended_frame=context.frame,
                                      ended_s=context.frame * self.dt, end_status=end_status)
            self.episode_ended = True

    def snapshot(self, frame):
        if self.last_frame != frame or self.current_snapshot is None:
            raise ValueError('action memory snapshot requires the observed frame')
        completed = self.events if self.events[-1].ended_frame is not None else self.events[:-1]
        return self.current_snapshot, tuple(completed[-5:])

    def m05_history(self, frame):
        """Return causal role-local initialization and recent completed action events."""
        if type(frame) is not int or frame<0 or self.last_frame!=frame or self.current_snapshot is None or not self.events:
            raise ValueError('M05 history requires the observed frame')
        if self.current_snapshot.actor_id!=self.actor_id or self.current_snapshot.frame!=frame:
            raise ValueError('M05 history current role mismatch')
        def valid_frame(value,lower,upper):
            return type(value) is int and lower<=value<=upper
        def readbacks(first,feedback,start,end):
            return ((first is None and feedback is None) or
                    (valid_frame(first,start,end) and valid_frame(feedback,first,end)))
        keys={'intent_id','origin','proposed_frame','activated_frame',
              'first_control_readback_frame','first_motion_feedback_frame'}
        initialization=None;initialization_status='unknown';seen_initialization=False
        policy_events=[];previous_end=-1;previous_last_activation=-1;intent_ids=set()
        for position,event in enumerate(self.events):
            if (type(event) is not OwnActionEvent or event.actor_id!=self.actor_id
                    or event.goal_owner_actor_id not in (None,self.actor_id)
                    or not isinstance(event.action,str) or not event.action
                    or not valid_frame(event.proposed_frame,0,frame)
                    or not valid_frame(event.activated_frame,max(0,previous_end,event.proposed_frame),frame)
                    or event.activated_frame<=previous_last_activation
                    or not isinstance(event.intent_ids,tuple) or not event.intent_ids
                    or not isinstance(event.intent_activations,tuple)
                    or len(event.intent_ids)!=len(event.intent_activations)):
                raise ValueError('invalid M05 role event')
            completed=event.ended_frame is not None
            if completed:
                if not valid_frame(event.ended_frame,event.activated_frame,frame):
                    raise ValueError('invalid M05 event end')
                end=event.ended_frame;previous_end=end
            else:
                if position!=len(self.events)-1:raise ValueError('unfinished M05 event is not last')
                end=frame
            if not readbacks(event.first_control_readback_frame,event.first_motion_feedback_frame,
                             event.activated_frame,end):
                raise ValueError('invalid M05 event readback')
            actual_ids=[];last_activation=event.activated_frame-1;first_policy=None
            for activation in event.intent_activations:
                if (not isinstance(activation,Mapping) or set(activation)!=keys
                        or not isinstance(activation['intent_id'],str) or not activation['intent_id']
                        or activation['intent_id'] in intent_ids
                        or activation['origin'] not in ('initialization','policy_submission')
                        or not valid_frame(activation['proposed_frame'],0,end)
                        or not valid_frame(activation['activated_frame'],
                                           max(activation['proposed_frame'],last_activation+1),end)
                        or not readbacks(activation['first_control_readback_frame'],
                                         activation['first_motion_feedback_frame'],activation['activated_frame'],end)):
                    raise ValueError('invalid M05 activation')
                origin=activation['origin'];proposed=activation['proposed_frame'];activated=activation['activated_frame']
                if origin=='initialization':
                    if seen_initialization or proposed!=0 or activated!=0:
                        raise ValueError('invalid M05 initialization')
                    seen_initialization=True
                    initialization_status='completed' if completed else 'active'
                    if completed:
                        if activated>=frame:raise ValueError('M05 initialization is not before query')
                        initialization=MappingProxyType({'action':event.action,'frame':activated,'origin':'initialization'})
                else:
                    if proposed>=activated:raise ValueError('M05 policy intent is not causal')
                    if first_policy is None:first_policy=activated
                intent_ids.add(activation['intent_id']);actual_ids.append(activation['intent_id']);last_activation=activated
            first=event.intent_activations[0]
            if (tuple(actual_ids)!=event.intent_ids or first['origin']!=event.origin
                    or first['proposed_frame']!=event.proposed_frame or first['activated_frame']!=event.activated_frame):
                raise ValueError('M05 event activation identity mismatch')
            previous_last_activation=last_activation
            if completed and first_policy is not None:
                if first_policy>=frame:raise ValueError('M05 policy activation is not before query')
                policy_events.append(MappingProxyType({'action':event.action,'frame':first_policy,'origin':'activation'}))
        return MappingProxyType({'schema_version':'m05_action_history.v1','actor_id':self.actor_id,'frame':frame,
                                 'initialization_status':initialization_status,'initialization':initialization,
                                 'policy_events':tuple(policy_events[-5:])})
