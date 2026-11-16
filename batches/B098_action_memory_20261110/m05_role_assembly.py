"""Assemble a diagnostic role audit through externally scoped read-only ports."""

from hashlib import sha256
import json
import math
import posixpath
import re
import stat
import sys

import m05_episode_audit


_SHA = re.compile(r'[0-9a-f]{64}\Z')
_REQUEST_FIELDS = frozenset(('schema_version', 'request_id', 'scope', 'run_anchor', 'frame_seal',
    'reader_challenge', 'registry_file_identity', 'run_spec_ref', 'capture_manifest_ref', 'capture_inputs',
    'root_identities', 'evidence_root_identities', 'reader_provenance_ref',
    'expected_binding_sha256', 'source_evidence', 'resource_manifest_ref', 'sensor_expectations_ref',
    'completion_receipt_ref', 'limits'))
_CHECKS = ('request', 'registry', 'run_spec', 'capture_manifest', 'reader_session', 'warmup', 'terminal',
           'source_resources', 'preprocessing')
_CONTROL = 'control/readbacks.jsonl'
_UNKNOWN = ('external_request_authentication', 'file_identity_authentication', 'sensor_stream_completeness',
            'terminal_coverage', 'runtime_source_and_device', 'model_weight_resource_manifest_binding',
            'rgb_to_tensor_recomputation', 'token_decode_to_response', 'resource_cleanup')


class _Evidence(Exception):
    def __init__(self, kind, code):
        super().__init__(code)
        self.kind, self.code = kind, code
        self.secondary = []


def _gap(code):
    raise _Evidence('gap', code)


def _bad(code):
    raise _Evidence('mismatch', code)


def _canonical(value):
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'),
                          allow_nan=False).encode('utf-8')
    except (TypeError, ValueError, UnicodeEncodeError, OverflowError):
        _bad('invalid_json_value')


def _decode(raw):
    if type(raw) is not bytes:
        _bad('immutable_bytes_required')
    def pairs(values):
        result = {}
        for key, value in values:
            if key in result:
                _bad('duplicate_json_key')
            result[key] = value
        return result
    def finite(text):
        result = float(text)
        if not math.isfinite(result):
            _bad('nonfinite_json')
        return result
    def constant(_text):
        _bad('nonfinite_json')
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=pairs, parse_float=finite,
                           parse_constant=constant)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OverflowError):
        _bad('invalid_json')
    # Encoding also rejects strings containing unpaired surrogates.
    _canonical(value)
    return value


def _rows(raw):
    lines = raw.splitlines()
    if any(not line.strip() for line in lines):
        _bad('blank_jsonl_row')
    result = [_decode(line) for line in lines]
    if any(type(value) is not dict for value in result):
        _bad('invalid_jsonl_row')
    return result


def _keys(value, fields, *, exact=True):
    if value is None:
        _gap('object_unavailable')
    if type(value) is not dict:
        _bad('invalid_object')
    if not fields <= set(value):
        _gap('object_fields_unavailable')
    if exact and set(value) != fields:
        _bad('unexpected_object_fields')


def _hash(value):
    return type(value) is str and _SHA.fullmatch(value) is not None


def _path(value):
    if (type(value) is not str or not value or value.startswith('/')
            or any(char in value for char in ('\\', ':', '\x00'))
            or any(part in ('', '.', '..') for part in value.split('/'))):
        _bad('invalid_relative_path')
    return value


def _absolute_path(value):
    if (type(value) is not str or not value.startswith('/') or value.startswith('//')
            or value == '/' or '\x00' in value or posixpath.normpath(value) != value):
        _bad('invalid_absolute_path')
    return value


def _identity(value):
    _keys(value, {'kind', 'device', 'file'})
    if (value['kind'] != 'posix_dev_ino' or type(value['device']) is not int or value['device'] < 0
            or type(value['file']) is not int or value['file'] < 1):
        _bad('invalid_file_identity')


def _ref(value):
    _keys(value, {'relative_path', 'nbytes', 'sha256'})
    _path(value['relative_path'])
    if type(value['nbytes']) is not int or value['nbytes'] < 0 or not _hash(value['sha256']):
        _bad('invalid_file_reference')
    return value


def _external_ref(value):
    _keys(value, {'root_id', 'relative_path', 'nbytes', 'sha256'})
    if type(value['root_id']) is not str or not value['root_id']:
        _bad('invalid_evidence_root')
    return _ref({key: value[key] for key in ('relative_path', 'nbytes', 'sha256')})


def _process_identity(value):
    _keys(value, {'pid', 'creation_token', 'parent_pid'})
    if (type(value['pid']) is not int or value['pid'] <= 0
            or type(value['parent_pid']) is not int or value['parent_pid'] < 0
            or type(value['creation_token']) is not str or not value['creation_token']):
        _bad('invalid_process_identity')


def _metadata(value):
    if value is None:
        return
    _keys(value, {'mode', 'nlink', 'size', 'mtime_ns', 'ctime_ns'})
    if any(type(item) is not int or item < 0 for item in value.values()):
        _bad('invalid_file_metadata')
    if not stat.S_ISREG(value['mode']) or value['nlink'] != 1:
        _bad('reader_file_type_or_links_differ')


def _issue(stage, problem, actor_id=None, frame=None):
    return {'stage': stage, 'kind': problem.kind, 'code': problem.code, 'actor_id': actor_id,
            'frame': frame if type(frame) is int else None}


