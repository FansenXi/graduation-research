"""Load registered project modules from the bytes verified by a trusted port.

The caller authenticates this file before executing it, and supplies both the
manifest and the file-reading port.  This module does not authenticate either.
"""

import hashlib
import importlib.abc
import importlib.util
import json
import keyword
import math
import os
import sys
import threading


def _module_name(value):
    if not isinstance(value, str) or not value:
        raise ValueError("module name must be a nonempty string")
    parts = value.split(".")
    if any(not part.isidentifier() or keyword.iskeyword(part) or part == "__init__" for part in parts):
        raise ValueError("invalid module name: " + value)
    return parts


def _relative_path(value):
    if not isinstance(value, str) or not value or any(char in value for char in ("\\", ":", "\x00")):
        raise ValueError("invalid source relative path")
    if any(part in ("", ".", "..") for part in value.split("/")):
        raise ValueError("invalid source relative path")
    return value


def _json_copy(value):
    """Detach finite JSON metadata without silently converting mapping keys."""
    seen = set()

    def validate(item):
        if item is None or type(item) in (str, bool, int):
            return
        if type(item) is float:
            if not math.isfinite(item):
                raise ValueError("identity contains a non-finite number")
            return
        if type(item) not in (dict, list):
            raise ValueError("identity must contain JSON values")
        marker = id(item)
        if marker in seen:
            raise ValueError("identity contains a cycle")
        seen.add(marker)
        try:
            if isinstance(item, dict):
                if any(type(key) is not str for key in item):
                    raise ValueError("identity keys must be strings")
                for child in item.values():
                    validate(child)
            else:
                for child in item:
                    validate(child)
        finally:
            seen.remove(marker)

    validate(value)
    return json.loads(json.dumps(value, ensure_ascii=False, allow_nan=False))


