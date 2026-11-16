"""Immutable messages and configuration for the v2.1 shared core."""
from __future__ import annotations
from dataclasses import dataclass, field, fields, is_dataclass
from types import MappingProxyType
from typing import Any, ContextManager, Iterator, Literal, Mapping, Protocol, runtime_checkable
import hashlib
import json
import math

__all__ = ['ActorState','InitialStateSpec','WorldFrame','ObservedActor','ObservationSample','Observation','PublicGeometry','FeatureSpec','FeatureFrame','BeliefState','GoalSpec','TaskSpec','TaskView','ActionCandidate','ReferenceSample','ReferenceTrajectory','PreviewTiming','ResponseBranch','ResponseBundle','CandidateScore','DecisionContext','DecisionRecord','BehaviorIntent','ActiveIntent','PendingIntent','SchedulerSnapshot','MotionPlan','ActorCommand','ActuatorCommand','ExecutionFeedback','ContactEvent','TaskResult','FrameRecord','EpisodeSummary','CleanupReceipt','ClockSpec','ObservationSpec','MotionSpec','BeliefModelSpec','ResponseModelSpec','PreferenceSpec','DelaySpec','ActorSpec','SceneSpec','RunSpec','SimulatorPort','BehaviorPolicyPort']
__all__.append('MergeGeometry')
__all__ += ['RecoveryCameraCalibration', 'RecoveryVisualFrame', 'RecoverySensorStamp', 'RecoveryRoadFrame', 'RecoveryVehicleGeometry',
            'RecoveryOwnSensors', 'RecoveryOwnEstimate', 'RecoveryVisualRequest', 'RecoveryObject',
            'RecoveryObservation', 'RecoveryObserverSettings', 'RecoveryTruthRequest',
            'RecoveryControlReadback', 'RecoveryInputPort', 'RecoveryCameraSubject', 'RecoveryEvidenceSubject',
            'RecoveryEvidenceRef', 'RecoveryEvidenceItem', 'RecoveryEvidenceReport', 'EvidenceCapturePort',
            'PhysicalCapture', 'BeforeDecisionCapture', 'SchedulerSubmissionCapture', 'AfterDecisionCapture', 'SensorAvailabilityCapture',
            'ControlReadbackCapture', 'RoleModelImageCapture', 'RoleModelConsumptionCapture', 'EvidenceCaptureManifest']
__all__ += ['CaptureRunAnchor','CaptureRunBinding','EvaluationCapture','EpisodeCaptureEnd','FrameSeal','SummarySeal',
            'CapturePreparation','ReplayFrame','CaptureCompletionReport','CaptureEvidenceReader','CaptureEvidenceStream',
            'ReplayRunScope']
__all__.append('M05RequestCapture')
__all__ += ['EncodedVehicleControl', 'ControlApplicationConfirmation', 'RecoveryControlPort',
            'RecoveryBatchEntry', 'RecoveryBatchAnchor', 'RecoveryBatchPort']
_Vec = tuple[float, float]
_Bounds = tuple[float, float, float, float]

