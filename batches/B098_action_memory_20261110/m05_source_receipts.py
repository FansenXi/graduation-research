"""Collect M05 client source-load events for a CPU diagnostic receipt.

The caller supplies authenticated scope, manifest, process and root identities.
This module checks their consistency; it does not authenticate the caller or
prove that the client process has stopped importing modules.
"""

import hashlib
import json
import keyword
import math
import re
import threading


_ID = re.compile(r"[A-Za-z0-9_-]+\Z")
_SHA = re.compile(r"[0-9a-f]{64}\Z")
_ROOTS = frozenset(("trajectory_game", "m05_client", "m05_verified_loader", "m05_source_port", "m05_source_receipts"))
_SCOPE_FIELDS = frozenset((
    "schema_version", "plan_id", "run_id", "episode_id", "episode_attempt_id",
    "execution_registry_sha256", "manifest_sha256", "core_sha256", "wrapper_sha256",
    "bootstrap_sha256", "source_root_id",
))
_EVENT_FIELDS = frozenset((
    "schema_version", "scope", "sequence", "module", "relative_path", "sha256",
    "nbytes", "is_package", "pid", "identity",
))
_MAX_SOURCE_BYTES = 16 * 1024 * 1024
_MAX_RECEIPT_BYTES = 16 * 1024 * 1024


def _json_copy(value):
    """Detach JSON data without coercing keys, tuples, or non-finite values."""
    active = set()

    def check(item):
        if item is None or type(item) in (str, bool, int):
            return
        if type(item) is float:
            if not math.isfinite(item):
                raise ValueError("non-finite JSON value")
            return
        if type(item) not in (dict, list):
            raise ValueError("value must contain only JSON data")
        marker = id(item)
        if marker in active:
            raise ValueError("cyclic JSON value")
        active.add(marker)
        try:
            if type(item) is dict:
                if any(type(key) is not str for key in item):
                    raise ValueError("JSON keys must be strings")
                for child in item.values():
                    check(child)
            else:
                for child in item:
                    check(child)
        finally:
            active.remove(marker)

    check(value)
    return json.loads(json.dumps(value, ensure_ascii=False, allow_nan=False))


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"), allow_nan=False).encode("utf-8")


def _pairs(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("duplicate manifest key")
        result[key] = value
    return result


def _invalid_constant(_value):
    raise ValueError("non-finite manifest number")


def _identity(value):
    if (type(value) is not dict or set(value) != {"kind", "device", "file"}
            or value["kind"] != "posix_dev_ino"
            or type(value["device"]) is not int or value["device"] < 0
            or type(value["file"]) is not int or value["file"] < 0):
        raise ValueError("invalid Linux file identity")
    return dict(value)


def _scope_copy(value):
    value = _json_copy(value)
    if type(value) is not dict or set(value) != _SCOPE_FIELDS or value["schema_version"] != "m05.client_source_scope.v1":
        raise ValueError("invalid client source scope")
    for name in ("plan_id", "run_id", "episode_id", "episode_attempt_id", "source_root_id"):
        if type(value[name]) is not str or not _ID.fullmatch(value[name]):
            raise ValueError("invalid scope identifier: " + name)
    for name in ("execution_registry_sha256", "manifest_sha256", "core_sha256", "wrapper_sha256", "bootstrap_sha256"):
        if type(value[name]) is not str or not _SHA.fullmatch(value[name]):
            raise ValueError("invalid scope digest: " + name)
    return value


def _manifest_entries(raw, digest):
    if type(raw) is not bytes:
        raise TypeError("source manifest must be immutable bytes")
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("source manifest SHA-256 mismatch")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=_pairs, parse_constant=_invalid_constant)
    if raw != _canonical(value):
        raise ValueError("source manifest must be canonical JSON")
    if (type(value) is not dict or set(value) != {"schema_version", "modules"}
            or value["schema_version"] != "m05.project_source_manifest.v1"
            or type(value["modules"]) is not list):
        raise ValueError("invalid source manifest")
    entries, paths = {}, set()
    for entry in value["modules"]:
        if type(entry) is not dict or set(entry) != {"module", "relative_path", "sha256", "is_package"}:
            raise ValueError("invalid source manifest entry")
        name, path = entry["module"], entry["relative_path"]
        if type(name) is not str or not name:
            raise ValueError("invalid module name")
        parts = name.split(".")
        if (parts[0] not in _ROOTS or any(not part.isidentifier() or keyword.iskeyword(part)
                                          or part == "__init__" for part in parts)):
            raise ValueError("invalid module name")
        if (type(path) is not str or not path or any(char in path for char in ("\\", ":", "\x00"))
                or any(part in ("", ".", "..") for part in path.split("/"))):
            raise ValueError("invalid source path")
        if (type(entry["sha256"]) is not str or not _SHA.fullmatch(entry["sha256"])
                or type(entry["is_package"]) is not bool or name in entries or path in paths):
            raise ValueError("invalid or duplicate source entry")
        entries[name] = dict(entry)
        paths.add(path)
    if list(entries) != sorted(entries):
        raise ValueError("source manifest modules are not sorted")
    if (entries.get("trajectory_game", {}).get("is_package") is not True
            or entries.get("m05_client", {}).get("is_package") is not False):
        raise ValueError("source manifest lacks the client or project package")
    for name in entries:
        parts = name.split(".")
        for length in range(1, len(parts)):
            if entries.get(".".join(parts[:length]), {}).get("is_package") is not True:
                raise ValueError("source manifest lacks a parent package")
    return entries