class VerifiedSourceLoader(importlib.abc.MetaPathFinder):
    """Install a finder for an externally registered project namespace."""

    def __init__(self, manifest, read_source, *, project_roots, source_root, on_loaded=None):
        if not callable(read_source) or (on_loaded is not None and not callable(on_loaded)):
            raise TypeError("source port and optional callback must be callable")
        if isinstance(project_roots, (str, bytes)):
            raise ValueError("project_roots must be an iterable of top-level names")
        roots = tuple(project_roots)
        if not roots or len(set(roots)) != len(roots):
            raise ValueError("project_roots must be nonempty and unique")
        for root in roots:
            if len(_module_name(root)) != 1:
                raise ValueError("project roots must be top-level names")
        root_path = os.fspath(source_root)
        if not isinstance(root_path, str) or not os.path.isabs(root_path) or os.path.normpath(root_path) != root_path or "\x00" in root_path:
            raise ValueError("source_root must be an absolute canonical path")

        entries = {}
        paths = set()
        for raw in manifest:
            if not isinstance(raw, dict) or set(raw) != {"module", "relative_path", "sha256", "is_package"}:
                raise ValueError("manifest entry has invalid fields")
            name = raw["module"]
            parts = _module_name(name)
            path = _relative_path(raw["relative_path"])
            digest = raw["sha256"]
            if parts[0] not in roots:
                raise ValueError("manifest module is outside project_roots")
            if type(raw["is_package"]) is not bool:
                raise ValueError("is_package must be a boolean")
            if not isinstance(digest, str) or len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
                raise ValueError("source SHA-256 must be lowercase hexadecimal")
            if name in entries or path in paths:
                raise ValueError("manifest module names and paths must be unique")
            entries[name] = {"module": name, "relative_path": path, "sha256": digest, "is_package": raw["is_package"]}
            paths.add(path)
        if not entries:
            raise ValueError("manifest must not be empty")
        for name in entries:
            parts = name.split(".")
            for length in range(1, len(parts)):
                parent = entries.get(".".join(parts[:length]))
                if parent is None or not parent["is_package"]:
                    raise ValueError("every parent must be a registered package")

        self._entries = entries
        self._roots = frozenset(roots)
        self._verified_source_loader_roots = tuple(roots)
        self._source_root = root_path
        self._read_source = read_source
        self._on_loaded = on_loaded
        self._lock = threading.RLock()
        self._state = "new"
        self._executing = set()
        self._loaded = {}

    def _protected(self, name):
        return isinstance(name, str) and name.split(".", 1)[0] in self._roots

    def _require_active(self):
        if self._state != "active":
            raise RuntimeError("verified source loader is " + self._state)

    def install(self):
        with self._lock:
            if self._state != "new":
                raise RuntimeError("verified source loader cannot be installed again")
            if any(self._protected(name) for name in tuple(sys.modules)):
                raise RuntimeError("project namespace was loaded before verification")
            for finder in sys.meta_path:
                other_roots = getattr(finder, "_verified_source_loader_roots", ())
                if self._roots.intersection(other_roots):
                    raise RuntimeError("project namespace already has a verified loader")
            sys.meta_path.insert(0, self)
            self._state = "active"

    def find_spec(self, fullname, path=None, target=None):
        if not self._protected(fullname):
            return None
        with self._lock:
            self._require_active()
            if target is not None:
                raise ImportError("reloading protected project modules is not supported", name=fullname)
            entry = self._entries.get(fullname)
            if entry is None:
                raise ModuleNotFoundError("project module is not registered: " + fullname, name=fullname)
            origin = os.path.join(self._source_root, *entry["relative_path"].split("/"))
            module_loader = _ProjectModuleLoader(self, entry, origin)
            spec = importlib.util.spec_from_loader(fullname, module_loader, origin=origin, is_package=entry["is_package"])
            spec.has_location = True
            return spec

    def _execute(self, module, entry, origin, module_loader):
        name = entry["module"]
        with self._lock:
            self._require_active()
            if name in self._executing or name in self._loaded:
                raise RuntimeError("project module was already loaded")
            self._executing.add(name)
        try:
            raw, identity = self._read_source(entry["relative_path"], entry["sha256"])
            if type(raw) is not bytes:
                raise TypeError("source port must return immutable bytes")
            if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
                raise ValueError("source bytes do not match manifest: " + name)
            identity = _json_copy(identity)
            if not isinstance(identity, dict) or not isinstance(identity.get("root_id"), str) or not identity["root_id"]:
                raise ValueError("source identity requires root_id")
            if identity.get("relative_path") != entry["relative_path"]:
                raise ValueError("source identity path does not match manifest")
            file_identity = identity.get("file_identity")
            if file_identity is None or isinstance(file_identity, bool) or file_identity == "" or file_identity == {} or file_identity == []:
                raise ValueError("source identity requires file_identity")
            spec = module.__spec__
            code = compile(raw, origin, "exec", dont_inherit=True)
            exec(code, module.__dict__)
            snapshot = {"module": module, "loader": module_loader, "spec": spec, "origin": origin, "is_package": entry["is_package"]}
            self._check_module(name, snapshot)
            event = {"module": name, "relative_path": entry["relative_path"], "sha256": entry["sha256"],
                     "nbytes": len(raw), "is_package": entry["is_package"], "pid": os.getpid(), "identity": identity}
            if self._on_loaded is not None:
                self._on_loaded(_json_copy(event))
            self._check_module(name, snapshot)
            with self._lock:
                self._require_active()
                self._loaded[name] = snapshot
        except BaseException:
            with self._lock:
                self._state = "failed"
            raise
        finally:
            with self._lock:
                self._executing.discard(name)

    @staticmethod
    def _check_module(name, snapshot):
        module, loader, spec = snapshot["module"], snapshot["loader"], snapshot["spec"]
        package_name = name if snapshot["is_package"] else name.rpartition(".")[0]
        if (sys.modules.get(name) is not module or module.__dict__.get("__name__") != name
                or module.__dict__.get("__package__") != package_name
                or module.__dict__.get("__loader__") is not loader
                or module.__dict__.get("__spec__") is not spec or module.__dict__.get("__file__") != snapshot["origin"]
                or spec.name != name or spec.parent != package_name or spec.loader is not loader
                or spec.origin != snapshot["origin"] or not spec.has_location):
            raise RuntimeError("project module binding changed: " + name)
        if snapshot["is_package"]:
            if spec.submodule_search_locations != [] or module.__dict__.get("__path__") is not spec.submodule_search_locations:
                raise RuntimeError("project package search path changed: " + name)
        elif spec.submodule_search_locations is not None:
            raise RuntimeError("project module became a package: " + name)

    def verify_bindings(self):
        with self._lock:
            self._require_active()
            if not sys.meta_path or sys.meta_path[0] is not self:
                raise RuntimeError("verified source finder is no longer first")
            if self._executing:
                raise RuntimeError("project imports are still executing")
            present = {name for name in tuple(sys.modules) if self._protected(name)}
            if present != set(self._loaded):
                raise RuntimeError("project namespace contains unverified or missing modules")
            for name, snapshot in self._loaded.items():
                self._check_module(name, snapshot)
                parent_name, separator, child_name = name.rpartition(".")
                if separator:
                    parent = self._loaded.get(parent_name)
                    if parent is None or parent["module"].__dict__.get(child_name) is not snapshot["module"]:
                        raise RuntimeError("project parent package binding changed: " + name)

    def close(self):
        with self._lock:
            if self._executing:
                raise RuntimeError("cannot close while project imports are executing")
            sys.meta_path[:] = [finder for finder in sys.meta_path if finder is not self]
            self._state = "closed"


class _ProjectModuleLoader(importlib.abc.Loader):
    def __init__(self, owner, entry, origin):
        self._owner = owner
        self._entry = entry
        self._origin = origin

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        self._owner._execute(module, self._entry, self._origin, self)
