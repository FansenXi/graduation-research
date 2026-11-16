"""Verify a RunSpec-anchored release of independently reviewed recovery evidence."""
from __future__ import annotations

from dataclasses import asdict
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import stat

from .contracts import (RecoveryCameraSubject, RecoveryEvidenceItem, RecoveryEvidenceReport,
                        RecoveryEvidenceSubject)

__all__ = ['RecoveryEvidenceVerifier']

_KINDS = frozenset(('camera_installation', 'coverage', 'error_bounds', 'navigation_reference', 'vehicle_geometry'))
_RECORD_VERSION = 'recovery_evidence_record.v1'
_REGISTRY_VERSION = 'recovery_evidence_registry.v2'
_APPROVAL_VERSION = 'recovery_evidence_approval.v1'
_RESULT_FLAGS = {'camera_installation': 'installation_verified', 'coverage': 'coverage_verified',
                 'error_bounds': 'bounds_verified', 'navigation_reference': 'reference_verified',
                 'vehicle_geometry': 'geometry_verified'}


class _EvidenceError(ValueError):
    def __init__(self, status, reason):
        super().__init__(reason)
        self.status = status
        self.reason = reason


def _sha(value):
    return isinstance(value, str) and len(value) == 64 and all(c in '0123456789abcdef' for c in value)


def _nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def _hash(data):
    return hashlib.sha256(data).hexdigest()


def _canonical_hash(value):
    return _hash(json.dumps(asdict(value), ensure_ascii=False, sort_keys=True,
                            separators=(',', ':'), allow_nan=False).encode('utf-8'))


def _kinds(value):
    if (not isinstance(value, (tuple, list)) or not value or any(not isinstance(x, str) for x in value)
            or len(value) != len(set(value)) or any(x not in _KINDS for x in value)):
        raise _EvidenceError('failed', 'invalid or duplicate required evidence kinds')
    return tuple(sorted(value))


def _validate_subject(subject):
    if not isinstance(subject, RecoveryEvidenceSubject):
        raise _EvidenceError('failed', 'typed evidence subject required')
    if subject.source not in ('visual_estimate', 'simulator_geometry_diagnostic'):
        raise _EvidenceError('failed', 'unknown evidence subject source')
    if (subject.vehicle_geometry_source not in ('vehicle_specification', 'simulator_own_geometry_diagnostic')
            or (subject.source == 'visual_estimate' and subject.vehicle_geometry_source != 'vehicle_specification')):
        raise _EvidenceError('mismatch', 'vehicle geometry source is not permitted')
    names = ('estimator_version', 'tracker_version', 'coverage_rule_version', 'coordinate_version',
             'scenario_domain_id', 'vehicle_model_id', 'vehicle_geometry_id')
    if any(not _nonempty(getattr(subject, name)) for name in names):
        raise _EvidenceError('failed', 'subject has missing identifiers')
    if subject.coordinate_version != 'road_s_l_right_v1' or subject.coverage_rule_version != 'conservative_swept_v2':
        raise _EvidenceError('mismatch', 'unsupported coordinate or sweep version')
    if any(not _sha(getattr(subject, name)) for name in ('weights_sha256', 'road_frame_sha256', 'vehicle_geometry_sha256')):
        raise _EvidenceError('failed', 'subject has invalid resource hash')
    cameras = subject.cameras
    if not isinstance(cameras, tuple) or (subject.source == 'visual_estimate' and not cameras):
        raise _EvidenceError('failed', 'camera set is missing')
    if any(not isinstance(camera, RecoveryCameraSubject) or not _nonempty(camera.sensor_id)
           or not _sha(camera.sensor_spec_sha256) or not _sha(camera.calibration_sha256) for camera in cameras):
        raise _EvidenceError('failed', 'invalid camera subject')
    ids = [camera.sensor_id for camera in cameras]
    if ids != sorted(ids) or len(ids) != len(set(ids)):
        raise _EvidenceError('failed', 'camera ids must be sorted and unique')


def _expected(subject, kinds):
    values = []
    for kind in kinds:
        if kind == 'camera_installation':
            values.extend((kind, camera.sensor_id) for camera in subject.cameras)
        else:
            values.append((kind, None))
    return tuple(values)


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise _EvidenceError('failed', 'duplicate JSON key')
        result[key] = value
    return result


