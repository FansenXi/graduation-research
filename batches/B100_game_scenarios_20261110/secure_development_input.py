"""Hold and verify explicitly authorized development sources on Windows NTFS.

The guarded input remains closed to content reads until an independent anchor
has been supplied for this live process.  Tests use newly constructed files.
"""
import ctypes
import base64
import binascii
from ctypes import wintypes
from hashlib import sha256
import json
import math
import ntpath
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess
import threading
import queue
import time
from uuid import UUID


PROTOCOL_SHA256 = "372e5fff74825b1784a8a3874a1c06bd0004bb6793f81131c6251f85d01dd1d3"
BASE = Path(__file__).resolve().parent
REGISTERED_VOLUME = "3671785064629065327"
FIXED_METADATA = {
    "manifest": (Path("D:/Grad/轨迹博弈研究/batches/B083_av2_crossings_20261105/records/av2_val_expand_v2.json"),
                 "23fb0200000001000000000000000000", "a87c5876baf2180f59f6131d419d40e40147c72172f221e4c189fee44191022e"),
    "catalog": (BASE / "results/heldout_catalog_attempt_01.json", "95d10300000006000000000000000000",
                "5864635a331b9295f285ab1bb5f51b861ae91ebcdce47e46b6ea855029ef33d8"),
    "base_protocol": (BASE / "configs/development_behavior_protocol_v1.json", "59dd0300000003000000000000000000",
                      "833b9479b23da171e6b9bc5c7c066dcdfc9041211f4c08c32b1b4265766522a0"),
    "protocol": (BASE / "configs/development_behavior_protocol_v2.json", "186f0100000003000000000000000000", PROTOCOL_SHA256),
}
MAX_METADATA_BYTES = 10 * 1024 * 1024
MAX_EVENT_BYTES = 1024 * 1024
INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value
FILE_READ_ATTRIBUTES = 0x80
GENERIC_READ = 0x80000000
GENERIC_WRITE = 0x40000000
DELETE = 0x00010000
FILE_SHARE_READ = 0x1
FILE_SHARE_WRITE = 0x2
OPEN_EXISTING = 3
CREATE_NEW = 1
FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
FILE_ATTRIBUTE_DIRECTORY = 0x10
FILE_ATTRIBUTE_REPARSE_POINT = 0x400
FSCTL_READ_FILE_USN_DATA = 0x000900EB
READ_CHUNK_BYTES = 1024 * 1024


class _FileIdInfo(ctypes.Structure):
    _fields_ = [("volume", ctypes.c_ulonglong), ("file_id", ctypes.c_ubyte * 16)]


class _BasicInfo(ctypes.Structure):
    _fields_ = [("created", ctypes.c_longlong), ("accessed", ctypes.c_longlong),
                ("written", ctypes.c_longlong), ("changed", ctypes.c_longlong), ("attributes", wintypes.DWORD)]


class _StandardInfo(ctypes.Structure):
    _fields_ = [("allocated", ctypes.c_longlong), ("size", ctypes.c_longlong), ("links", wintypes.DWORD),
                ("delete_pending", ctypes.c_ubyte), ("directory", ctypes.c_ubyte)]


class _CaseSensitiveInfo(ctypes.Structure):
    _fields_ = [("flags", wintypes.DWORD)]


class _RenameInfo(ctypes.Structure):
    _fields_ = [("replace", ctypes.c_ubyte), ("root", wintypes.HANDLE),
                ("name_bytes", wintypes.DWORD), ("name", wintypes.WCHAR * 1)]


def _sha(data):
    return sha256(data).hexdigest()


