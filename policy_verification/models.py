"""Versioned JSON records and strict local invariants (standard library only)."""

from dataclasses import asdict, dataclass, field, fields
import math
import re
from typing import Any


class ValidationError(ValueError):
    """A source record or evidence contract is invalid."""


def require_text(value: Any, name: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"{name} must be a nonempty string")


def require_hash(value: Any, name: str) -> None:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValidationError(f"{name} must be a lowercase SHA256 hex digest")


def require_number(value: Any, name: str, *, maximum: float | None = None) -> None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"{name} must be numeric, not a boolean")
    try:
        valid = math.isfinite(value) and value >= 0
    except (OverflowError, TypeError):
        valid = False
    if not valid or (maximum is not None and value > maximum):
        raise ValidationError(f"{name} must be finite and nonnegative" +
                              (f" and <= {maximum}" if maximum is not None else ""))


def require_kind(value: Any) -> None:
    if value not in ("real", "synthetic"):
        raise ValidationError("evidence_kind must be 'real' or 'synthetic'")


def require_unit(value: Any) -> None:
    if value not in ("seconds", "env_steps", "inference_queries"):
        raise ValidationError("cost unit must be seconds, env_steps, or inference_queries")


def require_scenario(record: Any) -> None:
    for name in ("task", "condition"):
        require_text(getattr(record, name), name)
    value = record.initial_state_id
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValidationError("initial_state_id must be a string or integer, not boolean")
    if isinstance(value, str):
        require_text(value, "initial_state_id")
    if isinstance(value, int) and value < 0:
        raise ValidationError("initial_state_id must be nonnegative")
    if isinstance(record.seed, bool) or not isinstance(record.seed, int) or record.seed < 0:
        raise ValidationError("seed must be a nonnegative integer")
    require_hash(record.initial_state_sha256, "initial_state_sha256")
    require_hash(record.execution_config_sha256, "execution_config_sha256")


def require_mapping(value: Any, name: str) -> None:
    if not isinstance(value, dict):
        raise ValidationError(f"{name} must be a JSON object")
    # Records can be constructed in Python too; reject values JSON cannot represent.
    import json
    try:
        json.dumps(value, allow_nan=False)
    except (ValueError, TypeError, OverflowError) as exc:
        raise ValidationError(f"{name} must contain finite JSON values") from exc
    if "source_completed" in value and not isinstance(value["source_completed"], bool):
        raise ValidationError(f"{name}.source_completed must be a boolean when supplied")


class JsonRecord:
    @classmethod
    def from_dict(cls, value: dict):
        if not isinstance(value, dict):
            raise ValidationError(f"{cls.__name__} must be a JSON object")
        unknown = set(value) - {f.name for f in fields(cls)}
        if unknown:
            raise ValidationError(f"Unknown {cls.__name__} fields: {sorted(unknown)}")
        try:
            return cls(**value)
        except TypeError as exc:
            raise ValidationError(f"Invalid {cls.__name__}: {exc}") from exc

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class Policy(JsonRecord):
    policy_id: str
    policy_sha256: str
    parent_policy_id: str | None = None
    evidence_kind: str = "real"
    metadata: dict = field(default_factory=dict)

    def __post_init__(self):
        require_text(self.policy_id, "policy_id")
        require_hash(self.policy_sha256, "policy_sha256")
        if self.parent_policy_id is not None:
            require_text(self.parent_policy_id, "parent_policy_id")
        require_kind(self.evidence_kind)
        require_mapping(self.metadata, "metadata")


@dataclass(frozen=True)
class Registry(JsonRecord):
    policies: list[Policy] = field(default_factory=list)
    schema_version: int = 1

    def __post_init__(self):
        if isinstance(self.schema_version, bool) or not isinstance(self.schema_version, int) or self.schema_version != 1:
            raise ValidationError("registry schema_version must be 1")
        if not isinstance(self.policies, list) or any(not isinstance(p, Policy) for p in self.policies):
            raise ValidationError("policies must be a list of Policy records")
        by_id = self.by_id
        if len(by_id) != len(self.policies):
            raise ValidationError("Duplicate policy_id")
        for policy in self.policies:
            seen = set()
            current = policy
            while current.parent_policy_id is not None:
                if current.policy_id in seen:
                    raise ValidationError("Policy lineage contains a cycle")
                seen.add(current.policy_id)
                parent = by_id.get(current.parent_policy_id)
                if parent is None:
                    raise ValidationError(f"Missing parent policy: {current.parent_policy_id}")
                if parent.evidence_kind != current.evidence_kind:
                    raise ValidationError("Policy lineage mixes real and synthetic provenance")
                current = parent

    @property
    def by_id(self) -> dict[str, Policy]:
        return {p.policy_id: p for p in self.policies}

    @classmethod
    def from_dict(cls, value: dict):
        if not isinstance(value, dict) or set(value) != {"schema_version", "policies"}:
            raise ValidationError("registry requires exactly schema_version and policies")
        if not isinstance(value["policies"], list):
            raise ValidationError("registry policies must be a list")
        return cls(policies=[Policy.from_dict(p) for p in value["policies"]],
                   schema_version=value["schema_version"])


