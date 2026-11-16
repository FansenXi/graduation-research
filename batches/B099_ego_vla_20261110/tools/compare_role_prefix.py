"""Compare scoped role projections without opening files or authenticating sources."""
from __future__ import annotations

import hashlib
import json
import math
import re
from copy import deepcopy


# Populated only after the corresponding production RunSpec fields are registered.
_EGO_METHOD_FIELDS = frozenset()
_IDENTITY_FIELDS = frozenset({'/episodes/0/episode_id', '/resources/output', '/resources/_config_path'})
_HASH = re.compile(r'^[0-9a-f]{64}$')
_NAME = re.compile(r'^[A-Za-z0-9_.:-]{1,256}$')
_SCOPE = ('schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id', 'registry_sha256')
_PLAN = ('schema_version', 'pair_id', 'protocol_sha256', 'boundary_frame', 'physics_step_ns',
         'ego_actor_id', 'role_actor_ids', 'left', 'right', 'png_bytes_must_match',
         'run_identity_fields', 'ego_method_fields')
_SIDE = ('schema_version', 'scope', 'registry_bytes', 'run_spec_bytes', 'assembly_request_bytes',
         'assembly_result_bytes', 'episode_report_bytes', 'role_views')
_VIEW = ('actor_id', 'result', 'issues', 'view_request_bytes', 'view_request_sha256',
         'role_subset_bytes', 'role_subset_sha256', 'projection_bytes', 'projection_sha256')
_REQUEST = ('schema_version', 'pair_id', 'plan_sha256', 'side', 'scope', 'actor_id', 'first_frame',
            'last_frame', 'assembly_request_sha256', 'assembly_result_sha256', 'episode_report_sha256', 'file_refs_sha256',
            'expected_binding_sha256', 'challenge')
_SUBSET = ('schema_version', 'scope', 'actor_id', 'actual_inputs', 'control_selection')
_PROJECTION = ('schema_version', 'scope', 'actor_id', 'request_sha256', 'assembly_result_sha256', 'episode_report_sha256',
               'input_snapshot_sha256', 'file_refs_sha256', 'role_subset_sha256', 'file_checks',
               'session_finish_status', 'frames')
_FRAME = ('frame', 'native_frame', 'time_ns', 'time_basis', 'context', 'decision', 'control_readback', 'query')
_CONTEXT = ('own_feedback', 'task', 'active_intent', 'active_plan', 'scheduler_snapshot', 'applied_intent_id')
_DECISION = ('policy_called', 'proposed_intent', 'submission_status', 'scheduler_after', 'issued_command')
_QUERY = ('status', 'cache_from_frame', 'query_frame', 'request_sha256', 'prompt_sha256', 'model_id',
          'revision', 'generation', 'images', 'tensor', 'tokens')
_GENERATION = ('memory_mode', 'm05_arm', 'candidate_actions', 'do_sample', 'grammar', 'max_new_tokens', 'preprocessing')
_PREPROCESS = ('color_mode', 'resize', 'resampling', 'layout', 'dtype', 'divisor', 'mean', 'std')
_IMAGE = ('sensor_id', 'capture_frame', 'native_frame', 'available_frame', 'width', 'height', 'rgb_sha256', 'png_sha256')
_TENSOR = ('shape', 'dtype', 'byte_order', 'nbytes', 'sha256')
_ASSEMBLY_CHECKS = ('request', 'registry', 'run_spec', 'capture_manifest', 'reader_session',
                    'warmup', 'terminal', 'source_resources', 'preprocessing')
_PREPROCESS_EXPECTED = {'color_mode': 'RGB', 'resize': [448, 448], 'resampling': 'bicubic',
                        'layout': 'CHW', 'dtype': 'bfloat16', 'divisor': 255.0,
                        'mean': [0.485, 0.456, 0.406], 'std': [0.229, 0.224, 0.225]}
_KNOWN_UNKNOWNS = frozenset({'external_file_authentication', 'external_request_authentication',
    'file_identity_authentication', 'sensor_stream_completeness', 'rgb_to_tensor_recomputation',
    'token_decode_to_response', 'runtime_source_and_device', 'model_weight_resource_manifest_binding',
    'external_control_evidence_authentication', 'road_axes_bound_to_frozen_scene', 'terminal_and_resource_cleanup',
    'terminal_coverage', 'resource_cleanup', 'motion_causality', 'control_readback_provenance',
    'historical_event_status_and_readbacks', 'policy_evidence_saved_image_file_hashes',
    'historical_actual_request_fields_not_in_v1_capture', 'backend_independent_command_identity',
    'last_command_readback_outside_observed_frames', 'last_command_submission'})
_SOURCE_ONLY_VIEW_GAPS = frozenset({'view_challenge_unavailable', 'reader_challenge_unavailable',
    'external_request_authentication', 'file_identity_authentication', 'run_spec_file_identity_unavailable',
    'reader_session_receipt_unavailable', 'reader_file_identity_unavailable', 'reader_file_metadata_unavailable',
    'reader_file_receipt_unavailable', 'supervisor_confirmation_unavailable', 'supervisor_confirmation_failed',
    'supervisor_confirmation_unknown', 'supervisor_channel_authentication_unavailable',
    'resource_provenance_unavailable', 'capture_manifest_incomplete', 'capture_timing_unavailable',
    'role_control_attribution_unknown', 'backend_independent_command_identity'})


class _Evidence(Exception):
    def __init__(self, kind, code, *, frame=None, field=None):
        super().__init__(code)
        self.kind, self.code, self.frame, self.field = kind, code, frame, field


def _fail(code, *, frame=None, field=None):
    raise _Evidence('mismatch', code, frame=frame, field=field)


def _gap(code, *, frame=None, field=None):
    raise _Evidence('gap', code, frame=frame, field=field)


def _fields(value, names, label, *, exact=True):
    if value is None:
        _gap(label + '_unavailable')
    if type(value) is not dict or any(type(key) is not str for key in value):
        _fail(label + '_invalid')
    keys = set(names)
    if not keys <= set(value) or (exact and set(value) != keys):
        _fail(label + '_fields')


def _name(value, label):
    if type(value) is not str or not value or '\x00' in value or len(value) > 1024:
        _fail(label + '_invalid')
    try:
        value.encode('utf-8')
    except UnicodeError:
        _fail(label + '_invalid')
    return value


def _sha(value, label, *, optional=False):
    if value is None and optional:
        _gap(label + '_unavailable')
    if type(value) is not str or _HASH.fullmatch(value) is None:
        _fail(label + '_invalid')
    return value


def _integer(value, label, *, minimum=None):
    if type(value) is not int or (minimum is not None and value < minimum):
        _fail(label + '_invalid')
    try:
        finite = math.isfinite(value)
    except OverflowError:
        finite = False
    if not finite:
        _fail(label + '_invalid')
    return value


def _json_value(value, seen=None):
    if value is None or type(value) in (bool, str):
        if type(value) is str:
            try:
                value.encode('utf-8')
            except UnicodeError:
                _fail('invalid_json_string')
        return
    if type(value) is int:
        _integer(value, 'json_integer')
        return
    if type(value) is float:
        if not math.isfinite(value):
            _fail('invalid_json_number')
        return
    if type(value) not in (dict, list):
        _fail('invalid_json_value')
    seen = set() if seen is None else seen
    if id(value) in seen:
        _fail('cyclic_json_value')
    seen.add(id(value))
    try:
        if type(value) is dict:
            if any(type(key) is not str for key in value):
                _fail('invalid_json_key')
            for key, item in value.items():
                _json_value(key, seen); _json_value(item, seen)
        else:
            for item in value:
                _json_value(item, seen)
    finally:
        seen.remove(id(value))


def _canonical(value):
    try:
        _json_value(value)
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'),
                          allow_nan=False).encode('utf-8')
    except _Evidence:
        raise
    except (ValueError, TypeError, UnicodeError, OverflowError, RecursionError):
        _fail('invalid_json_value')


def _digest(value):
    return hashlib.sha256(value).hexdigest()


def _decode(raw, label, *, canonical=False):
    if raw is None:
        _gap(label + '_unavailable')
    if type(raw) is not bytes or len(raw) > 64 * 1024 * 1024:
        _fail(label + '_bytes_invalid')
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate key')
            result[key] = value
        return result
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=unique,
                           parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite')))
        encoded = _canonical(value)
    except _Evidence:
        raise
    except (ValueError, TypeError, UnicodeError, OverflowError, RecursionError):
        _fail(label + '_json_invalid')
    if canonical and encoded != raw:
        _fail(label + '_not_canonical')
    return value


def _scope(value):
    _fields(value, _SCOPE, 'scope')
    if type(value['schema_version']) is not str or value['schema_version'] != 'replay_run_scope.v1':
        _fail('scope_schema')
    for field in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'):
        _name(value[field], 'scope_' + field)
    _sha(value['registry_sha256'], 'scope_registry')
    return value


def _path(value, label):
    _name(value, label)
    if (value.startswith('/') or '\\' in value or ':' in value
            or any(part in ('', '.', '..') for part in value.split('/'))):
        _fail(label + '_invalid')
    return value


def _ref(value, root, label):
    _fields(value, ('root', 'relative_path', 'nbytes', 'sha256'), label)
    if type(value['root']) is not str or value['root'] != root:
        _fail(label + '_root')
    _path(value['relative_path'], label + '_path')
    _integer(value['nbytes'], label + '_size', minimum=0)
    _sha(value['sha256'], label + '_sha')
    return value


def _issue(stage, problem, actor=None):
    return {'stage': stage, 'kind': problem.kind, 'code': problem.code, 'actor_id': actor,
            'frame': problem.frame if type(problem.frame) is int else None,
            'field': problem.field if type(problem.field) is str else None}


def _result():
    return {'schema_version': 'b099.role_prefix_comparison.v1', 'status': 'diagnostic_role_pair',
            'pair_id': None, 'plan_sha256': None, 'boundary_frame': None,
            'left_scope': None, 'right_scope': None,
            'config': {'status': 'unknown', 'first_difference': None}, 'roles': [],
            'result': 'unknown', 'issues': [], 'unknown': ['source_authentication', 'other_participants',
                'warmup_inputs', 'input_until_readback', 'formal_pair_completion'],
            'source_authentication': 'unknown', 'formal_pair_complete': False}


def _pointer(value):
    _name(value, 'pointer')
    if not value.startswith('/'):
        _fail('pointer_invalid')
    parts = value[1:].split('/')
    decoded = []
    for part in parts:
        if not part or re.search(r'~(?![01])', part):
            _fail('pointer_invalid')
        decoded.append(part.replace('~1', '/').replace('~0', '~'))
    return decoded


def _pointer_value(obj, parts):
    current = obj
    for part in parts:
        if type(current) is dict:
            if part not in current:
                return False, None
            current = current[part]
        elif type(current) is list:
            if not part.isdigit() or (len(part) > 1 and part[0] == '0'):
                _fail('pointer_index_invalid')
            index = int(part)
            if index >= len(current):
                return False, None
            current = current[index]
        else:
            return False, None
    return True, current


def _pointer_remove(obj, parts):
    parent = obj
    for part in parts[:-1]:
        parent = parent[int(part)] if type(parent) is list else parent[part]
    last = parts[-1]
    if type(parent) is list:
        # Replacing avoids shifting unrelated registered array indices.
        parent[int(last)] = {'__b099_removed__': True}
    else:
        del parent[last]


