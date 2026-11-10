"""Immutable role-local model requests and strict candidate selection."""
from dataclasses import dataclass, field
import json
from typing import Mapping, Any
from .contracts import _Value, ActorState, ObservationSample, GoalSpec, ActionCandidate


@dataclass(frozen=True)
class RoleDecisionRequest(_Value):
    actor_id: str
    frame: int
    observed_frame: int
    available_frame: int
    own_state: ActorState
    history: tuple[ObservationSample, ...]
    final_goal: GoalSpec
    candidates: tuple[ActionCandidate, ...]
    recent_choices: tuple[Mapping[str, Any], ...] = ()
    action_contract: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class RoleDecisionResult(_Value):
    candidate_id: str | None
    raw_response: str
    evidence: Mapping[str, Any] = field(default_factory=dict)


def make_role_request(context, candidates, recent_choices=(), *, action_contract=None):
    observation = context.observation
    if observation is None or observation.actor_id != context.actor_id:
        raise ValueError('role request requires its own delivered observation')
    if not observation.observed_frame <= observation.available_frame <= context.frame:
        raise ValueError('role observation is not yet available')
    if any(g.goal.owner_actor_id != context.actor_id for g in candidates):
        raise ValueError('role candidates must belong to the requesting actor')
    history = tuple(sample for sample in observation.history
                    if sample.observed_frame >= observation.observed_frame-20)
    if any(sample.observed_frame > observation.observed_frame or sample.available_frame > context.frame
           for sample in history):
        raise ValueError('role history contains unavailable information')
    if not history or history[-1].observed_frame != observation.observed_frame:
        history += (ObservationSample(observation.observation_id, observation.observed_frame,
                                     observation.available_frame, observation.own_state,
                                     observation.observed_actors),)
    return RoleDecisionRequest(context.actor_id, context.frame, observation.observed_frame,
                               observation.available_frame, context.own_feedback.own_state,
                               history, context.task.final_goal, tuple(candidates), tuple(recent_choices)[-4:],action_contract or {})


def parse_role_choice(raw, request):
    """Accept a JSON object or one JSON code fence, with exactly one integer choice."""
    content = raw.strip()
    if content.startswith('```json\n') and content.endswith('\n```'):
        content = content[8:-4].strip()
    try:
        result = json.loads(content)
    except (ValueError, TypeError):
        return None
    if (not isinstance(result, dict) or set(result) != {'choice'} or type(result['choice']) is not int
            or not 0 <= result['choice'] < len(request.candidates)):
        return None
    return request.candidates[result['choice']].candidate_id
