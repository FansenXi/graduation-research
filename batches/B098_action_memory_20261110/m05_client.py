"""CPU preflight for a frozen M05 client plan; physical dispatch is pending."""

import argparse
from collections.abc import Mapping
from dataclasses import fields, is_dataclass, replace
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re

from trajectory_game.configuration import assemble, load_run_spec_bytes
from trajectory_game.contracts import CaptureRunAnchor


ROOT = Path(__file__).resolve().parents[2]
SCHEDULE = ROOT / "batches/B098_action_memory_20261110/records/m05_execution_schedule_v1.json"
SCHEDULE_SHA256 = "d8c936a2ad8e66976037ac31c9c36ef9435b119f2edcfe8bcc73d00b25525b6e"
_ID = re.compile(r"[A-Za-z0-9_-]+\Z")
_HASH = re.compile(r"[0-9a-f]{64}\Z")


def _pairs(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def _float(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("nonfinite JSON number")
    return number


def _json(raw):
    def invalid(_):
        raise ValueError("nonfinite JSON number")
    return json.loads(raw.decode("utf-8"), object_pairs_hook=_pairs, parse_float=_float, parse_constant=invalid)


def _plain(value):
    if is_dataclass(value):
        return {item.name: _plain(getattr(value, item.name)) for item in fields(value)}
    if isinstance(value, Mapping):
        if any(not isinstance(key, str) for key in value):
            raise ValueError("JSON object keys must be strings")
        return {key: _plain(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [_plain(item) for item in value]
    return value


def _canonical(value):
    return json.dumps(_plain(value), ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"), allow_nan=False).encode("utf-8")


def _path(value, *, existing=False):
    if not isinstance(value, (str, Path)):
        raise ValueError("path must be text")
    path = Path(value)
    if not path.is_absolute():
        raise ValueError("path must be absolute")
    resolved = path.resolve(strict=existing)
    if resolved != path:
        raise ValueError("path must be canonical and not redirected")
    return resolved


def _fields(value, expected, label):
    if not isinstance(value, dict) or set(value) != set(expected):
        raise ValueError(label + " fields invalid")


def _digest(value):
    if not isinstance(value, str) or not _HASH.fullmatch(value):
        raise ValueError("invalid SHA-256")
    return value


def _read_verified(path, expected):
    """Read and hash the same open file; preflight is not an OS isolation proof."""
    _digest(expected)
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        raw = stream.read()
        after = os.fstat(stream.fileno())
    identity = lambda stat: (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns)
    if identity(before) != identity(after) or len(raw) != before.st_size:
        raise ValueError("file changed during read")
    if sha256(raw).hexdigest() != expected:
        raise ValueError("file SHA-256 mismatch")
    return raw


def preflight(*, config_path, output_root, plan_id, execution_registry, execution_registry_sha256):
    """Check an externally bound plan and assemble only; do not connect or create outputs."""
    config_path = _path(config_path, existing=True)
    output_root = _path(output_root)
    execution_registry = _path(execution_registry, existing=True)
    if not isinstance(plan_id, str) or not _ID.fullmatch(plan_id):
        raise ValueError("invalid plan ID")
    if output_root.exists() or config_path.is_relative_to(output_root) or execution_registry.is_relative_to(output_root):
        raise ValueError("output must be new and inputs must be external")
    registry_raw = _read_verified(execution_registry, execution_registry_sha256)
    registry = _json(registry_raw)
    if registry_raw != _canonical(registry):
        raise ValueError("client execution registry must use canonical JSON")
    expected = ("schema_version", "plan_id", "schedule_sha256", "run_id", "episode_id", "episode_attempt_id",
                "config", "source_manifest", "output_root", "trace_root", "capture_root", "run_spec_sha256",
                "capture_anchor")
    _fields(registry, expected, "client execution registry")
    if (registry["schema_version"] != "m05.client_execution_registry.v1" or registry["plan_id"] != plan_id
            or registry["schedule_sha256"] != SCHEDULE_SHA256):
        raise ValueError("client plan or schedule mismatch")
    for key in ("run_id", "episode_id", "episode_attempt_id"):
        if not isinstance(registry[key], str) or not _ID.fullmatch(registry[key]):
            raise ValueError("invalid " + key)
    if (_path(registry["output_root"]) != output_root or _path(registry["trace_root"]) != output_root / "main"
            or _path(registry["capture_root"]) != output_root / "capture"):
        raise ValueError("client output roots mismatch")
    if (output_root / "main").exists() or (output_root / "capture").exists():
        raise ValueError("client output already exists")

    config_ref, source_ref = registry["config"], registry["source_manifest"]
    for ref, label in ((config_ref, "config"), (source_ref, "source manifest")):
        _fields(ref, ("path", "sha256"), label)
    if _path(config_ref["path"], existing=True) != config_path:
        raise ValueError("registered configuration path mismatch")
    source_path = _path(source_ref["path"], existing=True)
    if source_path.is_relative_to(output_root):
        raise ValueError("source manifest must be external")
    config_raw = _read_verified(config_path, config_ref["sha256"])
    config = _json(config_raw)
    source = _json(_read_verified(source_path, source_ref["sha256"]))
    if not isinstance(source, dict) or not isinstance(config, dict):
        raise ValueError("configuration and source manifest must be objects")
    if config.get("carla_quality") != "Epic" or config.get("resources", {}).get("degraded_visual_audit") is not False:
        raise ValueError("M05 requires registered Epic rendering")

    spec = load_run_spec_bytes(config_raw, config_path=config_path)
    if len(spec.episodes) != 1 or spec.episodes[0]["episode_id"] != registry["episode_id"]:
        raise ValueError("episode differs from execution registry")
    schedule = _json(_read_verified(SCHEDULE, SCHEDULE_SHA256))
    trials = [trial for trial in schedule["trials"] if trial["episode_id"] == registry["episode_id"]]
    if len(trials) != 1 or trials[0]["seed"] != spec.episodes[0]["seed"]:
        raise ValueError("episode or seed not in frozen schedule")
    actors = [actor for actor in spec.scene.actors if actor.behavior.get("kind") == "pure_visual_role"]
    if len(actors) != 1:
        raise ValueError("M05 requires one pure visual role")
    model = actors[0].behavior["pure_visual_model"]
    group = trials[0]["group"]
    if group in ("A", "B", "C", "D", "E", "F"):
        valid_group = model["memory_mode"] == "m05" and model.get("m05_arm") == group
    else:
        valid_group = group in ("historical_none", "historical_recent") and model["memory_mode"] == group.removeprefix("historical_")
    if not valid_group:
        raise ValueError("role group differs from frozen schedule")
    one = replace(spec, resources=dict(spec.resources, output=str(output_root / "main")), source_manifest=source)
    actual_spec = _plain(one)
    spec_sha = sha256(_canonical(actual_spec)).hexdigest()
    if spec_sha != _digest(registry["run_spec_sha256"]):
        raise ValueError("resolved RunSpec differs from execution registry")

    anchor = registry["capture_anchor"]
    _fields(anchor, ("schema_version", "plan_id", "registry_path", "registry_sha256"), "capture anchor")
    if anchor["schema_version"] != "capture_run_anchor.v1" or anchor["plan_id"] != plan_id:
        raise ValueError("capture anchor mismatch")
    capture_registry_path = _path(anchor["registry_path"], existing=True)
    if capture_registry_path.is_relative_to(output_root):
        raise ValueError("capture registry must be external")
    captured_raw = _read_verified(capture_registry_path, anchor["registry_sha256"])
    captured = _json(captured_raw)
    if captured_raw != _canonical(captured):
        raise ValueError("capture registry must use canonical JSON")
    scope = ("plan_id", "run_id", "episode_id", "episode_attempt_id")
    if (not isinstance(captured, dict) or captured.get("schema_version") != "capture_run_registry.v2"
            or any(captured.get(key) != registry[key] for key in scope)
            or captured.get("run_spec_sha256") != spec_sha
            or sha256(_canonical(captured.get("run_spec"))).hexdigest() != spec_sha
            or captured.get("trace_root") != str(output_root / "main")
            or captured.get("capture_root") != str(output_root / "capture")):
        raise ValueError("capture registry differs from client plan")

    components = assemble(one)
    components.capture_anchor = CaptureRunAnchor(**anchor)
    if components.simulator.client is not None or components.simulator.role_models or output_root.exists():
        raise RuntimeError("preflight unexpectedly started runtime or created output")
    return {"status": "preflight_passed", "dispatch_ready": False, "plan_id": plan_id,
            "run_id": registry["run_id"], "episode_id": registry["episode_id"],
            "episode_attempt_id": registry["episode_attempt_id"], "group": group,
            "run_spec_sha256": spec_sha, "config_sha256": config_ref["sha256"],
            "capture_registry_sha256": anchor["registry_sha256"],
            "scope": "CPU configuration and partial registry checks only; trusted loader, capture binding and runtime pending"}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--plan-id", required=True)
    parser.add_argument("--execution-registry", required=True, type=Path)
    parser.add_argument("--execution-registry-sha256", required=True)
    parser.add_argument("--preflight", action="store_true")
    args = parser.parse_args(argv)
    if not args.preflight:
        raise RuntimeError("M05 physical execution is not yet implemented")
    result = preflight(config_path=args.config, output_root=args.out, plan_id=args.plan_id,
                       execution_registry=args.execution_registry,
                       execution_registry_sha256=args.execution_registry_sha256)
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
