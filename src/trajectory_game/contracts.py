"""Immutable messages and configuration for the v2.1 shared core."""
from __future__ import annotations
from dataclasses import dataclass, field, fields
from types import MappingProxyType
from typing import Any, Mapping, Protocol, runtime_checkable
import math

__all__ = ['ActorState','InitialStateSpec','WorldFrame','ObservedActor','ObservationSample','Observation','PublicGeometry','FeatureSpec','FeatureFrame','BeliefState','GoalSpec','TaskSpec','TaskView','ActionCandidate','ReferenceSample','ReferenceTrajectory','PreviewTiming','ResponseBranch','ResponseBundle','CandidateScore','DecisionContext','DecisionRecord','BehaviorIntent','ActiveIntent','PendingIntent','SchedulerSnapshot','MotionPlan','ActorCommand','ActuatorCommand','ExecutionFeedback','ContactEvent','TaskResult','FrameRecord','EpisodeSummary','CleanupReceipt','ClockSpec','ObservationSpec','MotionSpec','BeliefModelSpec','ResponseModelSpec','PreferenceSpec','DelaySpec','ActorSpec','SceneSpec','RunSpec','SimulatorPort','BehaviorPolicyPort']
__all__.append('MergeGeometry')
_Vec = tuple[float, float]

def _freeze(value):
    if isinstance(value, Mapping):
        return MappingProxyType({k: _freeze(v) for k, v in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(v) for v in value)
    return value

@dataclass(frozen=True)
class _Value:
    def __post_init__(self):
        for f in fields(self):
            object.__setattr__(self, f.name, _freeze(getattr(self, f.name)))

@dataclass(frozen=True)
class ActorState(_Value):
    actor_id: str
    position_sl_m: _Vec
    velocity_sl_m: _Vec
    body_heading_rad: float
    motion_heading_rad: float | None
    box_vertices_sl_m: tuple[_Vec, ...]
    availability: str = 'live'

@dataclass(frozen=True)
class InitialStateSpec(_Value):
    position_sl_m: _Vec
    velocity_sl_m: _Vec
    body_heading_rad: float

@dataclass(frozen=True)
class ExecutionFeedback(_Value):
    actor_id: str
    frame: int
    own_state: ActorState
    applied_command_id: str | None = None
    control_readback: Mapping[str, Any] = field(default_factory=dict)
    tracking_error: Mapping[str, float] = field(default_factory=dict)

@dataclass(frozen=True)
class ContactEvent(_Value):
    frame: int
    actor_ids: tuple[str, ...]
    event_kind: str
    evidence: Mapping[str, Any] = field(default_factory=dict)

@dataclass(frozen=True)
class WorldFrame(_Value):
    episode_id: str
    frame: int
    native_frame: int
    time_ns: int
    actors: Mapping[str, ActorState]
    feedback: Mapping[str, ExecutionFeedback]
    contact_events: tuple[ContactEvent, ...] = ()

@dataclass(frozen=True)
class ObservedActor(_Value):
    actor_id: str
    position_sl_m: _Vec
    velocity_sl_m: _Vec
    body_heading_rad: float
    motion_heading_rad: float | None
    box_vertices_sl_m: tuple[_Vec, ...]
    observed_frame: int
    available_frame: int
    valid: bool = True
    uncertainty: Mapping[str, float] = field(default_factory=dict)

@dataclass(frozen=True)
class ObservationSample(_Value):
    observation_id: str
    observed_frame: int
    available_frame: int
    own_state: ActorState
    observed_actors: tuple[ObservedActor, ...]

@dataclass(frozen=True)
class MergeGeometry(_Value):
    source_lane_l_m: float
    target_lane_l_m: float
    lane_width_m: float
    start_s_m: float
    end_s_m: float

@dataclass(frozen=True)
class PublicGeometry(_Value):
    road_frame: str
    ego_lane_lateral_bounds_m: _Vec
    conflict_s_m: float
    conflict_margin_m: float
    merge: MergeGeometry | None = None

@dataclass(frozen=True)
class Observation(_Value):
    actor_id: str
    observation_id: str
    observed_frame: int
    available_frame: int
    own_state: ActorState
    observed_actors: tuple[ObservedActor, ...]
    public_map: PublicGeometry
    history: tuple[ObservationSample, ...] = ()

@dataclass(frozen=True)
class FeatureSpec(_Value):
    spec_id: str = 'ped_motion_causal_10hz_v1'
    encoder_version: str = 'v2'
    fit_window_frames: int = 20
    minimum_samples: int = 11
    max_age_frames: int = 2
    field_definitions: Mapping[str, Any] = field(default_factory=lambda: {
        'speed_instant': {'unit':'m/s','estimator':'velocity_norm','anchor':'observation_time'},
        'speed_fit_past_1s': {'unit':'m/s','estimator':'position_least_squares','anchor':'window_end','window_ns':1000000000}})

@dataclass(frozen=True)
class FeatureFrame(_Value):
    actor_id: str
    spec_id: str
    data_frame: int
    available_frame: int
    values: Mapping[str, float | None]
    valid_mask: Mapping[str, bool]

@dataclass(frozen=True)
class BeliefState(_Value):
    actor_id: str
    hypothesis_probabilities: Mapping[str, float]
    data_frame: int | None
    filter_frame: int
    last_observation_id: str | None
    model_version: str
    evidence: Mapping[str, Any] = field(default_factory=dict)

@dataclass(frozen=True)
class GoalSpec(_Value):
    goal_ref: str
    owner_actor_id: str
    region: Mapping[str, Any]
    kind: str

@dataclass(frozen=True)
class TaskSpec(_Value):
    final_goal: GoalSpec
    temporary_goals: tuple[GoalSpec, ...] = ()
    completion_rule: str = 'inside_goal_and_stopped'
    dwell_frames: int = 2
    runout_s_m: float | None = None

@dataclass(frozen=True)
class TaskView(_Value):
    actor_id: str
    final_goal: GoalSpec
    allowed_temporary_goals: tuple[GoalSpec, ...]
    own_task_status: str = 'pending'

@dataclass(frozen=True)
class ActionCandidate(_Value):
    candidate_id: str
    action: str
    goal: GoalSpec
    desired_speed_mps: float

@dataclass(frozen=True)
class ReferenceSample(_Value):
    frame: int
    position_sl_m: _Vec
    speed_mps: float
    heading_rad: float
    walker_command_speed_mps: float | None = None

@dataclass(frozen=True)
class ReferenceTrajectory(_Value):
    frame_id: str
    start_frame: int
    end_frame: int
    samples: tuple[ReferenceSample, ...]

@dataclass(frozen=True)
class PreviewTiming(_Value):
    decision_frame: int
    reaction_delay_frames: int
    control_application_lag_frames: int
    horizon_frames: int
    step_frames: int
    physics_step_ns: int

@dataclass(frozen=True)
class ResponseBranch(_Value):
    candidate_id: str
    other_actor_id: str
    hypothesis: str
    probability: float
    trajectory: ReferenceTrajectory
    validity: bool
    model_version: str

@dataclass(frozen=True)
class ResponseBundle(_Value):
    actor_id: str
    origin_frame: int
    candidate_ids: tuple[str, ...]
    branches: tuple[ResponseBranch, ...]
    model_version: str
    coverage: Mapping[str, Any] = field(default_factory=dict)

@dataclass(frozen=True)
class CandidateScore(_Value):
    candidate_id: str
    feasible: bool
    progress_cost: float
    waiting_cost: float
    risk_cost: float
    effort_cost: float
    switch_cost: float
    total_cost: float
    prior_cost: float = 0.

@dataclass(frozen=True)
class BehaviorIntent(_Value):
    actor_id: str
    intent_id: str
    sequence: int
    action: str
    goal_ref: str
    desired_speed_mps: float
    proposed_frame: int
    replaces: str | None = None
    goal_snapshot: GoalSpec | None = None

@dataclass(frozen=True)
class ActiveIntent(_Value):
    intent: BehaviorIntent
    activated_frame: int
    age_frames: int

@dataclass(frozen=True)
class PendingIntent(_Value):
    intent: BehaviorIntent
    eligible_frame: int
    delay_frames: int

@dataclass(frozen=True)
class SchedulerSnapshot(_Value):
    actor_id: str
    frame: int
    active_intent: ActiveIntent
    pending_intents: tuple[PendingIntent, ...]

@dataclass(frozen=True)
class MotionPlan(_Value):
    actor_id: str
    plan_id: str
    intent_id: str
    frame_id: str
    generated_frame: int
    valid_from_frame: int
    valid_until_frame: int
    phase: str
    samples: tuple[ReferenceSample, ...]
    evidence: Mapping[str, Any] = field(default_factory=dict)

@dataclass(frozen=True)
class ActorCommand(_Value):
    actor_id: str
    control_mode: str
    plan: MotionPlan | None
    evidence: Mapping[str, Any] = field(default_factory=dict)
    direct_control: ActuatorCommand | None = None

@dataclass(frozen=True)
class ActuatorCommand(_Value):
    actor_id: str
    command_id: str
    plan_id: str | None
    intent_id: str | None
    issued_frame: int
    apply_frame: int
    valid_through_frame: int
    control_type: str
    control_values: Mapping[str, Any]
    saturation: Mapping[str, Any] = field(default_factory=dict)

@dataclass(frozen=True)
class DecisionContext(_Value):
    actor_id: str
    frame: int
    observation: Observation | None
    features: FeatureFrame | None
    belief: BeliefState | None
    task: TaskView
    preferences: PreferenceSpec
    own_feedback: ExecutionFeedback
    active_intent: ActiveIntent | None
    active_plan: MotionPlan | None

@dataclass(frozen=True)
class DecisionRecord(_Value):
    actor_id: str
    frame: int
    candidates: tuple[ActionCandidate, ...]
    responses: ResponseBundle | None
    scores: tuple[CandidateScore, ...]
    selected_candidate_id: str
    proposed_intent: BehaviorIntent
    rng_key: tuple[Any, ...]
    policy_version: str
    policy_evidence: Mapping[str, Any] = field(default_factory=dict)

@dataclass(frozen=True)
class TaskResult(_Value):
    frame: int
    per_actor_status: Mapping[str, str]
    goal_events: tuple[Mapping[str, Any], ...]
    contact_events: tuple[ContactEvent, ...]
    joint_status: str
    termination_reason: str | None

@dataclass(frozen=True)
class FrameRecord(_Value):
    world_frame: WorldFrame
    per_actor_observations: Mapping[str, Observation | None]
    features: Mapping[str, FeatureFrame | None]
    beliefs: Mapping[str, BeliefState | None]
    decisions: Mapping[str, DecisionRecord]
    pending_intents: Mapping[str, SchedulerSnapshot]
    active_intents: Mapping[str, ActiveIntent]
    plans: Mapping[str, MotionPlan]
    issued_commands: tuple[ActuatorCommand, ...]
    task_result: TaskResult
    ego_evidence: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)