class ClientSourceLoadLedger:
    """Collect detached events in any arrival order and seal a diagnostic record."""

    def __init__(self, scope, manifest_bytes, process_id, root_identity):
        self._scope = _scope_copy(scope)
        self._entries = _manifest_entries(manifest_bytes, self._scope["manifest_sha256"])
        if type(process_id) is not int or process_id <= 0:
            raise ValueError("invalid client process ID")
        self._process_id = process_id
        self._root_identity = _identity(root_identity)
        self._events = {}
        self._modules = set()
        self._files = set()
        self._state = "active"
        self._lock = threading.Lock()

    def _require_active(self):
        if self._state != "active":
            raise RuntimeError("source load ledger is " + self._state)

    def record(self, event):
        with self._lock:
            self._require_active()
            try:
                event = _json_copy(event)
                if (type(event) is not dict or set(event) != _EVENT_FIELDS
                        or event["schema_version"] != "m05.client_source_load.v1"
                        or event["scope"] != self._scope):
                    raise ValueError("source event schema or scope differs")
                sequence, name = event["sequence"], event["module"]
                if (type(sequence) is not int or not 0 <= sequence < len(self._entries)
                        or type(name) is not str or name not in self._entries):
                    raise ValueError("source event sequence or module is invalid")
                entry = self._entries[name]
                if (event["relative_path"] != entry["relative_path"] or event["sha256"] != entry["sha256"]
                        or type(event["is_package"]) is not bool or event["is_package"] != entry["is_package"]
                        or type(event["nbytes"]) is not int or not 0 <= event["nbytes"] <= _MAX_SOURCE_BYTES
                        or type(event["pid"]) is not int or event["pid"] != self._process_id):
                    raise ValueError("source event differs from registered module or process")
                identity = event["identity"]
                if (type(identity) is not dict or set(identity) != {"root_id", "relative_path", "file_identity", "root_identity"}
                        or identity["root_id"] != self._scope["source_root_id"]
                        or identity["relative_path"] != entry["relative_path"]
                        or _identity(identity["root_identity"]) != self._root_identity):
                    raise ValueError("source event root or path differs")
                file_identity = _identity(identity["file_identity"])
                file_key = (file_identity["device"], file_identity["file"])
                root_key = (self._root_identity["device"], self._root_identity["file"])
                if sequence in self._events or name in self._modules or file_key in self._files or file_key == root_key:
                    raise ValueError("source event sequence, module or file identity is duplicated")
                self._events[sequence] = event
                self._modules.add(name)
                self._files.add(file_key)
            except BaseException:
                self._state = "failed"
                raise
    def seal(self, expected_count, required_modules):
        with self._lock:
            self._require_active()
            try:
                if (type(expected_count) is not int or not 1 <= expected_count <= len(self._entries)
                        or set(self._events) != set(range(expected_count))):
                    raise ValueError("source event count or sequence differs")
                if (type(required_modules) not in (list, tuple)
                        or any(type(name) is not str for name in required_modules)
                        or len(set(required_modules)) != len(required_modules)):
                    raise ValueError("invalid required source modules")
                required = set(required_modules)
                if (not {"m05_client", "trajectory_game"} <= required
                        or not required <= set(self._entries) or not required <= self._modules):
                    raise ValueError("required source modules are missing")
                receipt = {
                    "schema_version": "m05.client_source_load_receipt.v1",
                    "status": "diagnostic",
                    "scope": self._scope,
                    "pid": self._process_id,
                    "root_identity": self._root_identity,
                    "event_count": expected_count,
                    "required_modules": sorted(required),
                    "events": [self._events[index] for index in range(expected_count)],
                }
                result = _canonical(receipt)
                self._state = "sealed"
                return result
            except BaseException:
                self._state = "failed"
                raise


def verify_client_source_receipt(receipt_bytes, *, expected_receipt_sha256, scope, manifest_bytes,
                                 process_id, root_identity, expected_count, required_modules):
    """Recheck receipt bytes against externally supplied diagnostic expectations."""
    if type(receipt_bytes) is not bytes:
        raise TypeError("source load receipt must be immutable bytes")
    if len(receipt_bytes) > _MAX_RECEIPT_BYTES:
        raise ValueError("source load receipt exceeds byte limit")
    if type(expected_receipt_sha256) is not str or not _SHA.fullmatch(expected_receipt_sha256):
        raise ValueError("invalid expected source receipt SHA-256")
    actual_sha256 = hashlib.sha256(receipt_bytes).hexdigest()
    if actual_sha256 != expected_receipt_sha256:
        raise ValueError("source load receipt SHA-256 mismatch")
    receipt = json.loads(receipt_bytes.decode("utf-8"), object_pairs_hook=_pairs,
                         parse_constant=_invalid_constant)
    if receipt_bytes != _canonical(receipt):
        raise ValueError("source load receipt must be canonical JSON")
    fields = {"schema_version", "status", "scope", "pid", "root_identity", "event_count",
              "required_modules", "events"}
    if (type(receipt) is not dict or set(receipt) != fields
            or receipt["schema_version"] != "m05.client_source_load_receipt.v1"
            or receipt["status"] != "diagnostic" or type(receipt["events"]) is not list):
        raise ValueError("invalid source load receipt")
    ledger = ClientSourceLoadLedger(scope, manifest_bytes, process_id, root_identity)
    for event in receipt["events"]:
        ledger.record(event)
    if ledger.seal(expected_count, required_modules) != receipt_bytes:
        raise ValueError("source load receipt differs from external expectations")
    return {"status": "diagnostic_verified", "receipt_sha256": actual_sha256,
            "event_count": expected_count, "formal_source_authenticated": False}
