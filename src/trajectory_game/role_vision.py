"""Role-local requests for causal visual pedestrian decisions."""
from dataclasses import dataclass, field
from typing import Any, Mapping
from .contracts import _Value, ActorState, GoalSpec, ActionCandidate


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


@dataclass(frozen=True)
class PureVisualDecisionResult(_Value):
    action: str | None
    raw_response: str
    evidence: Mapping[str, Any] = field(default_factory=dict)


def make_pure_visual_request(context, candidates, recent_choices, camera_config, *, action_contract=None):
    if context.observation is not None or context.features is not None or context.belief is not None:
        raise ValueError('pure visual role must not receive world-derived observations')
    if context.own_feedback.actor_id != context.actor_id or context.own_feedback.frame != context.frame:
        raise ValueError('pure visual role own feedback mismatch')
    if context.own_feedback.own_state.actor_id != context.actor_id or context.task.final_goal.owner_actor_id != context.actor_id:
        raise ValueError('pure visual role may only use its own state and goal')
    if any(candidate.goal.owner_actor_id != context.actor_id for candidate in candidates):
        raise ValueError('pure visual role candidates must belong to this actor')
    history=camera_config['history_frames'];stride=camera_config['stride_frames'];lag=camera_config['attention_lag_frames']
    if any(type(value) is not int for value in (history,stride,lag)) or history < 1 or stride < 1 or lag < 0:
        raise ValueError('invalid pure visual history, stride or lag')
    if lag > camera_config['max_attention_lag_frames']:
        raise ValueError('attention lag exceeds the configured cache')
    return PureVisualDecisionRequest(context.actor_id,context.frame,context.own_feedback.own_state,
                                     context.task.final_goal,tuple(candidates),tuple(recent_choices)[-5:],
                                     history,stride,lag,action_contract or {})


def _select_frame_indices(request, available):
    """Select existing images at or before the attention cutoff, oldest first."""
    cutoff=request.frame-request.attention_lag_frames
    earliest=cutoff-request.history_frames
    return tuple(frame for frame in sorted(available)
                 if earliest <= frame <= cutoff and (cutoff-frame)%request.stride_frames==0)