def _canonical_json(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")


def _json_object(data):
    if not isinstance(data, bytes):
        raise ValueError("input must be exact JSON bytes")
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("duplicate JSON key")
            result[key] = value
        return result
    def invalid_constant(value):
        raise ValueError("nonfinite JSON constant: " + value)
    def finite_float(value):
        result = float(value)
        if not math.isfinite(result):
            raise ValueError("nonfinite JSON number: " + value)
        return result
    result = json.loads(data.decode("utf-8"), object_pairs_hook=pairs, parse_constant=invalid_constant,
                        parse_float=finite_float)
    if type(result) is not dict:
        raise ValueError("JSON object required")
    return result


def _valid_id(value):
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except (ValueError, AttributeError):
        return False


def _valid_sha(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _valid_volume(value):
    return (type(value) is str and len(value) <= 20 and re.fullmatch(r"(?:0|[1-9][0-9]*)", value) is not None
            and int(value) <= (1 << 64) - 1)


def _valid_file_id(value):
    return (type(value) is str and re.fullmatch(r"[0-9a-f]{32}", value) is not None
            and value != "0" * 32)


def _valid_guard_identity(value):
    return (type(value) is dict and set(value) == {"pid", "creation_time", "nonce"}
            and type(value["pid"]) is int and value["pid"] > 0
            and type(value["creation_time"]) is int and value["creation_time"] > 0
            and _valid_sha(value["nonce"]))


def _same_json(left, right):
    return _canonical_json(left) == _canonical_json(right)


def _path_parts(value):
    """Return a lexical Windows drive/share and components, without resolving links."""
    text = os.fspath(value).replace("/", "\\")
    if text[:8].upper() == "\\\\?\\UNC\\":
        text = "\\\\" + text[8:]
    elif text.startswith("\\\\?\\"):
        text = text[4:]
    if not ntpath.isabs(text) or any(part in (".", "..") for part in text.split("\\")):
        raise ValueError("absolute path without dot components required")
    drive, tail = ntpath.splitdrive(ntpath.normpath(text))
    if not drive or not tail.startswith("\\"):
        raise ValueError("drive or UNC share required")
    return drive, [part for part in tail.split("\\") if part]


def _join_parts(drive, parts):
    return drive + "\\" + "\\".join(parts)


class _Windows:
    """Small checked Win32 wrapper; no path opens occur on other platforms."""
    def __init__(self):
        if os.name != "nt":
            raise RuntimeError("persistent guard requires Windows NTFS")
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        k = self.kernel
        k.CreateFileW.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                                  wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
        k.CreateFileW.restype = wintypes.HANDLE
        k.CloseHandle.argtypes, k.CloseHandle.restype = (wintypes.HANDLE,), wintypes.BOOL
        k.GetFileInformationByHandleEx.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
        k.GetFileInformationByHandleEx.restype = wintypes.BOOL
        k.GetFinalPathNameByHandleW.argtypes = (wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD)
        k.GetFinalPathNameByHandleW.restype = wintypes.DWORD
        k.GetVolumeInformationByHandleW.argtypes = (wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD),
            wintypes.LPWSTR, wintypes.DWORD)
        k.GetVolumeInformationByHandleW.restype = wintypes.BOOL
        k.GetFileType.argtypes, k.GetFileType.restype = (wintypes.HANDLE,), wintypes.DWORD
        k.ReadFile.argtypes = (wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                               ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID)
        k.ReadFile.restype = wintypes.BOOL
        k.WriteFile.argtypes = (wintypes.HANDLE, wintypes.LPCVOID, wintypes.DWORD,
                                ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID)
        k.WriteFile.restype = wintypes.BOOL
        k.FlushFileBuffers.argtypes, k.FlushFileBuffers.restype = (wintypes.HANDLE,), wintypes.BOOL
        k.SetFilePointerEx.argtypes = (wintypes.HANDLE, ctypes.c_longlong, ctypes.POINTER(ctypes.c_longlong), wintypes.DWORD)
        k.SetFilePointerEx.restype = wintypes.BOOL
        k.SetFileInformationByHandle.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
        k.SetFileInformationByHandle.restype = wintypes.BOOL
        k.PeekNamedPipe.argtypes = (wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                                    ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD),
                                    ctypes.POINTER(wintypes.DWORD))
        k.PeekNamedPipe.restype = wintypes.BOOL
        k.DeviceIoControl.argtypes = (wintypes.HANDLE, wintypes.DWORD, wintypes.LPVOID, wintypes.DWORD,
            wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID)
        k.DeviceIoControl.restype = wintypes.BOOL
        k.CompareStringOrdinal.argtypes = (wintypes.LPCWSTR, ctypes.c_int, wintypes.LPCWSTR, ctypes.c_int, wintypes.BOOL)
        k.CompareStringOrdinal.restype = ctypes.c_int
        k.GetCurrentProcess.restype = wintypes.HANDLE
        k.GetProcessId.argtypes, k.GetProcessId.restype = (wintypes.HANDLE,), wintypes.DWORD
        k.DuplicateHandle.argtypes = (wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.HANDLE),
                                      wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        k.DuplicateHandle.restype = wintypes.BOOL
        try:
            self.compare = ctypes.WinDLL("kernelbase", use_last_error=True).CompareObjectHandles
        except (OSError, AttributeError) as exc:
            raise RuntimeError("kernel object comparison unavailable") from exc
        self.compare.argtypes, self.compare.restype = (wintypes.HANDLE, wintypes.HANDLE), wintypes.BOOL
        k.GetProcessTimes.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME),
                                      ctypes.POINTER(wintypes.FILETIME), ctypes.POINTER(wintypes.FILETIME))
        k.GetProcessTimes.restype = wintypes.BOOL

    def _error(self, message):
        return OSError(ctypes.get_last_error(), message)

    def open_directory(self, path):
        handle = self.kernel.CreateFileW(path, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                         None, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, None)
        if handle == INVALID_HANDLE_VALUE:
            raise self._error("cannot hold directory")
        return handle

    def open_file(self, path):
        handle = self.kernel.CreateFileW(path, GENERIC_READ | FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
                                         None, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, None)
        if handle == INVALID_HANDLE_VALUE:
            raise self._error("cannot hold source file")
        return handle

    def create_metadata_file(self, path):
        handle = self.kernel.CreateFileW(path, GENERIC_WRITE | FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
                                         None, CREATE_NEW, FILE_FLAG_OPEN_REPARSE_POINT, None)
        if handle == INVALID_HANDLE_VALUE:
            raise self._error("cannot exclusively create metadata file")
        return handle

    def create_publication_file(self, path, renameable=False):
        access = GENERIC_READ | GENERIC_WRITE | FILE_READ_ATTRIBUTES | (DELETE if renameable else 0)
        handle = self.kernel.CreateFileW(path, access, 0, None, CREATE_NEW, FILE_FLAG_OPEN_REPARSE_POINT, None)
        if handle == INVALID_HANDLE_VALUE:
            raise self._error("cannot exclusively create publication file")
        return handle

    def rewind(self, handle):
        if not self.kernel.SetFilePointerEx(handle, 0, None, 0):
            raise self._error("cannot rewind publication file")

    def rename_no_replace(self, handle, destination):
        encoded = os.fspath(destination).encode("utf-16-le")
        size = max(ctypes.sizeof(_RenameInfo), _RenameInfo.name.offset + len(encoded) + 2)
        buffer = ctypes.create_string_buffer(size)
        info = _RenameInfo.from_buffer(buffer)
        info.replace, info.root, info.name_bytes = 0, None, len(encoded)
        ctypes.memmove(ctypes.addressof(buffer) + _RenameInfo.name.offset, encoded, len(encoded))
        if not self.kernel.SetFileInformationByHandle(handle, 3, buffer, size):
            raise self._error("cannot rename publication file without replacing")

    def pipe_available(self, stream):
        import msvcrt
        available = wintypes.DWORD()
        handle = msvcrt.get_osfhandle(stream.fileno())
        if not self.kernel.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None):
            error = ctypes.get_last_error()
            if error in (109, 232):
                return None
            raise OSError(error, "cannot inspect worker pipe")
        return int(available.value)

    def write(self, handle, data):
        offset = 0
        while offset < len(data):
            part = data[offset:offset + READ_CHUNK_BYTES]
            buffer = ctypes.create_string_buffer(part)
            written = wintypes.DWORD()
            if not self.kernel.WriteFile(handle, buffer, len(part), ctypes.byref(written), None) or not written.value:
                raise self._error("cannot write metadata file")
            offset += written.value
        if not self.kernel.FlushFileBuffers(handle):
            raise self._error("cannot flush metadata file")

    def close(self, handle):
        if not self.kernel.CloseHandle(handle):
            raise self._error("cannot close handle")

    def duplicate(self, handle):
        result = wintypes.HANDLE()
        process = self.kernel.GetCurrentProcess()
        if not self.kernel.DuplicateHandle(process, handle, process, ctypes.byref(result), 0, False, 2):
            raise self._error("cannot duplicate guard handle")
        return result.value

    def same_object(self, first, duplicate):
        if not self.compare(first, duplicate):
            raise ValueError("guard handle kernel object changed or is unavailable")

    def info(self, handle, kind, result_type):
        result = result_type()
        if not self.kernel.GetFileInformationByHandleEx(handle, kind, ctypes.byref(result), ctypes.sizeof(result)):
            raise self._error("cannot inspect handle information")
        return result

    def path(self, handle):
        length = self.kernel.GetFinalPathNameByHandleW(handle, None, 0, 0)
        if not length:
            raise self._error("cannot inspect handle path")
        buffer = ctypes.create_unicode_buffer(length + 1)
        written = self.kernel.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
        if not written or written >= len(buffer):
            raise self._error("cannot inspect handle path")
        return buffer.value

    def ordinal_equal(self, first, second, sensitive):
        result = self.kernel.CompareStringOrdinal(first, -1, second, -1, not sensitive)
        if not result:
            raise self._error("cannot compare Windows path components")
        return result == 2

    def ntfs(self, handle):
        name = ctypes.create_unicode_buffer(261)
        if not self.kernel.GetVolumeInformationByHandleW(handle, None, 0, None, None, None, name, len(name)):
            raise self._error("cannot identify source filesystem")
        if name.value != "NTFS":
            raise ValueError("source filesystem is not verified NTFS")

    def process_creation_time(self, process_handle=None):
        created, exited, kernel, user = (wintypes.FILETIME() for _ in range(4))
        handle = self.kernel.GetCurrentProcess() if process_handle is None else process_handle
        if not self.kernel.GetProcessTimes(handle, ctypes.byref(created), ctypes.byref(exited),
                                           ctypes.byref(kernel), ctypes.byref(user)):
            raise self._error("cannot identify guard process")
        return (created.dwHighDateTime << 32) | created.dwLowDateTime

    def usn(self, handle):
        output, returned = ctypes.create_string_buffer(4096), wintypes.DWORD()
        if not self.kernel.DeviceIoControl(handle, FSCTL_READ_FILE_USN_DATA, None, 0, output, len(output),
                                           ctypes.byref(returned), None):
            return {"available": False, "error": ctypes.get_last_error()}
        data = output.raw[:returned.value]
        if len(data) < 8:
            raise ValueError("truncated USN record")
        length, major, _minor = struct.unpack_from("<IHH", data)
        offset = 24 if major == 2 else 40 if major == 3 else None
        if offset is None or length > len(data) or length < offset + 8:
            raise ValueError("unsupported or truncated USN record")
        return {"available": True, "value": struct.unpack_from("<q", data, offset)[0], "major": major}

    def metadata(self, handle, directory):
        if self.kernel.GetFileType(handle) != 1:
            raise ValueError("source handle is not a disk file")
        basic = self.info(handle, 0, _BasicInfo)
        standard = self.info(handle, 1, _StandardInfo)
        identity = self.info(handle, 18, _FileIdInfo)
        if (bool(basic.attributes & FILE_ATTRIBUTE_DIRECTORY) != directory or bool(standard.directory) != directory
                or basic.attributes & FILE_ATTRIBUTE_REPARSE_POINT or standard.delete_pending):
            raise ValueError("wrong file type, reparse point or pending deletion")
        file_id = bytes(identity.file_id).hex()
        if not any(identity.file_id):
            raise ValueError("file identity unavailable")
        result = {"volume": str(identity.volume), "file_id_128": file_id, "attributes": int(basic.attributes)}
        if directory:
            case = self.info(handle, 23, _CaseSensitiveInfo)
            if case.flags not in (0, 1):
                raise ValueError("unknown directory case semantics")
            result["case_sensitive"] = bool(case.flags)
        else:
            if standard.links != 1 or standard.size < 0:
                raise ValueError("source must have one link and known size")
            result.update({"size": int(standard.size), "links": int(standard.links), "creation_time": int(basic.created),
                           "write_time": int(basic.written), "change_time": int(basic.changed), "usn": self.usn(handle)})
        return result

    def read(self, handle, size, check_live):
        parts, remaining = [], size
        while remaining:
            check_live()
            buffer = ctypes.create_string_buffer(min(READ_CHUNK_BYTES, remaining))
            count = wintypes.DWORD()
            if not self.kernel.ReadFile(handle, buffer, len(buffer), ctypes.byref(count), None):
                raise self._error("source handle read failed")
            if not count.value:
                raise ValueError("unexpected end of source file")
            parts.append(buffer.raw[:count.value])
            remaining -= count.value
        check_live()
        return b"".join(parts)


