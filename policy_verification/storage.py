"""Strict file loading and staged, non-overwriting workspace creation."""

from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import shutil
import tempfile

from .models import Candidate, CostEntry, Evidence, Registry, ValidationError


@dataclass
class Workspace:
    registry: Registry
    evidence: list[Evidence] = field(default_factory=list)
    costs: list[CostEntry] = field(default_factory=list)
    candidates: list[Candidate] = field(default_factory=list)
    path: Path | None = None


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValidationError(f"Duplicate JSON object key: {key}")
        result[key] = value
    return result


def _constant(value):
    raise ValidationError(f"Nonfinite JSON number: {value}")


def parse_json(text: str, source: str = "JSON"):
    try:
        return json.loads(text, object_pairs_hook=_object, parse_constant=_constant)
    except (json.JSONDecodeError, ValidationError) as exc:
        raise ValidationError(f"{source}: {exc}") from exc


def load_json(path: Path):
    try:
        return parse_json(path.read_text(encoding="utf-8"), str(path))
    except (OSError, UnicodeError) as exc:
        raise ValidationError(f"Cannot read {path}: {exc}") from exc


def load_jsonl(path: Path, record_type):
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError) as exc:
        raise ValidationError(f"Cannot read {path}: {exc}") from exc
    records = []
    for index, line in enumerate(lines, 1):
        if not line.strip():
            continue
        try:
            records.append(record_type.from_dict(parse_json(line, f"{path}:{index}")))
        except ValidationError as exc:
            raise ValidationError(f"{path}:{index}: {exc}") from exc
    return records


def load_workspace(path: str | Path) -> Workspace:
    path = Path(path)
    registry = Registry.from_dict(load_json(path / "registry.json"))
    candidate_json = load_json(path / "candidates.json")
    if not isinstance(candidate_json, dict) or set(candidate_json) != {"schema_version", "candidates"}:
        raise ValidationError("candidates.json requires exactly schema_version and candidates")
    version = candidate_json["schema_version"]
    if isinstance(version, bool) or not isinstance(version, int) or version != 1:
        raise ValidationError("candidate schema_version must be integer 1")
    if not isinstance(candidate_json["candidates"], list):
        raise ValidationError("candidates must be a list")
    return Workspace(
        registry=registry,
        evidence=load_jsonl(path / "evidence.jsonl", Evidence),
        costs=load_jsonl(path / "costs.jsonl", CostEntry),
        candidates=[Candidate.from_dict(c) for c in candidate_json["candidates"]],
        path=path,
    )


def json_text(value) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n"


def write_workspace(path: str | Path, workspace: Workspace) -> Path:
    """Create a new directory after validation; never overwrite an existing workspace."""
    from .analysis import validate_workspace
    validate_workspace(workspace)
    path = Path(path)
    if path.exists():
        raise ValidationError(f"Workspace already exists; choose a new directory: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{path.name}-", dir=path.parent))
    try:
        (staging / "registry.json").write_text(json_text(workspace.registry.to_dict()), encoding="utf-8")
        (staging / "evidence.jsonl").write_text(
            "".join(json.dumps(r.to_dict(), ensure_ascii=False, allow_nan=False) + "\n"
                    for r in workspace.evidence), encoding="utf-8")
        (staging / "costs.jsonl").write_text(
            "".join(json.dumps(r.to_dict(), ensure_ascii=False, allow_nan=False) + "\n"
                    for r in workspace.costs), encoding="utf-8")
        (staging / "candidates.json").write_text(json_text({
            "schema_version": 1, "candidates": [c.to_dict() for c in workspace.candidates]
        }), encoding="utf-8")
        validate_workspace(load_workspace(staging))
        # An exclusive reservation prevents a concurrent writer replacing an existing directory.
        path.mkdir()
        try:
            os.rename(staging, path)
        except BaseException:
            path.rmdir()  # Only our still-empty reservation can be removed.
            raise
    except OSError as exc:
        raise ValidationError(f"Cannot create workspace {path}: {exc}") from exc
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return path


def write_json_exclusive(path: str | Path, value) -> None:
    """Render first; publish via exclusive hard link without touching existing output."""
    path = Path(path)
    text = json_text(value)
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=f".{path.name}-", dir=path.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            stream.write(text)
        os.link(temporary, path)
    except OSError as exc:
        raise ValidationError(f"Cannot write new output {path}: {exc}") from exc
    finally:
        os.unlink(temporary)