def _freeze(value):
    if isinstance(value, Mapping):
        return MappingProxyType({k: _freeze(v) for k, v in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(v) for v in value)
    return value


def _recovery_canonical_sha256(value):
    """Hash the complete typed value without coercing mapping keys."""
    def convert(item):
        if is_dataclass(item) and not isinstance(item, type):
            return {f.name: convert(getattr(item, f.name)) for f in fields(item)}
        if isinstance(item, Mapping):
            if any(not isinstance(key, str) for key in item):
                raise ValueError('recovery evidence mapping keys must be strings')
            return {key: convert(child) for key, child in item.items()}
        if isinstance(item, (list, tuple)):
            return [convert(child) for child in item]
        if item is None or type(item) in (str, bool, int):
            return item
        if type(item) is float and math.isfinite(item):
            return item
        raise ValueError('recovery evidence contains an unsupported or non-finite value')
    try:
        encoded = json.dumps(convert(value), sort_keys=True, separators=(',', ':'),
                             ensure_ascii=False, allow_nan=False).encode('utf-8')
    except (TypeError, UnicodeError, OverflowError) as exc:
        raise ValueError('recovery evidence cannot be encoded') from exc
    return hashlib.sha256(encoded).hexdigest()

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
class RecoveryCameraCalibration(_Value):
    sensor_id: str
    width: int
    height: int
    intrinsics_3x3: tuple[float, ...]
    distortion_model: Literal['none', 'opencv']
    distortion_coefficients: tuple[float, ...]
    body_from_camera_4x4: tuple[float, ...]
    camera_frame_convention: Literal['carla_sensor_xyz', 'optical_right_down_forward']
    body_frame_convention: Literal['carla_body_forward_right_up']
    intrinsic_error_bound_px: float | None
    extrinsic_translation_error_bound_m: float | None
    extrinsic_rotation_error_bound_rad: float | None
    sensor_spec_sha256: str
    calibration_version: str
    calibration_sha256: str
    projection_mode: Literal['explicit_geometry', 'implicit_model']
    model_camera_profile_sha256: str | None
    validation_evidence_sha256: str | None


@dataclass(frozen=True)
class RecoveryVisualFrame(_Value):
    sensor_id: str
    capture_frame: int
    native_frame: int
    available_frame: int
    capture_time_ns: int
    width: int
    height: int
    calibration_sha256: str
    source_bgr_sha256: str
    rgb8: bytes
    sha256: str


@dataclass(frozen=True)
class RecoverySensorStamp(_Value):
    sensor_id: Literal['gps', 'imu', 'speed']
    capture_frame: int
    available_frame: int
    sha256: str


@dataclass(frozen=True)
class RecoveryOwnSensors(_Value):
    actor_id: str
    frame: int
    gps_lat_lon_alt: tuple[float, float, float]
    imu_accel_gyro_compass: tuple[float, float, float, float, float, float, float]
    speed_mps: float
    speed_source: Literal['carla_projected_longitudinal_speed']
    sensor_stamps: tuple[RecoverySensorStamp, ...]


@dataclass(frozen=True)
class RecoveryRoadFrame(_Value):
    frame_id: Literal['road_s_l_right_v1']
    origin_world_xy_m: _Vec
    axis_yaw_world_rad: float
    origin_error_bound_m: float
    axis_yaw_error_bound_rad: float
    source: Literal['public_navigation', 'simulator_geometry_diagnostic']
    reference_sha256: str
    evidence_sha256: str


@dataclass(frozen=True)
class RecoveryVehicleGeometry(_Value):
    actor_id: str
    geometry_id: str
    body_from_box_4x4: tuple[float, ...]
    half_extents_xyz_m: tuple[float, float, float]
    geometry_error_bound_m: float
    source: Literal['vehicle_specification', 'simulator_own_geometry_diagnostic']
    geometry_sha256: str
    validation_evidence_sha256: str


@dataclass(frozen=True)
class RecoveryCameraSubject(_Value):
    sensor_id: str
    sensor_spec_sha256: str
    calibration_sha256: str


@dataclass(frozen=True)
class RecoveryEvidenceSubject(_Value):
    source: Literal['visual_estimate', 'simulator_geometry_diagnostic']
    cameras: tuple[RecoveryCameraSubject, ...]
    estimator_version: str
    weights_sha256: str
    tracker_version: str
    coverage_rule_version: str
    road_frame_sha256: str
    coordinate_version: str
    scenario_domain_id: str
    vehicle_model_id: str
    vehicle_geometry_id: str
    vehicle_geometry_source: Literal['vehicle_specification', 'simulator_own_geometry_diagnostic']
    vehicle_geometry_sha256: str


@dataclass(frozen=True)
class RecoveryEvidenceRef(_Value):
    kind: str
    sensor_id: str | None
    relative_path: str
    file_sha256: str
    schema_version: str
    subject_sha256: str


@dataclass(frozen=True)
class RecoveryEvidenceItem(_Value):
    kind: str
    sensor_id: str | None
    status: Literal['verified', 'missing', 'mismatch', 'failed']
    file_sha256: str | None
    reason: str


@dataclass(frozen=True)
class RecoveryEvidenceReport(_Value):
    registry_sha256: str | None
    subject_sha256: str | None
    items: tuple[RecoveryEvidenceItem, ...]
    verified: bool


@dataclass(frozen=True)
class RecoveryOwnEstimate(_Value):
    actor_id: str
    frame: int
    available_frame: int
    source: Literal['onboard_estimate', 'simulator_own_diagnostic']
    road_frame_sha256: str
    position_sl_m: _Vec | None
    velocity_sl_mps: _Vec | None
    velocity_world_xyz_mps: tuple[float, float, float] | None
    bounds_sl_m: _Bounds | None
    position_error_bound_m: float | None
    speed_mps: float | None
    speed_error_bound_mps: float | None
    velocity_error_bound_mps: float | None
    heading_rad: float | None
    world_from_body_4x4: tuple[float, ...] | None
    orientation_error_bound_rad: float | None
    sensor_stamps: tuple[RecoverySensorStamp, ...]
    episode_id: str | None = None


@dataclass(frozen=True)
class RecoveryVisualRequest(_Value):
    episode_id: str
    actor_id: str
    frame: int
    frames: tuple[RecoveryVisualFrame, ...]
    own: RecoveryOwnEstimate
    own_history: tuple[RecoveryOwnEstimate, ...]
    road_frame: RecoveryRoadFrame
    vehicle_geometry: RecoveryVehicleGeometry
    route_world_xyz_m: tuple[tuple[float, float, float], ...]
    road_projection_version: str


@dataclass(frozen=True)
class RecoveryObject(_Value):
    track_id: str
    kind: Literal['pedestrian', 'bicycle', 'vehicle', 'static', 'unknown']
    bounds_sl_m: _Bounds | None
    velocity_sl_mps: _Vec | None
    position_error_bound_m: float | None
    velocity_error_bound_mps: float | None
    motion_bound_horizon_s: float | None


@dataclass(frozen=True)
class RecoveryObservation(_Value):
    episode_id: str
    actor_id: str
    frame: int
    source: Literal['visual_estimate', 'simulator_geometry_diagnostic']
    observed_frame: int
    available_frame: int
    road_frame_sha256: str
    input_frame_hashes: tuple[tuple[str, int, str], ...]
    own: RecoveryOwnEstimate
    objects: tuple[RecoveryObject, ...]
    coverage: Literal['complete', 'incomplete', 'unknown']
    inventory: Literal['complete', 'incomplete', 'unknown']
    yielding: Literal['clear', 'yielding', 'unknown']
    coverage_evidence_sha256: str | None
    inventory_evidence_sha256: str | None
    yielding_evidence_sha256: str | None


@dataclass(frozen=True)
class RecoveryObserverSettings(_Value):
    source: Literal['visual_estimate', 'simulator_geometry_diagnostic']
    history_samples: int
    max_age_frames: int
    physics_step_ns: int
    camera_calibrations: tuple[RecoveryCameraCalibration, ...]
    coverage_contract_sha256: str | None
    yielding_rule_id: Literal['conservative_swept_v2']


@dataclass(frozen=True)
class RecoveryTruthRequest(_Value):
    episode_id: str
    actor_id: str
    frame: int
    observed_frame: int
    available_frame: int
    road_frame: RecoveryRoadFrame
    own: RecoveryOwnEstimate
    vehicle_geometry: RecoveryVehicleGeometry
    objects: tuple[RecoveryObject, ...]
    coverage: Literal['complete', 'incomplete', 'unknown']
    inventory: Literal['complete', 'incomplete', 'unknown']
    coverage_evidence_sha256: str | None
    inventory_evidence_sha256: str | None
    history: tuple[RecoveryObservation, ...]


@dataclass(frozen=True)
class RecoveryControlReadback(_Value):
    actor_id: str
    frame: int
    applied_frame: int | None
    command_id: str | None
    throttle: float | None
    brake: float | None
    steer: float | None
    hand_brake: bool | None
    reverse: bool | None
    manual_gear_shift: bool | None
    gear: int | None
    command_id_origin: Literal['adapter_pending_attribution', 'backend_independent_id', 'unknown'] | None
    episode_id: str | None = None


@dataclass(frozen=True)
class PhysicalCapture(_Value):
    schema_version: str
    episode_id: str
    frame: int
    native_frame: int
    time_ns: int
    world_frame: WorldFrame | None
    completeness: Literal['complete', 'partial']
    reason: str | None


@dataclass(frozen=True)
class BeforeDecisionCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    frame: int
    native_frame: int
    context: DecisionContext
    memory_status: Literal['available', 'unavailable', 'not_applicable']
    memory_snapshot: Mapping[str, Any] | None


@dataclass(frozen=True)
class SchedulerSubmissionCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    frame: int
    native_frame: int
    intent: BehaviorIntent | None
    scheduler_before: SchedulerSnapshot | None
    scheduler_after: SchedulerSnapshot | None
    status: Literal['accepted', 'no_op', 'unknown', 'failed']
    eligible_frame: int | None
    evidence_source: Literal['snapshot_delta', 'unknown', 'submit_exception']
    reason: str | None


@dataclass(frozen=True)
class AfterDecisionCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    frame: int
    native_frame: int
    policy_called: bool
    decision: DecisionRecord | None
    scheduler_after: SchedulerSnapshot | None
    model_query_status: Literal['queried', 'not_queried', 'unknown']
    consumed_evidence_ref: Mapping[str, str] | None
    issued_command: ActuatorCommand | None
    submission_status: Literal['accepted', 'unknown', 'not_applicable']


@dataclass(frozen=True)
class SensorAvailabilityCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    sensor_id: str
    capture_frame: int
    native_frame: int
    available_frame: int
    availability: Literal['available', 'unavailable']
    encoding: str | None
    content_sha256: str | None
    relative_path: str | None
    reason: str | None


@dataclass(frozen=True)
class ControlReadbackCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    frame: int
    native_frame: int
    attributed_command_id: str | None
    command_id_origin: Literal['adapter_pending_attribution', 'backend_independent_id', 'unknown']
    control_type: str | None
    control_values: Mapping[str, Any] | None
    status: Literal['available', 'unavailable', 'not_applicable']
    reason: str | None
    conversion: Mapping[str, Any] | None = None


@dataclass(frozen=True)
class RoleModelImageCapture(_Value):
    sensor_id: str
    capture_frame: int
    native_frame: int
    available_frame: int | None
    width: int
    height: int
    rgb8: bytes
    rgb_sha256: str
    png_bytes: bytes
    png_sha256: str


@dataclass(frozen=True)
class RoleModelConsumptionCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    frame: int
    status: Literal['completed', 'failed']
    prompt: str | None
    prompt_sha256: str | None
    attention_cutoff_frame: int
    images: tuple[RoleModelImageCapture, ...]
    image_tensor: Mapping[str, Any] | None
    resources: Mapping[str, Any]
    generation: Mapping[str, Any]
    token_status: Literal['captured', 'unknown']
    token_capture: Mapping[str, Any] | None
    raw_response: str | None
    action: str | None
    error: str | None


@dataclass(frozen=True)
class M05RequestCapture(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    frame: int
    request_sha256: str
    request: Mapping[str, Any]


@dataclass(frozen=True)
class EvidenceCaptureManifest(_Value):
    schema_version: str
    episode_id: str
    status: Literal['complete', 'incomplete']
    partitions: tuple[Mapping[str, Any], ...]
    item_counts: Mapping[str, int]
    errors: tuple[Mapping[str, str], ...]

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
class EncodedVehicleControl(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    command_id: str
    issued_frame: int
    apply_frame: int
    original_command_sha256: str
    encoder_id: str
    values: Mapping[str, Any]
    field_origins: Mapping[str, str]


@dataclass(frozen=True)
class ControlApplicationConfirmation(_Value):
    schema_version: str
    episode_id: str
    actor_id: str
    local_batch_id: str
    command_id: str
    issued_frame: int
    apply_frame: int
    encoding_sha256: str | None
    batch_status: Literal['accepted', 'failed', 'unknown']
    response_index: int | None
    response_actor_native_id: int | None
    response_error: str | None
    readback: RecoveryControlReadback | None
    match_status: Literal['matched', 'mismatch', 'unavailable']
    reason: str | None
    batch_responses: tuple[tuple[int, int | None, str | None], ...] = ()
    batch_anchor_sha256: str | None = None


@dataclass(frozen=True)
class RecoveryBatchEntry(_Value):
    index: int
    actor_id: str
    actor_native_id: int
    original_command_sha256: str


@dataclass(frozen=True)
class RecoveryBatchAnchor(_Value):
    schema_version: str
    episode_id: str
    local_batch_id: str
    issued_frame: int
    apply_frame: int
    entries: tuple[RecoveryBatchEntry, ...]


_RECOVERY_VEHICLE_FIELDS = ('throttle', 'brake', 'steer', 'hand_brake', 'reverse', 'manual_gear_shift', 'gear')


def _validate_recovery_batch_anchor(anchor, *, episode_id, issued_frame, commands=None, bindings=None):
    if (not isinstance(anchor,RecoveryBatchAnchor) or anchor.schema_version != 'recovery_batch_anchor.v1'
            or not isinstance(episode_id,str) or not episode_id or anchor.episode_id != episode_id
            or not isinstance(anchor.local_batch_id,str) or not anchor.local_batch_id
            or type(issued_frame) is not int or issued_frame < 0 or type(anchor.issued_frame) is not int
            or type(anchor.apply_frame) is not int or anchor.issued_frame != issued_frame
            or anchor.apply_frame != issued_frame+1 or not isinstance(anchor.entries,tuple) or not anchor.entries):
        raise ValueError('recovery batch anchor identity or timing is invalid')
    names,natives = [],[]
    for index,entry in enumerate(anchor.entries):
        if (not isinstance(entry,RecoveryBatchEntry) or type(entry.index) is not int or entry.index != index
                or not isinstance(entry.actor_id,str) or not entry.actor_id
                or type(entry.actor_native_id) is not int or entry.actor_native_id < 0
                or not isinstance(entry.original_command_sha256,str) or len(entry.original_command_sha256) != 64
                or any(c not in '0123456789abcdef' for c in entry.original_command_sha256)):
            raise ValueError('recovery batch anchor entry is invalid')
        names.append(entry.actor_id);natives.append(entry.actor_native_id)
    if len(set(names)) != len(names) or len(set(natives)) != len(natives):
        raise ValueError('recovery batch anchor actors are duplicated')
    if commands is not None:
        if (not isinstance(commands,tuple) or len(commands) != len(anchor.entries)
                or any(not isinstance(command,ActuatorCommand) for command in commands)):
            raise ValueError('recovery batch anchor command count is invalid')
        for entry,command in zip(anchor.entries,commands):
            if (entry.actor_id != command.actor_id
                    or any(type(getattr(command,name)) is not int for name in
                           ('issued_frame','apply_frame','valid_through_frame'))
                    or command.valid_through_frame < issued_frame+1 or command.issued_frame != issued_frame
                    or command.apply_frame != issued_frame+1
                    or entry.original_command_sha256 != _recovery_canonical_sha256(command)):
                raise ValueError('recovery batch anchor does not match the submitted commands')
    if bindings is not None:
        if (not isinstance(bindings,tuple) or any(not isinstance(row,tuple) or len(row)!=2 for row in bindings)
                or len(bindings) != len(anchor.entries)
                or len({row[0] for row in bindings}) != len(bindings)
                or len({row[1] for row in bindings}) != len(bindings)
                or any((entry.actor_id,entry.actor_native_id) not in bindings for entry in anchor.entries)):
            raise ValueError('recovery batch anchor actor bindings mismatch')


def _validate_recovery_control_link(command, encoding, application, control, *, episode_id, actor_id, frame,
                                    expected_batch_anchor):
    """Check the complete, episode-bound command/encoding/readback chain."""
    def number(value):
        try:
            return type(value) in (int, float) and math.isfinite(value)
        except OverflowError:
            return False
    def text(value):
        return isinstance(value, str) and bool(value)
    if (not text(episode_id) or not text(actor_id) or type(frame) is not int or frame <= 0
            or not isinstance(command, ActuatorCommand) or not isinstance(encoding, EncodedVehicleControl)
            or not isinstance(application, ControlApplicationConfirmation)
            or not isinstance(control, RecoveryControlReadback)):
        raise ValueError('recovery control chain is incomplete')
    if (encoding.schema_version != 'encoded_vehicle_control.v1'
            or application.schema_version != 'control_application_confirmation.v1'
            or encoding.episode_id != episode_id or application.episode_id != episode_id
            or control.episode_id != episode_id
            or any(item != actor_id for item in (command.actor_id, encoding.actor_id,
                                                  application.actor_id, control.actor_id))
            or not text(command.command_id)
            or any(item != command.command_id for item in (encoding.command_id, application.command_id,
                                                            control.command_id))
            or not text(encoding.encoder_id) or not text(application.local_batch_id)
            or command.control_type != 'vehicle'
            or any(type(value) is not int for value in
                   (command.issued_frame, command.apply_frame, command.valid_through_frame,
                    encoding.issued_frame, encoding.apply_frame, application.issued_frame,
                    application.apply_frame, control.frame, control.applied_frame))
            or command.issued_frame != frame-1 or command.apply_frame != frame
            or command.valid_through_frame != frame or encoding.issued_frame != frame-1
            or encoding.apply_frame != frame or application.issued_frame != frame-1
            or application.apply_frame != frame or control.frame != frame or control.applied_frame != frame):
        raise ValueError('recovery control chain episode, actor, command or frame mismatch')
    if (encoding.original_command_sha256 != _recovery_canonical_sha256(command)
            or application.encoding_sha256 != _recovery_canonical_sha256(encoding)):
        raise ValueError('recovery control chain digest mismatch')
    _validate_recovery_batch_anchor(expected_batch_anchor,episode_id=episode_id,issued_frame=frame-1)
    if (application.batch_anchor_sha256 != _recovery_canonical_sha256(expected_batch_anchor)
            or application.local_batch_id != expected_batch_anchor.local_batch_id):
        raise ValueError('recovery batch anchor digest mismatch')
    if (application.batch_status != 'accepted' or application.match_status != 'matched'
            or type(application.response_index) is not int or application.response_index < 0
            or type(application.response_actor_native_id) is not int or application.response_actor_native_id < 0
            or application.response_error != '' or application.reason is not None
            or application.readback != control or control.command_id_origin != 'adapter_pending_attribution'):
        raise ValueError('recovery control application is not confirmed')
    responses = application.batch_responses
    if (not isinstance(responses, tuple) or len(responses) != len(expected_batch_anchor.entries)
            or application.response_index >= len(responses)
            or any(not isinstance(row, tuple) or len(row) != 3 or type(row[0]) is not int
                   or row[0] != index or type(row[1]) is not int or row[1] < 0 or row[2] != ''
                   for index, row in enumerate(responses))
            or any(row[1] != entry.actor_native_id for row,entry in zip(responses,expected_batch_anchor.entries))
            or responses[application.response_index] !=
               (application.response_index, application.response_actor_native_id, application.response_error)
            or expected_batch_anchor.entries[application.response_index].actor_id != actor_id
            or expected_batch_anchor.entries[application.response_index].original_command_sha256 !=
               _recovery_canonical_sha256(command)):
        raise ValueError('recovery batch responses are incomplete')
    if (not isinstance(command.control_values, Mapping)
            or set(command.control_values) - set(_RECOVERY_VEHICLE_FIELDS)
            or not isinstance(encoding.values, Mapping) or not isinstance(encoding.field_origins, Mapping)
            or set(encoding.values) != set(_RECOVERY_VEHICLE_FIELDS)
            or set(encoding.field_origins) != set(_RECOVERY_VEHICLE_FIELDS)):
        raise ValueError('recovery encoded control fields are invalid')
    encoded = encoding.values
    if (not all(number(encoded[name]) for name in ('throttle', 'brake', 'steer'))
            or not 0 <= encoded['throttle'] <= 1 or not 0 <= encoded['brake'] <= 1
            or not -1 <= encoded['steer'] <= 1
            or any(type(encoded[name]) is not bool for name in ('hand_brake', 'reverse', 'manual_gear_shift'))
            or type(encoded['gear']) is not int):
        raise ValueError('recovery encoded control values are invalid')
    for name in _RECOVERY_VEHICLE_FIELDS:
        explicit = name in command.control_values
        if encoding.field_origins[name] != ('explicit_command_field' if explicit else 'constructed_control_attribute'):
            raise ValueError('recovery encoded control origin mismatch')
        if explicit:
            value = command.control_values[name]
            if name in ('throttle', 'brake', 'steer'):
                matches = number(value) and abs(value-encoded[name]) <= 1e-5
            else:
                matches = type(value) is type(encoded[name]) and value == encoded[name]
            if not matches:
                raise ValueError('recovery encoded control differs from explicit command')
    if (not all(number(getattr(control, name)) for name in ('throttle', 'brake', 'steer'))
            or any(abs(encoded[name]-getattr(control, name)) > 1e-5 for name in ('throttle', 'brake', 'steer'))
            or any(type(getattr(control, name)) is not bool or encoded[name] != getattr(control, name)
                   for name in ('hand_brake', 'reverse', 'manual_gear_shift'))
            or type(control.gear) is not int or control.reverse or control.hand_brake
            or (control.manual_gear_shift and (encoded['gear'] <= 0 or control.gear != encoded['gear']))
            or (not control.manual_gear_shift and (encoded['gear'] < 0 or control.gear <= 0))):
        raise ValueError('recovery encoded control does not match readback')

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
    scheduler_snapshot: SchedulerSnapshot | None = None
    applied_intent_id: str | None = None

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
class CaptureRunAnchor(_Value):
    schema_version: str
    plan_id: str
    registry_path: str
    registry_sha256: str


@dataclass(frozen=True)
class ReplayRunScope(_Value):
    schema_version: str
    plan_id: str
    run_id: str
    episode_id: str
    episode_attempt_id: str
    registry_sha256: str


@dataclass(frozen=True)
class CaptureRunBinding(_Value):
    schema_version: str
    plan_id: str
    registry_sha256: str
    run_spec_sha256: str
    episode_id: str
    actor_ids: tuple[str, ...]
    physics_step_ns: int
    timeout_frames: int
    tail_frames: int
    trace_root: str
    capture_root: str
    replay_dependency_manifest_sha256: str


@dataclass(frozen=True)
class EvaluationCapture(_Value):
    schema_version: str
    episode_id: str
    frame: int
    native_frame: int
    task_result: TaskResult


@dataclass(frozen=True)
class EpisodeCaptureEnd(_Value):
    schema_version: str
    episode_id: str
    terminal_frame: int
    terminal_reason: str
    last_frame: int
    final_reason: str
    tail_frames: int
    actor_ids: tuple[str, ...]


@dataclass(frozen=True)
class FrameSeal(_Value):
    schema_version: str
    episode_id: str
    steps_relative_path: str
    steps_sha256: str
    steps_nbytes: int
    rows: int
    first_frame: int
    last_frame: int
    run_spec_relative_path: str
    run_spec_file_sha256: str


@dataclass(frozen=True)
class SummarySeal(_Value):
    schema_version: str
    episode_id: str
    summary_relative_path: str
    summary_sha256: str
    summary_nbytes: int


@dataclass(frozen=True)
class CapturePreparation(_Value):
    schema_version: str
    episode_id: str
    provisional_relative_path: str
    provisional_sha256: str


@dataclass(frozen=True)
class ReplayFrame(_Value):
    schema_version: str
    world_frame: WorldFrame
    active_intents: Mapping[str, ActiveIntent]
    issued_commands: tuple[ActuatorCommand, ...]
    task_result: TaskResult


@dataclass(frozen=True)
class CaptureCompletionReport(_Value):
    schema_version: str
    episode_id: str
    verified: bool
    terminal_frame: int | None
    terminal_reason: str | None
    last_frame: int | None
    final_reason: str | None
    rows: int
    replay_dependencies: tuple[Mapping[str, Any], ...]
    artifact_results: tuple[Mapping[str, Any], ...]
    errors: tuple[Mapping[str, Any], ...]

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
class RecoveryInputPort(Protocol):
    """Optional same-frame recovery inputs; legacy simulator ports are unchanged."""
    def recovery_visual_frame(self, actor_id: str, frame: int) -> RecoveryVisualFrame | None: ...
    def recovery_own_sensors(self, actor_id: str, frame: int) -> RecoveryOwnSensors | None: ...


@runtime_checkable
class RecoveryControlPort(Protocol):
    """Same-episode, same-actor previous command and application evidence."""
    def recovery_control_evidence(self, actor_id: str, frame: int) -> tuple[
            ActuatorCommand | None, EncodedVehicleControl | None, ControlApplicationConfirmation | None]: ...


@runtime_checkable
class RecoveryBatchPort(Protocol):
    """Expose episode actor identities and receive the Runner's pre-submit anchor."""
    def recovery_actor_bindings(self) -> tuple[tuple[str, int], ...]: ...
    def prepare_recovery_batch(self, anchor: RecoveryBatchAnchor) -> None: ...


@runtime_checkable
class CaptureEvidenceStream(Protocol):
    """Sequential bytes only; the provider verifies EOF and identity on exit."""
    def read(self, size: int = -1) -> bytes: ...
    def readline(self, size: int = -1) -> bytes: ...
    def __iter__(self) -> Iterator[bytes]: ...


@runtime_checkable
class CaptureEvidenceReader(Protocol):
    def read_registry(self, anchor: CaptureRunAnchor) -> bytes: ...
    def open_verified(self, root: Literal['trace','capture','source','runtime'], relative_path: str, *,
                      sha256: str, nbytes: int | None = None,
                      root_id: str | None = None) -> ContextManager[CaptureEvidenceStream]: ...


@runtime_checkable
class EvidenceCapturePort(Protocol):
    def bind_run_spec(self, anchor: CaptureRunAnchor, actual: RunSpec) -> CaptureRunBinding | None: ...
    def bind_start_v2(self, anchor: CaptureRunAnchor, actual: RunSpec, *, scope: ReplayRunScope,
                      trace: Any, evaluator: Any) -> CaptureRunBinding | None: ...
    def capture_capabilities(self) -> tuple[str, ...]: ...
    def record_physical(self, snapshot: PhysicalCapture) -> None: ...
    def record_before(self, snapshot: BeforeDecisionCapture, *, episode_end: bool = False) -> None: ...
    def record_scheduler_submission(self, snapshot: SchedulerSubmissionCapture) -> None: ...
    def record_after(self, snapshot: AfterDecisionCapture) -> None: ...
    def record_sensor_available(self, snapshot: SensorAvailabilityCapture) -> None: ...
    def record_control_readback(self, snapshot: ControlReadbackCapture) -> None: ...
    def record_role_model_consumption(self, snapshot: RoleModelConsumptionCapture, *,
                                      request: M05RequestCapture | None = None) -> Mapping[str, str] | None: ...
    def record_evaluation(self, snapshot: EvaluationCapture) -> None: ...
    def record_episode_end(self, snapshot: EpisodeCaptureEnd) -> None: ...
    def prepare_close(self, seal: FrameSeal | None) -> CapturePreparation | None: ...
    def publish_final(self, preparation: CapturePreparation | None, summary: SummarySeal | None) -> EvidenceCaptureManifest: ...
    def close(self) -> EvidenceCaptureManifest: ...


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