def _validate_inputs(manifest_bytes, catalog_bytes, protocol_bytes, provenance_bytes):
    if not all(isinstance(value, bytes) for value in (manifest_bytes, catalog_bytes, protocol_bytes, provenance_bytes)):
        raise ValueError("frozen input bytes required")
    if _sha(protocol_bytes) != PROTOCOL_SHA256:
        raise ValueError("development protocol SHA-256 mismatch")
    protocol = _json_object(protocol_bytes)
    if (protocol.get("source_access_policy") != "b100.development_secure_input.v2_persistent_guard"
            or protocol.get("execution_platform") != "windows_ntfs_only"):
        raise ValueError("unsupported source access protocol")
    if (_sha(manifest_bytes) != protocol.get("manifest_sha256")
            or _sha(catalog_bytes) != protocol.get("heldout_catalog_sha256")):
        raise ValueError("frozen manifest or catalog SHA-256 mismatch")
    manifest, catalog, provenance = (_json_object(value) for value in (manifest_bytes, catalog_bytes, provenance_bytes))
    entries, heldout = manifest.get("scenarios"), catalog.get("candidate_sources")
    dev_count, held_count = protocol.get("expected_source_count"), protocol.get("expected_heldout_count")
    if (type(dev_count) is not int or dev_count < 1 or type(held_count) is not int or held_count < 1
            or not isinstance(entries, list) or len(entries) != dev_count or type(manifest.get("sample_count")) is not int
            or manifest["sample_count"] != dev_count
            or not isinstance(heldout, list) or len(heldout) != held_count or catalog.get("behavior_inspected") is not False):
        raise ValueError("development or heldout source count mismatch")
    if (provenance.get("schema_version") != "b100.development_cache_provenance.v2"
            or provenance.get("manifest_sha256") != _sha(manifest_bytes)
            or provenance.get("trusted_cache_host_assumption_accepted") is not True
            or provenance.get("intervening_write_monitoring") != "unknown"
            or provenance.get("verified_by") != "center" or not isinstance(provenance.get("historical_evidence"), list)
            or not provenance["historical_evidence"] or not all(isinstance(x, str) and x for x in provenance["historical_evidence"])):
        raise ValueError("center-accepted cache and host trust assumption required")
    ids = [item.get("scenario_id") if isinstance(item, dict) else None for item in entries]
    held_ids = [item.get("source_id") if isinstance(item, dict) else None for item in heldout]
    if (not all(_valid_id(value) for value in ids + held_ids) or len(set(ids)) != len(ids)
            or len(set(held_ids)) != len(held_ids) or set(ids) & set(held_ids)):
        raise ValueError("invalid, repeated or overlapping source IDs")
    for record in entries:
        sid = record["scenario_id"]
        try:
            source = record["files"]["tracks"]
            if (not isinstance(source, dict) or source.get("relative_path") != f"val/{sid}/scenario_{sid}.parquet"
                    or type(source.get("bytes")) is not int or source["bytes"] < 0 or not _valid_sha(source.get("sha256"))):
                raise ValueError("invalid fixed source record")
        except (KeyError, TypeError) as exc:
            raise ValueError("invalid fixed source record") from exc
    return protocol, sorted(entries, key=lambda item: item["scenario_id"])


def _anchor_from_ledger(ledger_bytes):
    ledger = _json_object(ledger_bytes)
    return {"schema_version": "b100.development_access_anchor.v2", "ledger_sha256": _sha(ledger_bytes),
            "manifest_sha256": ledger["manifest_sha256"], "catalog_sha256": ledger["catalog_sha256"],
            "protocol_sha256": ledger["protocol_sha256"], "cache_provenance_sha256": ledger["cache_provenance_sha256"],
            "guard_identity": ledger["guard_identity"], "cache_root": ledger["cache_root"], "sources": ledger["sources"]}