def _reader_session(receipt, confirmation, *, request, request_sha256, read_refs, completed_refs, remember):
    """Compare session claims; authentication remains the supervisor's responsibility."""
    scope, challenge = request['scope'], request['reader_challenge']
    if receipt is None:
        remember('reader_session', _Evidence('gap', 'reader_session_receipt_unavailable'))
        return None


    try:
        _keys(receipt, {'schema_version', 'scope', 'request_sha256', 'reader_challenge',
                        'process_identity', 'files', 'errors'})
        digest = sha256(_canonical(receipt)).hexdigest()
        if (receipt['schema_version'] != 'm05.role_reader_session.v1' or receipt['scope'] != scope
                or receipt['request_sha256'] != request_sha256 or receipt['reader_challenge'] != challenge):
            _bad('reader_session_binding_differs')
        _process_identity(receipt['process_identity'])
        if type(receipt['files']) is not list or type(receipt['errors']) is not list:
            _bad('invalid_reader_session')
        roots = {(item['role'], item['root_id']) for item in request['root_identities']}
        roots.update(('evidence', item['root_id']) for item in request['evidence_root_identities'])
        seen, previous = set(), None
        for item in receipt['files']:
            _keys(item, {'root', 'root_id', 'relative_path', 'file_identity_before', 'file_identity_after',
                         'metadata_before', 'metadata_after', 'nbytes', 'sha256', 'eof'})
            role, root_id = item['root'], item['root_id']
            if (role not in ('trace', 'capture', 'source', 'runtime', 'evidence')
                    or (role in ('trace', 'capture', 'source') and root_id is not None)
                    or (role in ('runtime', 'evidence') and (type(root_id) is not str or not root_id))):
                _bad('invalid_reader_file_root')
            if (role, root_id) not in roots:
                _bad('reader_file_root_differs')
            path = _path(item['relative_path'])
            key = (role, root_id, path)
            order = (role, root_id or '', path)
            if previous is not None and order <= previous:
                _bad('reader_files_not_unique_and_sorted')
            previous = order
            seen.add(key)
            if role in ('trace', 'capture', 'evidence') and key not in read_refs:
                _bad('reader_file_outside_request')
            for field in ('file_identity_before', 'file_identity_after'):
                if item[field] is not None:
                    _identity(item[field])
            if item['file_identity_before'] is None or item['file_identity_after'] is None:
                remember('reader_session', _Evidence('gap', 'reader_file_identity_unavailable'))
            elif item['file_identity_before'] != item['file_identity_after']:
                _bad('reader_file_identity_changed')
            if role == 'trace' and key in read_refs and request['run_spec_ref']['file_identity'] is not None:
                for field in ('file_identity_before', 'file_identity_after'):
                    if item[field] is not None and item[field] != request['run_spec_ref']['file_identity']:
                        _bad('run_spec_reader_identity_differs')
            for field in ('metadata_before', 'metadata_after'):
                _metadata(item[field])
            if item['metadata_before'] is None or item['metadata_after'] is None:
                remember('reader_session', _Evidence('gap', 'reader_file_metadata_unavailable'))
            elif item['metadata_before'] != item['metadata_after']:
                _bad('reader_file_metadata_changed')
            if (type(item['nbytes']) is not int or item['nbytes'] < 0 or not _hash(item['sha256'])
                    or type(item['eof']) is not bool):
                _bad('invalid_reader_file_receipt')
            if not item['eof']:
                remember('reader_session', _Evidence('gap', 'reader_file_eof_unavailable'))
            if item['metadata_before'] is not None and item['metadata_before']['size'] != item['nbytes']:
                _bad('reader_file_metadata_size_differs')
            ref = read_refs.get(key)
            if ref and (item['nbytes'] != ref['nbytes'] or item['sha256'] != ref['sha256']):
                _bad('reader_file_receipt_differs')
        if completed_refs - seen:
            remember('reader_session', _Evidence('gap', 'reader_file_receipt_unavailable'))
        if receipt['errors']:
            remember('reader_session', _Evidence('gap', 'reader_session_reported_errors'))
        if confirmation is None:
            remember('reader_session', _Evidence('gap', 'supervisor_confirmation_unavailable'))
        else:
            _keys(confirmation, {'schema_version', 'scope', 'request_sha256', 'reader_challenge',
                                 'process_identity', 'session_receipt_sha256', 'supervisor_id', 'status'})
            _process_identity(confirmation['process_identity'])
            if (confirmation['schema_version'] != 'm05.role_reader_confirmation.v1'
                    or confirmation['scope'] != scope or confirmation['request_sha256'] != request_sha256
                    or confirmation['reader_challenge'] != challenge or confirmation['session_receipt_sha256'] != digest
                    or confirmation['process_identity'] != receipt['process_identity']):
                _bad('supervisor_confirmation_differs')
            if (confirmation['status'] not in ('verified', 'unknown')
                    or type(confirmation['supervisor_id']) is not str or not confirmation['supervisor_id']):
                _bad('invalid_supervisor_confirmation')
            if confirmation['status'] == 'unknown':
                remember('reader_session', _Evidence('gap', 'supervisor_confirmation_unknown'))
            else:
                remember('reader_session', _Evidence('gap', 'supervisor_channel_authentication_unavailable'))
        return digest
    except _Evidence as problem:
        remember('reader_session', problem)
        return None


def _resource_checks(raw, scope, actors, records, remember, checks):
    summaries = {actor: {'actor_id': actor, 'status': 'unknown'} for actor in sorted(actors)}
    checks['source_resources']['actors'] = list(summaries.values())
    if raw is None:
        remember('source_resources', _Evidence('gap', 'resource_manifest_unavailable'))
        return
    try:
        manifest = _decode(raw)
        _keys(manifest, {'schema_version', 'scope', 'actors'})
        if (manifest['schema_version'] != 'm05.role_resource_manifest.v1' or manifest['scope'] != scope
                or type(manifest['actors']) is not list):
            _bad('resource_manifest_scope_differs')
        entries, previous = {}, ''
        for actor in manifest['actors']:
            if type(actor) is not dict:
                remember('source_resources', _Evidence('mismatch', 'invalid_resource_actor'))
                continue
            actor_id = actor.get('actor_id')
            if actor_id is None:
                remember('source_resources', _Evidence('gap', 'resource_actor_id_unavailable'))
                continue
            if type(actor_id) is not str or not actor_id:
                remember('source_resources', _Evidence('mismatch', 'invalid_resource_actor_id'))
                continue
            if actor_id <= previous:
                remember('source_resources', _Evidence('mismatch', 'resource_actors_not_unique_and_sorted'))
            previous = actor_id
            if actor_id not in actors:
                remember('source_resources', _Evidence('mismatch', 'resource_actor_not_registered'))
                continue
            if actor_id in entries:
                continue
            entries[actor_id] = actor
    except _Evidence as problem:
        remember('source_resources', problem)
        return

    version_fields = {'python', 'torch', 'transformers', 'Pillow', 'numpy', 'torch_cuda'}
    kinds = ('model_weight', 'tokenizer', 'model_code', 'tokenizer_code', 'preprocessor')
    for actor_id, summary in summaries.items():
        def issue(kind, code):
            remember('source_resources', _Evidence(kind, code), actor_id)
            if kind == 'mismatch':
                summary['status'] = 'different'

        actor = entries.get(actor_id)
        if actor is None:
            issue('gap', 'role_resource_unavailable')
            continue
        fields = {'actor_id', 'model_id', 'revision', 'files', 'versions'}
        if set(actor) - fields:
            issue('mismatch', 'unexpected_resource_actor_fields')
        for field in fields - set(actor):
            issue('gap', 'role_resource_field_unavailable')
        config = actors[actor_id]['behavior'].get('pure_visual_model', {})
        if type(config) is not dict:
            issue('gap', 'role_model_config_unavailable')
            config = {}
        for field, config_field in (('model_id', 'model'), ('revision', 'revision')):
            value = actor.get(field)
            if value is None:
                continue
            if type(value) is not str or not value:
                issue('mismatch', 'invalid_resource_model')
            elif config.get(config_field) is None:
                issue('gap', 'role_model_config_unavailable')
            elif value != config[config_field]:
                issue('mismatch', 'resource_model_config_differs')
        by_kind, last = {}, None
        files = actor.get('files')
        if files is None:
            issue('gap', 'resource_file_set_incomplete')
            files = []
        elif type(files) is not list:
            issue('mismatch', 'invalid_resource_files')
            files = []
        for item in files:
            try:
                _keys(item, {'kind', 'relative_path', 'nbytes', 'sha256'})
                if item['kind'] not in kinds:
                    _bad('invalid_resource_kind')
                _ref({key: item[key] for key in ('relative_path', 'nbytes', 'sha256')})
                key = (item['kind'], item['relative_path'])
                if last is not None and key <= last:
                    _bad('resource_files_not_unique_and_sorted')
                last = key
                by_kind.setdefault(item['kind'], {})[item['relative_path']] = item['sha256']
            except _Evidence as problem:
                issue(problem.kind, problem.code)
        if any(not by_kind.get(kind) for kind in kinds):
            issue('gap', 'resource_file_set_incomplete')
        versions = actor.get('versions')
        if versions is None:
            issue('gap', 'resource_version_unavailable')
            versions = {}
        elif type(versions) is not dict:
            issue('mismatch', 'invalid_resource_versions')
            versions = {}
        if set(versions) - version_fields:
            issue('mismatch', 'unexpected_resource_versions')
        if version_fields - set(versions):
            issue('gap', 'resource_version_unavailable')
        for value in versions.values():
            if value is None:
                issue('gap', 'resource_version_unavailable')
            elif type(value) is not str or not value:
                issue('mismatch', 'invalid_resource_versions')
        if not records.get(actor_id):
            issue('gap', 'role_resource_consumption_unavailable')
        for record in records.get(actor_id, []):
            observed = record.get('resources')
            if type(observed) is not dict:
                issue('gap', 'role_resource_consumption_unavailable')
                continue
            for field in ('model_id', 'revision'):
                actual, expected = observed.get(field), actor.get(field)
                if actual is None or expected is None:
                    issue('gap', 'role_resource_field_unavailable')
                elif actual != expected:
                    issue('mismatch', 'role_resource_model_differs')
            weights, weight = by_kind.get('model_weight', {}), observed.get('weight_sha256')
            if len(weights) == 1 and weight is not None:
                if weight != next(iter(weights.values())):
                    issue('mismatch', 'role_weight_digest_differs')
            else:
                issue('gap', 'role_weight_binding_unavailable')
            for kind, field in (('tokenizer', 'tokenizer_files_sha256'),
                                ('model_code', 'model_code_sha256'), ('tokenizer_code', 'tokenizer_code_sha256')):
                actual, expected = observed.get(field), by_kind.get(kind, {})
                if type(actual) is not dict or set(actual) != set(expected):
                    issue('gap', 'role_resource_file_set_unavailable')
                if type(actual) is dict and any(actual[name] != expected[name]
                                                for name in set(actual) & set(expected)):
                    issue('mismatch', 'role_resource_file_digest_differs')
            actual_versions = observed.get('versions')
            if type(actual_versions) is not dict:
                issue('gap', 'role_resource_version_unavailable')
            else:
                for key in version_fields:
                    expected, actual = versions.get(key), actual_versions.get(key)
                    if expected is None or actual is None:
                        issue('gap', 'role_resource_version_unavailable')
                    elif expected != actual:
                        issue('mismatch', 'role_resource_version_differs')