def _plan(raw, expected):
    _sha(expected, 'plan_expected', optional=True)
    if type(raw) is not bytes:
        _gap('plan_unavailable')
    if _digest(raw) != expected:
        _fail('plan_digest_differs')
    value = _decode(raw, 'plan', canonical=True)
    _fields(value, _PLAN, 'plan')
    if value['schema_version'] != 'b099.role_prefix_pair_plan.v1':
        _fail('plan_schema')
    _name(value['pair_id'], 'pair_id'); _sha(value['protocol_sha256'], 'protocol')
    _integer(value['boundary_frame'], 'boundary', minimum=0)
    _integer(value['physics_step_ns'], 'physics_step', minimum=1)
    _name(value['ego_actor_id'], 'ego_actor')
    roles = value['role_actor_ids']
    if (type(roles) is not list or any(type(actor) is not str or not actor for actor in roles)
            or roles != sorted(set(roles)) or value['ego_actor_id'] in roles):
        _fail('plan_roles_invalid')
    for actor in roles:
        _name(actor, 'role_actor')
    if type(value['png_bytes_must_match']) is not bool:
        _fail('plan_png_rule_invalid')
    for side in ('left', 'right'):
        item = value[side]
        _fields(item, ('scope', 'arm', 'run_spec_sha256'), 'plan_side')
        _scope(item['scope'])
        if type(item['arm']) is not str or item['arm'] not in ('N', 'P', 'CV', 'R', 'G', 'O'):
            _fail('plan_arm_invalid')
        _sha(item['run_spec_sha256'], 'plan_run_spec')
    lscope, rscope = value['left']['scope'], value['right']['scope']
    if (lscope['plan_id'] != rscope['plan_id'] or
            (lscope['run_id'], lscope['episode_attempt_id']) == (rscope['run_id'], rscope['episode_attempt_id'])):
        _fail('plan_scopes_invalid')
    for field in ('run_identity_fields', 'ego_method_fields'):
        if type(value[field]) is not list:
            _fail('plan_fields_invalid')
    return value


def _same(first, second):
    return _canonical(first) == _canonical(second)


def _ref_bytes(ref, raw, label):
    if raw is None:
        _gap(label + '_unavailable')
    if type(raw) is not bytes:
        _fail(label + '_bytes_invalid')
    if len(raw) != ref['nbytes'] or _digest(raw) != ref['sha256']:
        _fail(label + '_bytes_differ')


def _validate_spec(spec, expected_scope, plan):
    if type(spec) is not dict:
        _fail('run_spec_invalid')
    _fields(spec, ('episodes', 'scene', 'clock'), 'run_spec', exact=False)
    if (type(spec['episodes']) is not list or len(spec['episodes']) != 1 or type(spec['episodes'][0]) is not dict
            or spec['episodes'][0].get('episode_id') != expected_scope['episode_id']):
        _fail('run_spec_episode_differs')
    _fields(spec['scene'], ('actors',), 'scene', exact=False)
    _fields(spec['clock'], ('physics_step_ns',), 'clock', exact=False)
    if spec['clock']['physics_step_ns'] != plan['physics_step_ns'] or type(spec['clock']['physics_step_ns']) is not int:
        _fail('run_spec_clock_differs')
    actors = spec['scene']['actors']
    if type(actors) is not list:
        _fail('run_spec_actors_invalid')
    found = {}; roles = []
    for index, actor in enumerate(actors):
        _fields(actor, ('actor_id', 'behavior'), 'actor', exact=False)
        actor_id = _name(actor['actor_id'], 'actor_id')
        if actor_id in found or type(actor['behavior']) is not dict:
            _fail('run_spec_actors_invalid')
        found[actor_id] = index
        if actor['behavior'].get('kind') == 'pure_visual_role':
            roles.append(actor_id)
    if plan['ego_actor_id'] not in found:
        _fail('ego_actor_unavailable')
    if sorted(roles) != plan['role_actor_ids']:
        _fail('role_actor_set_differs')
    return found


def _side_spec(side, expected_scope, expected_ref, plan, side_name):
    _fields(side, _SIDE, 'side')
    if type(side['schema_version']) is not str or side['schema_version'] != 'b099.role_prefix_side.v1':
        _fail('side_schema')
    gaps = []

    def probe(check):
        try:
            return check()
        except _Evidence as problem:
            if problem.kind == 'mismatch':
                raise
            gaps.append(problem)
            return None

    side_scope = probe(lambda: _scope(side['scope']))
    if side_scope is not None and not _same(side_scope, expected_scope):
        _fail('side_scope_differs')
    ref = probe(lambda: _ref(expected_ref, 'trace', 'run_spec_ref'))
    spec = found = None
    if side['run_spec_bytes'] is not None:
        if ref is not None:
            _ref_bytes(ref, side['run_spec_bytes'], 'run_spec')
        spec = _decode(side['run_spec_bytes'], 'run_spec')
        found = probe(lambda: _validate_spec(spec, expected_scope, plan))
    else:
        gaps.append(_Evidence('gap', 'run_spec_unavailable'))
    registry_raw = side['registry_bytes']
    if registry_raw is None:
        gaps.append(_Evidence('gap', 'registry_unavailable'))
    else:
        if type(registry_raw) is not bytes or _digest(registry_raw) != expected_scope['registry_sha256']:
            _fail('registry_digest_differs')
        registry = _decode(registry_raw, 'registry', canonical=True)
        _fields(registry, ('schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id',
                           'run_spec', 'run_spec_sha256'), 'registry', exact=False)
        if registry['schema_version'] != 'capture_run_registry.v2':
            _fail('registry_schema')
        for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'):
            if registry[key] != expected_scope[key]:
                _fail('registry_scope_differs')
        registered = registry['run_spec']
        if type(registered) is not dict or _digest(_canonical(registered)) != _sha(registry['run_spec_sha256'], 'registry_spec'):
            _fail('registry_spec_digest_differs')
        if spec is not None and not _same(spec, registered):
            _fail('run_spec_registry_differs')
    if type(side['role_views']) is not list:
        _fail('role_views_invalid')
    if gaps:
        raise gaps[0]
    spec_digest = _digest(_canonical(spec))
    return {'scope': expected_scope, 'spec': spec, 'spec_ref': ref, 'actor_indexes': found,
            'spec_matches_plan': spec_digest == plan[side_name]['run_spec_sha256'], 'side': side}


def _presence(value):
    if type(value) is not dict or type(value.get('present')) is not bool:
        _fail('plan_presence_invalid')
    expected = {'present', 'value'} if value['present'] else {'present'}
    if set(value) != expected or any(type(key) is not str for key in value):
        _fail('plan_presence_invalid')
    if value['present']:
        _canonical(value['value'])
    return value


def _path_entry(entry):
    _fields(entry, ('path', 'left', 'right'), 'plan_field')
    parts = _pointer(entry['path'])
    return parts, _presence(entry['left']), _presence(entry['right'])


def _escaped(value):
    return value.replace('~', '~0').replace('/', '~1')


def _diff_paths(first, second, prefix=''):
    if type(first) is dict and type(second) is dict:
        for key in sorted(set(first) | set(second)):
            path = prefix + '/' + _escaped(key)
            if key not in first or key not in second:
                yield path
            else:
                yield from _diff_paths(first[key], second[key], path)
    elif type(first) is list and type(second) is list:
        for index in range(max(len(first), len(second))):
            path = prefix + '/' + str(index)
            if index >= len(first) or index >= len(second):
                yield path
            else:
                yield from _diff_paths(first[index], second[index], path)
    elif not _same(first, second):
        yield prefix or '/'


def _is_ego_method(parts, left, right, ego):
    if len(parts) < 5 or parts[:2] != ['scene', 'actors'] or not parts[2].isdigit():
        return False
    if len(parts[2]) > 1 and parts[2][0] == '0':
        return False
    index = int(parts[2])
    return (left['actor_indexes'].get(ego) == index == right['actor_indexes'].get(ego)
            and parts[3] in ('behavior', 'executor'))


def _config(plan, left, right):
    lspec, rspec = deepcopy(left['spec']), deepcopy(right['spec'])
    differing = not left['spec_matches_plan'] or not right['spec_matches_plan']
    unknown = False; first = 'run_spec_sha256' if differing else None; paths = []
    for kind in ('run_identity_fields', 'ego_method_fields'):
        for entry in plan[kind]:
            parts, lexpected, rexpected = _path_entry(entry)
            path = entry['path']
            if any(path == prior or path.startswith(prior + '/') or prior.startswith(path + '/') for prior in paths):
                _fail('plan_field_overlap')
            paths.append(path)
            if kind == 'run_identity_fields' and path not in _IDENTITY_FIELDS:
                _fail('plan_identity_field_invalid')
            if kind == 'ego_method_fields' and not _is_ego_method(parts, left, right, plan['ego_actor_id']):
                _fail('plan_ego_field_invalid')
            actual = []
            for spec, expected in ((lspec, lexpected), (rspec, rexpected)):
                present, value = _pointer_value(spec, parts)
                actual.append((present, value))
                if present != expected['present'] or (present and not _same(value, expected['value'])):
                    differing = True
                    first = first or (path if kind == 'run_identity_fields' or path in _EGO_METHOD_FIELDS
                                      else 'unregistered_configuration')
            if (kind == 'ego_method_fields' and path not in _EGO_METHOD_FIELDS
                    and not _same(list(actual[0]), list(actual[1]))):
                unknown = True
            for spec, (present, _) in zip((lspec, rspec), actual):
                if present:
                    _pointer_remove(spec, parts)
    for path in _diff_paths(lspec, rspec):
        if _is_ego_method(_pointer(path), left, right, plan['ego_actor_id']):
            unknown = True
        else:
            differing = True
            first = first or 'unregistered_configuration'
    return {'status': 'different' if differing else 'unknown' if unknown else 'matched',
            'first_difference': first, 'unregistered_method_difference': unknown}


def _small_ref(value, label):
    _fields(value, ('relative_path', 'nbytes', 'sha256'), label, exact=False)
    return {'relative_path': value['relative_path'], 'nbytes': value['nbytes'], 'sha256': value['sha256']}