class GuardSession:
    """Own every original source and parent handle until a checked finish/abort."""
    def __init__(self, win):
        self._win = win
        self._handles = []
        self._directories = []
        self._sources = {}
        self._ids = set()
        self._seen = set()
        self._control_is_live = None
        self._anchor_sha256 = None
        self._ledger_bytes = None
        self._identity = {"pid": os.getpid(), "creation_time": win.process_creation_time(), "nonce": secrets.token_hex(32)}
        self.state = "acquiring"

    @classmethod
    def acquire_all(cls, manifest, catalog, protocol, cache, cache_provenance):
        """Accept immutable input bytes; hold all source handles without reading content."""
        cfg, entries = _validate_inputs(manifest, catalog, protocol, cache_provenance)
        win = _Windows()
        guard = cls(win)
        try:
            drive, root_parts = _path_parts(cache)
            case_flags = []
            for count in range(len(root_parts) + 1):
                directory = guard._open_directory(drive, root_parts[:count], case_flags)
                case_flags.append(directory["metadata"]["case_sensitive"])
            root = guard._directories[-1]
            win.ntfs(root["handle"])
            root_volume = root["metadata"]["volume"]
            if any(item["metadata"]["volume"] != root_volume for item in guard._directories):
                raise ValueError("cache ancestors cross filesystem volumes")
            val = guard._open_directory(drive, root_parts + ["val"], case_flags)
            guard._common_directories = list(guard._directories)
            val_flags = case_flags + [val["metadata"]["case_sensitive"]]
            for record in entries:
                sid, spec = record["scenario_id"], record["files"]["tracks"]
                directory = guard._open_directory(drive, root_parts + ["val", sid], val_flags)
                if directory["metadata"]["volume"] != root_volume:
                    raise ValueError("source directory is on another volume")
                flags = val_flags + [directory["metadata"]["case_sensitive"]]
                parts = root_parts + ["val", sid, f"scenario_{sid}.parquet"]
                path = _join_parts(drive, parts)
                handle = win.open_file(path)
                guard._handles.append(handle)
                witness = win.duplicate(handle)
                guard._handles.append(witness)
                metadata = win.metadata(handle, False)
                guard._check_path(path, win.path(handle), flags)
                guard._register_id(metadata)
                if metadata["volume"] != root_volume or metadata["size"] != spec["bytes"]:
                    raise ValueError("source volume or recorded byte count mismatch")
                guard._sources[sid] = {"handle": handle, "witness": witness, "directory": directory, "path": path, "case_flags": flags,
                                       "metadata": metadata, "record": record}
            ledger = {"schema_version": "b100.development_identity_ledger.v2", "metadata_only": True,
                      "manifest_sha256": _sha(manifest), "catalog_sha256": _sha(catalog),
                      "protocol_sha256": _sha(protocol), "cache_provenance_sha256": _sha(cache_provenance),
                      "guard_source_on_disk_sha256": _sha(Path(__file__).read_bytes()),
                      "guard_identity": dict(guard._identity), "cache_root": {"path": root["path"], **root["metadata"]},
                      "directories": [{"path": item["path"], **item["metadata"]} for item in guard._directories],
                      "sources": [{"scenario_id": sid, "path": item["path"], **item["metadata"],
                                   "expected_sha256": item["record"]["files"]["tracks"]["sha256"]}
                                  for sid, item in guard._sources.items()]}
            guard._ledger_bytes = _canonical_json(ledger)
            guard._expected_source_count = cfg["expected_source_count"]
            guard.state = "ready"
            return guard, guard._ledger_bytes
        except BaseException:
            guard.close()
            raise

    def _register_id(self, metadata):
        identity = (metadata["volume"], metadata["file_id_128"])
        if identity in self._ids:
            raise ValueError("distinct paths share a file identity")
        self._ids.add(identity)

    def _check_path(self, expected, actual, flags):
        expected_drive, expected_parts = _path_parts(expected)
        actual_drive, actual_parts = _path_parts(actual)
        if (len(expected_parts) != len(actual_parts) or len(flags) != len(expected_parts)
                or not self._win.ordinal_equal(expected_drive, actual_drive, False)):
            raise ValueError("handle path does not match fixed source path")
        if not all(self._win.ordinal_equal(a, b, sensitive) for a, b, sensitive in zip(expected_parts, actual_parts, flags)):
            raise ValueError("handle path does not match fixed source path")

    def _open_directory(self, drive, parts, flags):
        path = _join_parts(drive, parts)
        handle = self._win.open_directory(path)
        self._handles.append(handle)
        witness = self._win.duplicate(handle)
        self._handles.append(witness)
        metadata = self._win.metadata(handle, True)
        self._check_path(path, self._win.path(handle), flags)
        self._register_id(metadata)
        entry = {"handle": handle, "witness": witness, "path": path, "case_flags": list(flags), "metadata": metadata}
        self._directories.append(entry)
        return entry

    def _bind_control(self, is_live):
        if self.state != "ready" or self._control_is_live is not None or not callable(is_live):
            raise ValueError("invalid guard control channel")
        self._control_is_live = is_live

    def _check_live(self):
        if (self._control_is_live is None or self._control_is_live() is not True or os.getpid() != self._identity["pid"]
                or self._win.process_creation_time() != self._identity["creation_time"]):
            raise RuntimeError("guard process or control channel lost")

    def _check_all_handles(self, source_id=None):
        self._check_live()
        for entry in self._directories + list(self._sources.values()):
            self._win.same_object(entry["handle"], entry["witness"])
        if source_id is None:
            directories, sources = self._directories, self._sources.values()
        else:
            source = self._sources[source_id]
            directories, sources = self._common_directories + [source["directory"]], [source]
        for entry in directories:
            if self._win.metadata(entry["handle"], True) != entry["metadata"]:
                raise ValueError("directory handle identity changed")
            self._check_path(entry["path"], self._win.path(entry["handle"]), entry["case_flags"])
        for entry in sources:
            if self._win.metadata(entry["handle"], False) != entry["metadata"]:
                raise ValueError("source handle identity or metadata changed")
            self._check_path(entry["path"], self._win.path(entry["handle"]), entry["case_flags"])
        self._check_live()

    def _expected_anchor(self):
        return _anchor_from_ledger(self._ledger_bytes)

    def accept_frozen_anchor(self, anchor_bytes, trusted_anchor_sha256):
        try:
            if self.state != "ready" or not _valid_sha(trusted_anchor_sha256) or _sha(anchor_bytes) != trusted_anchor_sha256:
                raise ValueError("missing or mismatched independent access anchor")
            if not _same_json(_json_object(anchor_bytes), self._expected_anchor()):
                raise ValueError("access anchor does not bind current guard and ledger")
            self._check_all_handles()
            self._anchor_sha256 = trusted_anchor_sha256
            self.state = "anchored"
        except BaseException:
            self.close()
            raise

    def read_checked(self, record, anchor):
        try:
            if self.state not in ("anchored", "reading") or anchor != self._anchor_sha256 or not isinstance(record, dict):
                raise ValueError("source read not authorized in current guard state")
            sid = record.get("scenario_id")
            if sid in self._seen or sid not in self._sources or record != self._sources[sid]["record"]:
                raise ValueError("source is repeated or differs from frozen manifest")
            self._check_all_handles(sid)
            entry, spec = self._sources[sid], record["files"]["tracks"]
            data = self._win.read(entry["handle"], spec["bytes"], self._check_live)
            self._check_all_handles(sid)
            if len(data) != spec["bytes"] or _sha(data) != spec["sha256"]:
                raise ValueError("source content does not match frozen SHA-256")
            self._seen.add(sid)
            self.state = "reading"
            return data, {"scenario_id": sid, "sha256": _sha(data), "ledger_sha256": _sha(self._ledger_bytes),
                          "anchor_sha256": self._anchor_sha256, "guard_identity": dict(self._identity),
                          "file_id_128": entry["metadata"]["file_id_128"], "volume": entry["metadata"]["volume"]}
        except BaseException:
            self.close()
            raise

    def finish(self):
        try:
            if self.state != "reading" or len(self._seen) != self._expected_source_count:
                raise ValueError("cannot complete before every authorized source was read")
            self._check_all_handles()
            self.state = "complete"
            self.close()
        except BaseException:
            self.close()
            raise

    def close(self):
        if self.state != "complete":
            self.state = "aborted"
        errors = []
        while self._handles:
            try:
                self._win.close(self._handles.pop())
            except OSError as exc:
                errors.append(exc)
        if errors:
            raise errors[0]


def _absolute_lexical(path):
    raw = os.fspath(path).replace("/", "\\")
    if any(part in (".", "..") for part in raw.split("\\")):
        raise ValueError("metadata path contains dot components")
    return _join_parts(*_path_parts(ntpath.abspath(raw)))


def _registration_dir(run_dir):
    actual = _absolute_lexical(run_dir)
    parent = _absolute_lexical(BASE / "runs/development_access")
    prefix = parent.rstrip("\\") + "\\"
    if not actual.startswith(prefix):
        raise ValueError("metadata registration directory is outside B100")
    identifier = actual[len(prefix):]
    if "\\" in identifier or not _valid_id(identifier):
        raise ValueError("metadata registration directory must be a run UUID")
    return Path(actual)


def _registration_file(run_dir, role):
    if role not in ("provenance", "anchor", "ledger", "source_receipts"):
        raise ValueError("unsupported registration metadata role")
    return _registration_dir(run_dir) / (role + ".json")


def _validate_registration_paths(provenance, ledger, anchor):
    directory = _registration_dir(Path(_absolute_lexical(provenance)).parent)
    expected = ((provenance, directory / "provenance.json"), (ledger, directory / "ledger.json"),
                (anchor, directory / "anchor.json"))
    if any(_absolute_lexical(actual) != _absolute_lexical(wanted) for actual, wanted in expected):
        raise ValueError("metadata registration files do not match their fixed paths")
    return directory


def _validate_new_registration(run_dir):
    directory = _registration_dir(run_dir)
    win = _Windows()
    guard = GuardSession(win)
    try:
        drive, parts = _path_parts(_absolute_lexical(directory))
        flags = []
        for count in range(len(parts) + 1):
            entry = guard._open_directory(drive, parts[:count], flags)
            flags.append(entry["metadata"]["case_sensitive"])
        win.ntfs(entry["handle"])
        if set(os.listdir(directory)) != {"provenance.json"}:
            raise ValueError("new registration directory must contain only provenance.json")
    finally:
        guard.close()


def _metadata_handle(path, expected_volume=None, expected_file_id=None, expected_sha=None, read_content=False,
                     max_bytes=MAX_METADATA_BYTES):
    win = _Windows()
    guard = GuardSession(win)
    try:
        drive, parts = _path_parts(_absolute_lexical(path))
        if not parts:
            raise ValueError("metadata file path required")
        flags = []
        for count in range(len(parts)):
            directory = guard._open_directory(drive, parts[:count], flags)
            flags.append(directory["metadata"]["case_sensitive"])
        target = _join_parts(drive, parts)
        handle = win.open_file(target)
        guard._handles.append(handle)
        witness = win.duplicate(handle)
        guard._handles.append(witness)
        info = win.metadata(handle, False)
        guard._check_path(target, win.path(handle), flags)
        win.ntfs(handle)
        if info["size"] > max_bytes:
            raise ValueError("metadata file exceeds allowed size")
        identity = {"volume": info["volume"], "file_id_128": info["file_id_128"]}
        if expected_volume is not None and identity != {"volume": expected_volume, "file_id_128": expected_file_id}:
            raise ValueError("metadata file identity differs from registration")
        if not read_content:
            return identity
        if (not _valid_volume(expected_volume) or not _valid_file_id(expected_file_id)
                or not _valid_sha(expected_sha)):
            raise ValueError("independently registered metadata identity and SHA-256 required")
        win.same_object(handle, witness)
        data = win.read(handle, info["size"], lambda: None)
        win.same_object(handle, witness)
        if win.metadata(handle, False) != info:
            raise ValueError("metadata file changed during read")
        guard._check_path(target, win.path(handle), flags)
        if _sha(data) != expected_sha:
            raise ValueError("metadata file SHA-256 differs from registration")
        return data
    finally:
        guard.close()