def _source_checks(source, external, remember):
    if source is None:
        remember('source_resources', _Evidence('gap', 'client_source_evidence_unavailable'))
        return
    try:
        manifest_raw = external.get((source['manifest_ref']['root_id'], source['manifest_ref']['relative_path']))
        receipt_raw = external.get((source['receipt_ref']['root_id'], source['receipt_ref']['relative_path']))
        if manifest_raw is None or receipt_raw is None:
            _gap('client_source_files_unavailable')
        manifest, receipt = _decode(manifest_raw), _decode(receipt_raw)
        _keys(manifest, {'schema_version', 'modules'})
        _keys(receipt, {'schema_version', 'status', 'scope', 'pid', 'root_identity', 'event_count',
                        'required_modules', 'events'})
        if (manifest['schema_version'] != 'm05.project_source_manifest.v1'
                or receipt['schema_version'] != 'm05.client_source_load_receipt.v1'
                or receipt['status'] != 'diagnostic' or receipt['scope'] != source['scope']
                or type(receipt['pid']) is not int or type(receipt['event_count']) is not int
                or receipt['pid'] != source['process_identity']['pid']
                or receipt['root_identity'] != source['source_root_identity']
                or receipt['event_count'] != source['expected_count']
                or receipt['required_modules'] != source['required_modules']):
            _bad('client_source_receipt_differs')
        if type(receipt['events']) is not list or type(manifest['modules']) is not list:
            _bad('invalid_client_source_evidence')
        if len(receipt['events']) != source['expected_count']:
            _bad('client_source_event_count_differs')
        registered = {}
        for item in manifest['modules']:
            _keys(item, {'module', 'relative_path', 'sha256', 'is_package'})
            if (type(item['module']) is not str or not item['module'] or item['module'] in registered
                    or not _hash(item['sha256']) or type(item['is_package']) is not bool):
                _bad('invalid_client_source_manifest')
            _path(item['relative_path'])
            registered[item['module']] = item
        modules = []
        for index, event in enumerate(receipt['events']):
            _keys(event, {'schema_version', 'scope', 'sequence', 'module', 'relative_path', 'sha256',
                          'nbytes', 'is_package', 'pid', 'identity'})
            name = event['module']
            if (type(name) is not str or name in modules or name not in registered
                    or event['schema_version'] != 'm05.client_source_load.v1'
                    or event['scope'] != source['scope'] or type(event['sequence']) is not int
                    or event['sequence'] != index or type(event['pid']) is not int
                    or event['pid'] != source['process_identity']['pid'] or type(event['is_package']) is not bool
                    or type(event['nbytes']) is not int or event['nbytes'] < 0
                    or any(event[key] != registered[name][key] for key in ('relative_path', 'sha256', 'is_package'))):
                _bad('client_source_event_differs')
            _keys(event['identity'], {'root_id', 'relative_path', 'file_identity', 'root_identity'})
            if (event['identity']['root_id'] != source['scope']['source_root_id']
                    or event['identity']['relative_path'] != event['relative_path']
                    or event['identity']['root_identity'] != source['source_root_identity']):
                _bad('client_source_event_identity_differs')
            _identity(event['identity']['file_identity'])
            modules.append(name)
        if not set(source['required_modules']) <= set(modules):
            _bad('client_source_modules_differ')
        # The complete verifier and worker provenance are separate registered components.
        remember('source_resources', _Evidence('gap', 'client_source_verifier_or_authentication_unavailable'))
    except _Evidence as problem:
        remember('source_resources', problem)