def _assembly(side, scope, expected_spec_ref, roles):
    assembly_raw, outer_raw, report_raw = (side['assembly_request_bytes'], side['assembly_result_bytes'],
                                            side['episode_report_bytes'])
    if not roles and assembly_raw is None and outer_raw is None and report_raw is None:
        return None
    assembly = _decode(assembly_raw, 'assembly_request', canonical=True)
    _fields(assembly, ('schema_version', 'scope', 'run_spec_ref', 'capture_manifest_ref', 'capture_inputs',
                       'expected_binding_sha256'), 'assembly_request', exact=False)
    if assembly['schema_version'] != 'm05.role_assembly_request.v1' or not _same(assembly['scope'], scope):
        _fail('assembly_scope_differs')
    spec_ref = dict(root='trace', **_small_ref(assembly['run_spec_ref'], 'assembly_spec_ref'))
    _ref(spec_ref, 'trace', 'assembly_spec_ref')
    _ref(expected_spec_ref, 'trace', 'expected_run_spec_ref')
    if not _same(spec_ref, expected_spec_ref):
        _fail('assembly_spec_ref_differs')
    manifest_ref = dict(root='capture', **_small_ref(assembly['capture_manifest_ref'], 'manifest_ref'))
    _ref(manifest_ref, 'capture', 'manifest_ref')
    inputs = assembly['capture_inputs']
    if type(inputs) is not list:
        _fail('assembly_inputs_invalid')
    refs = []; seen = set(); prior = None; manifest_seen = False
    for item in inputs:
        _fields(item, ('relative_path', 'nbytes', 'sha256'), 'capture_ref')
        ref = dict(root='capture', **item); _ref(ref, 'capture', 'capture_ref')
        key = (ref['root'], ref['relative_path'])
        if key in seen or (prior is not None and key <= prior):
            _fail('capture_refs_order')
        seen.add(key); prior = key
        if ref['relative_path'] == manifest_ref['relative_path']:
            if not _same(ref, manifest_ref):
                _fail('manifest_ref_differs')
            manifest_seen = True
        else:
            refs.append(ref)
    if not manifest_seen:
        _gap('manifest_ref_unavailable')
    file_refs = {'run_spec': spec_ref, 'capture_manifest': manifest_ref, 'capture_inputs': refs}
    file_refs_sha = _digest(_canonical(file_refs))
    binding_sha = _digest(_canonical({'scope': scope, 'file_refs': file_refs}))
    binding = assembly['expected_binding_sha256']
    if binding is not None and _sha(binding, 'assembly_binding') != binding_sha:
        _fail('assembly_binding_differs')
    report = _decode(report_raw, 'episode_report', canonical=True)
    _fields(report, ('schema_version', 'status', 'result', 'scope', 'registry_sha256', 'file_refs_sha256',
                     'binding_sha256', 'input_snapshot_sha256', 'actual_inputs', 'roles', 'issues', 'unknown',
                     'formal_episode_complete'), 'episode_report', exact=False)
    if (report['schema_version'] != 'episode_role_audit.v1' or not _same(report['scope'], scope)
            or report['registry_sha256'] != scope['registry_sha256'] or report['file_refs_sha256'] != file_refs_sha
            or report['binding_sha256'] != binding_sha or report['formal_episode_complete'] is not False):
        _fail('episode_report_binding_differs')
    if report['result'] not in ('unknown', 'failed') or type(report['issues']) is not list:
        _fail('episode_report_status_invalid')
    if any(type(issue) is not dict or issue.get('kind') not in ('gap', 'mismatch') for issue in report['issues']):
        _fail('episode_report_issues_invalid')
    if any(issue['kind'] == 'mismatch' for issue in report['issues']):
        _fail('episode_report_global_conflict')
    actual = report['actual_inputs']
    if type(actual) is not list:
        _fail('actual_inputs_invalid')
    available = {(ref['root'], ref['relative_path']): ref for ref in (spec_ref, manifest_ref, *refs)}
    actual_map = {}; prior = None
    for ref in actual:
        if type(ref) is not dict or ref.get('root') not in ('trace', 'capture'):
            _fail('actual_input_invalid')
        _ref(ref, ref['root'], 'actual_input')
        key = (ref['root'], ref['relative_path'])
        if key in actual_map or (prior is not None and key <= prior):
            _fail('actual_inputs_order')
        if key not in available or not _same(ref, available[key]):
            _fail('actual_input_ref_differs')
        actual_map[key] = ref; prior = key
    if ('trace', spec_ref['relative_path']) not in actual_map:
        _gap('actual_run_spec_unavailable')
    snapshot = _digest(_canonical({'scope': scope, 'file_refs_sha256': file_refs_sha, 'actual_inputs': actual}))
    if report['input_snapshot_sha256'] != snapshot:
        _fail('episode_snapshot_differs')
    if type(report['roles']) is not list:
        _fail('episode_roles_invalid')
    role_reports = {}; order = []
    for role in report['roles']:
        _fields(role, ('actor_id', 'input', 'control'), 'episode_role', exact=False)
        actor = _name(role['actor_id'], 'episode_role_actor')
        if actor in role_reports:
            _fail('episode_roles_duplicate')
        role_reports[actor] = role; order.append(actor)
    if order != sorted(order) or set(order) != set(roles):
        _fail('episode_role_set_differs')
    if report['result'] == 'failed':
        explained = False
        for role in role_reports.values():
            for part in (role['input'], role['control']):
                if type(part) is dict and (part.get('status') == 'failed' or
                        (type(part.get('issues')) is list and any(type(issue) is dict and issue.get('kind') == 'mismatch'
                                                                  for issue in part['issues']))):
                    explained = True
        if not explained:
            _fail('episode_report_failure_unexplained')
    outer = _decode(outer_raw, 'assembly_result', canonical=True)
    _fields(outer, ('schema_version', 'status', 'result', 'request_sha256', 'scope', 'file_refs_sha256',
                    'binding_sha256', 'reader_session_sha256', 'checks', 'role_diagnostic', 'issues', 'unknown',
                    'formal_episode_complete'), 'assembly_result', exact=False)
    if (outer['schema_version'] != 'm05.role_assembly_result.v1' or outer['status'] != 'diagnostic_role_assembly'
            or outer['result'] not in ('unknown', 'failed') or outer['request_sha256'] != _digest(assembly_raw)
            or not _same(outer['scope'], scope) or outer['file_refs_sha256'] != file_refs_sha
            or outer['binding_sha256'] != binding_sha or outer['formal_episode_complete'] is not False
            or not _same(outer['role_diagnostic'], report)):
        _fail('assembly_result_binding_differs')
    if outer['reader_session_sha256'] is not None:
        _sha(outer['reader_session_sha256'], 'assembly_reader_session')
    if type(outer['issues']) is not list or type(outer['unknown']) is not list or type(outer['checks']) is not dict:
        _fail('assembly_result_fields_invalid')
    checks_incomplete = not set(_ASSEMBLY_CHECKS) <= set(outer['checks'])
    actor_conflicts = set(); mismatch_stages = set(); has_mismatch = False
    for issue in outer['issues']:
        _fields(issue, ('stage', 'kind', 'code', 'actor_id', 'frame'), 'assembly_issue')
        if (type(issue['stage']) is not str or _NAME.fullmatch(issue['stage']) is None
                or type(issue['code']) is not str or _NAME.fullmatch(issue['code']) is None
                or issue['kind'] not in ('mismatch', 'gap')
                or (issue['frame'] is not None and type(issue['frame']) is not int)):
            _fail('assembly_issue_invalid')
        actor = issue['actor_id']
        if actor is not None and (type(actor) is not str or actor not in roles):
            _fail('assembly_issue_actor_invalid')
        if issue['kind'] == 'mismatch':
            has_mismatch = True; mismatch_stages.add(issue['stage'])
            if actor is None:
                _fail('assembly_global_conflict')
            actor_conflicts.add(actor)
    for stage, check in outer['checks'].items():
        if type(stage) is not str or type(check) is not dict or check.get('status') not in ('matched', 'different', 'unknown'):
            _fail('assembly_check_invalid')
        if check['status'] == 'different' and stage not in mismatch_stages:
            _fail('assembly_check_unexplained_conflict')
        for group in ('actors', 'roles'):
            if group in check:
                if type(check[group]) is not list:
                    _fail('assembly_check_roles_invalid')
                seen_roles = set()
                for entry in check[group]:
                    if (type(entry) is not dict or type(entry.get('actor_id')) is not str
                            or entry['actor_id'] not in roles or entry['actor_id'] in seen_roles
                            or entry.get('status') not in ('matched', 'different', 'unknown')):
                        _fail('assembly_check_roles_invalid')
                    seen_roles.add(entry['actor_id'])
                    if entry['status'] == 'different':
                        actor_conflicts.add(entry['actor_id']); has_mismatch = True
    if outer['result'] == 'failed' and not has_mismatch and report['result'] != 'failed':
        _fail('assembly_failure_unexplained')
    return {'request': assembly, 'request_sha256': _digest(assembly_raw), 'report': report,
            'report_sha256': _digest(report_raw), 'file_refs': file_refs, 'file_refs_sha256': file_refs_sha,
            'binding_sha256': binding_sha, 'actual_inputs': actual_map, 'roles': role_reports,
            'input_snapshot_sha256': snapshot, 'outer': outer, 'outer_sha256': _digest(outer_raw),
            'actor_conflicts': actor_conflicts, 'checks_incomplete': checks_incomplete}


def _view_items(side, roles):
    if type(side['role_views']) is not list:
        _fail('role_views_invalid')
    result = {}; previous = None
    for item in side['role_views']:
        _fields(item, _VIEW, 'role_view')
        actor = _name(item['actor_id'], 'view_actor')
        if actor not in roles or actor in result or (previous is not None and actor <= previous):
            _fail('role_views_order')
        if type(item['result']) is not str or item['result'] not in ('ready', 'failed', 'unknown'):
            _fail('role_view_result_invalid')
        if type(item['issues']) is not list:
            _fail('role_view_issues_invalid')
        for issue in item['issues']:
            _fields(issue, ('stage', 'kind', 'code', 'frame', 'field'), 'view_issue')
            if (type(issue['stage']) is not str or _NAME.fullmatch(issue['stage']) is None
                    or type(issue['code']) is not str or _NAME.fullmatch(issue['code']) is None
                    or type(issue['kind']) is not str or issue['kind'] not in ('mismatch', 'gap')
                    or (issue['frame'] is not None and type(issue['frame']) is not int)
                    or (issue['field'] is not None and (type(issue['field']) is not str
                                                        or _NAME.fullmatch(issue['field']) is None))):
                _fail('role_view_issues_invalid')
        result[actor] = item; previous = actor
    return result


def _role_report(assembly, actor, boundary):
    role = assembly['roles'][actor]
    for label in ('input', 'control'):
        part = role[label]
        _fields(part, ('status', 'issues', 'verified', 'unknown', 'metrics'), 'role_' + label, exact=False)
        if part['status'] not in ('passed', 'failed', 'unknown') or type(part['issues']) is not list:
            _fail('role_audit_status_invalid')
        for issue in part['issues']:
            if type(issue) is not dict or issue.get('kind') not in ('mismatch', 'gap'):
                _fail('role_audit_issue_invalid')
            if issue['kind'] == 'mismatch':
                _fail('role_audit_conflict')
        if part['status'] == 'failed':
            _fail('role_audit_conflict')
    metrics = role['input']['metrics']
    if type(metrics) is not dict:
        _fail('role_audit_metrics_invalid')
    count = metrics.get('frames')
    if count is None:
        _gap('role_audit_frames_unavailable')
    _integer(count, 'role_audit_frames', minimum=0)
    if count <= boundary:
        _gap('role_audit_before_boundary')
    for key in ('image_dimensions_vs_config', 'model_identity_vs_config'):
        status = metrics.get(key)
        if status == 'different':
            _fail('role_configuration_conflict', field=key)
        if status not in ('matched', 'unknown', None):
            _fail('role_audit_metrics_invalid')
    return role


def _subset_bytes(item, scope, actor, request_sha, assembly):
    subset_raw = item['role_subset_bytes']; expected_sha = _sha(item['role_subset_sha256'], 'subset_sha', optional=True)
    if type(subset_raw) is not bytes or _digest(subset_raw) != expected_sha:
        _fail('subset_digest_differs')
    subset = _decode(subset_raw, 'role_subset', canonical=True)
    _fields(subset, _SUBSET, 'role_subset')
    if (subset['schema_version'] != 'b099.role_prefix_subset.v1' or not _same(subset['scope'], scope)
            or subset['actor_id'] != actor):
        _fail('subset_scope_differs')
    values = subset['actual_inputs']
    if type(values) is not list:
        _fail('subset_inputs_invalid')
    prefix = 'roles/' + _digest(actor.encode('utf-8')) + '/'
    selected = {}; previous = None
    manifest_path = assembly['file_refs']['capture_manifest']['relative_path']
    spec_path = assembly['file_refs']['run_spec']['relative_path']
    for ref in values:
        if type(ref) is not dict or ref.get('root') not in ('trace', 'capture'):
            _fail('subset_ref_invalid')
        _ref(ref, ref['root'], 'subset_ref')
        key = (ref['root'], ref['relative_path'])
        if key in selected or (previous is not None and key <= previous):
            _fail('subset_refs_order')
        if (key not in assembly['actual_inputs'] or not _same(ref, assembly['actual_inputs'][key])
                or not ((key[0] == 'trace' and key[1] == spec_path)
                        or (key[0] == 'capture' and (key[1] == manifest_path or key[1].startswith(prefix))))):
            _fail('subset_ref_not_authorized')
        selected[key] = ref; previous = key
    selection = subset['control_selection']
    _fields(selection, ('source_ref', 'source_request_sha256', 'source_session_receipt_sha256', 'actor_id',
                        'row_frames', 'selected_rows_sha256'), 'control_selection')
    ref = _ref(selection['source_ref'], 'capture', 'control_ref')
    if (ref['relative_path'] != 'control/readbacks.jsonl' or selection['actor_id'] != actor
            or selection['source_request_sha256'] != request_sha):
        _fail('control_selection_differs')
    key = (ref['root'], ref['relative_path'])
    if key not in assembly['actual_inputs'] or not _same(ref, assembly['actual_inputs'][key]):
        _fail('control_ref_not_authorized')
    receipt = selection['source_session_receipt_sha256']
    if receipt is not None:
        _sha(receipt, 'control_session_receipt')
    _sha(selection['selected_rows_sha256'], 'selected_control_rows')
    frames = selection['row_frames']
    if type(frames) is not list or any(type(frame) is not int or frame < 0 for frame in frames):
        _fail('control_selection_frames_invalid')
    if frames != sorted(set(frames)):
        _fail('control_selection_frames_order')
    return subset, selected, ref