def inspect_registration_metadata(run_dir, role):
    """Return attributes of a designated run-local file without reading its bytes."""
    if role not in ("provenance", "anchor"):
        raise ValueError("only provenance or anchor identities can be inspected")
    return _metadata_handle(_registration_file(run_dir, role))


def _read_registered_metadata(run_dir, role, volume, file_id, expected_sha):
    return _metadata_handle(_registration_file(run_dir, role), volume, file_id, expected_sha, read_content=True)


def _create_locked_file(target, data, max_bytes):
    if not isinstance(data, bytes) or len(data) > max_bytes:
        raise ValueError("invalid guarded output bytes")
    win = _Windows()
    guard = GuardSession(win)
    try:
        drive, parts = _path_parts(_absolute_lexical(target))
        flags = []
        for count in range(len(parts)):
            directory = guard._open_directory(drive, parts[:count], flags)
            flags.append(directory["metadata"]["case_sensitive"])
        path = _join_parts(drive, parts)
        handle = win.create_metadata_file(path)
        guard._handles.append(handle)
        witness = win.duplicate(handle)
        guard._handles.append(witness)
        win.same_object(handle, witness)
        guard._check_path(path, win.path(handle), flags)
        win.ntfs(handle)
        win.write(handle, data)
        win.same_object(handle, witness)
        info = win.metadata(handle, False)
        if info["size"] != len(data):
            raise ValueError("metadata ledger byte count mismatch")
        return {"volume": info["volume"], "file_id_128": info["file_id_128"]}
    finally:
        guard.close()


class _LockedPublicationFile:
    """Create, verify and retain a new file object and its checked ancestor handles."""
    def __init__(self, target, on_create, renameable=False):
        self._win = _Windows()
        self._guard = GuardSession(self._win)
        self._target = _absolute_lexical(target)
        self._renameable = renameable
        try:
            drive, parts = _path_parts(self._target)
            if not parts:
                raise ValueError("publication file path required")
            flags = []
            for count in range(len(parts)):
                parent = self._guard._open_directory(drive, parts[:count], flags)
                flags.append(parent["metadata"]["case_sensitive"])
            self._flags = flags
            self._handle = self._win.create_publication_file(self._target, renameable)
            self._guard._handles.append(self._handle)
            on_create(Path(self._target))
            self._witness = self._win.duplicate(self._handle)
            self._guard._handles.append(self._witness)
            self._check_handles()
            info = self._win.metadata(self._handle, False)
            self._win.ntfs(self._handle)
            if info["size"] != 0:
                raise ValueError("new publication file was not empty")
            self._identity = {"volume": info["volume"], "file_id_128": info["file_id_128"]}
        except BaseException:
            self._guard.close()
            raise

    def _check_handles(self):
        for entry in self._guard._directories:
            self._win.same_object(entry["handle"], entry["witness"])
            if self._win.metadata(entry["handle"], True) != entry["metadata"]:
                raise ValueError("publication directory identity changed")
            self._guard._check_path(entry["path"], self._win.path(entry["handle"]), entry["case_flags"])
        self._win.same_object(self._handle, self._witness)
        self._guard._check_path(self._target, self._win.path(self._handle), self._flags)

    def _verify(self, expected, max_bytes):
        if not isinstance(expected, bytes) or len(expected) > max_bytes:
            raise ValueError("invalid publication bytes")
        self._check_handles()
        before = self._win.metadata(self._handle, False)
        if ({"volume": before["volume"], "file_id_128": before["file_id_128"]} != self._identity
                or before["size"] != len(expected)):
            raise ValueError("publication file identity or length changed")
        self._win.rewind(self._handle)
        actual = self._win.read(self._handle, before["size"], self._check_handles)
        self._check_handles()
        if self._win.metadata(self._handle, False) != before or actual != expected:
            raise ValueError("publication file bytes or identity changed")
        return {**self._identity, "bytes": len(actual), "sha256": _sha(actual)}

    def write_and_verify(self, data, max_bytes):
        if not isinstance(data, bytes) or len(data) > max_bytes:
            raise ValueError("invalid publication bytes")
        self._check_handles()
        self._win.write(self._handle, data)
        return self._verify(data, max_bytes)

    def rename_and_verify(self, destination, data, max_bytes, on_rename):
        actual = _absolute_lexical(destination)
        if not self._renameable or ntpath.dirname(actual) != ntpath.dirname(self._target):
            raise ValueError("completion must be renamed within its locked directory")
        self._check_handles()
        self._win.rename_no_replace(self._handle, actual)
        self._target = actual
        on_rename(Path(actual))
        return self._verify(data, max_bytes)

    def close(self):
        self._guard.close()


def _write_registration_ledger(run_dir, data):
    return _create_locked_file(_registration_file(run_dir, "ledger"), data, MAX_METADATA_BYTES)


def _guard_output_path(path, role):
    if role not in ("report", "pairs"):
        raise ValueError("unsupported guarded output role")
    actual = _absolute_lexical(path)
    runs = _absolute_lexical(BASE / "runs")
    parent, filename = ntpath.split(actual)
    outer, name = ntpath.split(parent)
    if outer != runs or not name.startswith("v2_guard_") or filename != role + ".json":
        raise ValueError("guarded output must use its dedicated B100 run path")
    return Path(actual)


def _write_guard_output(path, role, data):
    return _create_locked_file(_guard_output_path(path, role), data, 512 * 1024 * 1024)


def _read_guard_output(path, role, identity, digest):
    if not isinstance(identity, dict):
        raise ValueError("guarded output identity missing")
    return _metadata_handle(_guard_output_path(path, role), identity.get("volume"), identity.get("file_id_128"),
                            digest, read_content=True, max_bytes=512 * 1024 * 1024)


def _read_fixed_metadata(role, path):
    if role not in FIXED_METADATA:
        raise ValueError("unsupported fixed metadata role")
    expected_path, file_id, expected_sha = FIXED_METADATA[role]
    if _absolute_lexical(path) != _absolute_lexical(expected_path):
        raise ValueError("metadata path does not match registered fixed input")
    return _metadata_handle(expected_path, REGISTERED_VOLUME, file_id, expected_sha, read_content=True)


def _validate_publication_paths(run_dir, report, pairs, receipt, worker_report=None, worker_pairs=None):
    directory = _registration_dir(run_dir)
    root = BASE.resolve(strict=True)
    runs = (root / "runs").resolve(strict=True)
    outputs = [Path(report), Path(pairs), Path(receipt)]
    pending, failure = Path(str(receipt) + ".pending"), Path(str(receipt) + ".incomplete.json")
    source_file = _registration_file(directory, "source_receipts")
    reserved = [_registration_file(directory, role) for role in ("provenance", "ledger", "anchor")]
    reserved.extend(Path(value[0]) for value in FIXED_METADATA.values())
    temporary = [] if worker_report is None and worker_pairs is None else [Path(worker_report), Path(worker_pairs)]
    all_paths = outputs + [pending, failure, source_file] + reserved + temporary
    names = [ntpath.normcase(_absolute_lexical(path)) for path in all_paths]
    if len(set(names)) != len(names):
        raise ValueError("publication paths overlap a reserved or output path")
    for path in outputs + [pending, failure, source_file]:
        parent = path.parent.resolve(strict=True)
        if not parent.is_relative_to(root) or path.exists():
            raise ValueError("publication paths must be distinct new B100 files with existing parents")
    if temporary and (len(temporary) != 2 or any(not path.parent.resolve(strict=True).is_relative_to(runs) for path in temporary)):
        raise ValueError("worker output paths must be inside B100 runs")
    return directory, source_file, pending, failure