def _time_checks(scope, seal, spec, roles, role_data, records, sensor_raw, completion_raw, remember, checks):
    expectations = {}
    if sensor_raw is None:
        remember('warmup', _Evidence('gap', 'sensor_expectations_unavailable'))
    else:
        try:
            value = _decode(sensor_raw)
            _keys(value, {'schema_version', 'scope', 'roles'})
            if (value['schema_version'] != 'm05.role_sensor_expectations.v1' or value['scope'] != scope
                    or type(value['roles']) is not list):
                _bad('sensor_expectations_scope_differs')
            previous = None
            for item in value['roles']:
                _keys(item, {'actor_id', 'sensor_id', 'capture_frames'})
                actor, sensor = item['actor_id'], item['sensor_id']
                if (type(actor) is not str or actor not in roles or type(sensor) is not str or not sensor
                        or type(item['capture_frames']) is not list
                        or any(type(frame) is not int for frame in item['capture_frames'])):
                    _bad('invalid_sensor_expectations')
                key = (actor, sensor)
                if ((previous is not None and key <= previous)
                        or item['capture_frames'] != sorted(set(item['capture_frames']))):
                    _bad('sensor_expectations_not_unique_and_sorted')
                if any(frame < -spec['scene']['warmup_frames'] or frame > seal['last_frame']
                       for frame in item['capture_frames']):
                    _bad('sensor_expectations_outside_frozen_range')
                previous = key
                expectations[key] = set(item['capture_frames'])
        except _Evidence as problem:
            remember('warmup', problem)
    if completion_raw is None:
        remember('terminal', _Evidence('gap', 'completion_receipt_unavailable'))
    else:
        try:
            completion = _decode(completion_raw)
            _keys(completion, {'schema_version', 'run_id', 'episode_id', 'episode_attempt_id', 'verified',
                               'terminal_frame', 'terminal_reason', 'last_frame', 'final_reason', 'rows',
                               'frame_results_sha256', 'errors'})
            if (completion['schema_version'] != 'replay_result.v1'
                    or any(completion[key] != scope[key] for key in ('run_id', 'episode_id', 'episode_attempt_id'))
                    or type(completion['verified']) is not bool or type(completion['last_frame']) is not int
                    or type(completion['terminal_frame']) is not int or type(completion['rows']) is not int
                    or not _hash(completion['frame_results_sha256']) or type(completion['errors']) is not list):
                _bad('completion_receipt_scope_or_shape_differs')
            if completion['last_frame'] != seal['last_frame'] or completion['rows'] != seal['rows']:
                _bad('completion_receipt_frame_seal_differs')
            if completion['terminal_frame'] < 0 or completion['terminal_frame'] > completion['last_frame']:
                _bad('completion_receipt_terminal_differs')
            if not completion['verified'] or completion['errors']:
                _gap('completion_receipt_unverified')
            remember('terminal', _Evidence('gap', 'completion_receipt_authentication_unavailable'))
        except _Evidence as problem:
            remember('terminal', problem)
    checks['warmup']['roles'] = []
    checks['terminal']['roles'] = []
    for actor in sorted(roles):
        warm = {'actor_id': actor, 'status': 'unknown'}
        terminal = {'actor_id': actor, 'status': 'unknown'}
        checks['warmup']['roles'].append(warm)
        checks['terminal']['roles'].append(terminal)
        data = role_data.get(actor, {})
        try:
            raw = data.get('sensors.jsonl')
            if raw is None:
                _gap('role_sensor_stream_unavailable')
            rows = _rows(raw)
            by_sensor = {}
            first_native = None
            if 'before.jsonl' in data:
                before = _rows(data['before.jsonl'])
                if before and before[0].get('frame') == 0 and type(before[0].get('native_frame')) is int:
                    first_native = before[0]['native_frame']
            if first_native is None:
                remember('warmup', _Evidence('gap', 'role_native_frame_origin_unavailable'), actor)
            elif first_native < 0:
                _bad('negative_native_frame')
            for row in rows:
                frame, native, available, sensor = (row.get(key) for key in
                    ('capture_frame', 'native_frame', 'available_frame', 'sensor_id'))
                if (row.get('actor_id') != actor or row.get('episode_id') != scope['episode_id']
                        or type(sensor) is not str or not sensor or type(frame) is not int
                        or type(native) is not int or type(available) is not int):
                    _bad('role_sensor_identity_or_timing_differs')
                if native < 0:
                    _bad('negative_native_frame')
                if first_native is not None and native != first_native + frame:
                    _bad('role_sensor_native_mapping_differs')
                if frame < -spec['scene']['warmup_frames'] or frame > seal['last_frame'] or available < frame:
                    _bad('role_sensor_outside_frozen_range')
                if row.get('availability') not in ('available', 'unavailable'):
                    _bad('invalid_sensor_availability')
                seen = by_sensor.setdefault(sensor, set())
                if frame in seen:
                    _bad('duplicate_sensor_capture_frame')
                seen.add(frame)
                if row['availability'] == 'unavailable' and frame in expectations.get((actor, sensor), set()):
                    remember('warmup', _Evidence('gap', 'planned_sensor_arrival_failed'), actor, frame)
            for (expected_actor, sensor), frames in expectations.items():
                if expected_actor == actor and frames - by_sensor.get(sensor, set()):
                    remember('warmup', _Evidence('gap', 'planned_sensor_arrivals_unavailable'), actor)
            if not any(key[0] == actor for key in expectations):
                remember('warmup', _Evidence('gap', 'role_sensor_expectations_unavailable'), actor)
            if any(sensor != 'role_' + actor for sensor in by_sensor):
                remember('warmup', _Evidence('gap', 'multiple_role_sensors_unsupported'), actor)
            for record in records.get(actor, []):
                query, cutoff, images = record.get('frame'), record.get('attention_cutoff_frame'), record.get('images')
                if type(query) is not int or type(cutoff) is not int or type(images) is not list:
                    _gap('role_selected_image_timing_unavailable')
                for image in images:
                    if (type(image) is not dict or type(image.get('capture_frame')) is not int
                            or type(image.get('available_frame')) is not int):
                        _gap('role_selected_image_timing_unavailable')
                    if image['capture_frame'] > cutoff or image['available_frame'] > query:
                        _bad('role_selected_image_timing_differs')
        except _Evidence as problem:
            remember('warmup', problem, actor)
            if problem.kind == 'mismatch':
                warm['status'] = 'different'
        parsed = {}
        for name in ('before.jsonl', 'after.jsonl'):
            try:
                if name not in data:
                    _gap('role_frame_stream_unavailable')
                rows = _rows(data[name])
                frames = [row.get('frame') for row in rows]
                if any(type(frame) is not int for frame in frames):
                    _bad('invalid_role_frame')
                if frames != sorted(set(frames)):
                    _bad('role_frames_not_unique_and_sorted')
                if any(frame < 0 or frame > seal['last_frame'] for frame in frames):
                    _bad('role_frames_outside_seal')
                if (len(frames) != seal['rows'] or not frames or frames[0] != seal['first_frame']
                        or frames[-1] != seal['last_frame']):
                    remember('terminal', _Evidence('gap', 'role_frame_coverage_incomplete'), actor)
                parsed[name] = rows
            except _Evidence as problem:
                remember('terminal', problem, actor)
                if problem.kind == 'mismatch':
                    terminal['status'] = 'different'
        if 'before.jsonl' in parsed and 'after.jsonl' in parsed:
            before, after = parsed['before.jsonl'], parsed['after.jsonl']
            if [row['frame'] for row in before] != [row['frame'] for row in after]:
                remember('terminal', _Evidence('gap', 'role_before_after_coverage_differs'), actor)
            if before and before[-1]['frame'] < seal['last_frame']:
                snapshot = before[-1].get('memory_snapshot')
                snapshot = snapshot if type(snapshot) is dict else {}
                history, current = snapshot.get('history'), snapshot.get('current')
                if type(history) is list and history and type(history[-1]) is dict and type(current) is dict:
                    last = history[-1]
                    if (last.get('ended_frame') == before[-1]['frame']
                            and type(last.get('intent_ids')) is list
                            and type(current.get('active_intent_id')) is str and current['active_intent_id']
                            and current.get('active_intent_id') in last['intent_ids']):
                        remember('terminal', _Evidence('gap', 'role_event_terminal_authority_unavailable'),
                                 actor, before[-1]['frame'])