@dataclass(frozen=True)
class EpisodeSummary(_Value):
    episode_id: str
    participants: Mapping[str, Any]
    task_outcome: str
    fault: Mapping[str, Any] | None
    frame_count: int
    clock: ClockSpec
    artifact_manifest: Mapping[str, Any]
    architecture_id: str

@dataclass(frozen=True)
class CleanupReceipt(_Value):
    owned_actor_ids: tuple[str, ...]
    destroyed_actor_ids: tuple[str, ...]
    errors: tuple[str, ...]
    world_ticks_requested: int

@dataclass(frozen=True)
class ClockSpec(_Value):
    physics_step_ns: int = 50000000
    observation_period_frames: int = 2
    behavior_period_frames: int = 5
    motion_period_frames: int = 10
    control_period_frames: int = 1
    control_application_lag_frames: int = 1

    def __post_init__(self):
        super().__post_init__()
        if any(type(getattr(self,f.name)) is not int or getattr(self,f.name)<=0 for f in fields(self)):
            raise ValueError('clock: positive integer periods required')
        if self.control_period_frames!=1 or self.control_application_lag_frames!=1:
            raise ValueError('clock: v2.1 requires per-frame control and next-frame feedback')

@dataclass(frozen=True)
class ObservationSpec(_Value):
    range_m: float = 40.
    delay_frames: int = 0
    attention_probability: float = 1.
    noise: Mapping[str, float] = field(default_factory=lambda: {'position_sigma_m':0.,'speed_sigma_mps':0.,'correlation':0.})
    supported_visibility: str = 'range_only'