def _file_checks(checks, selected, control_ref):
    if type(checks) is not list:
        _fail('file_checks_invalid')
    required = dict(selected)
    required[(control_ref['root'], control_ref['relative_path'])] = control_ref
    seen = {}; previous = None; incomplete = None
    for item in checks:
        _fields(item, ('root', 'relative_path', 'nbytes', 'sha256', 'eof_status', 'close_status'), 'file_check')
        ref = {key: item[key] for key in ('root', 'relative_path', 'nbytes', 'sha256')}
        if ref['root'] not in ('trace', 'capture'):
            _fail('file_check_root')
        _ref(ref, ref['root'], 'file_check')
        key = (ref['root'], ref['relative_path'])
        if key in seen or (previous is not None and key <= previous):
            _fail('file_checks_order')
        if key not in required or not _same(ref, required[key]):
            _fail('file_check_ref_differs')
        for status in (item['eof_status'], item['close_status']):
            if status == 'failed':
                incomplete = 'file_read_or_close_failed'
            elif status != 'complete' and incomplete is None:
                incomplete = 'file_read_or_close_unknown'
        seen[key] = item; previous = key
    if set(seen) != set(required):
        _gap('file_checks_incomplete')
    if incomplete is not None:
        _gap(incomplete)


def _role_view(item, expected_request_sha, *, scope, actor, side_name, plan, plan_sha, assembly):
    gaps = []
    if actor in assembly['actor_conflicts']:
        _fail('assembly_role_conflict')
    for issue in item['issues']:
        if issue['kind'] == 'mismatch':
            _fail('role_view_conflict', frame=issue['frame'])
    if item['result'] == 'failed':
        _fail('role_view_failed')
    raw = item['view_request_bytes']
    _sha(expected_request_sha, 'expected_view_request', optional=True)
    if raw is None:
        _gap('view_request_unavailable')
    if type(raw) is not bytes or _digest(raw) != expected_request_sha:
        _fail('view_request_digest_differs')
    if item['view_request_sha256'] != expected_request_sha:
        _fail('view_request_reported_digest_differs')
    if item['result'] != 'ready':
        gaps.append(_Evidence('gap', 'role_view_unavailable'))
    request = _decode(raw, 'view_request', canonical=True)
    _fields(request, _REQUEST, 'view_request')
    if (request['schema_version'] != 'b099.role_prefix_view_request.v1' or request['pair_id'] != plan['pair_id']
            or request['plan_sha256'] != plan_sha or request['side'] != side_name or not _same(request['scope'], scope)
            or request['actor_id'] != actor or type(request['first_frame']) is not int or request['first_frame'] != 0
            or type(request['last_frame']) is not int or request['last_frame'] != plan['boundary_frame']
            or request['assembly_request_sha256'] != assembly['request_sha256']
            or request['assembly_result_sha256'] != assembly['outer_sha256']
            or request['episode_report_sha256'] != assembly['report_sha256']
            or request['file_refs_sha256'] != assembly['file_refs_sha256']
            or request['expected_binding_sha256'] != assembly['request']['expected_binding_sha256']):
        _fail('view_request_binding_differs')
    challenge = request['challenge']
    if challenge is not None:
        _sha(challenge, 'view_challenge')
    try:
        role = _role_report(assembly, actor, plan['boundary_frame'])
    except _Evidence as problem:
        if problem.kind == 'mismatch':
            raise
        gaps.append(problem); role = None
    subset, selected, control_ref = _subset_bytes(item, scope, actor, expected_request_sha, assembly)
    projection_raw = item['projection_bytes']; projection_sha = _sha(item['projection_sha256'], 'projection_sha', optional=True)
    if type(projection_raw) is not bytes or _digest(projection_raw) != projection_sha:
        _fail('projection_digest_differs')
    projection = _decode(projection_raw, 'projection', canonical=True)
    _fields(projection, _PROJECTION, 'projection')
    if (projection['schema_version'] != 'b099.role_prefix_projection.v1' or not _same(projection['scope'], scope)
            or projection['actor_id'] != actor or projection['request_sha256'] != expected_request_sha
            or projection['assembly_result_sha256'] != assembly['outer_sha256']
            or projection['episode_report_sha256'] != assembly['report_sha256']
            or projection['input_snapshot_sha256'] != assembly['input_snapshot_sha256']
            or projection['file_refs_sha256'] != assembly['file_refs_sha256']
            or projection['role_subset_sha256'] != item['role_subset_sha256']):
        _fail('projection_binding_differs')
    if projection['session_finish_status'] != 'complete':
        gaps.append(_Evidence('gap', 'view_session_finish_incomplete'))
    try:
        _file_checks(projection['file_checks'], selected, control_ref)
    except _Evidence as problem:
        if problem.kind == 'mismatch':
            raise
        gaps.append(problem)
    if type(projection['frames']) is not list:
        _fail('projection_frames_invalid')
    selected_frames = set(subset['control_selection']['row_frames'])
    for row in projection['frames']:
        if (type(row) is dict and row.get('control_readback') is not None
                and (type(row.get('frame')) is not int or row['frame'] not in selected_frames)):
            _fail('control_projection_not_in_selection')
    if assembly['checks_incomplete']:
        gaps.append(_Evidence('gap', 'assembly_checks_incomplete'))
    if gaps:
        raise gaps[0]
    return {'frames': projection['frames'], 'projection_sha256': projection_sha, 'subset': subset,
            'input_snapshot_sha256': assembly['input_snapshot_sha256'], 'role_report': role,
            'episode_unknown': assembly['report']['unknown'], 'assembly_unknown': assembly['outer']['unknown'],
            'view_issues': item['issues'],
            'challenge_missing': challenge is None}


def _source_unknowns(view):
    values = []
    for group in (view['episode_unknown'], view['assembly_unknown'], view['role_report']['input']['unknown'],
                  view['role_report']['control']['unknown']):
        if type(group) is not list:
            _fail('role_unknowns_invalid')
        for value in group:
            if type(value) is not str:
                _fail('role_unknowns_invalid')
            values.append(value if value in _KNOWN_UNKNOWNS else 'unregistered_role_unknown')
    if view['challenge_missing']:
        values.append('reader_challenge_unavailable')
    for issue in view['view_issues']:
        if issue['kind'] == 'gap':
            values.append(issue['code'] if issue['code'] in _SOURCE_ONLY_VIEW_GAPS else 'role_view_required_gap')
    return sorted(set(values))


def _typed(value):
    if type(value) is not dict or type(value.get('type')) is not str:
        _gap('typed_control_unavailable')
    kind = value['type']
    if kind == 'vector':
        _fields(value, ('type', 'length', 'items'), 'typed_vector')
        if (type(value['length']) is not int or value['length'] < 0 or type(value['items']) is not list
                or len(value['items']) != value['length']):
            _fail('typed_vector_invalid')
        return [_typed(item) for item in value['items']]
    _fields(value, ('type', 'value'), 'typed_value')
    data = value['value']
    if ((kind == 'bool' and type(data) is bool) or (kind == 'int' and type(data) is int)
            or (kind == 'float' and type(data) is float and math.isfinite(data))):
        if type(data) is int:
            _integer(data, 'typed_integer')
        return data
    _fail('typed_value_invalid')


def _typed_map(value):
    if value is None:
        _gap('control_values_unavailable')
    if type(value) is not dict or any(type(key) is not str or not key for key in value):
        _fail('control_values_invalid')
    return {key: _typed(item) for key, item in value.items()}


def _same_control(first, second):
    if type(first) is not type(second):
        return False
    if type(first) is float:
        return abs(first - second) <= 1e-5
    if type(first) is list:
        return len(first) == len(second) and all(_same_control(a, b) for a, b in zip(first, second))
    return first == second


def _number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _vector(value, size):
    return type(value) is list and len(value) == size and all(_number(item) for item in value)


def _walker_direction(capture, actual):
    conversion = capture.get('conversion')
    if type(conversion) is not dict or set(conversion) != {'frame_id', 'axis_s_world_xy', 'axis_l_world_xy'}:
        _gap('walker_conversion_unavailable')
    s, lateral = conversion['axis_s_world_xy'], conversion['axis_l_world_xy']
    world, road = actual.get('direction_world_xyz'), actual.get('direction_sl')
    if (conversion['frame_id'] != 'road_s_l_right_v1' or not _vector(s, 2) or not _vector(lateral, 2)
            or not _vector(world, 3) or not _vector(road, 2)):
        _gap('walker_direction_unavailable')
    if (abs(math.hypot(*s) - 1) > 1e-6 or abs(math.hypot(*lateral) - 1) > 1e-6
            or abs(s[0] * lateral[0] + s[1] * lateral[1]) > 1e-6
            or abs(s[0] * lateral[1] - s[1] * lateral[0] - 1) > 1e-6):
        _fail('walker_axes_differ')
    derived = [world[0] * s[0] + world[1] * s[1], world[0] * lateral[0] + world[1] * lateral[1]]
    if math.dist(derived, road) > 1e-5:
        _fail('walker_direction_differs')
    return road


def _walker_values(values, required):
    if not set(required) <= set(values):
        _gap('walker_control_fields_unavailable')
    for name in required:
        value = values[name]
        valid = (type(value) is bool if name == 'jump' else
                 _number(value) and value >= 0 if name == 'speed_mps' else
                 _vector(value, 2) if name == 'direction_sl' else
                 _number(value) if name == 'heading_rad' else False)
        if not valid:
            _fail('walker_control_field_invalid')


def _heading_matches(value, direction):
    if not _number(value) or math.hypot(*direction) < 1e-9:
        _gap('walker_heading_unavailable')
    return abs(math.remainder(value - math.atan2(direction[1], direction[0]), 2 * math.pi)) <= 1e-5


def _issued_command(decision, actor, frame):
    command, status = decision['issued_command'], decision['submission_status']
    if command is None:
        if status == 'not_applicable':
            return
        _gap('issued_command_unavailable', frame=frame)
    if status not in ('accepted', 'unknown'):
        _fail('command_submission_differs', frame=frame)
    _fields(command, ('actor_id', 'command_id', 'intent_id', 'issued_frame', 'apply_frame', 'valid_through_frame',
                      'control_type', 'control_values'), 'issued_command', exact=False)
    _name(command['command_id'], 'command_id'); _name(command['intent_id'], 'intent_id')
    if (command['actor_id'] != actor or type(command['issued_frame']) is not int
            or type(command['apply_frame']) is not int or type(command['valid_through_frame']) is not int
            or command['issued_frame'] != frame or command['apply_frame'] != frame + 1
            or command['valid_through_frame'] != frame + 1):
        _fail('command_timing_differs', frame=frame)
    if command['control_type'] != 'walker':
        _gap('control_type_not_supported', frame=frame)
    values = _typed_map(command['control_values'])
    if set(values) - {'speed_mps', 'direction_sl', 'jump', 'heading_rad'}:
        _gap('walker_command_fields_unavailable', frame=frame)
    _walker_values(values, ('speed_mps', 'direction_sl', 'jump'))
    if 'heading_rad' in values and not _heading_matches(values['heading_rad'], values['direction_sl']):
        _fail('walker_command_heading_differs', frame=frame)
    if status == 'unknown':
        _gap('command_submission_unknown', frame=frame)