def _read_verified_stream(manager, ref, *, limit, observation=None):
    if observation is not None:
        observation.update(eof_status='unknown', close_status='unknown')
    if ref['nbytes'] > limit:
        _gap('file_limit_exceeded')
    try:
        stream = manager.__enter__()
    except (OSError, ValueError, EOFError):
        _gap('reader_enter_failed')
    primary = None
    try:
        blocks, total = [], 0
        while True:
            block = stream.read(min(1024 * 1024, ref['nbytes'] - total + 1))
            if type(block) is not bytes:
                _bad('reader_returned_nonbytes')
            if not block:
                if observation is not None:
                    observation['eof_status'] = 'complete'
                break
            total += len(block)
            if total > ref['nbytes'] or total > limit:
                _bad('file_size_differs')
            blocks.append(block)
        raw = b''.join(blocks)
        if len(raw) != ref['nbytes'] or sha256(raw).hexdigest() != ref['sha256']:
            _bad('file_bytes_differ')
    except (OSError, ValueError, EOFError):
        primary = _Evidence('gap', 'reader_stream_failed')
    except BaseException as exc:
        primary = exc
    try:
        manager.__exit__(type(primary), primary, primary.__traceback__) if primary else manager.__exit__(None, None, None)
        if observation is not None:
            observation['close_status'] = 'complete'
    except Exception as close_error:
        if observation is not None:
            observation['close_status'] = 'failed'
        if isinstance(primary, _Evidence):
            primary.secondary.append('reader_close_failed')
        elif primary is not None:
            note = 'reader close also failed: ' + type(close_error).__name__
            try:
                primary.__notes__ = [*getattr(primary, '__notes__', []), note]
            except Exception:
                pass
        elif primary is None:
            if isinstance(close_error, (OSError, ValueError, EOFError)):
                primary = _Evidence('gap', 'reader_close_failed')
            else:
                raise
    if primary is not None:
        raise primary
    return raw