def _json(data):
    def invalid_number(_):
        raise _EvidenceError('failed', 'nonfinite JSON number')
    try:
        value = json.loads(data.decode('utf-8'), object_pairs_hook=_pairs, parse_constant=invalid_number)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise _EvidenceError('failed', 'invalid UTF-8 JSON') from exc
    def check(item):
        if isinstance(item, float) and not math.isfinite(item):
            raise _EvidenceError('failed', 'nonfinite JSON number')
        if isinstance(item, dict):
            for child in item.values():
                check(child)
        elif isinstance(item, list):
            for child in item:
                check(child)
    check(value)
    return value


def _relative(value):
    if not isinstance(value, str) or not value or '\\' in value or ':' in value or '\x00' in value:
        raise _EvidenceError('failed', 'invalid release relative path')
    parts = value.split('/')
    if any(part in ('', '.', '..') for part in parts) or PurePosixPath(value).is_absolute():
        raise _EvidenceError('failed', 'invalid release relative path')
    return parts


def _final_open_path(stream):
    """Resolve the opened handle itself so a changed link cannot escape the root."""
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        import msvcrt
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        function = kernel.GetFinalPathNameByHandleW
        function.argtypes = (wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD)
        function.restype = wintypes.DWORD
        handle = wintypes.HANDLE(msvcrt.get_osfhandle(stream.fileno()))
        length = function(handle, None, 0, 0)
        if not length:
            raise OSError(ctypes.get_last_error(), 'cannot resolve open evidence handle')
        buffer = ctypes.create_unicode_buffer(length+1)
        written = function(handle, buffer, len(buffer), 0)
        if not written or written >= len(buffer):
            raise OSError(ctypes.get_last_error(), 'cannot resolve open evidence handle')
        # Preserve Windows' extended-length form; stripping it breaks long paths.
        return Path(buffer.value)
    if os.path.isdir('/proc/self/fd'):
        return Path(os.readlink('/proc/self/fd/'+str(stream.fileno()))).resolve(strict=True)
    raise OSError('open-handle path verification unavailable')


def _inside(path, root):
    if os.name == 'nt':
        import ntpath
        try:
            path = ntpath.normcase(ntpath.normpath(str(path)))
            root = ntpath.normcase(ntpath.normpath(str(root)))
            return ntpath.commonpath((path, root)) == root
        except ValueError:
            return False
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


class _ReleaseReader:
    def __init__(self, root):
        try:
            self.root = Path(root).resolve(strict=True)
            if not self.root.is_dir():
                raise OSError('release root is not a directory')
            if os.name == 'nt':
                text = str(self.root)
                if not text.startswith('\\\\?\\'):
                    text = ('\\\\?\\UNC\\'+text[2:] if text.startswith('\\\\') else '\\\\?\\'+text)
                self.root = Path(text)
        except (OSError, TypeError, ValueError) as exc:
            raise _EvidenceError('missing', 'release root unavailable') from exc
        self.cache = {}
        self.file_identities = {}

    def read(self, relative_path):
        parts = _relative(relative_path)
        if relative_path in self.cache:
            return self.cache[relative_path]
        try:
            path = self.root.joinpath(*parts).resolve(strict=True)
            if not _inside(path, self.root):
                raise _EvidenceError('failed', 'evidence path escapes release root')
            if not stat.S_ISREG(path.stat().st_mode):
                raise _EvidenceError('failed', 'evidence is not a regular file')
            flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_NOFOLLOW', 0)
            with os.fdopen(os.open(path, flags), 'rb') as stream:
                metadata = os.fstat(stream.fileno())
                if not stat.S_ISREG(metadata.st_mode) or not metadata.st_ino:
                    raise _EvidenceError('failed', 'evidence is not a regular file')
                identity = (metadata.st_dev, metadata.st_ino)
                if identity in self.file_identities and self.file_identities[identity] != relative_path:
                    raise _EvidenceError('failed', 'different evidence paths refer to the same file')
                before = _final_open_path(stream)
                if not _inside(before, self.root):
                    raise _EvidenceError('failed', 'opened evidence escapes release root')
                data = stream.read()
                after = _final_open_path(stream)
                if before != after or not _inside(after, self.root):
                    raise _EvidenceError('failed', 'opened evidence path changed during read')
        except _EvidenceError:
            raise
        except FileNotFoundError as exc:
            raise _EvidenceError('missing', 'evidence file missing') from exc
        except (OSError, ValueError) as exc:
            raise _EvidenceError('failed', 'evidence file could not be read safely') from exc
        self.cache[relative_path] = data
        self.file_identities[identity] = relative_path
        return data


def _numeric_object(value):
    return (isinstance(value, dict) and bool(value) and all(_nonempty(k) and isinstance(v, (int, float))
            and not isinstance(v, bool) and math.isfinite(v) for k, v in value.items()))