def verify_source_receipt_bundle(completion_bytes, source_bytes, anchor_bytes, completion_sha256, anchor_sha256,
                                 run_uuid, completion_identity):
    """Verify exact bytes against independently retained completion and anchor digests."""
    if (not _valid_sha(completion_sha256) or not _valid_sha(anchor_sha256)
            or not all(isinstance(value, bytes) and len(value) <= MAX_METADATA_BYTES
                       for value in (completion_bytes, source_bytes, anchor_bytes))
            or _sha(completion_bytes) != completion_sha256 or _sha(anchor_bytes) != anchor_sha256
            or type(completion_identity) is not dict or set(completion_identity) != {"volume", "file_id_128"}
            or not _valid_volume(completion_identity.get("volume")) or not _valid_file_id(completion_identity.get("file_id_128"))):
        raise ValueError("independent completion or anchor digest mismatch")
    completion, source, anchor = (_json_object(value) for value in (completion_bytes, source_bytes, anchor_bytes))
    if any(_canonical_json(obj) != raw for obj, raw in ((completion, completion_bytes),
            (source, source_bytes), (anchor, anchor_bytes))):
        raise ValueError("verification documents are not canonical JSON bytes")
    if (completion.get("schema_version") != "b100.development_guard_completion.v2"
            or completion.get("guard_state") != "complete" or type(completion.get("analysis_complete")) is not bool
            or not _valid_id(run_uuid) or completion.get("run_uuid") != run_uuid
            or anchor.get("schema_version") != "b100.development_access_anchor.v2"
            or completion.get("anchor_sha256") != anchor_sha256
            or completion.get("ledger_sha256") != anchor.get("ledger_sha256")
            or not _valid_guard_identity(completion.get("guard_identity"))
            or not _same_json(completion["guard_identity"], anchor.get("guard_identity"))):
        raise ValueError("completion is not bound to the independent anchor")
    descriptor, entries = completion.get("source_receipts"), anchor.get("sources")
    count = completion.get("source_count")
    if (type(count) is not int or count < 1 or not isinstance(descriptor, dict)
            or descriptor.get("path") != "source_receipts.json"
            or descriptor.get("schema_version") != "b100.development_source_receipts.v1"
            or type(descriptor.get("source_count")) is not int or descriptor["source_count"] != count
            or type(descriptor.get("bytes")) is not int or descriptor["bytes"] != len(source_bytes)
            or not _valid_volume(descriptor.get("volume")) or not _valid_file_id(descriptor.get("file_id_128"))
            or not _valid_sha(descriptor.get("sha256")) or descriptor["sha256"] != _sha(source_bytes)
            or not isinstance(entries, list) or len(entries) != count or any(not isinstance(e, dict) for e in entries)):
        raise ValueError("source receipt descriptor or anchor count invalid")
    output_hashes, output_identity = completion.get("output_sha256"), completion.get("output_identity")
    if (not isinstance(output_hashes, dict) or set(output_hashes) != {"report", "pairs"}
            or not isinstance(output_identity, dict) or set(output_identity) != {"report", "pairs"}):
        raise ValueError("analysis output descriptors missing")
    for role in ("report", "pairs"):
        detail = output_identity[role]
        if (not isinstance(detail, dict) or not _valid_volume(detail.get("volume"))
                or not _valid_file_id(detail.get("file_id_128"))
                or type(detail.get("bytes")) is not int or not 0 <= detail["bytes"] <= 512 * 1024 * 1024
                or not _valid_sha(detail.get("sha256")) or detail["sha256"] != output_hashes[role]):
            raise ValueError("analysis output descriptor invalid")
    identities = {(descriptor["volume"], descriptor["file_id_128"]),
                  (completion_identity["volume"], completion_identity["file_id_128"])}
    identities.update((output_identity[role]["volume"], output_identity[role]["file_id_128"])
                      for role in ("report", "pairs"))
    if len(identities) != 4:
        raise ValueError("published output files share an identity")
    expected = {}
    for entry in entries:
        sid = entry.get("scenario_id")
        if (not _valid_id(sid) or sid in expected or not _valid_sha(entry.get("expected_sha256"))
                or not _valid_volume(entry.get("volume")) or not _valid_file_id(entry.get("file_id_128"))):
            raise ValueError("anchor source identity invalid or duplicated")
        expected[sid] = {"sha256": entry["expected_sha256"], "volume": entry["volume"], "file_id_128": entry["file_id_128"]}
    source_identities = {(item["volume"], item["file_id_128"]) for item in expected.values()}
    if len(source_identities) != count:
        raise ValueError("anchor source files share an identity")
    if identities & source_identities:
        raise ValueError("published output shares an identity with an anchor source")
    if (completion.get("source_ids") != sorted(expected) or source.get("schema_version") != descriptor["schema_version"]
            or type(source.get("source_count")) is not int or source["source_count"] != count
            or not _same_json(source.get("guard_identity"), completion["guard_identity"])
            or source.get("ledger_sha256") != completion["ledger_sha256"] or source.get("anchor_sha256") != anchor_sha256
            or not isinstance(source.get("receipts"), list) or len(source["receipts"]) != count):
        raise ValueError("source receipt collection is not bound to the session")
    seen = set()
    for index, record in enumerate(source["receipts"], 1):
        if (not isinstance(record, dict) or type(record.get("sequence")) is not int or record["sequence"] != index
                or record.get("controller_process_handle_check") != {"before": "matched", "after": "matched"}
                or not isinstance(record.get("receipt"), dict) or not isinstance(record.get("source_event_utf8_base64"), str)):
            raise ValueError("source receipt sequence or controller checks invalid")
        item = record["receipt"]
        try:
            event_bytes = base64.b64decode(record["source_event_utf8_base64"], validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("source event encoding invalid") from exc
        if len(event_bytes) > MAX_EVENT_BYTES or not event_bytes.endswith(b"\n") or event_bytes.count(b"\n") != 1:
            raise ValueError("source event line length or terminator invalid")
        event = _json_object(event_bytes)
        if event.get("event") != "source" or not _same_json(event.get("receipt"), item):
            raise ValueError("source event does not match saved receipt")
        sid = item.get("scenario_id")
        if (not _valid_id(sid) or sid not in expected or sid in seen
                or any(item.get(key) != value for key, value in expected[sid].items())
                or item.get("ledger_sha256") != completion["ledger_sha256"]
                or item.get("anchor_sha256") != anchor_sha256
                or not _same_json(item.get("guard_identity"), completion["guard_identity"])):
            raise ValueError("source receipt does not match independent anchor")
        seen.add(sid)
    if seen != set(expected):
        raise ValueError("source receipt set differs from independent anchor")
    return {"run_uuid": completion["run_uuid"], "source_count": count,
            "analysis_complete": completion["analysis_complete"], "source_receipts_sha256": descriptor["sha256"]}


class GuardController:
    """Monitor the original worker process handle and publish only complete results."""
    def __init__(self, process, win, expected_source_count):
        self._process, self._win = process, win
        self._handle = int(process._handle)
        self._witness = win.duplicate(self._handle)
        self._pid = int(process.pid)
        self._created = win.process_creation_time(self._handle)
        self._events = queue.Queue(maxsize=2)
        self._stdout_stopping = threading.Event()
        self._stderr = []
        self._ledger = None
        self._ledger_sha256 = None
        self._identity = None
        self._anchor_sha256 = None
        self._ledger_path = None
        self._source_receipts = {}
        self._source_serialized_size = None
        self.completion_publication = None
        if type(expected_source_count) is not int or expected_source_count < 1:
            raise ValueError("controller expected source count must be positive")
        self._expected_source_count = expected_source_count
        self.state = "starting"
        try:
            self._check_process(True)
        except BaseException:
            self._win.close(self._witness)
            self._witness = None
            raise
        self._stdout_thread = threading.Thread(target=self._read_stdout, daemon=True)
        self._stderr_thread = threading.Thread(target=self._read_stderr, daemon=True)
        self._stdout_thread.start()
        self._stderr_thread.start()

    @classmethod
    def start(cls, command, cwd, env=None, expected_source_count=576):
        win = _Windows()
        if (not isinstance(command, list) or not command or not all(isinstance(x, str) and x for x in command)
                or type(expected_source_count) is not int or expected_source_count < 1):
            raise ValueError("explicit worker command required")
        worker_env = dict(os.environ if env is None else env)
        worker_env["PYTHONUTF8"] = "1"
        process = subprocess.Popen(command, cwd=str(cwd), env=worker_env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, text=False, bufsize=-1, close_fds=True,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            return cls(process, win, expected_source_count)
        except BaseException:
            process.terminate()
            process.wait(timeout=15)
            raise

    def _queue_event(self, value):
        while not self._stdout_stopping.is_set():
            try:
                self._events.put(value, timeout=0.1)
                return True
            except queue.Full:
                continue
        return False

    def _read_stdout(self):
        pending = bytearray()
        try:
            while not self._stdout_stopping.is_set():
                available = self._win.pipe_available(self._process.stdout)
                if available is None:
                    if pending:
                        self._queue_event(bytes(pending))
                    return
                if not available:
                    self._stdout_stopping.wait(0.01)
                    continue
                chunk = os.read(self._process.stdout.fileno(), min(available, 65536))
                if not chunk:
                    if pending:
                        self._queue_event(bytes(pending))
                    return
                pending.extend(chunk)
                while True:
                    newline = pending.find(b"\n")
                    if newline < 0:
                        if len(pending) > MAX_EVENT_BYTES:
                            self._queue_event(bytes(pending[:MAX_EVENT_BYTES + 1]))
                            return
                        break
                    if newline + 1 > MAX_EVENT_BYTES:
                        self._queue_event(bytes(pending[:MAX_EVENT_BYTES + 1]))
                        return
                    line = bytes(pending[:newline + 1])
                    del pending[:newline + 1]
                    if not self._queue_event(line):
                        return
        except (OSError, ValueError) as exc:
            self._queue_event(exc)
        finally:
            self._queue_event(None)

    def _read_stderr(self):
        try:
            while not self._stdout_stopping.is_set():
                available = self._win.pipe_available(self._process.stderr)
                if available is None:
                    return
                if not available:
                    self._stdout_stopping.wait(0.01)
                    continue
                chunk = os.read(self._process.stderr.fileno(), min(available, 4096))
                if not chunk:
                    return
                self._stderr.append(chunk.decode("utf-8", errors="replace"))
                if len(self._stderr) > 50:
                    del self._stderr[:-50]
        except OSError:
            return

    def _check_process(self, require_running):
        self._win.same_object(self._handle, self._witness)
        if (self._win.kernel.GetProcessId(self._handle) != self._pid
                or self._win.process_creation_time(self._handle) != self._created):
            raise RuntimeError("guard worker process identity changed")
        if require_running and self._process.poll() is not None:
            raise RuntimeError("guard worker exited before completion")

    def _next_event(self, timeout, include_raw=False):
        deadline = time.monotonic() + timeout
        while True:
            self._check_process(False)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("guard worker event timed out")
            try:
                line = self._events.get(timeout=min(0.2, remaining))
            except queue.Empty:
                continue
            if line is None:
                raise RuntimeError("guard worker control channel closed: " + "".join(self._stderr[-5:]))
            if isinstance(line, BaseException):
                raise RuntimeError("guard worker output pipe failed") from line
            if len(line) > MAX_EVENT_BYTES or not line.endswith(b"\n"):
                raise ValueError("guard control event too large or incomplete")
            event = _json_object(line)
            return (event, line) if include_raw else event

    def wait_ready(self, ledger_path, timeout=60):
        try:
            if self.state != "starting":
                raise ValueError("guard controller is not starting")
            event = self._next_event(timeout)
            self._check_process(True)
            ledger_bytes = self._read_live_ledger(ledger_path, event)
            ledger = _json_object(ledger_bytes)
            identity = ledger.get("guard_identity")
            if (event.get("event") != "ready" or event.get("ledger_sha256") != _sha(ledger_bytes)
                    or not _same_json(event.get("guard_identity"), identity) or not _valid_guard_identity(identity)
                    or identity.get("pid") != self._pid or identity.get("creation_time") != self._created
                    or not _valid_sha(identity.get("nonce")) or ledger.get("metadata_only") is not True
                    or ledger.get("schema_version") != "b100.development_identity_ledger.v2"
                    or ledger.get("protocol_sha256") != PROTOCOL_SHA256):
                raise ValueError("worker ready event does not match current process and ledger")
            sources = ledger.get("sources")
            if (not isinstance(sources, list) or len(sources) != self._expected_source_count or any(not isinstance(row, dict) for row in sources)
                    or any(not _valid_id(row.get("scenario_id")) or not _valid_sha(row.get("expected_sha256"))
                           or not _valid_volume(row.get("volume")) or not _valid_file_id(row.get("file_id_128")) for row in sources)
                    or len({row["scenario_id"] for row in sources}) != len(sources)
                    or len({(row["volume"], row["file_id_128"]) for row in sources}) != len(sources)):
                raise ValueError("worker ledger source identities invalid")
            self._ledger, self._ledger_sha256, self._identity = ledger_bytes, _sha(ledger_bytes), identity
            self._ledger_path = _absolute_lexical(ledger_path)
            self._expected_sources = {row["scenario_id"]: {"sha256": row["expected_sha256"],
                                      "file_id_128": row.get("file_id_128"), "volume": row.get("volume")} for row in sources}
            self.state = "ready"
            return event
        except BaseException:
            self.close()
            raise

    def _read_live_ledger(self, ledger_path, event):
        run_dir = _registration_dir(Path(_absolute_lexical(ledger_path)).parent)
        if _absolute_lexical(ledger_path) != _absolute_lexical(run_dir / "ledger.json"):
            raise ValueError("ledger path outside registration directory")
        return _read_registered_metadata(run_dir, "ledger", event.get("ledger_volume"),
                                         event.get("ledger_file_id_128"), event.get("ledger_sha256"))

    def accept_frozen_anchor(self, anchor_bytes, trusted_anchor_sha256, timeout=60):
        try:
            if (self.state != "ready" or not _valid_sha(trusted_anchor_sha256)
                    or _sha(anchor_bytes) != trusted_anchor_sha256
                    or not _same_json(_json_object(anchor_bytes), _anchor_from_ledger(self._ledger))):
                raise ValueError("independent anchor does not bind the live worker")
            self._check_process(True)
            message = {"command": "anchor", "nonce": self._identity["nonce"],
                       "trusted_anchor_sha256": trusted_anchor_sha256,
                       "anchor_utf8": anchor_bytes.decode("utf-8")}
            self._process.stdin.write((json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
            self._process.stdin.flush()
            event = self._next_event(timeout)
            self._check_process(False)
            if (event.get("event") != "anchored" or not _same_json(event.get("guard_identity"), self._identity)
                    or event.get("anchor_sha256") != trusted_anchor_sha256):
                raise ValueError("worker anchor acceptance mismatch")
            self._anchor_sha256 = trusted_anchor_sha256
            self.state = "reading"
        except BaseException:
            self.close()
            raise

    def _accept_source(self, receipt, event_bytes):
        self._check_process(False)
        if (not isinstance(receipt, dict) or not isinstance(event_bytes, bytes)
                or len(event_bytes) > MAX_EVENT_BYTES or not event_bytes.endswith(b"\n")
                or event_bytes.count(b"\n") != 1):
            raise ValueError("source receipt missing")
        event = _json_object(event_bytes)
        if event.get("event") != "source" or not _same_json(event.get("receipt"), receipt):
            raise ValueError("source event does not match receipt")
        sid = receipt.get("scenario_id")
        if (sid not in self._expected_sources or sid in self._source_receipts
                or any(receipt.get(key) != self._expected_sources[sid][key] for key in ("sha256", "file_id_128", "volume"))
                or receipt.get("ledger_sha256") != self._ledger_sha256 or receipt.get("anchor_sha256") != self._anchor_sha256
                or not _same_json(receipt.get("guard_identity"), self._identity)):
            raise ValueError("source receipt is duplicate or not bound to the session")
        exact = _json_object(_canonical_json(receipt))
        self._check_process(False)
        record = {"sequence": len(self._source_receipts) + 1,
                  "controller_process_handle_check": {"before": "matched", "after": "matched"},
                  "source_event_utf8_base64": base64.b64encode(event_bytes).decode("ascii"), "receipt": exact}
        if self._source_serialized_size is None:
            empty = {"schema_version": "b100.development_source_receipts.v1", "guard_identity": self._identity,
                     "ledger_sha256": self._ledger_sha256, "anchor_sha256": self._anchor_sha256,
                     "source_count": self._expected_source_count, "receipts": []}
            self._source_serialized_size = len(_canonical_json(empty))
        size = self._source_serialized_size + len(_canonical_json(record)) - 1 + int(bool(self._source_receipts))
        if size > MAX_METADATA_BYTES:
            raise ValueError("source receipt collection exceeds 10 MiB")
        self._source_receipts[sid] = record
        self._source_serialized_size = size

    def _read_worker_output(self, path, role, final):
        identities = final.get("output_identity")
        hashes = final.get("output_sha256")
        if not isinstance(identities, dict) or not isinstance(hashes, dict):
            raise ValueError("worker output identity or SHA-256 missing")
        return _read_guard_output(path, role, identities.get(role), hashes.get(role))

    def wait_and_publish(self, worker_report, worker_pairs, report, pairs, receipt, run_dir, timeout=3600):
        created = []
        held = []
        failure_path = None
        try:
            if self.state != "reading":
                raise ValueError("guard controller is not reading")
            directory, source_file, pending_receipt, failure_path = _validate_publication_paths(
                run_dir, report, pairs, receipt, worker_report, worker_pairs)
            if self._ledger_path != _absolute_lexical(_registration_file(directory, "ledger")):
                raise ValueError("publication directory differs from the live ledger registration")
            deadline = time.monotonic() + timeout
            final = None
            while final is None:
                event, event_bytes = self._next_event(max(0.001, deadline - time.monotonic()), include_raw=True)
                if event.get("event") == "source":
                    self._accept_source(event.get("receipt"), event_bytes)
                elif event.get("event") == "complete":
                    final = event
                else:
                    raise ValueError("unexpected guard worker event")
            if (set(self._source_receipts) != set(self._expected_sources) or final.get("guard_state") != "complete"
                    or final.get("source_ids") != sorted(self._expected_sources)
                    or not _same_json(final.get("guard_identity"), self._identity) or final.get("anchor_sha256") != self._anchor_sha256
                    or final.get("ledger_sha256") != self._ledger_sha256):
                raise ValueError("worker completed without all unique bound source receipts")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("guard worker did not exit")
            if self._process.wait(timeout=remaining) != 0:
                raise RuntimeError("guard worker did not exit successfully")
            self._check_process(False)
            # Wait for EOF; any event after completion invalidates the handoff.
            try:
                tail = self._events.get(timeout=max(0.001, deadline - time.monotonic()))
            except queue.Empty as exc:
                raise TimeoutError("guard worker output channel did not close") from exc
            if tail is not None:
                raise ValueError("unexpected worker output after completion")
            contents = [self._read_worker_output(worker_report, "report", final),
                        self._read_worker_output(worker_pairs, "pairs", final)]
            hashes = {"report": _sha(contents[0]), "pairs": _sha(contents[1])}
            if final.get("output_sha256") != hashes:
                raise ValueError("guard worker output hash mismatch")
            report_json = _json_object(contents[0])
            if type(report_json.get("complete")) is not bool:
                raise ValueError("analysis completion state missing from report")
            source_bytes = _canonical_json({"schema_version": "b100.development_source_receipts.v1",
                "guard_identity": self._identity, "ledger_sha256": self._ledger_sha256,
                "anchor_sha256": self._anchor_sha256, "source_count": len(self._source_receipts),
                "receipts": list(self._source_receipts.values())})
            if len(source_bytes) != self._source_serialized_size or len(source_bytes) > MAX_METADATA_BYTES:
                raise ValueError("source receipt collection size does not match accepted events")

            def publish(path, data, max_bytes, renameable=False):
                output = _LockedPublicationFile(path, created.append, renameable=renameable)
                held.append(output)
                return output, output.write_and_verify(data, max_bytes)

            _, report_meta = publish(report, contents[0], 512 * 1024 * 1024)
            _, pairs_meta = publish(pairs, contents[1], 512 * 1024 * 1024)
            _, source_meta = publish(source_file, source_bytes, MAX_METADATA_BYTES)
            completion = {"schema_version": "b100.development_guard_completion.v2", "guard_state": "complete",
                          "analysis_complete": report_json["complete"],
                          "guard_identity": self._identity, "ledger_sha256": self._ledger_sha256,
                          "anchor_sha256": self._anchor_sha256, "source_count": len(self._source_receipts),
                          "source_ids": sorted(self._source_receipts), "run_uuid": directory.name,
                          "output_sha256": hashes, "output_identity": {"report": report_meta, "pairs": pairs_meta},
                          "source_receipts": {"path": "source_receipts.json",
                              "schema_version": "b100.development_source_receipts.v1",
                              "source_count": len(self._source_receipts), **source_meta}}
            completion_bytes = _canonical_json(completion)
            completion_file, completion_meta = publish(pending_receipt, completion_bytes, MAX_METADATA_BYTES, renameable=True)
            published_ids = {(item["volume"], item["file_id_128"])
                             for item in (report_meta, pairs_meta, source_meta, completion_meta)}
            expected_ids = {(item["volume"], item["file_id_128"]) for item in self._expected_sources.values()}
            if len(published_ids) != 4 or published_ids & expected_ids:
                raise ValueError("publication identity overlaps an output or source")

            def renamed(path):
                pending = ntpath.normcase(_absolute_lexical(pending_receipt))
                created[:] = [item for item in created if ntpath.normcase(_absolute_lexical(item)) != pending]
                created.append(path)

            self.completion_publication = completion_file.rename_and_verify(
                receipt, completion_bytes, MAX_METADATA_BYTES, renamed)
            self.state = "complete"
            self.close()
            return completion
        except BaseException as exc:
            if failure_path is not None:
                incomplete = {"schema_version": "b100.development_guard_incomplete.v1", "complete": False,
                              "created_paths": [str(path) for path in created],
                              "worker_report": str(worker_report), "worker_pairs": str(worker_pairs),
                              "expected_output_sha256": hashes if "hashes" in locals() else None,
                              "completion_unregistered": any(ntpath.normcase(_absolute_lexical(path)) ==
                                  ntpath.normcase(_absolute_lexical(receipt)) for path in created),
                              "error_type": type(exc).__name__, "error": str(exc),
                              "recovery": "retain partial files; use a new guard session and new output paths"}
                try:
                    partial = _LockedPublicationFile(failure_path, lambda unused: None)
                    try:
                        partial.write_and_verify(_canonical_json(incomplete), MAX_METADATA_BYTES)
                    finally:
                        partial.close()
                except (OSError, ValueError):
                    pass
            self.close()
            raise
        finally:
            for output in reversed(held):
                output.close()

    def close(self):
        if self.state != "complete":
            self.state = "aborted"
        self._stdout_stopping.set()
        if self._process.poll() is None:
            self._process.terminate()
            self._process.wait(timeout=15)
        if self._process.stdin is not None:
            self._process.stdin.close()
        for thread in (self._stdout_thread, self._stderr_thread):
            thread.join(timeout=2)
        for stream in (self._process.stdout, self._process.stderr):
            if stream is not None:
                stream.close()
        if self._witness is not None:
            self._win.close(self._witness)
            self._witness = None
