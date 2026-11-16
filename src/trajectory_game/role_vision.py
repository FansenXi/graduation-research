"""Role-local requests for causal visual pedestrian decisions."""
from dataclasses import dataclass, field
import math
from types import SimpleNamespace
from typing import Any, Mapping
from .contracts import _Value, ActorState, GoalSpec, ActionCandidate
from .role_memory import OwnActionSnapshot, _audit_snapshot


@dataclass(frozen=True)
class PureVisualDecisionRequest(_Value):
    actor_id: str
    frame: int
    own_state: ActorState
    final_goal: GoalSpec
    candidates: tuple[ActionCandidate, ...]
    recent_choices: tuple[Mapping[str, Any], ...]
    history_frames: int
    stride_frames: int
    attention_lag_frames: int
    action_contract: Mapping[str, Any] = field(default_factory=dict)
    own_action_state: Any | None = None
    executed_action_history: tuple[Any, ...] = ()
    # Class defaults keep legacy dataclass serialization unchanged.
    m05_arm = None
    m05_history = ()
    m05_initialization_status = None


@dataclass(frozen=True)
class M05PureVisualDecisionRequest(PureVisualDecisionRequest):
    m05_arm: str | None = None
    m05_history: tuple[Mapping[str, Any], ...] = ()
    m05_initialization_status: str | None = None


@dataclass(frozen=True)
class PureVisualDecisionResult(_Value):
    action: str | None
    raw_response: str
    evidence: Mapping[str, Any] = field(default_factory=dict)