def _record_checks(record, entry, subject, expected_sha, resources):
    kind, sensor_id = entry['kind'], entry['sensor_id']
    if not isinstance(record, dict):
        raise _EvidenceError('failed', 'evidence record is not an object')
    required_fields = {'schema_version', 'kind', 'sensor_id', 'subject_sha256', 'verdict',
                       'validator_code_sha256', 'validation_dataset_sha256', 'conditions', 'results'}
    if not required_fields.issubset(record):
        raise _EvidenceError('missing', 'evidence record fields missing')
    if (record.get('schema_version') != _RECORD_VERSION or record.get('kind') != kind
            or record.get('sensor_id') != sensor_id or record.get('subject_sha256') != expected_sha
            or entry['subject_sha256'] != expected_sha or entry['schema_version'] != _RECORD_VERSION):
        raise _EvidenceError('mismatch', 'evidence record identity or version mismatch')
    if record.get('verdict') != 'passed':
        raise _EvidenceError('failed', 'evidence record did not pass')
    if (record.get('validator_code_sha256') not in resources['validator_code']
            or record.get('validation_dataset_sha256') not in resources['validation_dataset']):
        raise _EvidenceError('missing', 'verified validator or dataset resource missing')
    conditions, results = record.get('conditions'), record.get('results')
    if not isinstance(conditions, dict) or not isinstance(results, dict):
        raise _EvidenceError('failed', 'record conditions or results missing')
    if (conditions.get('scenario_domain_id') != subject.scenario_domain_id
            or conditions.get('coordinate_version') != subject.coordinate_version):
        raise _EvidenceError('mismatch', 'record scenario or coordinate mismatch')
    if kind == 'camera_installation':
        camera = next((x for x in subject.cameras if x.sensor_id == sensor_id), None)
        if (camera is None or conditions.get('sensor_id') != sensor_id
                or conditions.get('sensor_spec_sha256') != camera.sensor_spec_sha256
                or conditions.get('calibration_sha256') != camera.calibration_sha256):
            raise _EvidenceError('mismatch', 'camera installation conditions mismatch')
    if kind == 'vehicle_geometry':
        for field in ('vehicle_model_id', 'vehicle_geometry_id', 'vehicle_geometry_source', 'vehicle_geometry_sha256'):
            if conditions.get(field) != getattr(subject, field):
                raise _EvidenceError('mismatch', 'vehicle geometry conditions mismatch')
    if (results.get(_RESULT_FLAGS[kind]) is not True or not _numeric_object(results.get('metrics'))
            or not _numeric_object(results.get('thresholds'))):
        raise _EvidenceError('failed', 'record lacks passed result, metrics or thresholds')
    if kind == 'coverage' and (results.get('occlusion_test_passed') is not True
                               or results.get('reachable_envelope_test_passed') is not True):
        raise _EvidenceError('failed', 'coverage checks incomplete')
    if kind == 'error_bounds':
        horizon = results.get('motion_bound_horizon_s')
        if (results.get('acceleration_covered') is not True or results.get('shape_change_covered') is not True
                or isinstance(horizon, bool) or not isinstance(horizon, (int, float))
                or not math.isfinite(horizon) or horizon < 3.1):
            raise _EvidenceError('failed', 'motion bound validation incomplete')


