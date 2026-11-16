"""Linux source-file port for an externally registered M05 project root."""

import hashlib
import os
import re
import stat
import sys
import threading


_HASH = re.compile(r"[0-9a-f]{64}\Z")
_ID = re.compile(r"[A-Za-z0-9_-]+\Z")
_MAX_SOURCE_BYTES = 16 * 1024 * 1024


def _identity(info):
    return {"kind": "posix_dev_ino", "device": info.st_dev, "file": info.st_ino}


def _metadata(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _relative_parts(path):
    if not isinstance(path, str) or not path or any(char in path for char in ("\\", ":", "\x00")):
        raise ValueError("invalid source relative path")
    parts = path.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError("invalid source relative path")
    return parts


class LinuxSourcePort:
    """Read project files from the same externally identified directory object."""

    def __init__(self, source_root, root_id, expected_root_identity):
        if (not sys.platform.startswith("linux") or os.open not in os.supports_dir_fd
                or any(not hasattr(os, name) for name in ("O_DIRECTORY", "O_NOFOLLOW", "O_CLOEXEC", "O_NONBLOCK"))):
            raise RuntimeError("Linux directory-relative source access is required")
        root = os.fspath(source_root)
        if (not isinstance(root, str) or not root.startswith("/") or root.startswith("//")
                or os.path.normpath(root) != root or "\x00" in root):
            raise ValueError("source root must be a canonical absolute Linux path")
        if not isinstance(root_id, str) or not _ID.fullmatch(root_id):
            raise ValueError("invalid source root ID")
        if (not isinstance(expected_root_identity, dict)
                or set(expected_root_identity) != {"kind", "device", "file"}
                or expected_root_identity["kind"] != "posix_dev_ino"
                or type(expected_root_identity["device"]) is not int or expected_root_identity["device"] < 0
                or type(expected_root_identity["file"]) is not int or expected_root_identity["file"] < 0):
            raise ValueError("invalid expected source root identity")
        self._root = root
        self._root_id = root_id
        self._expected_root = dict(expected_root_identity)
        self._lock = threading.RLock()
        self._seen = {}
        self._state = "new"
        self._root_fd = self._open_absolute_directory(root)
        try:
            if _identity(os.fstat(self._root_fd)) != self._expected_root:
                raise ValueError("source root identity differs from registration")
            self._state = "active"
        except BaseException:
            os.close(self._root_fd)
            raise

    @staticmethod
    def _open_absolute_directory(path):
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        current = os.open("/", flags)
        try:
            for part in path.split("/")[1:]:
                if not part:
                    continue
                following = os.open(part, flags, dir_fd=current)
                os.close(current)
                current = following
            return current
        except BaseException:
            os.close(current)
            raise

    def _open_relative_file(self, parts):
        directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        file_flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
        current = os.dup(self._root_fd)
        try:
            for part in parts[:-1]:
                following = os.open(part, directory_flags, dir_fd=current)
                os.close(current)
                current = following
            return os.open(parts[-1], file_flags, dir_fd=current)
        finally:
            os.close(current)

    def _require_active(self):
        if self._state != "active":
            raise RuntimeError("source port is " + self._state)

    def _verify_root(self):
        if _identity(os.fstat(self._root_fd)) != self._expected_root:
            raise ValueError("held source root identity changed")
        opened = self._open_absolute_directory(self._root)
        try:
            if _identity(os.fstat(opened)) != self._expected_root:
                raise ValueError("registered source root path changed")
        finally:
            os.close(opened)

    def verify_root(self):
        with self._lock:
            self._require_active()
            try:
                self._verify_root()
            except BaseException:
                self._state = "failed"
                raise

    def read_source(self, relative_path, expected_sha256):
        with self._lock:
            self._require_active()
            try:
                parts = _relative_parts(relative_path)
                if not isinstance(expected_sha256, str) or not _HASH.fullmatch(expected_sha256):
                    raise ValueError("invalid source SHA-256")
                self._verify_root()
                source_fd = self._open_relative_file(parts)
                try:
                    before = os.fstat(source_fd)
                    if not stat.S_ISREG(before.st_mode) or before.st_size > _MAX_SOURCE_BYTES:
                        raise ValueError("source must be a bounded regular file")
                    alias = (before.st_dev, before.st_ino)
                    previous = self._seen.get(alias)
                    if previous is not None and previous != relative_path:
                        raise ValueError("two registered paths name the same source file")
                    chunks = []
                    total = 0
                    while True:
                        chunk = os.read(source_fd, min(1024 * 1024, _MAX_SOURCE_BYTES + 1 - total))
                        if not chunk:
                            break
                        chunks.append(chunk)
                        total += len(chunk)
                        if total > _MAX_SOURCE_BYTES:
                            raise ValueError("source exceeds byte limit")
                    after = os.fstat(source_fd)
                    if _metadata(before) != _metadata(after) or total != before.st_size:
                        raise ValueError("source file changed during reading")
                    raw = b"".join(chunks)
                    if hashlib.sha256(raw).hexdigest() != expected_sha256:
                        raise ValueError("source SHA-256 differs from registration")
                    again_fd = self._open_relative_file(parts)
                    try:
                        if _metadata(os.fstat(again_fd)) != _metadata(after):
                            raise ValueError("source path no longer names the read file")
                    finally:
                        os.close(again_fd)
                finally:
                    os.close(source_fd)
                self._verify_root()
                identity = _identity(after)
                self._seen[alias] = relative_path
                return raw, {"root_id": self._root_id, "relative_path": relative_path,
                             "file_identity": identity, "root_identity": dict(self._expected_root)}
            except BaseException:
                self._state = "failed"
                raise

    def close(self):
        with self._lock:
            if self._state != "closed":
                os.close(self._root_fd)
                self._state = "closed"