@dataclass(frozen=True)
class MotionSpec(_Value):
    kind: str
    desired_speed_mps: float
    max_speed_mps: float
    acceleration_limit: float
    deceleration_limit: float
    heading_rate_limit: float
    stop_speed_epsilon: float = .1
    turn_speed_mps: float = .15
    heading_tolerance_rad: float = math.radians(10)
    motion_heading_min_speed_mps: float = .1
    transition_timeout_frames: int = 120
    walker_acceleration_gain: float | None = None

@dataclass(frozen=True)
class BeliefModelSpec(_Value):
    hypothesis_names: tuple[str, ...]
    initial_probabilities: tuple[float, ...]
    transition_matrix: tuple[tuple[float, ...], ...]
    observation_uncertainty: float
    probability_floor: float
    model_version: str

@dataclass(frozen=True)
class ResponseModelSpec(_Value):
    horizon_frames: int
    step_frames: int
    other_reaction_delay_frames: int
    yield_deceleration_mps2: float
    resume_acceleration_mps2: float
    max_speed_mps: float
    model_version: str

@dataclass(frozen=True)
class PreferenceSpec(_Value):
    progress_weight: float = 1.
    waiting_weight: float = .4
    risk_weight: float = 20.
    effort_weight: float = .1
    switch_weight: float = .2
    choice_temperature: float = 0.