def _prepare_assembly_request(request_bytes, *, expected_request_sha256):
    result = {'request_sha256': None, 'scope': None, 'file_refs_sha256': None, 'binding_sha256': None,
              'issues': []}
    checks = {'request': {'status': 'unknown'}, 'reader_session': {'status': 'unknown'}}

    def remember(stage, problem, actor_id=None, frame=None):
        result['issues'].append(_issue(stage, problem, actor_id, frame))
        for code in problem.secondary:
            result['issues'].append(_issue(stage, _Evidence('gap', code), actor_id, frame))
        if problem.kind == 'mismatch' and stage in checks:
            checks[stage]['status'] = 'different'

    def outcome(prepared):
        return {**result, 'request_status': checks['request']['status'], 'prepared': prepared}

    try:
        if expected_request_sha256 is None:
            _gap('external_request_digest_unavailable')
        if not _hash(expected_request_sha256):
            _bad('invalid_external_request_digest')
        if type(request_bytes) is not bytes:
            _bad('immutable_bytes_required')
        result['request_sha256'] = sha256(request_bytes).hexdigest()
        if result['request_sha256'] != expected_request_sha256:
            _bad('external_request_digest_differs')
        request = _decode(request_bytes)
        _keys(request, _REQUEST_FIELDS)
        if _canonical(request) != request_bytes or request['schema_version'] != 'm05.role_assembly_request.v1':
            _bad('invalid_assembly_request')
        if type(request['request_id']) is not str or not request['request_id']:
            _bad('invalid_request_id')
        challenge = request['reader_challenge']
        if challenge is None:
            remember('reader_session', _Evidence('gap', 'reader_challenge_unavailable'))
        elif not _hash(challenge):
            _bad('invalid_reader_challenge')
        if request['registry_file_identity'] is None:
            _gap('registry_file_identity_unavailable')
        _identity(request['registry_file_identity'])
        scope = request['scope']
        _keys(scope, {'schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id', 'registry_sha256'})
        if (scope['schema_version'] != 'replay_run_scope.v1' or not _hash(scope['registry_sha256'])
                or any(type(scope[key]) is not str or not scope[key]
                       for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'))):
            _bad('invalid_run_scope')
        result['scope'] = scope
        anchor = request['run_anchor']
        _keys(anchor, {'schema_version', 'plan_id', 'registry_path', 'registry_sha256'})
        if (anchor['schema_version'] != 'capture_run_anchor.v1' or anchor['plan_id'] != scope['plan_id']
                or anchor['registry_sha256'] != scope['registry_sha256']):
            _bad('run_anchor_differs')
        _absolute_path(anchor['registry_path'])
        seal = request['frame_seal']
        _keys(seal, {'schema_version', 'episode_id', 'steps_relative_path', 'steps_sha256', 'steps_nbytes',
                     'rows', 'first_frame', 'last_frame', 'run_spec_relative_path', 'run_spec_file_sha256'})
        if (seal['schema_version'] != 'frame_seal.v1' or seal['episode_id'] != scope['episode_id']
                or not _hash(seal['steps_sha256']) or not _hash(seal['run_spec_file_sha256'])
                or any(type(seal[key]) is not int or seal[key] < 0
                       for key in ('steps_nbytes', 'rows', 'first_frame', 'last_frame'))
                or seal['first_frame'] != 0 or seal['last_frame'] < seal['first_frame']
                or seal['rows'] != seal['last_frame'] + 1):
            _bad('invalid_frame_seal')
        _path(seal['steps_relative_path'])
        spec_ref = request['run_spec_ref']
        _keys(spec_ref, {'relative_path', 'nbytes', 'sha256', 'file_identity', 'identity_basis'})
        spec_ref_small = _ref({key: spec_ref[key] for key in ('relative_path', 'nbytes', 'sha256')})
        if (spec_ref_small['relative_path'] != seal['run_spec_relative_path']
                or spec_ref_small['sha256'] != seal['run_spec_file_sha256']):
            _bad('run_spec_seal_differs')
        basis = spec_ref['identity_basis']
        if basis == 'unavailable':
            if spec_ref['file_identity'] is not None:
                _bad('run_spec_identity_state_differs')
            remember('reader_session', _Evidence('gap', 'run_spec_file_identity_unavailable'))
        elif basis in ('seal', 'postrun'):
            _identity(spec_ref['file_identity'])
        else:
            _bad('invalid_run_spec_identity_basis')
        manifest_ref = _ref(request['capture_manifest_ref'])
        if type(request['capture_inputs']) is not list:
            _bad('invalid_capture_inputs')
        capture_refs = {}
        previous = ''
        for item in request['capture_inputs']:
            ref = _ref(item)
            name = ref['relative_path']
            if name <= previous:
                _bad('capture_inputs_not_unique_and_sorted')
            previous = name
            capture_refs[name] = ref
        if capture_refs.get(manifest_ref['relative_path']) != manifest_ref:
            _bad('capture_manifest_reference_differs')
        limits = request['limits']
        _keys(limits, {'max_roles', 'max_files', 'max_file_bytes', 'max_total_bytes'})
        if any(type(value) is not int or value < 0 for value in limits.values()):
            _bad('invalid_assembly_limits')
        if type(request['root_identities']) is not list:
            _bad('invalid_root_identities')
        roots, root_paths, root_files = {}, [], set()
        previous = None
        for item in request['root_identities']:
            _keys(item, {'role', 'root_id', 'path', 'file_identity'})
            role, root_id = item['role'], item['root_id']
            if (role not in ('trace', 'capture', 'source', 'runtime')
                    or (role == 'runtime' and (type(root_id) is not str or not root_id))
                    or (role != 'runtime' and root_id is not None)):
                _bad('invalid_root_identity')
            path = _absolute_path(item['path'])
            if any(posixpath.commonpath((path, other)) in (path, other) for other in root_paths):
                _bad('root_paths_overlap')
            root_paths.append(path)
            key = (role, root_id or '')
            if previous is not None and key <= previous:
                _bad('root_identities_not_unique_and_sorted')
            previous = key
            if item['file_identity'] is not None:
                _identity(item['file_identity'])
                file_key = (item['file_identity']['device'], item['file_identity']['file'])
                if file_key in root_files:
                    _bad('root_file_identities_alias')
                root_files.add(file_key)
            roots[(role, root_id)] = item
        for key in (('trace', None), ('capture', None), ('source', None)):
            if key not in roots or roots[key]['file_identity'] is None:
                _gap('root_identity_unavailable')
        for role in ('trace', 'capture'):
            path = roots[(role, None)]['path']
            if posixpath.commonpath((anchor['registry_path'], path)) == path:
                _bad('registry_inside_output_root')
        evidence_roots = {}
        if type(request['evidence_root_identities']) is not list:
            _bad('invalid_evidence_roots')
        previous = ''
        for item in request['evidence_root_identities']:
            _keys(item, {'root_id', 'path', 'file_identity'})
            root_id = item['root_id']
            if type(root_id) is not str or not root_id or root_id <= previous:
                _bad('invalid_evidence_root')
            path = _absolute_path(item['path'])
            if any(posixpath.commonpath((path, other)) in (path, other) for other in root_paths):
                _bad('evidence_root_paths_overlap')
            root_paths.append(path)
            if item['file_identity'] is not None:
                _identity(item['file_identity'])
                file_key = (item['file_identity']['device'], item['file_identity']['file'])
                if file_key in root_files:
                    _bad('evidence_root_file_identities_alias')
                root_files.add(file_key)
            evidence_roots[root_id] = item
            previous = root_id
        external_refs = []
        for field in ('reader_provenance_ref', 'resource_manifest_ref', 'sensor_expectations_ref',
                      'completion_receipt_ref'):
            ref = request[field]
            if ref is not None:
                _external_ref(ref)
                external_refs.append(ref)
        source = request['source_evidence']
        if source is not None:
            _keys(source, {'scope', 'manifest_ref', 'receipt_ref', 'expected_count', 'required_modules',
                           'process_identity', 'source_root_identity'})
            _keys(source['scope'], {'schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id',
                                    'execution_registry_sha256', 'manifest_sha256', 'core_sha256',
                                    'wrapper_sha256', 'bootstrap_sha256', 'source_root_id'})
            if (source['scope']['schema_version'] != 'm05.client_source_scope.v1'
                    or any(source['scope'][key] != scope[key] for key in
                           ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'))
                    or any(not _hash(source['scope'][key]) for key in
                           ('execution_registry_sha256', 'manifest_sha256', 'core_sha256',
                            'wrapper_sha256', 'bootstrap_sha256'))
                    or type(source['scope']['source_root_id']) is not str or not source['scope']['source_root_id']
                    or type(source['expected_count']) is not int or source['expected_count'] < 1
                    or type(source['required_modules']) is not list
                    or any(type(name) is not str or not name for name in source['required_modules'])
                    or source['required_modules'] != sorted(set(source['required_modules']))):
                _bad('source_expectations_differ')
            _process_identity(source['process_identity'])
            _identity(source['source_root_identity'])
            for field in ('manifest_ref', 'receipt_ref'):
                _external_ref(source[field])
                external_refs.append(source[field])
            if source['manifest_ref']['sha256'] != source['scope']['manifest_sha256']:
                _bad('source_manifest_reference_differs')
        external_by_path = {}
        for ref in external_refs:
            if ref['root_id'] not in evidence_roots or evidence_roots[ref['root_id']]['file_identity'] is None:
                _gap('evidence_root_identity_unavailable')
            key = (ref['root_id'], ref['relative_path'])
            if key in external_by_path and external_by_path[key] != ref:
                _bad('external_evidence_reference_differs')
            external_by_path[key] = ref
        file_refs = {'run_spec': dict(root='trace', **spec_ref_small),
                     'capture_manifest': dict(root='capture', **manifest_ref),
                     'capture_inputs': [dict(root='capture', **item) for item in request['capture_inputs']
                                        if item['relative_path'] != manifest_ref['relative_path']]}
        result['file_refs_sha256'] = sha256(_canonical(file_refs)).hexdigest()
        result['binding_sha256'] = sha256(_canonical({'scope': scope, 'file_refs': file_refs})).hexdigest()
        expected_binding = request['expected_binding_sha256']
        if expected_binding is None:
            remember('request', _Evidence('gap', 'external_file_binding_unavailable'))
        elif not _hash(expected_binding) or expected_binding != result['binding_sha256']:
            _bad('external_file_binding_differs')
        checks['request']['status'] = 'matched' if expected_binding is not None else 'unknown'
    except _Evidence as problem:
        remember('request', problem)
        return outcome(None)
    return outcome({'request': request, 'scope': scope, 'anchor': anchor, 'seal': seal,
                    'spec_ref': spec_ref, 'spec_ref_small': spec_ref_small, 'manifest_ref': manifest_ref,
                    'capture_refs': capture_refs, 'limits': limits, 'roots': roots, 'evidence_roots': evidence_roots,
                    'external_refs': external_refs, 'source': source, 'challenge': challenge, 'file_refs': file_refs,
                    'expected_binding': expected_binding})


def assemble_role_episode(request_bytes, *, expected_request_sha256, ports):
    """Read only the scoped files needed for a diagnostic episode role audit."""
    checks = {name: {'status': 'unknown'} for name in _CHECKS}
    checks['preprocessing'].update(recorded_parameters='unknown', stored_png_and_tensor_hashes='unknown',
                                   rgb_to_tensor_recomputation='unknown')
    result = {'schema_version': 'm05.role_assembly_result.v1', 'status': 'diagnostic_role_assembly',
              'result': 'unknown', 'request_sha256': None, 'scope': None, 'file_refs_sha256': None,
              'binding_sha256': None, 'reader_session_sha256': None, 'checks': checks,
              'role_diagnostic': None, 'issues': [], 'unknown': list(_UNKNOWN), 'formal_episode_complete': False}
    opened = False
    reader_receipt = None

    def remember(stage, problem, actor_id=None, frame=None):
        result['issues'].append(_issue(stage, problem, actor_id, frame))
        for code in problem.secondary:
            result['issues'].append(_issue(stage, _Evidence('gap', code), actor_id, frame))
        if problem.kind == 'mismatch' and stage in checks:
            checks[stage]['status'] = 'different'

    def finish_result():
        problems = list(result['issues'])
        diagnostic = result['role_diagnostic']
        if diagnostic and diagnostic.get('result') == 'failed':
            result['result'] = 'failed'
        if any(item['kind'] == 'mismatch' for item in problems):
            result['result'] = 'failed'
        return result

    def open_port(method, *args):
        nonlocal opened
        opened = True
        try:
            return method(*args)
        except (OSError, ValueError, EOFError):
            _gap('reader_open_failed')

    # Authenticate and freeze the entire request before touching any port.
    preparation = _prepare_assembly_request(request_bytes, expected_request_sha256=expected_request_sha256)
    for field in ('request_sha256', 'scope', 'file_refs_sha256', 'binding_sha256'):
        result[field] = preparation[field]
    result['issues'].extend(preparation['issues'])
    checks['request']['status'] = preparation['request_status']
    prepared = preparation['prepared']
    if prepared is None:
        return finish_result()
    request, scope, anchor, seal = (prepared[key] for key in ('request', 'scope', 'anchor', 'seal'))
    spec_ref, spec_ref_small, manifest_ref = (prepared[key] for key in ('spec_ref', 'spec_ref_small', 'manifest_ref'))
    capture_refs, limits, roots = (prepared[key] for key in ('capture_refs', 'limits', 'roots'))
    external_refs, source, challenge = (prepared[key] for key in ('external_refs', 'source', 'challenge'))
    file_refs, expected_binding = (prepared[key] for key in ('file_refs', 'expected_binding'))

    files, manifest, spec = {}, None, None
    external, all_role_data, records = {}, {}, {}
    read_refs, completed_refs = {}, set()
    used_count = used_bytes = 0

    def tracked_read(method, argument, ref, root, root_id=None):
        key = (root, root_id, ref['relative_path'])
        read_refs[key] = ref
        manager = open_port(method, argument)
        raw = _read_verified_stream(manager, ref, limit=limits['max_file_bytes'])
        completed_refs.add(key)
        return raw

    def read_external(ref):
        nonlocal used_count, used_bytes
        key = (ref['root_id'], ref['relative_path'])
        if key in external:
            return external[key]
        try:
            if (used_count >= limits['max_files'] or ref['nbytes'] > limits['max_file_bytes']
                    or used_bytes + ref['nbytes'] > limits['max_total_bytes']):
                _gap('total_file_limit_exceeded')
            method = getattr(ports, 'open_external_evidence', None)
            if not callable(method):
                _gap('external_evidence_port_unavailable')
            raw = tracked_read(method, ref, ref, 'evidence', ref['root_id'])
            used_count += 1
            used_bytes += len(raw)
            external[key] = raw
            return raw
        except _Evidence as problem:
            remember('source_resources', problem)
            return None

    try:
        try:
            if limits['max_files'] < 1:
                _gap('total_file_limit_exceeded')
            registry_raw = open_port(ports.read_registry, anchor)
            if type(registry_raw) is bytes and (len(registry_raw) > limits['max_file_bytes']
                                                or len(registry_raw) > limits['max_total_bytes']):
                _gap('total_file_limit_exceeded')
            if type(registry_raw) is not bytes or sha256(registry_raw).hexdigest() != scope['registry_sha256']:
                _bad('registry_bytes_differ')
            used_count, used_bytes = 1, len(registry_raw)
            registry = _decode(registry_raw)
            _keys(registry, {'schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id',
                             'run_spec', 'run_spec_sha256', 'trace_root', 'capture_root', 'source_root',
                             'python_runtime'}, exact=False)
            if (_canonical(registry) != registry_raw or registry['schema_version'] != 'capture_run_registry.v2'
                    or any(registry[key] != scope[key] for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'))
                    or registry['trace_root'] != roots[('trace', None)]['path']
                    or registry['capture_root'] != roots[('capture', None)]['path']
                    or registry['source_root'] != roots[('source', None)]['path']):
                _bad('registry_scope_or_roots_differ')
            _keys(registry['python_runtime'], {'runtime_roots'}, exact=False)
            if type(registry['python_runtime']['runtime_roots']) is not list:
                _bad('invalid_registered_runtime_roots')
            expected_runtime = set()
            for runtime in registry['python_runtime']['runtime_roots']:
                _keys(runtime, {'root_id', 'path'}, exact=False)
                if type(runtime['root_id']) is not str or not runtime['root_id'] or runtime['root_id'] in expected_runtime:
                    _bad('invalid_registered_runtime_roots')
                expected_runtime.add(runtime['root_id'])
                key = ('runtime', runtime['root_id'])
                if key not in roots or roots[key]['file_identity'] is None:
                    _gap('runtime_root_identity_unavailable')
                if roots[key]['path'] != runtime['path']:
                    _bad('registry_scope_or_roots_differ')
            if {key[1] for key in roots if key[0] == 'runtime'} != expected_runtime:
                _bad('runtime_roots_differ')
            if (type(registry['run_spec']) is not dict or not _hash(registry['run_spec_sha256'])
                    or sha256(_canonical(registry['run_spec'])).hexdigest() != registry['run_spec_sha256']):
                _bad('registered_run_spec_differs')
            checks['registry']['status'] = 'matched'
        except _Evidence as problem:
            remember('registry', problem)
            registry = None
        if registry is not None:
            try:
                if (used_count >= limits['max_files'] or spec_ref_small['nbytes'] > limits['max_file_bytes']
                        or used_bytes + spec_ref_small['nbytes'] > limits['max_total_bytes']):
                    _gap('total_file_limit_exceeded')
                run_raw = tracked_read(ports.open_trace_run_spec, spec_ref, spec_ref_small, 'trace')
                used_count += 1
                used_bytes += len(run_raw)
                spec = _decode(run_raw)
                if type(spec) is not dict or _canonical(spec) != _canonical(registry['run_spec']):
                    _bad('actual_run_spec_differs')
                _keys(spec, {'episodes', 'scene', 'clock'}, exact=False)
                if (type(spec['episodes']) is not list or len(spec['episodes']) != 1
                        or type(spec['episodes'][0]) is not dict
                        or spec['episodes'][0].get('episode_id') != scope['episode_id']):
                    _bad('episode_scope_differs')
                _keys(spec['scene'], {'actors', 'warmup_frames'}, exact=False)
                if (type(spec['scene']['actors']) is not list or type(spec['scene']['warmup_frames']) is not int
                        or spec['scene']['warmup_frames'] < 0):
                    _bad('invalid_scene_configuration')
                actors, role_actors = {}, []
                for actor in spec['scene']['actors']:
                    _keys(actor, {'actor_id', 'behavior'}, exact=False)
                    actor_id = actor['actor_id']
                    if type(actor_id) is not str or not actor_id or actor_id in actors or type(actor['behavior']) is not dict:
                        _bad('invalid_actor_configuration')
                    actors[actor_id] = actor
                    if actor['behavior'].get('kind') == 'pure_visual_role':
                        role_actors.append(actor_id)
                if len(role_actors) > limits['max_roles']:
                    _gap('role_limit_exceeded')
                if not role_actors:
                    _gap('role_actor_unavailable')
                checks['run_spec']['status'] = 'matched'
            except _Evidence as problem:
                remember('run_spec', problem)
                spec = None
        if spec is not None:
            for ref in external_refs:
                read_external(ref)
        if spec is not None:
            try:
                if (used_count >= limits['max_files'] or manifest_ref['nbytes'] > limits['max_file_bytes']
                        or used_bytes + manifest_ref['nbytes'] > limits['max_total_bytes']):
                    _gap('total_file_limit_exceeded')
                manifest_raw = tracked_read(ports.open_capture_manifest, manifest_ref, manifest_ref, 'capture')
                used_count += 1
                used_bytes += len(manifest_raw)
                manifest = _decode(manifest_raw)
                _keys(manifest, {'schema_version', 'episode_id', 'status', 'partitions', 'item_counts'}, exact=False)
                if (manifest['schema_version'] != 'evidence_capture_manifest.v1'
                        or manifest['episode_id'] != scope['episode_id']
                        or manifest['status'] not in ('complete', 'incomplete')
                        or type(manifest['partitions']) is not list or type(manifest['item_counts']) is not dict):
                    _bad('capture_manifest_differs')
                partitions = {}
                for item in manifest['partitions']:
                    _keys(item, {'relative_path'}, exact=False)
                    name = _path(item['relative_path'])
                    root = item.get('root', 'capture')
                    if root not in ('capture', 'trace') or (root, name) in partitions:
                        _bad('invalid_capture_partition')
                    partitions[(root, name)] = item
                if manifest['status'] == 'incomplete':
                    remember('capture_manifest', _Evidence('gap', 'capture_manifest_incomplete'))
                else:
                    checks['capture_manifest']['status'] = 'matched'
            except _Evidence as problem:
                remember('capture_manifest', problem)
                manifest = None

        def acquire(name, permission, open_file, actor_id=None):
            nonlocal used_count, used_bytes
            if name in files:
                return files[name]
            try:
                ref = capture_refs.get(name)
                item = partitions.get(('capture', name))
                if ref is None or item is None:
                    _gap('capture_partition_unavailable')
                if item.get('permission') is None or item.get('sha256') is None:
                    _gap('capture_partition_metadata_unavailable')
                if item['permission'] != permission or item['sha256'] != ref['sha256']:
                    _bad('capture_partition_identity_differs')
                if (used_count >= limits['max_files'] or ref['nbytes'] > limits['max_file_bytes']
                        or used_bytes + ref['nbytes'] > limits['max_total_bytes']):
                    _gap('total_file_limit_exceeded')
                raw = tracked_read(open_file, ref, ref, 'capture')
                files[name] = raw
                used_count += 1
                used_bytes += len(raw)
                return raw
            except _Evidence as problem:
                remember('capture', problem, actor_id)
                return None

        if manifest is not None:
            acquire(_CONTROL, 'control_audit', ports.open_control)
            for actor_id in sorted(role_actors):
                prefix = 'roles/' + sha256(actor_id.encode('utf-8')).hexdigest() + '/'
                try:
                    role_port = open_port(ports.bind_role, actor_id)
                except _Evidence as problem:
                    remember('role_input', problem, actor_id)
                    continue
                permission = 'role:' + actor_id
                role_data = {}
                all_role_data[actor_id] = role_data
                records[actor_id] = []
                for name in ('before.jsonl', 'after.jsonl', 'scheduler_submissions.jsonl', 'sensors.jsonl'):
                    raw = acquire(prefix + name, permission, role_port.open_file, actor_id)
                    if raw is not None:
                        role_data[name] = raw
                if 'sensors.jsonl' in role_data:
                    try:
                        sensor_rows = _rows(role_data['sensors.jsonl'])
                        if any(row.get('sensor_id') != 'role_' + actor_id for row in sensor_rows):
                            files.pop(prefix + 'sensors.jsonl', None)
                    except _Evidence as problem:
                        remember('warmup', problem, actor_id)
                try:
                    for row in _rows(role_data['after.jsonl']) if 'after.jsonl' in role_data else ():
                        frame = row.get('frame')
                        if (row.get('actor_id') != actor_id or row.get('episode_id') != scope['episode_id']
                                or type(frame) is not int or frame < 0):
                            _bad('role_after_identity_differs')
                        if row.get('model_query_status') != 'queried':
                            continue
                        ref = row.get('consumed_evidence_ref')
                        _keys(ref, {'relative_path', 'sha256'})
                        name = _path(ref['relative_path'])
                        if not name.startswith(prefix):
                            _bad('role_artifact_outside_permission')
                        if name not in capture_refs or ref['sha256'] != capture_refs[name]['sha256']:
                            _bad('role_artifact_reference_differs')
                        raw = acquire(name, permission, role_port.open_file, actor_id)
                        if raw is None:
                            continue
                        record = _decode(raw)
                        _keys(record, {'episode_id', 'actor_id', 'frame', 'images', 'image_tensor'}, exact=False)
                        if (record['episode_id'] != scope['episode_id'] or record['actor_id'] != actor_id
                                or type(record['frame']) is not int or record['frame'] != frame):
                            _bad('role_consumption_identity_differs')
                        records[actor_id].append(record)
                        if type(record['images']) is not list:
                            _bad('invalid_consumed_images')
                        refs_to_read = []
                        for image in record['images']:
                            _keys(image, {'relative_path', 'png_sha256'}, exact=False)
                            refs_to_read.append((image['relative_path'], image['png_sha256']))
                        tensor = record['image_tensor']
                        if tensor is not None:
                            _keys(tensor, {'relative_path', 'sha256'}, exact=False)
                            refs_to_read.append((tensor['relative_path'], tensor['sha256']))
                        for artifact, digest in refs_to_read:
                            _path(artifact)
                            if not artifact.startswith(prefix):
                                _bad('role_artifact_outside_permission')
                            if artifact not in capture_refs or digest != capture_refs[artifact]['sha256']:
                                _bad('role_artifact_reference_differs')
                            acquire(artifact, permission, role_port.open_file, actor_id)
                except _Evidence as problem:
                    remember('role_input', problem, actor_id)
    finally:
        if opened:
            prior = sys.exc_info()[1]
            try:
                reader_receipt = ports.finish()
            except BaseException as close_error:
                if isinstance(close_error, (OSError, ValueError, EOFError)):
                    remember('reader_session', _Evidence('gap', 'reader_session_close_failed'))
                elif prior is None:
                    raise
                if prior is not None:
                    try:
                        prior.__notes__ = [*getattr(prior, '__notes__', []),
                                           'reader finish also failed: ' + type(close_error).__name__]
                    except Exception:
                        pass

    confirmation = None
    if opened:
        receiver = getattr(ports, 'receive_supervisor_confirmation', None)
        if callable(receiver):
            try:
                confirmation = receiver(scope, result['request_sha256'], challenge)
            except (OSError, ValueError, EOFError):
                remember('reader_session', _Evidence('gap', 'supervisor_confirmation_failed'))
    result['reader_session_sha256'] = _reader_session(reader_receipt, confirmation, request=request,
        request_sha256=result['request_sha256'], read_refs=read_refs, completed_refs=completed_refs, remember=remember)
    if spec is not None:
        def evidence(field):
            ref = request[field]
            return None if ref is None else external.get((ref['root_id'], ref['relative_path']))
        _time_checks(scope, seal, spec, role_actors, all_role_data, records, evidence('sensor_expectations_ref'),
                     evidence('completion_receipt_ref'), remember, checks)
        _source_checks(source, external, remember)
        _resource_checks(evidence('resource_manifest_ref'), scope, {actor: actors[actor] for actor in role_actors},
                         records, remember, checks)
    if spec is not None and manifest is not None:
        diagnostic = m05_episode_audit.audit_episode_bytes(scope, registry_bytes=registry_raw, run_spec_bytes=run_raw,
            capture_manifest_bytes=manifest_raw, file_refs=file_refs, expected_binding_sha256=expected_binding,
            capture_files=files)
        result['role_diagnostic'] = diagnostic
        role_inputs = [role['input'] for role in diagnostic['roles']]
        if role_inputs and all(item['metrics'].get('queries', 0) > 0
                               and 'stored_png_and_tensor_hashes' in item['verified'] for item in role_inputs):
            checks['preprocessing']['recorded_parameters'] = 'matched'
            checks['preprocessing']['stored_png_and_tensor_hashes'] = 'matched'
        checks['preprocessing']['status'] = 'unknown'
    return finish_result()
