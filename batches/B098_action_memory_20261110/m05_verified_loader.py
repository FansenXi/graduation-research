"""Bind M05 client imports to a separately authenticated source plan.

The trusted bootstrap executes this file from its verified bytes and supplies
the authenticated scope and source port. This bridge does not establish that
bootstrap's identity or implement the source file handle policy.
"""

import hashlib
import importlib
import json
import math
import re
import threading


_ID = re.compile(r"[A-Za-z0-9_-]+\Z")
_SHA256 = re.compile(r"[0-9a-f]{64}\Z")
_SCOPE_FIELDS = {
    "schema_version", "plan_id", "run_id", "episode_id", "episode_attempt_id",
    "execution_registry_sha256", "manifest_sha256", "core_sha256",
    "wrapper_sha256", "bootstrap_sha256", "source_root_id",
}
_ROOTS = ("trajectory_game", "m05_client", "m05_verified_loader", "m05_source_port", "m05_source_receipts")


def _pairs(items):
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def _finite_float(value):
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("non-finite JSON value")
    return result


def _invalid_constant(value):
    raise ValueError("non-finite JSON value")


def _manifest(raw):
    if type(raw) is not bytes:
        raise TypeError("manifest must be immutable bytes")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=_pairs,
                       parse_float=_finite_float, parse_constant=_invalid_constant)
    canonical = json.dumps(value, ensure_ascii=False, sort_keys=True,
                           separators=(",", ":"), allow_nan=False).encode("utf-8")
    if raw != canonical:
        raise ValueError("source manifest must be canonical JSON")
    if (not isinstance(value, dict) or set(value) != {"schema_version", "modules"}
            or value["schema_version"] != "m05.project_source_manifest.v1"
            or not isinstance(value["modules"], list)):
        raise ValueError("invalid client source manifest")
    modules = value["modules"]
    if any(not isinstance(item, dict) or not isinstance(item.get("module"), str) for item in modules):
        raise ValueError("invalid client source manifest entries")
    if [item["module"] for item in modules] != sorted(item["module"] for item in modules):
        raise ValueError("client source manifest must be sorted by module")
    by_name = {item["module"]: item for item in modules}
    if (len(by_name) != len(modules) or by_name.get("trajectory_game", {}).get("is_package") is not True
            or by_name.get("m05_client", {}).get("is_package") is not False):
        raise ValueError("manifest must register the project package and client entry")
    return modules


def _scope(value):
    if not isinstance(value, dict) or set(value) != _SCOPE_FIELDS:
        raise ValueError("invalid client source scope")
    if value["schema_version"] != "m05.client_source_scope.v1":
        raise ValueError("invalid client source scope version")
    for key in ("plan_id", "run_id", "episode_id", "episode_attempt_id", "source_root_id"):
        if not isinstance(value[key], str) or not _ID.fullmatch(value[key]):
            raise ValueError("invalid client source scope " + key)
    for key in ("execution_registry_sha256", "manifest_sha256", "core_sha256", "wrapper_sha256", "bootstrap_sha256"):
        if not isinstance(value[key], str) or not _SHA256.fullmatch(value[key]):
            raise ValueError("invalid client source scope " + key)
    return dict(value)


class ClientLoaderSession:
    def __init__(self, loader, count_events):
        self._loader = loader
        self._count_events = count_events

    def import_client(self):
        self._loader.verify_bindings()
        client = importlib.import_module("m05_client")
        self._loader.verify_bindings()
        return client

    def verify_bindings(self):
        self._loader.verify_bindings()

    def verified_load_count(self):
        """Count emitted events after the caller has joined all import threads."""
        self._loader.verify_bindings()
        return self._count_events()

    def close(self):
        self._loader.close()


def install_client_loader(*, core_bytes, manifest_bytes, scope, source_root, read_source, on_loaded):
    """Authenticate already-read inputs and install the shared project finder."""
    scope = _scope(scope)
    if type(core_bytes) is not bytes:
        raise TypeError("loader core must be immutable bytes")
    if type(manifest_bytes) is not bytes:
        raise TypeError("manifest must be immutable bytes")
    if hashlib.sha256(core_bytes).hexdigest() != scope["core_sha256"]:
        raise ValueError("loader core SHA-256 mismatch")
    if hashlib.sha256(manifest_bytes).hexdigest() != scope["manifest_sha256"]:
        raise ValueError("source manifest SHA-256 mismatch")
    if not callable(read_source) or not callable(on_loaded):
        raise TypeError("source port and load callback must be callable")
    modules = _manifest(manifest_bytes)
    core_namespace = {"__name__": "_m05_verified_source_core", "__file__": "<m05-verified-source-core>"}
    exec(compile(core_bytes, core_namespace["__file__"], "exec", dont_inherit=True), core_namespace)

    def read_registered(relative_path, expected_sha256):
        raw, identity = read_source(relative_path, expected_sha256)
        if not isinstance(identity, dict) or identity.get("root_id") != scope["source_root_id"]:
            raise ValueError("source port returned a different root identity")
        return raw, identity

    lock = threading.Lock()
    next_sequence = 0

    def record(event):
        nonlocal next_sequence
        with lock:
            sequence = next_sequence
            next_sequence += 1
        payload = {"schema_version": "m05.client_source_load.v1", "scope": dict(scope),
                   "sequence": sequence, **event}
        on_loaded(payload)

    def count_events():
        with lock:
            return next_sequence

    loader = core_namespace["VerifiedSourceLoader"](
        modules, read_registered, project_roots=_ROOTS, source_root=source_root, on_loaded=record)
    loader.install()
    return ClientLoaderSession(loader, count_events)
