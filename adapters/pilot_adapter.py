"""Import recorded VLA pilot evaluations without loading a model or environment.

The source artifacts are never changed. Policy names, versions, task conditions,
lineage and real/synthetic classification must be supplied by the caller.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import tempfile
from typing import Any, Mapping

from policy_verification.models import CostEntry, Evidence, Policy, ValidationError


@dataclass(frozen=True)
class ImportedRun:
    policy: Policy
    evidence: tuple[Evidence, ...]
    costs: tuple[CostEntry, ...]


def _digest(value: Any) -> str:
    # Matches pilot_core.digest; do not import its NumPy dependency.
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _reject_nonfinite(value: str) -> None:
    raise ValueError(f"Nonfinite JSON number: {value}")


def _read_json(data: bytes, description: str) -> Any:
    try:
        return json.loads(data.decode("utf-8"), parse_constant=_reject_nonfinite)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise ValidationError(f"Invalid JSON in {description}: {exc}") from exc


def _text(value: Any, description: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValidationError(f"Explicit nonempty {description} is required")
    return value


def convert_run(
    run_directory: str | Path,
    *,
    policy_id: str,
    version_id: str,
    conditions: Mapping[str, str],
    evidence_kind: str,
    parent_policy_id: str | None = None,
) -> ImportedRun:
    """Convert run.json and episodes.jsonl using explicit caller bindings.

    A summary-only JSON cannot supply episode identities and is not accepted.
    Incomplete receipts remain visible in provenance; technical errors retain
    their null success value and original error text.
    """
    policy_id = _text(policy_id, "policy_id")
    version_id = _text(version_id, "version_id")
    if not isinstance(conditions, Mapping) or not conditions:
        raise ValidationError("Explicit task-to-condition mapping is required")
    for task, condition in conditions.items():
        _text(task, "task")
        _text(condition, f"condition for {task}")
    if evidence_kind not in ("real", "synthetic"):
        raise ValidationError("Explicit evidence_kind must be real or synthetic")
    if parent_policy_id is not None:
        _text(parent_policy_id, "parent_policy_id")

    directory = Path(run_directory).resolve()
    run_path, episodes_path = directory / "run.json", directory / "episodes.jsonl"
    receipt_bytes = run_path.read_bytes()
    episode_bytes = episodes_path.read_bytes()
    receipt = _read_json(receipt_bytes, str(run_path))
    if not isinstance(receipt, dict):
        raise ValidationError("Pilot run receipt must be a JSON object")
    identity, execution = receipt.get("identity"), receipt.get("execution")
    if not isinstance(identity, dict) or not isinstance(execution, dict) or not execution:
        raise ValidationError("Pilot identity and execution objects are required")
    policy_hash = _text(identity.get("sha256"), "receipt identity.sha256")
    execution_hash = _text(receipt.get("execution_sha256"), "receipt execution_sha256")
    if _digest(execution) != execution_hash:
        raise ValidationError("Receipt execution_sha256 does not match execution")
    if "files" in identity:
        if not isinstance(identity["files"], dict) or not identity["files"] or _digest(identity["files"]) != policy_hash:
            raise ValidationError("Receipt policy identity does not match component hashes")
    if type(receipt.get("completed")) is not bool:
        raise ValidationError("Pilot receipt requires a boolean completed flag")
    receipt_hash = hashlib.sha256(receipt_bytes).hexdigest()
    episodes_hash = hashlib.sha256(episode_bytes).hexdigest()
    common = {
        "adapter": "vla_update_pilot_recorded_evaluations_v1",
        "run_path": str(run_path), "run_sha256": receipt_hash,
        "episodes_path": str(episodes_path), "episodes_sha256": episodes_hash,
        "source_completed": receipt["completed"], "version_id": version_id,
        "wall_cost_status": "recorded" if receipt.get("wall_seconds") is not None else "unavailable",
        "scope": "recorded episode import; no GPU rerun or release inference",
    }
    policy = Policy.from_dict({
        "policy_id": policy_id, "policy_sha256": policy_hash,
        "parent_policy_id": parent_policy_id, "evidence_kind": evidence_kind,
        "metadata": {**common, "pilot_receipt": receipt},
    })
    rows: list[Evidence] = []
    seen = set()
    for line_number, line in enumerate(episode_bytes.splitlines(), 1):
        if not line.strip():
            continue
        raw = _read_json(line, f"{episodes_path}:{line_number}")
        if not isinstance(raw, dict):
            raise ValidationError(f"Episode line {line_number} must be an object")
        task = _text(raw.get("task"), f"task at line {line_number}")
        if task not in conditions:
            raise ValidationError(f"Explicit condition is missing for task {task}")
        if raw.get("policy_sha256") != policy_hash:
            raise ValidationError(f"Episode policy hash differs from receipt at line {line_number}")
        if raw.get("execution_config_sha256") != execution_hash:
            raise ValidationError(f"Episode execution hash differs from receipt at line {line_number}")
        required = ("initial_state_id", "initial_state_sha256", "seed", "status", "success")
        if any(key not in raw for key in required):
            raise ValidationError(f"Episode identity/outcome fields missing at line {line_number}")
        scenario = (task, raw["initial_state_id"], raw["seed"])
        try:
            if scenario in seen:
                raise ValidationError(f"Duplicate pilot scenario at line {line_number}: {scenario}")
            seen.add(scenario)
        except TypeError as exc:
            raise ValidationError(f"Invalid episode identity at line {line_number}") from exc
        row = Evidence.from_dict({
            "evidence_id": f"pilot:{episodes_hash}:{line_number}:{policy_id}",
            "policy_id": policy_id, "policy_sha256": raw["policy_sha256"],
            "task": task, "condition": conditions[task],
            "initial_state_id": raw["initial_state_id"],
            "initial_state_sha256": raw["initial_state_sha256"], "seed": raw["seed"],
            "execution_config_sha256": raw["execution_config_sha256"],
            "status": raw["status"], "success": raw["success"],
            "error": raw.get("error"), "evidence_kind": evidence_kind,
            "provenance": {**common, "source_line": line_number, "pilot_row": raw,
                "cost_note": "Episode timing fields overlap; never add them as total cost."},
        })
        rows.append(row)
    if not rows:
        raise ValidationError("Pilot episodes.jsonl contains no episodes")
    costs: list[CostEntry] = []
    if receipt.get("wall_seconds") is not None:
        amount = receipt["wall_seconds"]
        costs.append(CostEntry.from_dict({
            "cost_id": f"pilot-wall:{receipt_hash}", "scope_id": f"pilot-run:{receipt_hash}",
            "category": "evaluation", "amount": amount, "unit": "seconds",
            "evidence_kind": evidence_kind, "policy_id": policy_id,
            "provenance": {**common, "source_field": "wall_seconds",
                "cost_note": "Includes setup; episode/model-load timings are not additional costs."},
        }))
    return ImportedRun(policy, tuple(rows), tuple(costs))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, help="Explicit JSON run bindings; see adapters/README.md")
    parser.add_argument("--output", required=True, help="New workspace directory; never overwrites an existing directory")
    args = parser.parse_args(argv)
    manifest_path = Path(args.manifest).resolve()
    manifest = _read_json(manifest_path.read_bytes(), str(manifest_path))
    if not isinstance(manifest, dict) or not isinstance(manifest.get("runs"), list) or not manifest["runs"]:
        raise ValidationError("Manifest requires a nonempty runs array")
    imports = []
    for binding in manifest["runs"]:
        if not isinstance(binding, dict):
            raise ValidationError("Each run binding must be an object")
        required = ("run_directory", "policy_id", "version_id", "conditions", "evidence_kind")
        if any(key not in binding for key in required):
            raise ValidationError("Run binding requires " + ", ".join(required))
        path = Path(binding["run_directory"])
        if not path.is_absolute():
            path = manifest_path.parent / path
        imports.append(convert_run(path, policy_id=binding["policy_id"], version_id=binding["version_id"],
            conditions=binding["conditions"], evidence_kind=binding["evidence_kind"],
            parent_policy_id=binding.get("parent_policy_id")))
    policies = [item.policy.to_dict() for item in imports]
    evidence = [row.to_dict() for item in imports for row in item.evidence]
    costs = [row.to_dict() for item in imports for row in item.costs]
    if len({row["policy_id"] for row in policies}) != len(policies):
        raise ValidationError("Duplicate policy binding; combine runs only with unique policy versions")
    sources = {(row["metadata"]["run_sha256"], row["metadata"]["episodes_sha256"]) for row in policies}
    if len(sources) != len(policies):
        raise ValidationError("The same recorded run cannot be relabeled as multiple policy evaluations")
    output = Path(args.output).resolve()
    artifacts = {"registry.json": json.dumps({"schema_version": 1, "policies": policies}, indent=2) + "\n"}
    for name, values in (("evidence.jsonl", evidence), ("costs.jsonl", costs)):
        artifacts[name] = "".join(json.dumps(value, ensure_ascii=False) + "\n" for value in values)
    artifacts["candidates.json"] = json.dumps({"schema_version": 1, "candidates": []}) + "\n"
    from policy_verification.analysis import validate_workspace
    from policy_verification.storage import load_workspace

    # Validate a complete staged workspace before creating user output. Reserving
    # the destination with mkdir prevents overwriting even an empty directory.
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".pilot-import-", dir=output.parent) as temporary:
        stage = Path(temporary)
        for name, contents in artifacts.items():
            (stage / name).write_text(contents, encoding="utf-8")
        validate_workspace(load_workspace(stage))
        output.mkdir(exist_ok=False)
        for name, contents in artifacts.items():
            with (output / name).open("x", encoding="utf-8") as stream:
                stream.write(contents)
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