def _validate_m05_history(arm,frame,own_action_state,history,initialization_status):
    if arm not in ('A','B','C','D','E','F'):
        raise ValueError('invalid M05 arm')
    if (arm=='A')!=(own_action_state is None):raise ValueError('M05 own state does not match arm')
    if arm in ('E','F'):
        if initialization_status not in ('completed','active','unknown'):
            raise ValueError('M05 initialization provenance is invalid')
        if arm=='F' and initialization_status=='unknown':raise ValueError('M05 F initialization source unknown')
    elif initialization_status is not None:raise ValueError('unexpected M05 initialization provenance')
    records=tuple(history)
    if len(records)>(6 if arm=='F' else 5) or (arm in ('A','B') and records):
        raise ValueError('invalid M05 history length')
    if arm in ('E','F') and initialization_status=='active' and records:
        raise ValueError('active initialization event cannot have completed M05 history')
    origins={'C':('query',),'D':('query',),'E':('activation',),'F':('activation','initialization')}
    previous=-1;initializations=0
    for item in records:
        if (not isinstance(item,Mapping) or set(item)!={'action','frame','origin'}
                or item['action'] not in ('WAIT','PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                or type(item['frame']) is not int or not previous<item['frame']<frame
                or item['origin'] not in origins.get(arm,())):
            raise ValueError('invalid M05 role history')
        if item['origin']=='query' and item['action']=='WAIT':raise ValueError('invalid M05 query action')
        previous=item['frame']
        if item['origin']=='initialization':
            initializations+=1
            if item['frame']!=0 or item['action']!='WAIT':raise ValueError('invalid M05 initialization')
    if arm=='D' and any(left['action']==right['action'] for left,right in zip(records,records[1:])):
        raise ValueError('M05 D query history must be deduplicated')
    if arm=='F' and initializations!=(1 if initialization_status=='completed' else 0):
        raise ValueError('M05 F initialization does not match provenance')
    return records


def _validate_m05_request(request):
    """Enforce role ownership and causality even when evidence capture is disabled."""
    if (type(request) is not M05PureVisualDecisionRequest or not isinstance(request.actor_id,str)
            or not request.actor_id or type(request.frame) is not int or request.frame<0):
        raise ValueError('invalid M05 request identity')
    actor=request.actor_id;frame=request.frame
    def finite(value,*,nonnegative=False):
        try:return (type(value) in (int,float) and math.isfinite(value) and (not nonnegative or value>=0))
        except (OverflowError,ValueError,TypeError):return False
    def vector(value):return isinstance(value,tuple) and len(value)==2 and all(finite(x) for x in value)
    def goal_ok(goal):
        return (type(goal) is GoalSpec and goal.owner_actor_id==actor and isinstance(goal.goal_ref,str)
                and bool(goal.goal_ref) and goal.kind in ('final','temporary') and isinstance(goal.region,Mapping)
                and set(goal.region)=={'center_sl_m','radius_m'} and vector(goal.region['center_sl_m'])
                and finite(goal.region['radius_m']) and goal.region['radius_m']>0)
    state=request.own_state
    if (type(state) is not ActorState or state.actor_id!=actor or not vector(state.position_sl_m)
            or not vector(state.velocity_sl_m) or not finite(state.body_heading_rad)
            or (state.motion_heading_rad is not None and not finite(state.motion_heading_rad))
            or not isinstance(state.box_vertices_sl_m,tuple) or any(not vector(x) for x in state.box_vertices_sl_m)
            or not isinstance(state.availability,str) or not state.availability or not goal_ok(request.final_goal)):
        raise ValueError('M05 request own state or goal is invalid')
    if (not isinstance(request.candidates,tuple) or not request.candidates
            or any(type(item) is not ActionCandidate or not isinstance(item.candidate_id,str) or not item.candidate_id
                   or item.action not in ('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                   or not goal_ok(item.goal) or not finite(item.desired_speed_mps,nonnegative=True)
                   for item in request.candidates)):
        raise ValueError('M05 candidate contains nonlocal or invalid fields')
    if (len({item.action for item in request.candidates})!=len(request.candidates)
            or len({item.candidate_id for item in request.candidates})!=len(request.candidates)):
        raise ValueError('M05 candidates are not unique')
    for item in request.candidates:
        if item.action in ('PROCEED','STOP') and item.goal!=request.final_goal:
            raise ValueError('M05 final-goal candidate mismatch')
        if item.action in ('RETREAT','SIDE_LEFT','SIDE_RIGHT') and item.goal.kind!='temporary':
            raise ValueError('M05 temporary-goal candidate mismatch')
    if (request.recent_choices or request.executed_action_history
            or any(type(x) is not int for x in (request.history_frames,request.stride_frames,request.attention_lag_frames))
            or request.history_frames<1 or not 1<=request.stride_frames<=request.history_frames
            or request.attention_lag_frames<0):
        raise ValueError('M05 request has unexpected history or timing')
    contract=request.action_contract
    keys={'physics_step_s','next_periodic_query_frame','reaction_delay_frames_range','control_application_lag_frames',
          'maximum_speed_mps','acceleration_limit_mps2','deceleration_limit_mps2','turn_rate_limit_radps'}
    if not isinstance(contract,Mapping) or set(contract)!=keys:raise ValueError('M05 action contract fields invalid')
    delay=contract['reaction_delay_frames_range'];step=contract['physics_step_s']
    if (not finite(step) or step<=0 or type(contract['next_periodic_query_frame']) is not int
            or contract['next_periodic_query_frame']<=frame or type(contract['control_application_lag_frames']) is not int
            or contract['control_application_lag_frames']<0 or not isinstance(delay,tuple) or len(delay)!=2
            or any(type(value) is not int or value<1 for value in delay) or delay[0]>delay[1]
            or any(not finite(contract[key],nonnegative=True) for key in
                   ('maximum_speed_mps','acceleration_limit_mps2','deceleration_limit_mps2','turn_rate_limit_radps'))):
        raise ValueError('M05 action contract timing or limits invalid')
    own=request.own_action_state
    if own is not None:
        if type(own) is not OwnActionSnapshot:raise ValueError('M05 own action state type invalid')
        memory=SimpleNamespace(actor_id=actor,dt=step,snapshot=lambda _: (own,()))
        _audit_snapshot(memory,frame,())
        allowed=('WAIT','PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
        if own.action not in allowed or any(item['action'] not in allowed for item in own.pending_intents):
            raise ValueError('M05 own or pending action is invalid')
        if (request.m05_arm in ('E','F') and own.origin=='initialization'
                and request.m05_initialization_status!='active'):
            raise ValueError('M05 initialization status disagrees with current action')
    _validate_m05_history(request.m05_arm,frame,own,request.m05_history,request.m05_initialization_status)


def make_pure_visual_request(context, candidates, recent_choices, camera_config, *, action_contract=None,
                             own_action_state=None, executed_action_history=(),m05_arm=None,m05_history=(),
                             m05_initialization_status=None):
    if context.observation is not None or context.features is not None or context.belief is not None:
        raise ValueError('pure visual role must not receive world-derived observations')
    if context.own_feedback.actor_id != context.actor_id or context.own_feedback.frame != context.frame:
        raise ValueError('pure visual role own feedback mismatch')
    if context.own_feedback.own_state.actor_id != context.actor_id or context.task.final_goal.owner_actor_id != context.actor_id:
        raise ValueError('pure visual role may only use its own state and goal')
    if any(candidate.goal.owner_actor_id != context.actor_id for candidate in candidates):
        raise ValueError('pure visual role candidates must belong to this actor')
    if own_action_state is not None and (own_action_state.actor_id != context.actor_id
                                         or own_action_state.frame != context.frame):
        raise ValueError('own action state actor or frame mismatch')
    if any(event.actor_id != context.actor_id or event.activated_frame > context.frame
           or event.proposed_frame > context.frame or (event.ended_frame is not None and event.ended_frame > context.frame)
           for event in executed_action_history):
        raise ValueError('action history actor or frame mismatch')
    history=camera_config['history_frames'];stride=camera_config['stride_frames'];lag=camera_config['attention_lag_frames']
    if any(type(value) is not int for value in (history,stride,lag)) or history < 1 or stride < 1 or lag < 0:
        raise ValueError('invalid pure visual history, stride or lag')
    if lag > camera_config['max_attention_lag_frames']:
        raise ValueError('attention lag exceeds the configured cache')
    args=(context.actor_id,context.frame,context.own_feedback.own_state,context.task.final_goal,
          tuple(candidates),tuple(recent_choices)[-5:],history,stride,lag,action_contract or {},
          own_action_state,tuple(executed_action_history)[-5:])
    if m05_arm is None:
        if m05_history or m05_initialization_status is not None:raise ValueError('M05 fields require a controlled arm')
        if camera_config.get('memory_mode')=='m05':raise ValueError('M05 role requires a controlled arm')
        return PureVisualDecisionRequest(*args)
    if (camera_config.get('memory_mode')!='m05' or camera_config.get('m05_arm')!=m05_arm
            or recent_choices or executed_action_history):
        raise ValueError('M05 request has legacy mode or history')
    enabled=camera_config.get('enabled_actions')
    if not isinstance(enabled,(tuple,list)):
        raise ValueError('M05 enabled actions unavailable')
    expected=tuple(action for action in ('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                   if action in enabled and (action!='RETREAT' or context.task.allowed_temporary_goals))
    if tuple(item.action for item in candidates)!=expected:
        raise ValueError('M05 candidates differ from configured actions and goals')
    for item in candidates:
        if item.action in ('PROCEED','STOP') and item.goal!=context.task.final_goal:
            raise ValueError('M05 final goal differs from own task')
        if item.action=='RETREAT' and item.goal!=context.task.allowed_temporary_goals[0]:
            raise ValueError('M05 retreat goal differs from own task')
    records=_validate_m05_history(m05_arm,context.frame,own_action_state,m05_history,m05_initialization_status)
    result=M05PureVisualDecisionRequest(*args,m05_arm,records,m05_initialization_status)
    _validate_m05_request(result)
    return result


def _select_frame_indices(request, available):
    """Select existing images at or before the attention cutoff, oldest first."""
    cutoff=request.frame-request.attention_lag_frames
    earliest=cutoff-request.history_frames
    return tuple(frame for frame in sorted(available)
                 if earliest <= frame <= cutoff and (cutoff-frame)%request.stride_frames==0)