def _independent_feedback_check(current, frame):
    if frame == 0:
        return
    feedback, row = current['context']['own_feedback'], current['control_readback']
    if type(feedback) is not dict or type(row) is not dict or type(row.get('capture')) is not dict:
        return
    capture = row['capture']
    if capture.get('status') != 'available' or capture.get('control_type') != 'walker':
        return
    actual, observed = capture.get('control_values'), feedback.get('control_readback')
    if type(actual) is not dict or type(observed) is not dict:
        return
    for key in ('speed_mps', 'direction_sl', 'jump'):
        if key not in actual or key not in observed:
            continue
        try:
            first, second = _typed(actual[key]), _typed(observed[key])
        except _Evidence as problem:
            if problem.kind == 'mismatch':
                raise
            continue
        if not _same_control(first, second):
            _fail('feedback_capture_values_differ', frame=frame, field='context.own_feedback')


def _control_link(previous, current, actor, scope, frame):
    feedback = current['context']['own_feedback']
    row = current['control_readback']
    if row is None:
        _gap('control_readback_unavailable', frame=frame)
    _fields(row, ('capture', 'comparison'), 'control_readback')
    capture = row['capture']
    _fields(capture, ('schema_version', 'episode_id', 'actor_id', 'frame', 'native_frame',
                      'attributed_command_id', 'command_id_origin', 'control_type', 'control_values',
                      'status', 'reason', 'conversion'), 'control_capture', exact=False)
    if (capture['schema_version'] != 'control_readback_capture.v1' or capture['episode_id'] != scope['episode_id']
            or capture['actor_id'] != actor or type(capture['frame']) is not int or capture['frame'] != frame
            or type(capture['native_frame']) is not int or capture['native_frame'] != current['native_frame']):
        _fail('control_capture_identity_differs', frame=frame)
    if type(feedback) is not dict:
        _gap('own_feedback_unavailable', frame=frame)
    if feedback.get('actor_id') is None or feedback.get('frame') is None:
        _gap('own_feedback_identity_unavailable', frame=frame)
    if feedback.get('actor_id') != actor or feedback.get('frame') != frame:
        _fail('own_feedback_identity_differs', frame=frame)
    comparison = row['comparison']
    if type(comparison) is not dict or 'status' not in comparison or 'fields' not in comparison:
        _gap('control_comparison_unavailable', frame=frame)
    if frame == 0:
        if (capture['status'] != 'not_applicable' or capture['attributed_command_id'] is not None
                or capture['control_values'] is not None or feedback.get('applied_command_id') is not None
                or current['context']['applied_intent_id'] is not None or capture['control_type'] is not None
                or capture['command_id_origin'] != 'unknown' or capture['reason'] is not None
                or capture['conversion'] is not None or feedback.get('control_readback') not in (None, {})):
            _fail('initial_control_differs', frame=frame)
        if feedback.get('control_readback') is None:
            _gap('initial_feedback_unavailable', frame=frame)
        if comparison['status'] != 'not_applicable' or comparison['fields'] != {}:
            _fail('initial_comparison_differs', frame=frame)
        return
    if previous is None:
        _gap('previous_command_frame_unavailable', frame=frame)
    decision = previous['decision']; command = decision['issued_command']
    if command is None or decision['submission_status'] != 'accepted':
        _gap('previous_command_unavailable', frame=frame)
    _fields(command, ('actor_id', 'command_id', 'intent_id', 'issued_frame', 'apply_frame', 'valid_through_frame',
                      'control_type', 'control_values'), 'issued_command', exact=False)
    command_id = _name(command['command_id'], 'command_id'); intent_id = _name(command['intent_id'], 'intent_id')
    if (command['actor_id'] != actor or type(command['issued_frame']) is not int
            or type(command['apply_frame']) is not int or type(command['valid_through_frame']) is not int
            or command['issued_frame'] != frame - 1 or command['apply_frame'] != frame
            or command['valid_through_frame'] != frame):
        _fail('command_timing_differs', frame=frame)
    if capture['status'] in (None, 'unavailable') or capture['command_id_origin'] in (None, 'unknown'):
        _gap('control_attribution_unavailable', frame=frame)
    if (capture['status'] != 'available' or capture['reason'] is not None
            or capture['command_id_origin'] not in ('adapter_pending_attribution', 'backend_independent_id')
            or capture['attributed_command_id'] != command_id or feedback.get('applied_command_id') != command_id
            or current['context']['applied_intent_id'] != intent_id):
        _fail('control_attribution_differs', frame=frame)
    if command['control_type'] != 'walker' or capture['control_type'] != 'walker':
        _gap('control_type_not_supported', frame=frame)
    expected = _typed_map(command['control_values']); actual = _typed_map(capture['control_values'])
    observed = _typed_map(feedback.get('control_readback'))
    if set(expected) - {'speed_mps', 'direction_sl', 'jump', 'heading_rad'}:
        _gap('walker_command_fields_unavailable', frame=frame)
    _walker_values(expected, ('speed_mps', 'direction_sl', 'jump'))
    _walker_values(actual, ('speed_mps', 'direction_sl', 'jump'))
    _walker_values(observed, expected.keys())
    road = _walker_direction(capture, actual)
    for key, value in expected.items():
        if key == 'heading_rad':
            if not _heading_matches(value, road) or not _heading_matches(observed[key], road):
                _fail('walker_heading_differs', frame=frame)
        elif not _same_control(value, actual[key]) or not _same_control(observed[key], actual[key]):
            _fail('control_values_differ', frame=frame)
    if comparison['status'] != 'matched':
        _fail('reported_control_comparison_differs', frame=frame)


def _field_gap(gaps, frame, field):
    gaps.append({'kind': 'gap', 'code': 'role_input_unavailable', 'frame': frame, 'field': field})


def _required_hash(value, gaps, frame, field):
    if value is None:
        _field_gap(gaps, frame, field)
    else:
        _sha(value, field)


def _shape(value, frame, field):
    if (type(value) is not list or len(value) != 2 or type(value[0]) is not int or value[0] != 1
            or type(value[1]) is not int or value[1] <= 0):
        _fail('token_shape_invalid', frame=frame, field=field)


def _query(query, frame, native_base, gaps, actor):
    _fields(query, _QUERY, 'query')
    status = query['status']
    if type(status) is not str or status not in ('queried', 'not_queried', 'unknown'):
        _fail('query_status_invalid', frame=frame)
    for key in ('query_frame', 'cache_from_frame'):
        value = query[key]
        if value is not None and (type(value) is not int or value < 0 or value > frame):
            _fail('query_frame_invalid', frame=frame, field=key)
    if query['cache_from_frame'] is not None and query['cache_from_frame'] >= frame:
        _fail('query_cache_frame_invalid', frame=frame)
    if status == 'unknown':
        _field_gap(gaps, frame, 'query_status')
    elif status == 'not_queried':
        if any(query[key] is not None for key in ('request_sha256', 'prompt_sha256', 'model_id', 'revision',
                                                   'generation', 'images', 'tensor', 'tokens')):
            _fail('unqueried_input_present', frame=frame)
        return
    if status == 'queried':
        if query['query_frame'] is None:
            _field_gap(gaps, frame, 'query_frame')
        elif query['query_frame'] != frame:
            _fail('query_frame_invalid', frame=frame)
        if query['cache_from_frame'] is not None:
            _fail('query_frame_invalid', frame=frame)
    for key in ('request_sha256', 'prompt_sha256'):
        _required_hash(query[key], gaps, frame, key)
    for key in ('model_id', 'revision'):
        if query[key] is None:
            _field_gap(gaps, frame, key)
        else:
            _name(query[key], key)
    generation = query['generation']
    if generation is None:
        _field_gap(gaps, frame, 'generation')
    else:
        _fields(generation, _GENERATION, 'generation')
        for key in ('memory_mode', 'candidate_actions', 'do_sample', 'grammar', 'max_new_tokens', 'preprocessing'):
            if generation[key] is None:
                _field_gap(gaps, frame, 'generation_' + key)
        if generation['memory_mode'] is not None and generation['memory_mode'] not in ('m05', 'none', 'recent'):
            _fail('generation_memory_mode_invalid', frame=frame)
        if generation['memory_mode'] == 'm05':
            if generation['m05_arm'] is None:
                _field_gap(gaps, frame, 'generation_m05_arm')
            elif generation['m05_arm'] not in ('A', 'B', 'C', 'D', 'E', 'F'):
                _fail('generation_arm_invalid', frame=frame)
        if generation['memory_mode'] in ('none', 'recent') and generation['m05_arm'] is not None:
            _fail('generation_arm_invalid', frame=frame)
        if (generation['candidate_actions'] is not None
                and (type(generation['candidate_actions']) is not list or not generation['candidate_actions']
                     or any(type(item) is not str or not item for item in generation['candidate_actions'])
                     or len(generation['candidate_actions']) != len(set(generation['candidate_actions'])))):
            _fail('generation_actions_invalid', frame=frame)
        if generation['do_sample'] is not None and type(generation['do_sample']) is not bool:
            _fail('generation_sampling_invalid', frame=frame)
        if generation['do_sample'] is True:
            _fail('generation_sampling_differs', frame=frame)
        if generation['grammar'] is not None:
            _name(generation['grammar'], 'generation_grammar')
            if generation['grammar'] != 'finite_json_actions.v1':
                _fail('generation_grammar_differs', frame=frame)
        if generation['max_new_tokens'] is not None:
            _integer(generation['max_new_tokens'], 'max_new_tokens', minimum=1)
        if generation['preprocessing'] is not None:
            _fields(generation['preprocessing'], _PREPROCESS, 'preprocessing')
            for key in _PREPROCESS:
                if generation['preprocessing'][key] is None:
                    _field_gap(gaps, frame, 'preprocessing_' + key)
                elif not _same(generation['preprocessing'][key], _PREPROCESS_EXPECTED[key]):
                    _fail('preprocessing_differs', frame=frame, field=key)
    images = query['images']
    if images is None:
        _field_gap(gaps, frame, 'images')
    elif type(images) is not list or not images:
        _fail('query_images_invalid', frame=frame)
    else:
        for image in images:
            if image is None:
                _field_gap(gaps, frame, 'image')
                continue
            _fields(image, _IMAGE, 'query_image')
            if image['sensor_id'] is None:
                _field_gap(gaps, frame, 'sensor_id')
            else:
                _name(image['sensor_id'], 'sensor_id')
                if image['sensor_id'] != 'role_' + actor:
                    _fail('query_sensor_actor_differs', frame=frame)
            for key in ('capture_frame', 'native_frame', 'available_frame', 'width', 'height'):
                if image[key] is None:
                    _field_gap(gaps, frame, key)
                elif (type(image[key]) is not int or (key in ('width', 'height') and image[key] <= 0)
                      or (key == 'native_frame' and image[key] < 0)):
                    _fail('query_image_field_invalid', frame=frame, field=key)
            capture_frame, native_frame, available_frame = (image[key] for key in
                                                           ('capture_frame', 'native_frame', 'available_frame'))
            if ((capture_frame is not None and capture_frame > frame)
                    or (available_frame is not None and available_frame > frame)
                    or (capture_frame is not None and available_frame is not None and capture_frame > available_frame)
                    or (native_base is not None and native_frame is not None and capture_frame is not None
                        and native_frame != native_base + capture_frame)):
                _fail('query_image_timing_invalid', frame=frame)
            _required_hash(image['rgb_sha256'], gaps, frame, 'rgb_sha256')
            _required_hash(image['png_sha256'], gaps, frame, 'png_sha256')
    tensor = query['tensor']
    if tensor is None:
        _field_gap(gaps, frame, 'tensor')
    else:
        _fields(tensor, _TENSOR, 'tensor')
        for key in ('shape', 'dtype', 'byte_order', 'nbytes'):
            if tensor[key] is None:
                _field_gap(gaps, frame, 'tensor_' + key)
        shape, size = tensor['shape'], tensor['nbytes']
        if shape is not None:
            if (type(shape) is not list or not shape or any(type(item) is not int or item <= 0 for item in shape)):
                _fail('tensor_metadata_invalid', frame=frame)
            if len(shape) != 4 or shape[1:] != [3, 448, 448] or (images is not None and shape[0] != len(images)):
                _fail('tensor_metadata_differs', frame=frame)
        if ((tensor['dtype'] is not None and tensor['dtype'] != 'bfloat16')
                or (tensor['byte_order'] is not None and tensor['byte_order'] not in ('little', 'big'))
                or (size is not None and (type(size) is not int or size < 0))):
            _fail('tensor_metadata_invalid', frame=frame)
        if shape is not None and size is not None and size != shape[0] * 3 * 448 * 448 * 2:
            _fail('tensor_metadata_differs', frame=frame)
        _required_hash(tensor['sha256'], gaps, frame, 'tensor_sha256')
    tokens = query['tokens']
    if tokens is None:
        _field_gap(gaps, frame, 'tokens')
    else:
        _fields(tokens, ('status', 'input_ids', 'attention_mask'), 'tokens')
        if tokens['status'] == 'unknown':
            if tokens['input_ids'] is not None or tokens['attention_mask'] is not None:
                _fail('unknown_tokens_not_empty', frame=frame)
            _field_gap(gaps, frame, 'tokens')
        elif tokens['status'] in ('captured', None):
            if tokens['status'] is None:
                _field_gap(gaps, frame, 'token_status')
            for key in ('input_ids', 'attention_mask'):
                if tokens[key] is None:
                    _field_gap(gaps, frame, key)
                    continue
                _fields(tokens[key], ('shape', 'sha256'), 'token_input')
                if tokens[key]['shape'] is None:
                    _field_gap(gaps, frame, key + '_shape')
                else:
                    _shape(tokens[key]['shape'], frame, key)
                _required_hash(tokens[key]['sha256'], gaps, frame, key + '_sha256')
            if (tokens['input_ids'] is not None and tokens['attention_mask'] is not None
                    and tokens['input_ids']['shape'] is not None and tokens['attention_mask']['shape'] is not None
                    and tokens['input_ids']['shape'] != tokens['attention_mask']['shape']):
                _fail('token_shapes_differ', frame=frame)
        else:
            _fail('token_status_invalid', frame=frame)