@dataclass(frozen=True)
class DelaySpec(_Value):
    kind: str = 'fixed'
    frames: int = 5
    values: tuple[int, ...] = ()
    probabilities: tuple[float, ...] = ()

@dataclass(frozen=True)
class ActorSpec(_Value):
    actor_id: str
    role: str
    kind: str
    blueprint: str
    point_half_extent_m: _Vec
    initial_state: InitialStateSpec
    task: TaskSpec
    motion: MotionSpec
    executor: Mapping[str, Any]
    preferences: PreferenceSpec = field(default_factory=PreferenceSpec)
    observation: ObservationSpec | None = None
    feature_spec: FeatureSpec | None = None
    belief: BeliefModelSpec | None = None
    response: ResponseModelSpec | None = None
    behavior: Mapping[str, Any] = field(default_factory=dict)
    reaction_delay: DelaySpec = field(default_factory=DelaySpec)
    ego_segments: tuple[Mapping[str, Any], ...] = ()

@dataclass(frozen=True)
class SceneSpec(_Value):
    map: Mapping[str, Any]
    road_frame: str
    public_geometry: PublicGeometry
    actors: tuple[ActorSpec, ...]
    timeout_frames: int
    tail_frames: int
    warmup_frames: int
    family: str = 'pedestrian_cross'

@dataclass(frozen=True)
class RunSpec(_Value):
    schema_version: str
    architecture_id: str
    carla_quality: str
    scene: SceneSpec
    clock: ClockSpec
    episodes: tuple[Mapping[str, Any], ...]
    resources: Mapping[str, Any]
    recording: Mapping[str, Any]
    evaluation: Mapping[str, Any]
    source_manifest: Mapping[str, Any]

@runtime_checkable
class SimulatorPort(Protocol):
    def reset(self, scene: SceneSpec) -> WorldFrame: ...
    def apply_batch(self, commands: tuple[ActuatorCommand, ...]) -> None: ...
    def tick(self) -> WorldFrame: ...
    def close(self) -> CleanupReceipt: ...

@runtime_checkable
class BehaviorPolicyPort(Protocol):
    def reset(self, actor_spec: ActorSpec, rng, response_model) -> None: ...
    def decide(self, context: DecisionContext) -> DecisionRecord: ...