class RecoveryEvidenceVerifier:
    """Validate all evidence against a registry hash supplied by the frozen RunSpec."""
    def __init__(self, release_root: Path, registry_relative_path: str, frozen_registry_sha256: str):
        self.release_root = release_root
        self.registry_relative_path = registry_relative_path
        self.frozen_registry_sha256 = frozen_registry_sha256

    def verify(self, subject: RecoveryEvidenceSubject, required_kinds: tuple[str, ...]) -> RecoveryEvidenceReport:
        registry_sha = subject_sha = None
        expected = ()
        try:
            _validate_subject(subject)
            kinds = _kinds(required_kinds)
            if subject.source == 'visual_estimate' and set(kinds) != _KINDS:
                raise _EvidenceError('missing', 'formal visual release requires all five evidence kinds')
            if 'camera_installation' in kinds and not subject.cameras:
                raise _EvidenceError('missing', 'camera installation requires at least one camera')
            expected = _expected(subject, kinds)
            if not expected:
                raise _EvidenceError('missing', 'release has no evidence records')
            subject_sha = _canonical_hash(subject)
            if not _sha(self.frozen_registry_sha256):
                raise _EvidenceError('failed', 'frozen registry hash is invalid')
            reader = _ReleaseReader(self.release_root)
            registry_bytes = reader.read(self.registry_relative_path)
            registry_sha = _hash(registry_bytes)
            if registry_sha != self.frozen_registry_sha256:
                raise _EvidenceError('mismatch', 'registry bytes do not match frozen RunSpec hash')
            registry = _json(registry_bytes)
            if (not isinstance(registry, dict) or registry.get('schema_version') != _REGISTRY_VERSION
                    or registry.get('subject_sha256') != subject_sha or _kinds(registry.get('required_kinds')) != kinds):
                raise _EvidenceError('mismatch', 'registry version, subject or required kinds mismatch')
            entries = registry.get('entries')
            resources_list = registry.get('resources')
            if not isinstance(entries, list) or not isinstance(resources_list, list):
                raise _EvidenceError('failed', 'registry entries or resources missing')
            entries_by_key = {}
            paths = {self.registry_relative_path}
            for entry in entries:
                if (not isinstance(entry, dict) or set(entry) != {'kind', 'sensor_id', 'relative_path', 'file_sha256', 'schema_version', 'subject_sha256'}
                        or entry['kind'] not in _KINDS or not _sha(entry['file_sha256']) or not _sha(entry['subject_sha256'])):
                    raise _EvidenceError('failed', 'malformed registry evidence entry')
                key = (entry['kind'], entry['sensor_id'])
                if key in entries_by_key or entry['relative_path'] in paths:
                    raise _EvidenceError('failed', 'duplicate evidence key or path')
                _relative(entry['relative_path'])
                entries_by_key[key] = entry
                paths.add(entry['relative_path'])
            if set(entries_by_key) != set(expected):
                raise _EvidenceError('missing', 'registry does not contain exactly the required evidence records')
            resources = {'validator_code': set(), 'validation_dataset': set(), 'approval': set()}
            approval_bytes = []
            for item in resources_list:
                if (not isinstance(item, dict) or set(item) != {'kind', 'relative_path', 'file_sha256'}
                        or item['kind'] not in resources or not _sha(item['file_sha256'])):
                    raise _EvidenceError('failed', 'malformed registry resource')
                path = item['relative_path']
                _relative(path)
                if path in paths:
                    raise _EvidenceError('failed', 'duplicate resource or evidence path')
                paths.add(path)
                data = reader.read(path)
                if _hash(data) != item['file_sha256']:
                    raise _EvidenceError('mismatch', 'resource bytes do not match registry')
                resources[item['kind']].add(item['file_sha256'])
                if item['kind'] == 'approval':
                    approval_bytes.append(data)
            if any(not resources[kind] for kind in resources):
                raise _EvidenceError('missing', 'validator, dataset or approval resource missing')
            approved = False
            for data in approval_bytes:
                approval = _json(data)
                if (isinstance(approval, dict) and approval.get('schema_version') == _APPROVAL_VERSION
                        and approval.get('subject_sha256') == subject_sha and approval.get('verdict') == 'approved'
                        and _nonempty(approval.get('review_id'))):
                    try:
                        approved = _kinds(approval.get('required_kinds')) == kinds or approved
                    except _EvidenceError:
                        pass
            if not approved:
                raise _EvidenceError('missing', 'matching independent approval missing')
            camera_by_id = {camera.sensor_id: camera for camera in subject.cameras}
            items = []
            for key in expected:
                entry = entries_by_key[key]
                actual_sha = None
                try:
                    data = reader.read(entry['relative_path'])
                    actual_sha = _hash(data)
                    if actual_sha != entry['file_sha256']:
                        raise _EvidenceError('mismatch', 'record bytes do not match registry')
                    expected_sha = _canonical_hash(camera_by_id[key[1]]) if key[0] == 'camera_installation' else subject_sha
                    _record_checks(_json(data), entry, subject, expected_sha, resources)
                    items.append(RecoveryEvidenceItem(key[0], key[1], 'verified', actual_sha, 'verified'))
                except _EvidenceError as exc:
                    items.append(RecoveryEvidenceItem(key[0], key[1], exc.status, actual_sha, exc.reason))
            return RecoveryEvidenceReport(registry_sha, subject_sha, tuple(items), all(x.status == 'verified' for x in items))
        except (_EvidenceError, OSError, TypeError, ValueError, OverflowError, RecursionError) as exc:
            status = exc.status if isinstance(exc, _EvidenceError) else 'failed'
            reason = exc.reason if isinstance(exc, _EvidenceError) else 'evidence verification failed'
            keys = expected or (('release', None),)
            items = tuple(RecoveryEvidenceItem(kind, sensor_id, status, None, reason) for kind, sensor_id in keys)
            return RecoveryEvidenceReport(registry_sha, subject_sha, items, False)