def _projection_schema(row, frame):
    gaps = []

    def obj(value, allowed, field, *, required=None, nullable=()):
        if value is None:
            return None
        if type(value) is not dict:
            _fail('projection_field_type_invalid', frame=frame, field=field)
        if set(value) - set(allowed):
            _fail('projection_field_not_registered', frame=frame, field=field)
        required = set(allowed if required is None else required)
        if required - set(value) or any(value[name] is None for name in required - set(nullable) if name in value):
            _field_gap(gaps, frame, field)
        return value

    def leaves(value, fields, kinds, field, *, minimum=None):
        for name in fields:
            item = value.get(name)
            if item is not None and (type(item) not in kinds or (minimum is not None and item < minimum)):
                _fail('projection_field_type_invalid', frame=frame, field=field)

    def vector(value, field):
        if value is not None and not _vector(value, 2):
            _fail('projection_field_type_invalid', frame=frame, field=field)

    def typed_values(value, allowed, field):
        value = obj(value, allowed, field, required=())
        if value is None:
            return
        for item in value.values():
            try:
                _typed(item)
            except _Evidence as problem:
                if problem.kind == 'mismatch':
                    raise
                _field_gap(gaps, frame, field)

    def goal(value, field):
        value = obj(value, ('goal_ref', 'owner_actor_id', 'region', 'kind'), field)
        if value is None:
            return
        leaves(value, ('goal_ref', 'owner_actor_id', 'kind'), (str,), field)
        region = obj(value.get('region'), ('center_sl_m', 'radius_m'), field)
        if region is None:
            _field_gap(gaps, frame, field)
        else:
            vector(region.get('center_sl_m'), field)
            leaves(region, ('radius_m',), (int, float), field)

    def intent(value, field):
        value = obj(value, ('actor_id', 'intent_id', 'sequence', 'action', 'goal_ref', 'desired_speed_mps',
                            'proposed_frame', 'replaces', 'goal_snapshot'), field,
                    nullable=('replaces', 'goal_snapshot'))
        if value is None:
            return
        leaves(value, ('actor_id', 'intent_id', 'action', 'goal_ref', 'replaces'), (str,), field)
        leaves(value, ('sequence', 'proposed_frame'), (int,), field, minimum=0)
        leaves(value, ('desired_speed_mps',), (int, float), field)
        goal(value.get('goal_snapshot'), field)

    def active(value, field):
        value = obj(value, ('intent', 'activated_frame', 'age_frames'), field)
        if value is not None:
            leaves(value, ('activated_frame', 'age_frames'), (int,), field, minimum=0)
            intent(value.get('intent'), field)

    def scheduler(value, field):
        value = obj(value, ('actor_id', 'frame', 'active_intent', 'pending_intents'), field,
                    nullable=('active_intent',))
        if value is None:
            return
        leaves(value, ('actor_id',), (str,), field)
        leaves(value, ('frame',), (int,), field, minimum=0)
        active(value.get('active_intent'), field)
        pending = value.get('pending_intents')
        if pending is not None:
            if type(pending) is not list:
                _fail('projection_field_type_invalid', frame=frame, field=field)
            for item in pending:
                item = obj(item, ('intent', 'eligible_frame', 'delay_frames'), field)
                if item is not None:
                    leaves(item, ('eligible_frame', 'delay_frames'), (int,), field, minimum=0)
                    intent(item.get('intent'), field)

    context, decision = row['context'], row['decision']
    feedback = obj(context['own_feedback'], ('actor_id', 'frame', 'own_state', 'applied_command_id',
                   'control_readback', 'tracking_error'), 'context.own_feedback', nullable=('applied_command_id',))
    if feedback is not None:
        leaves(feedback, ('actor_id', 'applied_command_id'), (str,), 'context.own_feedback')
        leaves(feedback, ('frame',), (int,), 'context.own_feedback', minimum=0)
        state = obj(feedback.get('own_state'), ('actor_id', 'position_sl_m', 'velocity_sl_m', 'body_heading_rad',
                    'motion_heading_rad', 'box_vertices_sl_m', 'availability'), 'context.own_feedback',
                    nullable=('motion_heading_rad',))
        if state is not None:
            leaves(state, ('actor_id', 'availability'), (str,), 'context.own_feedback')
            leaves(state, ('body_heading_rad', 'motion_heading_rad'), (int, float), 'context.own_feedback')
            vector(state.get('position_sl_m'), 'context.own_feedback')
            vector(state.get('velocity_sl_m'), 'context.own_feedback')
            vertices = state.get('box_vertices_sl_m')
            if vertices is not None and (type(vertices) is not list or any(not _vector(item, 2) for item in vertices)):
                _fail('projection_field_type_invalid', frame=frame, field='context.own_feedback')
        typed_values(feedback.get('control_readback'), ('speed_mps', 'direction_sl', 'jump', 'heading_rad'),
                     'context.own_feedback')
        error = obj(feedback.get('tracking_error'), ('speed_mps',), 'context.own_feedback', required=())
        if error is not None:
            leaves(error, ('speed_mps',), (int, float), 'context.own_feedback')
    task = obj(context['task'], ('actor_id', 'final_goal', 'allowed_temporary_goals', 'own_task_status'), 'context.task')
    if task is not None:
        leaves(task, ('actor_id', 'own_task_status'), (str,), 'context.task')
        goal(task.get('final_goal'), 'context.task')
        temporary = task.get('allowed_temporary_goals')
        if temporary is not None:
            if type(temporary) is not list:
                _fail('projection_field_type_invalid', frame=frame, field='context.task')
            for item in temporary:
                goal(item, 'context.task')
    active(context['active_intent'], 'context.active_intent')
    scheduler(context['scheduler_snapshot'], 'context.scheduler_snapshot')
    motion = obj(context['active_plan'], ('actor_id', 'plan_id', 'intent_id', 'frame_id', 'generated_frame',
                 'valid_from_frame', 'valid_until_frame', 'phase', 'samples', 'evidence'), 'context.active_plan')
    if motion is not None:
        leaves(motion, ('actor_id', 'plan_id', 'intent_id', 'frame_id', 'phase'), (str,), 'context.active_plan')
        leaves(motion, ('generated_frame', 'valid_from_frame', 'valid_until_frame'), (int,), 'context.active_plan',
               minimum=0)
        obj(motion.get('evidence'), (), 'context.active_plan')
        samples = motion.get('samples')
        if samples is not None:
            if type(samples) is not list:
                _fail('projection_field_type_invalid', frame=frame, field='context.active_plan')
            for sample in samples:
                sample = obj(sample, ('frame', 'position_sl_m', 'speed_mps', 'heading_rad',
                             'walker_command_speed_mps'), 'context.active_plan',
                             required=('frame', 'position_sl_m', 'speed_mps', 'heading_rad'))
                if sample is not None:
                    leaves(sample, ('frame',), (int,), 'context.active_plan', minimum=0)
                    leaves(sample, ('speed_mps', 'heading_rad', 'walker_command_speed_mps'), (int, float),
                           'context.active_plan')
                    vector(sample.get('position_sl_m'), 'context.active_plan')
    leaves(context, ('applied_intent_id',), (str,), 'context.applied_intent_id')
    intent(decision['proposed_intent'], 'decision.proposed_intent')
    scheduler(decision['scheduler_after'], 'decision.scheduler_after')
    command = obj(decision['issued_command'], ('actor_id', 'command_id', 'plan_id', 'intent_id', 'issued_frame',
                  'apply_frame', 'valid_through_frame', 'control_type', 'control_values', 'saturation'),
                  'decision.issued_command', required=('actor_id', 'command_id', 'intent_id', 'issued_frame',
                  'apply_frame', 'valid_through_frame', 'control_type', 'control_values'))
    if command is not None:
        leaves(command, ('actor_id', 'command_id', 'plan_id', 'intent_id', 'control_type'), (str,), 'decision.issued_command')
        leaves(command, ('issued_frame', 'apply_frame', 'valid_through_frame'), (int,), 'decision.issued_command',
               minimum=0)
        typed_values(command.get('control_values'), ('speed_mps', 'direction_sl', 'jump', 'heading_rad'),
                     'decision.issued_command')
        saturation = obj(command.get('saturation'), ('reference_speed_mps', 'reference_heading_rad', 'rate_limited'),
                         'decision.issued_command', required=())
        if saturation is not None:
            leaves(saturation, ('reference_speed_mps', 'reference_heading_rad'), (int, float), 'decision.issued_command')
            leaves(saturation, ('rate_limited',), (bool,), 'decision.issued_command')
    readback = obj(row['control_readback'], ('capture', 'comparison'), 'control_readback')
    if readback is not None:
        capture = obj(readback.get('capture'), ('schema_version', 'episode_id', 'actor_id', 'frame', 'native_frame',
                      'attributed_command_id', 'command_id_origin', 'control_type', 'control_values', 'status', 'reason',
                      'conversion'), 'control_readback', nullable=('attributed_command_id', 'control_type',
                      'control_values', 'reason', 'conversion'))
        if capture is not None:
            leaves(capture, ('schema_version', 'episode_id', 'actor_id', 'attributed_command_id', 'command_id_origin',
                   'control_type', 'status', 'reason'), (str,), 'control_readback')
            leaves(capture, ('frame', 'native_frame'), (int,), 'control_readback', minimum=0)
            if capture.get('reason') is not None:
                _field_gap(gaps, frame, 'control_readback')
            typed_values(capture.get('control_values'), ('speed_mps', 'direction_sl', 'direction_world_xyz', 'jump',
                         'heading_rad'), 'control_readback')
            conversion = obj(capture.get('conversion'), ('frame_id', 'axis_s_world_xy', 'axis_l_world_xy'),
                             'control_readback')
            if conversion is not None:
                leaves(conversion, ('frame_id',), (str,), 'control_readback')
                vector(conversion.get('axis_s_world_xy'), 'control_readback')
                vector(conversion.get('axis_l_world_xy'), 'control_readback')
        comparison = obj(readback.get('comparison'), ('status', 'fields'), 'control_readback')
        if comparison is not None:
            leaves(comparison, ('status',), (str,), 'control_readback')
            fields = obj(comparison.get('fields'), ('speed_mps', 'direction_sl', 'jump', 'heading_rad'),
                         'control_readback', required=())
            if fields is not None:
                leaves(fields, tuple(fields), (str,), 'control_readback')
    return gaps