@dataclass(frozen=True)
class Evidence(JsonRecord):
    evidence_id: str
    policy_id: str
    policy_sha256: str
    task: str
    condition: str
    initial_state_id: int | str
    initial_state_sha256: str
    seed: int
    execution_config_sha256: str
    status: str
    success: bool | None
    evidence_kind: str
    error: str | None = None
    provenance: dict = field(default_factory=dict)

    def __post_init__(self):
        require_text(self.evidence_id, "evidence_id")
        require_text(self.policy_id, "policy_id")
        require_hash(self.policy_sha256, "policy_sha256")
        require_scenario(self)
        require_kind(self.evidence_kind)
        expected = {"success": True, "failure": False, "error": None}
        if not isinstance(self.status, str) or self.status not in expected or self.success is not expected[self.status]:
            raise ValidationError("status and success must agree exactly; errors use success=null")
        if self.status == "error":
            require_text(self.error, "error")
        elif self.error is not None:
            raise ValidationError("Successful/completed failed episodes cannot have a technical error")
        require_mapping(self.provenance, "provenance")

    @property
    def scenario_key(self) -> tuple:
        """Complete identity needed for a paired comparison (excluding policy identity)."""
        return (self.task, self.condition, type(self.initial_state_id).__name__, self.initial_state_id,
                self.initial_state_sha256, self.seed, self.execution_config_sha256, self.evidence_kind)

    @property
    def logical_key(self) -> tuple:
        """Slot used to diagnose attempted pair mismatches, never to compute a result."""
        return (self.task, self.condition, type(self.initial_state_id).__name__, self.initial_state_id,
                self.seed)


@dataclass(frozen=True)
class CostEntry(JsonRecord):
    cost_id: str
    scope_id: str
    category: str
    amount: float
    unit: str
    evidence_kind: str
    policy_id: str | None = None
    provenance: dict = field(default_factory=dict)

    def __post_init__(self):
        for name in ("cost_id", "scope_id", "category"):
            require_text(getattr(self, name), name)
        require_number(self.amount, "amount")
        require_unit(self.unit)
        if self.unit != "seconds" and not float(self.amount).is_integer():
            raise ValidationError("env_steps and inference_queries costs must be whole counts")
        require_kind(self.evidence_kind)
        if self.policy_id is not None:
            require_text(self.policy_id, "policy_id")
        require_mapping(self.provenance, "provenance")


@dataclass(frozen=True)
class Candidate(JsonRecord):
    candidate_id: str
    parent_policy_id: str
    child_policy_id: str
    task: str
    condition: str
    initial_state_id: int | str
    initial_state_sha256: str
    seed: int
    execution_config_sha256: str
    estimated_cost: float
    cost_unit: str = "seconds"
    drift_score: float = 0.0
    risk_score: float = 0.0
    uncertainty_score: float = 0.0
    evidence_kind: str = "real"
    provenance: dict = field(default_factory=dict)

    def __post_init__(self):
        require_text(self.candidate_id, "candidate_id")
        require_text(self.parent_policy_id, "parent_policy_id")
        require_text(self.child_policy_id, "child_policy_id")
        require_scenario(self)
        require_number(self.estimated_cost, "estimated_cost")
        require_unit(self.cost_unit)
        if self.cost_unit != "seconds" and not float(self.estimated_cost).is_integer():
            raise ValidationError("env_steps and inference_queries estimated costs must be whole counts")
        require_number(self.drift_score, "drift_score")
        require_number(self.risk_score, "risk_score", maximum=1.0)
        require_number(self.uncertainty_score, "uncertainty_score", maximum=1.0)
        require_kind(self.evidence_kind)
        require_mapping(self.provenance, "provenance")

    @property
    def scenario_key(self) -> tuple:
        return (self.task, self.condition, type(self.initial_state_id).__name__, self.initial_state_id,
                self.initial_state_sha256, self.seed, self.execution_config_sha256, self.evidence_kind)