def _role_ownership(context, decision, actor, frame):
    gaps = []

    def unavailable(field):
        gaps.append({'kind': 'gap', 'code': 'role_ownership_unavailable', 'frame': frame, 'field': field})

    def object_value(value, field):
        if value is None:
            unavailable(field)
            return False
        if type(value) is not dict:
            _fail('role_ownership_invalid', frame=frame, field=field)
        return True

    def identity(value, key, expected, field):
        actual = value.get(key)
        if actual is None:
            unavailable(field)
        elif type(actual) is not type(expected) or actual != expected:
            _fail('role_ownership_differs', frame=frame, field=field)

    def goal(value, field):
        if object_value(value, field):
            identity(value, 'owner_actor_id', actor, field)

    def intent(value, field):
        if object_value(value, field):
            identity(value, 'actor_id', actor, field)
            if value.get('goal_snapshot') is not None:
                goal(value['goal_snapshot'], field)

    def active_intent(value, field):
        if object_value(value, field):
            intent(value.get('intent'), field)

    def scheduler(value, field, *, expected_active=None, check_active=False):
        if not object_value(value, field):
            return
        identity(value, 'actor_id', actor, field)
        identity(value, 'frame', frame, field)
        if 'active_intent' not in value:
            unavailable(field)
        elif value['active_intent'] is not None:
            active_intent(value['active_intent'], field)
        if check_active and 'active_intent' in value and not _same(value['active_intent'], expected_active):
            if any(item['field'] in (field, 'context.active_intent') for item in gaps):
                unavailable(field)
            else:
                _fail('scheduler_context_differs', frame=frame, field=field)
        pending = value.get('pending_intents')
        if pending is None:
            unavailable(field)
        elif type(pending) is not list:
            _fail('role_ownership_invalid', frame=frame, field=field)
        else:
            for item in pending:
                if object_value(item, field):
                    intent(item.get('intent'), field)

    feedback = context['own_feedback']
    if object_value(feedback, 'context.own_feedback'):
        identity(feedback, 'actor_id', actor, 'context.own_feedback')
        identity(feedback, 'frame', frame, 'context.own_feedback')
        state = feedback.get('own_state')
        if object_value(state, 'context.own_feedback'):
            identity(state, 'actor_id', actor, 'context.own_feedback')
    task = context['task']
    if object_value(task, 'context.task'):
        identity(task, 'actor_id', actor, 'context.task')
        goal(task.get('final_goal'), 'context.task')
        temporary = task.get('allowed_temporary_goals')
        if temporary is None:
            unavailable('context.task')
        elif type(temporary) is not list:
            _fail('role_ownership_invalid', frame=frame, field='context.task')
        else:
            for item in temporary:
                goal(item, 'context.task')
    if context['active_intent'] is not None:
        active_intent(context['active_intent'], 'context.active_intent')
    if context['scheduler_snapshot'] is not None:
        scheduler(context['scheduler_snapshot'], 'context.scheduler_snapshot',
                  expected_active=context['active_intent'], check_active=True)
    motion = context['active_plan']
    if motion is not None and object_value(motion, 'context.active_plan'):
        identity(motion, 'actor_id', actor, 'context.active_plan')
        generated = motion.get('generated_frame')
        if generated is None:
            unavailable('context.active_plan')
        elif type(generated) is not int or not 0 <= generated <= frame:
            _fail('motion_plan_frame_differs', frame=frame, field='context.active_plan')
    if decision['proposed_intent'] is not None:
        intent(decision['proposed_intent'], 'decision.proposed_intent')
    if decision['scheduler_after'] is not None:
        scheduler(decision['scheduler_after'], 'decision.scheduler_after')
    return gaps


def _frames(view, actor, scope, plan):
    frames = {}; gaps = []; prior = None; native_base = None
    for row in view['frames']:
        if row is None:
            gaps.append({'kind': 'gap', 'code': 'role_frame_unavailable', 'frame': None, 'field': None})
            continue
        _fields(row, _FRAME, 'role_frame')
        frame = _integer(row['frame'], 'role_frame', minimum=0)
        native = _integer(row['native_frame'], 'native_frame', minimum=0)
        if frame > plan['boundary_frame'] or (prior is not None and frame <= prior):
            _fail('role_frame_order')
        if native_base is None:
            native_base = native - frame
        native_gap = native != native_base + frame
        if native_gap:
            gaps.append({'kind': 'gap', 'code': 'role_native_frame_gap', 'frame': frame, 'field': 'native_frame'})
        if (type(row['time_ns']) is not int or row['time_ns'] != frame * plan['physics_step_ns']
                or row['time_basis'] != 'derived_from_registered_clock'):
            _fail('role_frame_time_differs', frame=frame)
        missing_context, missing_decision, missing_query = (row['context'] is None, row['decision'] is None,
                                                             row['query'] is None)
        if missing_context or missing_decision or missing_query:
            row = deepcopy(row)
        if missing_context:
            row['context'] = {key: None for key in _CONTEXT}
            gaps.extend({'kind': 'gap', 'code': 'role_section_unavailable', 'frame': frame, 'field': 'context.' + key}
                        for key in _CONTEXT)
        if missing_decision:
            row['decision'] = {'policy_called': None, 'proposed_intent': None, 'submission_status': 'unknown',
                               'scheduler_after': None, 'issued_command': None}
            gaps.extend({'kind': 'gap', 'code': 'role_section_unavailable', 'frame': frame, 'field': 'decision.' + key}
                        for key in _DECISION)
        if missing_query:
            row['query'] = {key: None for key in _QUERY}
            row['query']['status'] = 'unknown'
        _fields(row['context'], _CONTEXT, 'role_context')
        _fields(row['decision'], _DECISION, 'role_decision')
        gaps.extend(_projection_schema(row, frame))
        gaps.extend(_role_ownership(row['context'], row['decision'], actor, frame))
        _independent_feedback_check(row, frame)
        if not missing_decision and type(row['decision']['policy_called']) is not bool:
            _fail('role_policy_status_invalid', frame=frame)
        if not missing_decision and row['decision']['policy_called'] != (row['decision']['proposed_intent'] is not None):
            _fail('role_policy_decision_differs', frame=frame)
        if row['decision']['submission_status'] not in ('accepted', 'unknown', 'not_applicable'):
            _fail('role_submission_status_invalid', frame=frame)
        try:
            _issued_command(row['decision'], actor, frame)
        except _Evidence as problem:
            if problem.kind == 'mismatch':
                raise
            gaps.append({'kind': 'gap', 'code': problem.code, 'frame': frame,
                         'field': problem.field or 'decision.issued_command'})
        _query(row['query'], frame, None if native_gap else native_base, gaps, actor)
        if not missing_decision and row['query']['status'] == 'queried' and not row['decision']['policy_called']:
            _fail('query_without_policy_call', frame=frame)
        frames[frame] = row; prior = frame
    expected = 0
    for frame in sorted(frames):
        if frame != expected:
            break
        expected += 1
    if expected <= plan['boundary_frame']:
        gaps.append({'kind': 'gap', 'code': 'role_frame_coverage', 'frame': expected, 'field': None})
    for frame in sorted(frames):
        try:
            _control_link(frames.get(frame - 1), frames[frame], actor, scope, frame)
        except _Evidence as problem:
            if problem.kind == 'mismatch':
                raise
            gaps.append({'kind': 'gap', 'code': problem.code, 'frame': frame, 'field': problem.field})
    for frame, row in frames.items():
        cache = row['query']['cache_from_frame']
        if cache is not None and (cache not in frames or frames[cache]['query']['status'] != 'queried'):
            gaps.append({'kind': 'gap', 'code': 'query_cache_unavailable', 'frame': frame, 'field': 'query'})
        if row['query']['status'] == 'not_queried' and row['query']['query_frame'] is not None:
            query_frame = row['query']['query_frame']
            if query_frame >= frame or query_frame not in frames or frames[query_frame]['query']['status'] != 'queried':
                gaps.append({'kind': 'gap', 'code': 'query_reference_unavailable', 'frame': frame, 'field': 'query'})
            if cache is not None and cache != query_frame:
                _fail('query_cache_reference_differs', frame=frame)
    return frames, gaps


def _identity_maps(frames, actor):
    maps = {'intent': {}, 'plan': {}, 'command': {}}
    inverse = {'intent': {}, 'plan': {}, 'command': {}}
    def add(kind, name, ordinal):
        if name is None:
            return
        _name(name, kind + '_id')
        if type(ordinal) is not int or ordinal < 0:
            _fail('identity_ordinal_invalid')
        if ((name in maps[kind] and maps[kind][name] != ordinal)
                or (ordinal in inverse[kind] and inverse[kind][ordinal] != name)):
            _fail('identity_mapping_conflict')
        maps[kind][name] = ordinal; inverse[kind][ordinal] = name
    def walk(value):
        if type(value) is list:
            for child in value:
                walk(child)
        elif type(value) is dict:
            if value.get('actor_id') == actor:
                if 'intent_id' in value and 'sequence' in value:
                    add('intent', value['intent_id'], value['sequence'])
                if 'plan_id' in value and 'generated_frame' in value:
                    add('plan', value['plan_id'], value['generated_frame'])
                if 'command_id' in value and 'issued_frame' in value:
                    add('command', value['command_id'], value['issued_frame'])
            for child in value.values():
                walk(child)
    for row in frames.values():
        walk(row['context']); walk(row['decision'])
    return maps


_IDENTITY_KEYS = {'intent_id': 'intent', 'applied_intent_id': 'intent', 'replaces': 'intent',
                  'plan_id': 'plan', 'command_id': 'command', 'applied_command_id': 'command',
                  'attributed_command_id': 'command'}


def _compare_tree(first, second, left_ids, right_ids, frame, field, differences, gaps, key=None, partial=False):
    if partial and (first is None or second is None):
        return
    if key == 'control_readback' and (first is None or second is None):
        gaps.append({'kind': 'gap', 'code': 'role_control_unavailable', 'frame': frame, 'field': field})
        return
    kind = _IDENTITY_KEYS.get(key)
    if kind is not None:
        if first is None and second is None:
            return
        if type(first) is not str or type(second) is not str:
            differences.append((frame, field)); return
        first_value, second_value = left_ids[kind].get(first), right_ids[kind].get(second)
        if first_value is None or second_value is None:
            gaps.append({'kind': 'gap', 'code': 'role_identity_unresolved', 'frame': frame, 'field': field})
        elif first_value != second_value:
            differences.append((frame, field))
        return
    if type(first) is not type(second):
        differences.append((frame, field)); return
    if type(first) is dict:
        if not partial and set(first) != set(second):
            differences.append((frame, field)); return
        for name in sorted(set(first) & set(second)):
            _compare_tree(first[name], second[name], left_ids, right_ids, frame, field, differences, gaps, name, partial)
    elif type(first) is list:
        if len(first) != len(second):
            differences.append((frame, field)); return
        for left, right in zip(first, second):
            _compare_tree(left, right, left_ids, right_ids, frame, field, differences, gaps, partial=partial)
    elif not _same(first, second):
        differences.append((frame, field))


def _decision_value(decision):
    value = deepcopy(decision)
    command = value['issued_command']
    if type(command) is dict:
        keep = ('actor_id', 'command_id', 'plan_id', 'intent_id', 'issued_frame', 'apply_frame',
                'valid_through_frame', 'control_type', 'control_values')
        value['issued_command'] = {key: command[key] for key in keep if key in command}
    return value


def _query_differences(first, second, plan, frame, differences, gaps):
    lstatus, rstatus = first['status'], second['status']
    if 'unknown' in (lstatus, rstatus):
        _field_gap(gaps, frame, 'query_status'); return
    if lstatus != rstatus:
        differences.append((frame, 'query_status')); return
    for key in ('query_frame', 'cache_from_frame'):
        if key == 'query_frame' and lstatus == 'queried' and (first[key] is None or second[key] is None):
            continue
        if first[key] != second[key]:
            differences.append((frame, key))
    if lstatus != 'queried':
        return
    if first['request_sha256'] is not None and second['request_sha256'] is not None:
        if first['request_sha256'] != second['request_sha256']:
            gaps.append({'kind': 'gap', 'code': 'request_semantics_unresolved', 'frame': frame, 'field': 'request_sha256'})
    for key in ('prompt_sha256', 'model_id', 'revision'):
        left, right = first[key], second[key]
        if left is not None and right is not None and not _same(left, right):
            differences.append((frame, key))
    left, right = first['generation'], second['generation']
    if left is not None and right is not None:
        for key in _GENERATION:
            if left[key] is None or right[key] is None:
                continue
            if key == 'preprocessing':
                for setting in _PREPROCESS:
                    if (left[key][setting] is not None and right[key][setting] is not None
                            and not _same(left[key][setting], right[key][setting])):
                        differences.append((frame, 'generation'))
            elif not _same(left[key], right[key]):
                differences.append((frame, 'generation'))
    left, right = first['tensor'], second['tensor']
    if left is not None and right is not None:
        for key in _TENSOR:
            if left[key] is not None and right[key] is not None and not _same(left[key], right[key]):
                differences.append((frame, 'tensor'))
    left, right = first['tokens'], second['tokens']
    if left is not None and right is not None and left['status'] == right['status'] == 'captured':
        for key in ('input_ids', 'attention_mask'):
            if left[key] is None or right[key] is None:
                continue
            if (left[key]['shape'] is not None and right[key]['shape'] is not None
                    and left[key]['shape'] != right[key]['shape']):
                differences.append((frame, 'tokens'))
            if (left[key]['sha256'] is not None and right[key]['sha256'] is not None
                    and left[key]['sha256'] != right[key]['sha256']):
                differences.append((frame, 'tokens'))
    left, right = first['images'], second['images']
    if left is None or right is None:
        return
    if len(left) != len(right):
        differences.append((frame, 'images')); return
    keys = ('sensor_id', 'capture_frame', 'available_frame', 'width', 'height', 'rgb_sha256')
    if plan['png_bytes_must_match']:
        keys += ('png_sha256',)
    for first_image, second_image in zip(left, right):
        if first_image is None or second_image is None:
            continue
        if any(first_image[key] is not None and second_image[key] is not None
               and not _same(first_image[key], second_image[key]) for key in keys):
            differences.append((frame, 'images')); return


def _role_compare(actor, left_view, right_view, plan, left_scope, right_scope):
    boundary = plan['boundary_frame']
    left, lgaps = _frames(left_view, actor, left_scope, plan)
    right, rgaps = _frames(right_view, actor, right_scope, plan)
    gaps = lgaps + rgaps; differences = []
    for view in (left_view, right_view):
        for issue in view['view_issues']:
            if issue['kind'] == 'gap' and issue['code'] not in _SOURCE_ONLY_VIEW_GAPS:
                gaps.append({'kind': 'gap', 'code': 'role_view_required_gap', 'frame': issue['frame'], 'field': None})
    for view, rows in ((left_view, left), (right_view, right)):
        if any(row['query']['status'] == 'queried' for row in rows.values()):
            metrics = view['role_report']['input']['metrics']
            for key in ('image_dimensions_vs_config', 'model_identity_vs_config'):
                if metrics.get(key) != 'matched':
                    gaps.append({'kind': 'gap', 'code': 'role_config_evidence_unavailable', 'frame': None, 'field': key})
    lids, rids = _identity_maps(left, actor), _identity_maps(right, actor)
    common = sorted(set(left) & set(right))
    for frame in common:
        lrow, rrow = left[frame], right[frame]
        lcontext, rcontext = lrow['context'], rrow['context']
        ldecision, rdecision = _decision_value(lrow['decision']), _decision_value(rrow['decision'])
        incomplete = {'context': set(), 'decision': set()}
        for gap in lgaps + rgaps:
            if gap['frame'] != frame or type(gap['field']) is not str or '.' not in gap['field']:
                continue
            group, key = gap['field'].split('.', 1)
            if group in incomplete:
                incomplete[group].add(key)
        for key in sorted(lcontext):
            _compare_tree(lcontext[key], rcontext[key], lids, rids, frame, 'context', differences, gaps,
                          key, key in incomplete['context'])
        if any(item['issued_command'] is None and item['submission_status'] != 'not_applicable'
               for item in (ldecision, rdecision)):
            ldecision['issued_command'] = rdecision['issued_command'] = None
        if 'unknown' in (ldecision['submission_status'], rdecision['submission_status']):
            ldecision['submission_status'] = rdecision['submission_status'] = 'unknown'
        for key in sorted(ldecision):
            _compare_tree(ldecision[key], rdecision[key], lids, rids, frame, 'decision', differences, gaps,
                          key, key in incomplete['decision'])
        _query_differences(lrow['query'], rrow['query'], plan, frame, differences, gaps)
    differences.sort(key=lambda item: (item[0], item[1]))
    covered = None
    for frame in common:
        if frame != (0 if covered is None else covered + 1):
            break
        covered = frame
    first = None if not differences else {'frame': differences[0][0], 'field': differences[0][1]}
    status = 'different' if differences else 'unknown' if gaps else 'matched'
    earlier_gap = bool(first and any(item.get('frame') is None or item['frame'] <= first['frame'] for item in gaps))
    return {'actor_id': actor, 'status': status,
            'left_range': None if not left else [min(left), max(left)],
            'right_range': None if not right else [min(right), max(right)],
            'compared_through': covered,
            'query_counts': {'left': sum(row['query']['status'] == 'queried' for row in left.values()),
                             'right': sum(row['query']['status'] == 'queried' for row in right.values())},
            'first_difference': first, 'first_difference_scope':
                ('first_observed' if earlier_gap else 'first_in_complete_prefix') if first else
                ('unknown' if gaps else 'not_observed'),
            'issues': gaps, 'left_input_snapshot_sha256': left_view['input_snapshot_sha256'],
            'right_input_snapshot_sha256': right_view['input_snapshot_sha256'],
            'left_projection_sha256': left_view['projection_sha256'],
            'right_projection_sha256': right_view['projection_sha256'],
            'source_unknown': {'left': _source_unknowns(left_view), 'right': _source_unknowns(right_view)}}


def _empty_role(actor, issues):
    failed = any(issue['kind'] == 'mismatch' for issue in issues)
    return {'actor_id': actor, 'status': 'failed' if failed else 'unknown',
            'left_range': None, 'right_range': None, 'compared_through': None,
            'query_counts': {'left': None, 'right': None}, 'first_difference': None,
            'first_difference_scope': 'unknown', 'issues': issues,
            'left_input_snapshot_sha256': None, 'right_input_snapshot_sha256': None,
            'left_projection_sha256': None, 'right_projection_sha256': None,
            'source_unknown': {'left': [], 'right': []}}


def compare_role_prefix(plan_bytes: bytes, *, expected_plan_sha256: str,
                        expected_run_spec_refs, expected_view_requests, left, right) -> dict:
    """Compare two supplied role projections; source authentication stays external."""
    result = _result()
    try:
        plan = _plan(plan_bytes, expected_plan_sha256)
        result.update(pair_id=plan['pair_id'], plan_sha256=_digest(plan_bytes),
                      boundary_frame=plan['boundary_frame'], left_scope=deepcopy(plan['left']['scope']),
                      right_scope=deepcopy(plan['right']['scope']))
        _fields(expected_run_spec_refs, ('left', 'right'), 'expected_run_spec_refs')
        _fields(expected_view_requests, ('left', 'right'), 'expected_view_requests')
        for name in ('left', 'right'):
            requests = expected_view_requests[name]
            if type(requests) is not dict or any(type(key) is not str for key in requests):
                _fail('expected_view_requests_invalid')
            if not set(requests) <= set(plan['role_actor_ids']):
                _fail('expected_view_actor_invalid')
            for digest in requests.values():
                _sha(digest, 'expected_view_request')
    except _Evidence as problem:
        result['issues'].append(_issue('plan', problem))
        result['result'] = 'failed' if problem.kind == 'mismatch' else 'unknown'
        return result

    sides = {}; assemblies = {}; view_items = {}; side_inputs = {'left': left, 'right': right}
    for name in ('left', 'right'):
        try:
            _fields(side_inputs[name], _SIDE, 'side')
        except _Evidence as problem:
            result['issues'].append(_issue(name, problem))
            continue
        for destination, validate in (
                (sides, lambda: _side_spec(side_inputs[name], plan[name]['scope'], expected_run_spec_refs[name], plan, name)),
                (assemblies, lambda: _assembly(side_inputs[name], plan[name]['scope'], expected_run_spec_refs[name],
                                               plan['role_actor_ids'])),
                (view_items, lambda: _view_items(side_inputs[name], plan['role_actor_ids']))):
            try:
                destination[name] = validate()
                if destination is assemblies and destination[name] is not None and destination[name]['checks_incomplete']:
                    result['issues'].append(_issue(name, _Evidence('gap', 'assembly_checks_incomplete')))
            except _Evidence as problem:
                result['issues'].append(_issue(name, problem))
    if len(sides) == 2:
        try:
            result['config'] = _config(plan, sides['left'], sides['right'])
        except _Evidence as problem:
            result['issues'].append(_issue('config', problem))

    for actor in plan['role_actor_ids']:
        views = {}; issues = []
        for name in ('left', 'right'):
            if name not in assemblies or assemblies[name] is None or name not in view_items:
                issues.append(_issue(name, _Evidence('gap', 'side_role_evidence_unavailable'), actor)); continue
            if actor in assemblies[name]['actor_conflicts']:
                issues.append(_issue(name, _Evidence('mismatch', 'assembly_role_conflict'), actor)); continue
            item = view_items[name].get(actor)
            expected = expected_view_requests[name].get(actor)
            if item is None or expected is None:
                issues.append(_issue(name, _Evidence('gap', 'role_view_unavailable'), actor)); continue
            try:
                views[name] = _role_view(item, expected, scope=plan[name]['scope'], actor=actor, side_name=name,
                                         plan=plan, plan_sha=result['plan_sha256'], assembly=assemblies[name])
            except _Evidence as problem:
                issues.append(_issue(name, problem, actor))
        if len(views) != 2:
            result['roles'].append(_empty_role(actor, issues)); continue
        try:
            role = _role_compare(actor, views['left'], views['right'], plan,
                                 plan['left']['scope'], plan['right']['scope'])
            if len(sides) != 2 and role['status'] == 'matched':
                role['status'] = 'unknown'
                role['first_difference_scope'] = 'unknown'
                role['issues'].append({'kind': 'gap', 'code': 'run_spec_identity_unavailable',
                                       'frame': None, 'field': None})
            result['roles'].append(role)
        except _Evidence as problem:
            issues.append(_issue('comparison', problem, actor))
            result['roles'].append(_empty_role(actor, issues))

    if not plan['role_actor_ids']:
        result['role_status'] = 'not_applicable' if len(sides) == 2 else 'unknown'
    else:
        statuses = [item['status'] for item in result['roles']]
        result['role_status'] = ('failed' if 'failed' in statuses else 'different' if 'different' in statuses else
                                 'unknown' if 'unknown' in statuses else 'matched')
    if (any(issue['kind'] == 'mismatch' for issue in result['issues'])
            or any(role['status'] == 'failed' for role in result['roles'])):
        result['result'] = 'failed'
    elif (result['config']['status'] == 'different' or any(role['status'] == 'different' for role in result['roles'])):
        result['result'] = 'different'
    elif (result['issues'] or result['config']['status'] != 'matched'
            or any(role['status'] == 'unknown' for role in result['roles'])):
        result['result'] = 'unknown'
    else:
        result['result'] = 'matched'
    return result
