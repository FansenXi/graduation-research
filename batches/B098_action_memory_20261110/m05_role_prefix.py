"""Build a scoped single-role prefix from immutable, verified evidence streams."""

from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import math
import re
import sys

import m05_audit
import m05_control_audit
import m05_role_assembly as assembly


_REQUEST_FIELDS = {'schema_version', 'pair_id', 'plan_sha256', 'side', 'scope', 'actor_id', 'first_frame',
                   'last_frame', 'assembly_request_sha256', 'assembly_result_sha256', 'episode_report_sha256', 'file_refs_sha256',
                   'expected_binding_sha256', 'challenge'}
_ASSEMBLY_RESULT_FIELDS = {'schema_version', 'status', 'result', 'request_sha256', 'scope', 'file_refs_sha256',
                           'binding_sha256', 'reader_session_sha256', 'checks', 'role_diagnostic', 'issues',
                           'unknown', 'formal_episode_complete'}
_CONTEXT_FIELDS = ('own_feedback', 'task', 'active_intent', 'active_plan', 'scheduler_snapshot', 'applied_intent_id')
_IMAGE_FIELDS = ('sensor_id', 'capture_frame', 'native_frame', 'available_frame', 'width', 'height',
                 'rgb_sha256', 'png_sha256')
_TENSOR_FIELDS = ('shape', 'dtype', 'byte_order', 'nbytes', 'sha256')
_GENERATION_FIELDS = ('memory_mode', 'm05_arm', 'candidate_actions', 'do_sample', 'grammar',
                      'max_new_tokens', 'preprocessing')
_SOURCE_GAPS = frozenset(('actual loaded weight bytes not directly captured',
                          'actual executed code bytes not directly captured',
                          'weight pre/post evidence unavailable', 'model_weight_pre_post_file_status_not_confirmed',
                          'model code modules unresolved', 'tokenizer code modules unresolved',
                          'model loaded code paths unavailable', 'tokenizer loaded code paths unavailable',
                          'model loaded code path unavailable', 'tokenizer loaded code path unavailable'))
_SOURCE_GAP_PATTERN = re.compile(
    r'(?:model_id|revision|model_code_base|tokenizer_code_base|weight_sha256(?:_pre|_post)?) unavailable\Z'
    r'|version (?:python|torch|transformers|Pillow|numpy|torch_cuda) unavailable\Z'
    r'|(?:tokenizer_files_sha256|model_code_sha256|tokenizer_code_sha256) (?:empty|unavailable|.+ unavailable)\Z')
_VERIFIED_MARKERS = frozenset(('role_current_state_and_event_identity_against_context', 'recent_query_choices',
    'scheduler_queue', 'selected_frames_from_recorded_arrivals', 'prompt', 'stored_png_and_tensor_hashes',
    'policy_proposals', 'policy_image_frame_and_prompt_evidence', 'request_fields'))
_ROLE_UNKNOWN_MARKERS = frozenset((*assembly.m05_episode_audit._UNKNOWN, 'control_readback_provenance',
    'historical_event_status_and_readbacks', 'policy_evidence_saved_image_file_hashes',
    'historical_actual_request_fields_not_in_v1_capture', 'terminal_coverage',
    'backend_independent_command_identity', 'last_command_readback_outside_observed_frames',
    'last_command_submission'))
_CONTROL_FIELDS = frozenset(('speed_mps', 'direction_sl', 'direction_world_xyz', 'heading_rad', 'jump',
    'applied_command_id', 'applied_intent_id', 'intent_id', 'control_type', 'command_id_origin', 'reason'))
_INPUT_METRICS = frozenset(('frames', 'queries', 'queries_with_pending_intent', 'image_dimensions_vs_config',
    'model_identity_vs_config', 'recorded_weight_sha256', 'recorded_weight_consistency', 'weight_manifest_binding'))
_CONTROL_METRICS = frozenset(('observed_frames', 'observed_readbacks', 'command_id_origins'))


class _Stop(Exception):
    pass


class RolePrefixView:
    """Read-only access to detached view data while its context is active."""

    __slots__ = ('_values', '_closed')

    def __init__(self, values):
        object.__setattr__(self, '_values', values)
        object.__setattr__(self, '_closed', False)

    def __setattr__(self, name, value):
        raise AttributeError('role prefix view is read-only')

    def __getattribute__(self, name):
        if name in ('_values', '_closed'):
            raise AttributeError(name)
        return object.__getattribute__(self, name)

    def __getattr__(self, name):
        if object.__getattribute__(self, '_closed'):
            raise ValueError('role prefix view is closed')
        values = object.__getattribute__(self, '_values')
        if name not in values:
            raise AttributeError(name)
        value = values[name]
        return deepcopy(value) if type(value) in (dict, list) else value

    def _release(self):
        object.__setattr__(self, '_values', {})
        object.__setattr__(self, '_closed', True)


def _digest_bytes(raw, expected, *, label):
    if expected is None:
        assembly._gap(label + '_digest_unavailable')
    if not assembly._hash(expected):
        assembly._bad('invalid_' + label + '_digest')
    if type(raw) is not bytes:
        assembly._bad('immutable_bytes_required')
    actual = sha256(raw).hexdigest()
    if actual != expected:
        assembly._bad(label + '_digest_differs')
    return actual


def _request(raw):
    value = assembly._decode(raw)
    if assembly._canonical(value) != raw:
        assembly._bad('invalid_view_request')
    assembly._keys(value, _REQUEST_FIELDS)
    if value['schema_version'] != 'b099.role_prefix_view_request.v1':
        assembly._bad('invalid_view_request')
    if (type(value['pair_id']) is not str or not value['pair_id'] or not assembly._hash(value['plan_sha256'])
            or value['side'] not in ('left', 'right') or type(value['actor_id']) is not str
            or not value['actor_id'] or type(value['first_frame']) is not int or value['first_frame'] != 0
            or type(value['last_frame']) is not int or value['last_frame'] < 0
            or any(not assembly._hash(value[key]) for key in ('assembly_request_sha256', 'assembly_result_sha256', 'episode_report_sha256',
                        'file_refs_sha256', 'expected_binding_sha256'))):
        assembly._bad('invalid_view_request')
    challenge = value['challenge']
    if challenge is not None and not assembly._hash(challenge):
        assembly._bad('invalid_view_challenge')
    return value


def _assembly_result(raw, prepared, preparation, report_raw, expected_request_sha256, actor_id):
    value = assembly._decode(raw)
    if assembly._canonical(value) != raw:
        assembly._bad('noncanonical_assembly_result')
    assembly._keys(value, _ASSEMBLY_RESULT_FIELDS, exact=False)
    if (value['schema_version'] != 'm05.role_assembly_result.v1'
            or value['status'] != 'diagnostic_role_assembly' or value['result'] not in ('unknown', 'failed')
            or value['formal_episode_complete'] is not False or value['request_sha256'] != expected_request_sha256
            or value['scope'] != prepared['scope'] or value['file_refs_sha256'] != preparation['file_refs_sha256']
            or value['binding_sha256'] != preparation['binding_sha256']):
        assembly._bad('assembly_result_binding_differs')
    if value['role_diagnostic'] is None:
        assembly._gap('episode_report_unavailable')
    if assembly._canonical(value['role_diagnostic']) != report_raw:
        assembly._bad('assembly_episode_report_differs')
    if (type(value['checks']) is not dict or not set(assembly._CHECKS) <= set(value['checks'])
            or type(value['issues']) is not list or type(value['unknown']) is not list
            or any(type(item) is not str for item in value['unknown'])
            or (value['reader_session_sha256'] is not None and not assembly._hash(value['reader_session_sha256']))):
        assembly._bad('invalid_assembly_result')
    report = value['role_diagnostic']
    if type(report) is not dict or type(report.get('roles')) is not list or type(report.get('issues')) is not list:
        assembly._bad('invalid_episode_report')
    role_ids = set()
    inner_mismatch = False
    for role in report['roles']:
        if type(role) is not dict or type(role.get('actor_id')) is not str:
            assembly._bad('invalid_role_report')
        if role['actor_id'] in role_ids:
            assembly._bad('invalid_role_report')
        role_ids.add(role['actor_id'])
        for name in ('input', 'control'):
            section = role.get(name)
            if (type(section) is not dict or type(section.get('issues')) is not list
                    or section.get('status') not in ('passed', 'failed', 'unknown')):
                assembly._bad('invalid_role_report')
            inner_mismatch = inner_mismatch or section['status'] == 'failed'
            for item in section['issues']:
                if type(item) is not dict or item.get('kind') not in ('gap', 'mismatch'):
                    assembly._bad('invalid_role_report_issue')
                inner_mismatch = inner_mismatch or item['kind'] == 'mismatch'
    for item in report['issues']:
        if type(item) is not dict or item.get('kind') not in ('gap', 'mismatch'):
            assembly._bad('invalid_episode_report_issue')
        inner_mismatch = inner_mismatch or item['kind'] == 'mismatch'
    if report.get('result') == 'unknown' and inner_mismatch:
        assembly._bad('episode_report_state_differs')
    seen_mismatch = inner_mismatch
    relevant = []
    if report.get('result') == 'failed' and not inner_mismatch:
        seen_mismatch = True
        relevant.append(('assembly_unlocalized_failure', None))
    for issue in value['issues']:
        assembly._keys(issue, {'stage', 'kind', 'code', 'actor_id', 'frame'})
        name = issue['actor_id']
        if (type(issue['stage']) is not str or not issue['stage'] or issue['kind'] not in ('gap', 'mismatch')
                or type(issue['code']) is not str or not issue['code']
                or (name is not None and (type(name) is not str or not name))
                or (issue['frame'] is not None and type(issue['frame']) is not int)):
            assembly._bad('invalid_assembly_result_issue')
        if name is not None and name not in role_ids:
            assembly._bad('assembly_issue_actor_not_registered')
        if issue['kind'] == 'mismatch':
            seen_mismatch = True
            if name is None:
                relevant.append(('assembly_global_mismatch', issue['frame']))
            elif name == actor_id:
                relevant.append(('assembly_role_mismatch', issue['frame']))
    for name, check in value['checks'].items():
        if type(check) is not dict or check.get('status') not in ('matched', 'different', 'unknown'):
            assembly._bad('invalid_assembly_result_check')
        located_check = False
        for group in ('roles', 'actors'):
            if group not in check:
                continue
            if type(check[group]) is not list:
                assembly._bad('invalid_assembly_result_check')
            seen_actors = set()
            for row in check[group]:
                if (type(row) is not dict or type(row.get('actor_id')) is not str
                        or row['actor_id'] not in role_ids or row['actor_id'] in seen_actors
                        or row.get('status') not in ('matched', 'different', 'unknown')):
                    assembly._bad('invalid_assembly_result_check')
                seen_actors.add(row['actor_id'])
                if row['status'] == 'different':
                    located_check = True
                    seen_mismatch = True
                    if row['actor_id'] == actor_id:
                        relevant.append(('assembly_role_mismatch', None))
        if check['status'] == 'different' and not located_check and not any(
                issue['kind'] == 'mismatch' and issue['stage'] == name for issue in value['issues']):
            relevant.append(('assembly_unlocalized_mismatch', None))
            seen_mismatch = True
        if name == 'preprocessing' and any(check.get(key) == 'different' for key in
                ('recorded_parameters', 'stored_png_and_tensor_hashes', 'rgb_to_tensor_recomputation')):
            relevant.append(('assembly_unlocalized_mismatch', None))
            seen_mismatch = True
    if value['result'] == 'unknown' and seen_mismatch:
        assembly._bad('assembly_result_state_differs')
    if value['result'] == 'failed' and not seen_mismatch:
        relevant.append(('assembly_unlocalized_failure', None))
    return value, relevant


def _report(raw, prepared, preparation, actor_id):
    report = assembly._decode(raw)
    if assembly._canonical(report) != raw:
        assembly._bad('noncanonical_episode_report')
    assembly._keys(report, {'schema_version', 'status', 'result', 'scope', 'registry_sha256', 'file_refs_sha256',
                            'binding_sha256', 'input_snapshot_sha256', 'actual_inputs', 'roles', 'issues',
                            'unknown', 'formal_episode_complete'}, exact=False)
    scope, refs = prepared['scope'], prepared['file_refs']
    if (report['schema_version'] != 'episode_role_audit.v1' or report['status'] != 'diagnostic_episode_role_audit'
            or report['result'] not in ('unknown', 'failed') or report['formal_episode_complete'] is not False
            or report['scope'] != scope
            or report['registry_sha256'] != scope['registry_sha256']
            or report['file_refs_sha256'] != preparation['file_refs_sha256']
            or report['binding_sha256'] != preparation['binding_sha256']):
        assembly._bad('episode_report_binding_differs')
    if type(report['actual_inputs']) is not list or type(report['roles']) is not list or type(report['issues']) is not list:
        assembly._bad('invalid_episode_report')
    allowed = {}
    for ref in [refs['run_spec'], refs['capture_manifest'], *refs['capture_inputs']]:
        key = (ref['root'], ref['relative_path'])
        if key in allowed:
            assembly._bad('duplicate_file_reference')
        allowed[key] = ref
    actual, previous = {}, None
    for item in report['actual_inputs']:
        assembly._keys(item, {'root', 'relative_path', 'nbytes', 'sha256'})
        if item['root'] not in ('trace', 'capture'):
            assembly._bad('invalid_report_input_root')
        assembly._ref({key: item[key] for key in ('relative_path', 'nbytes', 'sha256')})
        key = (item['root'], item['relative_path'])
        if previous is not None and key <= previous:
            assembly._bad('report_inputs_not_unique_and_sorted')
        previous = key
        if key not in allowed or allowed[key] != item:
            assembly._bad('report_input_reference_differs')
        actual[key] = item
    snapshot = {'scope': scope, 'file_refs_sha256': preparation['file_refs_sha256'],
                'actual_inputs': report['actual_inputs']}
    if report['input_snapshot_sha256'] != sha256(assembly._canonical(snapshot)).hexdigest():
        assembly._bad('episode_input_snapshot_differs')
    for issue in report['issues']:
        if (type(issue) is not dict or issue.get('kind') not in ('gap', 'mismatch')
                or issue.get('actor_id') is not None):
            assembly._bad('invalid_episode_report_issue')
    roles, previous = {}, ''
    for role in report['roles']:
        assembly._keys(role, {'actor_id', 'input', 'control'})
        name = role['actor_id']
        if type(name) is not str or not name or name <= previous:
            assembly._bad('report_roles_not_unique_and_sorted')
        previous = name
        roles[name] = role
    if actor_id not in roles:
        assembly._gap('role_report_unavailable')
    role = roles[actor_id]
    for label in ('input', 'control'):
        section = role[label]
        assembly._keys(section, {'status', 'issues', 'verified', 'unknown', 'metrics'})
        if (section['status'] not in ('passed', 'failed', 'unknown') or type(section['issues']) is not list
                or type(section['verified']) is not list or type(section['unknown']) is not list
                or type(section['metrics']) is not dict):
            assembly._bad('invalid_role_report')
        for issue in section['issues']:
            if (type(issue) is not dict or issue.get('kind') not in ('gap', 'mismatch')
                    or issue.get('actor_id') not in (None, actor_id)):
                assembly._bad('invalid_role_report_issue')
    return report, actual


def _issue_projection(stage, item):
    kind = item['kind']
    return {'stage': stage, 'kind': kind, 'code': 'role_report_' + kind,
            'frame': item.get('frame') if type(item.get('frame')) is int and item['frame'] >= 0 else None,
            'field': item.get('field') if type(item.get('field')) is str and item['field'] in _CONTROL_FIELDS else None}


def _safe_role_section(section, stage):
    issues = [_issue_projection(stage, item) for item in section['issues']]
    verified = [item for item in section['verified'] if type(item) is str and item in _VERIFIED_MARKERS]
    unknown = [item for item in section['unknown'] if type(item) is str and item in _ROLE_UNKNOWN_MARKERS]
    if len(verified) != len(section['verified']) or len(unknown) != len(section['unknown']):
        issues.append({'stage': stage, 'kind': 'gap', 'code': 'role_summary_marker_unavailable',
                       'frame': None, 'field': None})
    metrics = {}
    for key, value in section['metrics'].items():
        if key not in (_INPUT_METRICS if stage == 'role_input' else _CONTROL_METRICS):
            continue
        if key in ('frames', 'queries', 'queries_with_pending_intent', 'observed_frames', 'observed_readbacks'):
            valid = type(value) is int and value >= 0
        elif key == 'recorded_weight_sha256':
            valid = value is None or assembly._hash(value)
        elif key == 'command_id_origins':
            valid = (type(value) is dict and set(value) <= {'adapter_pending_attribution', 'backend_independent_id'}
                     and all(type(count) is int and count >= 0 for count in value.values()))
        else:
            valid = type(value) is str and value in ('matched', 'different', 'stable', 'unknown')
        if valid:
            metrics[key] = deepcopy(value)
        else:
            issues.append({'stage': stage, 'kind': 'gap', 'code': 'role_summary_metric_unavailable',
                           'frame': None, 'field': None})
    return {'status': section['status'], 'issues': issues, 'verified': verified, 'unknown': unknown,
            'metrics': metrics}


def _role_summary(report, prepared, actor_id):
    role = next(item for item in report['roles'] if item['actor_id'] == actor_id)
    prefix = 'roles/' + sha256(actor_id.encode('utf-8')).hexdigest() + '/'
    refs = prepared['file_refs']
    shared = {(refs['run_spec']['root'], refs['run_spec']['relative_path']),
              (refs['capture_manifest']['root'], refs['capture_manifest']['relative_path']),
              ('capture', 'control/readbacks.jsonl')}
    actual = [deepcopy(item) for item in report['actual_inputs']
              if (item['root'], item['relative_path']) in shared
              or (item['root'] == 'capture' and item['relative_path'].startswith(prefix))]
    kinds = {item['kind'] for item in report['issues']}
    global_issues = [{'stage': 'episode_report', 'kind': kind, 'code': 'episode_global_' + kind,
                      'frame': None, 'field': None} for kind in ('mismatch', 'gap') if kind in kinds]
    raw_unknown = report.get('unknown')
    known_unknown = (raw_unknown if type(raw_unknown) is list else [])
    unknown = [item for item in known_unknown if type(item) is str and item in assembly.m05_episode_audit._UNKNOWN]
    if type(raw_unknown) is not list or len(unknown) != len(known_unknown):
        global_issues.append({'stage': 'episode_report', 'kind': 'gap', 'code': 'episode_summary_marker_unavailable',
                              'frame': None, 'field': None})
    return {'schema_version': 'b098.role_episode_summary.v1', 'status': 'diagnostic_role_episode_summary',
        'result': report.get('result'), 'scope': deepcopy(report['scope']),
        'registry_sha256': report['registry_sha256'], 'file_refs_sha256': report['file_refs_sha256'],
        'binding_sha256': report['binding_sha256'], 'input_snapshot_sha256': report['input_snapshot_sha256'],
        'actual_inputs': actual, 'roles': [{'actor_id': actor_id,
            'input': _safe_role_section(role['input'], 'role_input'),
            'control': _safe_role_section(role['control'], 'role_control')}],
        'issues': global_issues, 'unknown': unknown, 'formal_episode_complete': False}


def _registry(raw, scope, roots):
    if type(raw) is not bytes or sha256(raw).hexdigest() != scope['registry_sha256']:
        assembly._bad('registry_bytes_differ')
    value = assembly._decode(raw)
    assembly._keys(value, {'schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id',
                           'run_spec', 'run_spec_sha256', 'trace_root', 'capture_root', 'source_root',
                           'python_runtime'}, exact=False)
    if (assembly._canonical(value) != raw or value['schema_version'] != 'capture_run_registry.v2'
            or any(value[key] != scope[key] for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'))
            or any(value[role + '_root'] != roots[(role, None)]['path'] for role in ('trace', 'capture', 'source'))):
        assembly._bad('registry_scope_or_roots_differ')
    assembly._keys(value['python_runtime'], {'runtime_roots'}, exact=False)
    runtime = value['python_runtime']['runtime_roots']
    if type(runtime) is not list:
        assembly._bad('invalid_registered_runtime_roots')
    seen = set()
    for item in runtime:
        assembly._keys(item, {'root_id', 'path'}, exact=False)
        root_id = item['root_id']
        if type(root_id) is not str or not root_id or root_id in seen:
            assembly._bad('invalid_registered_runtime_roots')
        seen.add(root_id)
        key = ('runtime', root_id)
        if key not in roots or roots[key]['file_identity'] is None:
            assembly._gap('runtime_root_identity_unavailable')
        if roots[key]['path'] != item['path']:
            assembly._bad('registry_scope_or_roots_differ')
    if {key[1] for key in roots if key[0] == 'runtime'} != seen:
        assembly._bad('runtime_roots_differ')
    if (type(value['run_spec']) is not dict or not assembly._hash(value['run_spec_sha256'])
            or sha256(assembly._canonical(value['run_spec'])).hexdigest() != value['run_spec_sha256']):
        assembly._bad('registered_run_spec_differs')
    return value


def _roles(spec, scope, limit):
    assembly._keys(spec, {'episodes', 'scene', 'clock'}, exact=False)
    if (type(spec['episodes']) is not list or len(spec['episodes']) != 1 or type(spec['episodes'][0]) is not dict
            or spec['episodes'][0].get('episode_id') != scope['episode_id']):
        assembly._bad('episode_scope_differs')
    assembly._keys(spec['scene'], {'actors', 'warmup_frames'}, exact=False)
    assembly._keys(spec['clock'], {'physics_step_ns'}, exact=False)
    if (type(spec['scene']['actors']) is not list or type(spec['scene']['warmup_frames']) is not int
            or spec['scene']['warmup_frames'] < 0 or type(spec['clock']['physics_step_ns']) is not int
            or spec['clock']['physics_step_ns'] <= 0):
        assembly._bad('invalid_scene_configuration')
    actors, role_ids = {}, []
    for actor in spec['scene']['actors']:
        assembly._keys(actor, {'actor_id', 'behavior'}, exact=False)
        name = actor['actor_id']
        if type(name) is not str or not name or name in actors or type(actor['behavior']) is not dict:
            assembly._bad('invalid_actor_configuration')
        actors[name] = actor
        if actor['behavior'].get('kind') == 'pure_visual_role':
            role_ids.append(name)
    if len(role_ids) > limit:
        assembly._gap('role_limit_exceeded')
    return actors, role_ids


def _partitions(raw, scope):
    manifest = assembly._decode(raw)
    assembly._keys(manifest, {'schema_version', 'episode_id', 'status', 'partitions', 'item_counts'}, exact=False)
    if (manifest['schema_version'] != 'evidence_capture_manifest.v1' or manifest['episode_id'] != scope['episode_id']
            or manifest['status'] not in ('complete', 'incomplete') or type(manifest['partitions']) is not list
            or type(manifest['item_counts']) is not dict):
        assembly._bad('capture_manifest_differs')
    partitions = {}
    for item in manifest['partitions']:
        assembly._keys(item, {'relative_path'}, exact=False)
        name, root = assembly._path(item['relative_path']), item.get('root', 'capture')
        if root not in ('capture', 'trace') or (root, name) in partitions:
            assembly._bad('invalid_capture_partition')
        partitions[(root, name)] = item
    return manifest, partitions


def _token_summary(record):
    if record.get('token_status') != 'captured':
        return {'status': 'unknown', 'input_ids': None, 'attention_mask': None}
    captured = record.get('token_capture')
    if type(captured) is not dict:
        assembly._gap('token_capture_unavailable')
    summaries = {}
    for field in ('input_ids', 'attention_mask'):
        value = captured.get(field)
        if (type(value) is not list or len(value) != 1 or type(value[0]) is not list or not value[0]
                or any(type(item) is not int or item < 0 for item in value[0])):
            assembly._bad('invalid_input_tokens')
        if field == 'attention_mask' and any(item not in (0, 1) for item in value[0]):
            assembly._bad('invalid_attention_mask')
        summaries[field] = {'shape': [len(value), len(value[0])],
                            'sha256': sha256(assembly._canonical(value)).hexdigest()}
    if summaries['input_ids']['shape'] != summaries['attention_mask']['shape']:
        assembly._bad('input_token_shapes_differ')
    return {'status': 'captured', **summaries}


def _projection_object(value, required, optional=()):
    if value is None:
        assembly._gap('projection_field_unavailable')
    if type(value) is not dict:
        assembly._bad('invalid_projection_field')
    if set(value) - set(required) - set(optional):
        assembly._gap('unregistered_projection_field')
    if not set(required) <= set(value):
        assembly._gap('projection_field_unavailable')


def _projection_number(value):
    if type(value) not in (int, float):
        assembly._bad('invalid_projection_field')
    try:
        finite = math.isfinite(value)
    except OverflowError:
        finite = False
    if not finite:
        assembly._bad('invalid_projection_field')


def _projection_integer(value, *, minimum=0):
    if type(value) is not int or value < minimum:
        assembly._bad('invalid_projection_field')


def _projection_text(value, *, nullable=False):
    if value is None and nullable:
        return
    if type(value) is not str or not value:
        assembly._bad('invalid_projection_field')


def _projection_actor(value, actor_id):
    _projection_text(value)
    if value != actor_id:
        assembly._bad('projection_role_identity_differs')


def _projection_vector(value, length):
    if type(value) is not list or len(value) != length:
        assembly._bad('invalid_projection_field')
    for item in value:
        _projection_number(item)


def _projection_typed(value):
    if type(value) is not dict:
        assembly._bad('invalid_projection_field')
    kind = value.get('type')
    if kind == 'vector':
        _projection_object(value, ('type', 'length', 'items'))
        _projection_integer(value['length'])
        if type(value['items']) is not list or value['length'] != len(value['items']):
            assembly._bad('invalid_projection_field')
        for item in value['items']:
            _projection_typed(item)
    else:
        _projection_object(value, ('type', 'value'))
        if ((kind == 'bool' and type(value['value']) is bool)
                or (kind == 'int' and type(value['value']) is int)
                or (kind == 'float' and type(value['value']) is float and math.isfinite(value['value']))):
            return
        assembly._bad('invalid_projection_field')


def _projection_controls(value, *, capture=False):
    allowed = {'speed_mps', 'direction_sl', 'jump', 'heading_rad'}
    if capture:
        allowed.add('direction_world_xyz')
    _projection_object(value, (), allowed)
    for item in value.values():
        _projection_typed(item)


def _projection_goal(value, actor_id):
    _projection_object(value, ('goal_ref', 'owner_actor_id', 'region', 'kind'))
    _projection_text(value['goal_ref'])
    _projection_actor(value['owner_actor_id'], actor_id)
    _projection_text(value['kind'])
    region = value['region']
    _projection_object(region, ('center_sl_m', 'radius_m'))
    _projection_vector(region['center_sl_m'], 2)
    _projection_number(region['radius_m'])


def _projection_intent(value, actor_id):
    _projection_object(value, ('actor_id', 'intent_id', 'sequence', 'action', 'goal_ref', 'desired_speed_mps',
                               'proposed_frame', 'replaces', 'goal_snapshot'))
    _projection_actor(value['actor_id'], actor_id)
    for key in ('intent_id', 'action', 'goal_ref'):
        _projection_text(value[key])
    _projection_text(value['replaces'], nullable=True)
    _projection_integer(value['sequence'])
    _projection_integer(value['proposed_frame'])
    _projection_number(value['desired_speed_mps'])
    if value['goal_snapshot'] is not None:
        _projection_goal(value['goal_snapshot'], actor_id)


def _projection_active(value, actor_id):
    _projection_object(value, ('intent', 'activated_frame', 'age_frames'))
    _projection_intent(value['intent'], actor_id)
    _projection_integer(value['activated_frame'])
    _projection_integer(value['age_frames'])


def _projection_scheduler(value, actor_id):
    _projection_object(value, ('actor_id', 'frame', 'active_intent', 'pending_intents'))
    _projection_actor(value['actor_id'], actor_id)
    _projection_integer(value['frame'])
    if value['active_intent'] is not None:
        _projection_active(value['active_intent'], actor_id)
    if type(value['pending_intents']) is not list:
        assembly._bad('invalid_projection_field')
    for pending in value['pending_intents']:
        _projection_object(pending, ('intent', 'eligible_frame', 'delay_frames'))
        _projection_intent(pending['intent'], actor_id)
        _projection_integer(pending['eligible_frame'])
        _projection_integer(pending['delay_frames'])


def _projection_plan(value, actor_id):
    _projection_object(value, ('actor_id', 'plan_id', 'intent_id', 'frame_id', 'generated_frame',
                               'valid_from_frame', 'valid_until_frame', 'phase', 'samples', 'evidence'))
    _projection_actor(value['actor_id'], actor_id)
    for key in ('plan_id', 'intent_id', 'frame_id', 'phase'):
        _projection_text(value[key])
    for key in ('generated_frame', 'valid_from_frame', 'valid_until_frame'):
        _projection_integer(value[key])
    _projection_object(value['evidence'], ())
    if type(value['samples']) is not list:
        assembly._bad('invalid_projection_field')
    for sample in value['samples']:
        _projection_object(sample, ('frame', 'position_sl_m', 'speed_mps', 'heading_rad'),
                           ('walker_command_speed_mps',))
        _projection_integer(sample['frame'])
        _projection_vector(sample['position_sl_m'], 2)
        _projection_number(sample['speed_mps'])
        _projection_number(sample['heading_rad'])
        if sample.get('walker_command_speed_mps') is not None:
            _projection_number(sample['walker_command_speed_mps'])


def _projection_context(context, actor_id):
    _projection_object(context, _CONTEXT_FIELDS)
    feedback = context['own_feedback']
    _projection_object(feedback, ('actor_id', 'frame', 'own_state', 'applied_command_id',
                                  'control_readback', 'tracking_error'))
    _projection_actor(feedback['actor_id'], actor_id)
    _projection_integer(feedback['frame'])
    _projection_text(feedback['applied_command_id'], nullable=True)
    state = feedback['own_state']
    _projection_object(state, ('actor_id', 'position_sl_m', 'velocity_sl_m', 'body_heading_rad',
                               'motion_heading_rad', 'box_vertices_sl_m', 'availability'))
    _projection_actor(state['actor_id'], actor_id)
    for key in ('position_sl_m', 'velocity_sl_m'):
        _projection_vector(state[key], 2)
    _projection_number(state['body_heading_rad'])
    if state['motion_heading_rad'] is not None:
        _projection_number(state['motion_heading_rad'])
    if type(state['box_vertices_sl_m']) is not list:
        assembly._bad('invalid_projection_field')
    for vertex in state['box_vertices_sl_m']:
        _projection_vector(vertex, 2)
    _projection_text(state['availability'])
    _projection_controls(feedback['control_readback'])
    _projection_object(feedback['tracking_error'], (), ('speed_mps',))
    if 'speed_mps' in feedback['tracking_error']:
        _projection_number(feedback['tracking_error']['speed_mps'])
    task = context['task']
    _projection_object(task, ('actor_id', 'final_goal', 'allowed_temporary_goals', 'own_task_status'))
    _projection_actor(task['actor_id'], actor_id)
    _projection_goal(task['final_goal'], actor_id)
    if type(task['allowed_temporary_goals']) is not list:
        assembly._bad('invalid_projection_field')
    for goal in task['allowed_temporary_goals']:
        _projection_goal(goal, actor_id)
    _projection_text(task['own_task_status'])
    if context['active_intent'] is not None:
        _projection_active(context['active_intent'], actor_id)
    if context['active_plan'] is not None:
        _projection_plan(context['active_plan'], actor_id)
    if context['scheduler_snapshot'] is not None:
        _projection_scheduler(context['scheduler_snapshot'], actor_id)
    _projection_text(context['applied_intent_id'], nullable=True)


def _projection_command(value, actor_id):
    _projection_object(value, ('actor_id', 'command_id', 'intent_id', 'issued_frame', 'apply_frame',
                               'valid_through_frame', 'control_type', 'control_values'), ('plan_id', 'saturation'))
    _projection_actor(value['actor_id'], actor_id)
    for key in ('command_id', 'intent_id', 'control_type'):
        _projection_text(value[key])
    if 'plan_id' in value:
        _projection_text(value['plan_id'], nullable=True)
    for key in ('issued_frame', 'apply_frame', 'valid_through_frame'):
        _projection_integer(value[key])
    _projection_controls(value['control_values'])
    if 'saturation' in value:
        saturation = value['saturation']
        _projection_object(saturation, (), ('reference_speed_mps', 'reference_heading_rad', 'rate_limited'))
        for key in ('reference_speed_mps', 'reference_heading_rad'):
            if key in saturation:
                _projection_number(saturation[key])
        if 'rate_limited' in saturation and type(saturation['rate_limited']) is not bool:
            assembly._bad('invalid_projection_field')


def _projection_readback(value, actor_id, episode_id):
    _projection_object(value, ('capture', 'comparison'))
    capture = value['capture']
    _projection_object(capture, ('schema_version', 'episode_id', 'actor_id', 'frame', 'native_frame',
        'attributed_command_id', 'command_id_origin', 'control_type', 'control_values', 'status', 'reason',
        'conversion'))
    if capture['schema_version'] != 'control_readback_capture.v1' or capture['episode_id'] != episode_id:
        assembly._bad('invalid_projection_field')
    _projection_actor(capture['actor_id'], actor_id)
    _projection_integer(capture['frame'])
    _projection_integer(capture['native_frame'])
    for key in ('attributed_command_id', 'control_type'):
        _projection_text(capture[key], nullable=True)
    for key in ('command_id_origin', 'status'):
        _projection_text(capture[key])
    if capture['reason'] is not None:
        assembly._gap('projection_reason_unavailable')
    if capture['control_values'] is not None:
        _projection_controls(capture['control_values'], capture=True)
    if capture['conversion'] is not None:
        conversion = capture['conversion']
        _projection_object(conversion, ('frame_id', 'axis_s_world_xy', 'axis_l_world_xy'))
        _projection_text(conversion['frame_id'])
        _projection_vector(conversion['axis_s_world_xy'], 2)
        _projection_vector(conversion['axis_l_world_xy'], 2)
    comparison = value['comparison']
    _projection_object(comparison, ('status', 'fields'))
    _projection_text(comparison['status'])
    _projection_object(comparison['fields'], (), ('speed_mps', 'direction_sl', 'jump', 'heading_rad'))
    for item in comparison['fields'].values():
        if item not in ('matched', 'different', 'unknown'):
            assembly._bad('invalid_projection_field')


def _projection_query(value, actor_id):
    _projection_object(value, ('status', 'cache_from_frame', 'query_frame', 'request_sha256', 'prompt_sha256',
        'model_id', 'revision', 'generation', 'images', 'tensor', 'tokens'))
    if value['status'] not in ('queried', 'not_queried', 'unknown'):
        assembly._bad('invalid_projection_field')
    for key in ('cache_from_frame', 'query_frame'):
        if value[key] is not None:
            _projection_integer(value[key])
    for key in ('request_sha256', 'prompt_sha256'):
        if value[key] is not None and not assembly._hash(value[key]):
            assembly._bad('invalid_projection_field')
    for key in ('model_id', 'revision'):
        _projection_text(value[key], nullable=True)
    generation = value['generation']
    if generation is not None:
        _projection_object(generation, _GENERATION_FIELDS)
        for key in ('memory_mode', 'grammar'):
            _projection_text(generation[key])
        _projection_text(generation['m05_arm'], nullable=True)
        if type(generation['candidate_actions']) is not list:
            assembly._bad('invalid_projection_field')
        for item in generation['candidate_actions']:
            _projection_text(item)
        if type(generation['do_sample']) is not bool:
            assembly._bad('invalid_projection_field')
        _projection_integer(generation['max_new_tokens'])
        preprocessing = generation['preprocessing']
        _projection_object(preprocessing, ('color_mode', 'resize', 'resampling', 'layout', 'dtype', 'divisor',
                                           'mean', 'std'))
        for key in ('color_mode', 'resampling', 'layout', 'dtype'):
            _projection_text(preprocessing[key])
        if type(preprocessing['resize']) is not list or len(preprocessing['resize']) != 2:
            assembly._bad('invalid_projection_field')
        for item in preprocessing['resize']:
            _projection_integer(item, minimum=1)
        _projection_number(preprocessing['divisor'])
        for key in ('mean', 'std'):
            if type(preprocessing[key]) is not list:
                assembly._bad('invalid_projection_field')
            for item in preprocessing[key]:
                _projection_number(item)
    images = value['images']
    if images is not None:
        if type(images) is not list:
            assembly._bad('invalid_projection_field')
        for item in images:
            _projection_object(item, _IMAGE_FIELDS)
            if item['sensor_id'] != 'role_' + actor_id:
                assembly._bad('projection_role_identity_differs')
            for key in ('capture_frame', 'available_frame'):
                if type(item[key]) is not int:
                    assembly._bad('invalid_projection_field')
            _projection_integer(item['native_frame'])
            for key in ('width', 'height'):
                _projection_integer(item[key], minimum=1)
            if any(not assembly._hash(item[key]) for key in ('rgb_sha256', 'png_sha256')):
                assembly._bad('invalid_projection_field')
    tensor = value['tensor']
    if tensor is not None:
        _projection_object(tensor, _TENSOR_FIELDS)
        if type(tensor['shape']) is not list:
            assembly._bad('invalid_projection_field')
        for item in tensor['shape']:
            _projection_integer(item, minimum=1)
        for key in ('dtype', 'byte_order'):
            _projection_text(tensor[key])
        _projection_integer(tensor['nbytes'])
        if not assembly._hash(tensor['sha256']):
            assembly._bad('invalid_projection_field')
    tokens = value['tokens']
    if tokens is not None:
        _projection_object(tokens, ('status', 'input_ids', 'attention_mask'))
        if tokens['status'] not in ('captured', 'unknown'):
            assembly._bad('invalid_projection_field')
        for key in ('input_ids', 'attention_mask'):
            item = tokens[key]
            if tokens['status'] == 'unknown':
                if item is not None:
                    assembly._bad('invalid_projection_field')
                continue
            _projection_object(item, ('shape', 'sha256'))
            if type(item['shape']) is not list or len(item['shape']) != 2:
                assembly._bad('invalid_projection_field')
            for part in item['shape']:
                _projection_integer(part, minimum=1)
            if not assembly._hash(item['sha256']):
                assembly._bad('invalid_projection_field')


def _projection_frame(row, actor_id, episode_id):
    _projection_object(row, ('frame', 'native_frame', 'time_ns', 'time_basis', 'context', 'decision',
                             'control_readback', 'query'))
    for key in ('frame', 'native_frame', 'time_ns'):
        _projection_integer(row[key])
    if row['time_basis'] != 'derived_from_registered_clock':
        assembly._bad('invalid_projection_field')
    _projection_context(row['context'], actor_id)
    decision = row['decision']
    _projection_object(decision, ('policy_called', 'proposed_intent', 'submission_status', 'scheduler_after',
                                  'issued_command'))
    if type(decision['policy_called']) is not bool:
        assembly._bad('invalid_projection_field')
    _projection_text(decision['submission_status'])
    if decision['proposed_intent'] is not None:
        _projection_intent(decision['proposed_intent'], actor_id)
    if decision['scheduler_after'] is not None:
        _projection_scheduler(decision['scheduler_after'], actor_id)
    if decision['issued_command'] is not None:
        _projection_command(decision['issued_command'], actor_id)
    _projection_readback(row['control_readback'], actor_id, episode_id)
    _projection_query(row['query'], actor_id)


def _project_frames(before, after, control_rows, artifacts, *, boundary, step_ns, actor_id, episode_id):
    controls = {row['capture']['frame']: row for row in control_rows}
    query_frames, result = set(), []
    for frame in range(boundary + 1):
        prior, following = before[frame], after[frame]
        decision, context = following.get('decision'), prior.get('context')
        assembly._keys(context, set(_CONTEXT_FIELDS), exact=False)
        if frame not in controls:
            assembly._gap('role_control_frame_unavailable')
        status = following.get('model_query_status')
        if status not in ('queried', 'not_queried'):
            assembly._gap('role_query_status_unavailable')
        evidence = decision.get('policy_evidence') if type(decision) is dict else None
        recorded_frame = evidence.get('query_frame') if type(evidence) is dict else None
        if recorded_frame is not None and type(recorded_frame) is not int:
            assembly._bad('invalid_query_frame')
        query_frame = recorded_frame if type(recorded_frame) is int else None
        query = {'status': status, 'cache_from_frame': None, 'query_frame': query_frame,
                 'request_sha256': None, 'prompt_sha256': None, 'model_id': None, 'revision': None,
                 'generation': None, 'images': None, 'tensor': None, 'tokens': None}
        if status == 'queried':
            ref = following.get('consumed_evidence_ref')
            assembly._keys(ref, {'relative_path', 'sha256'})
            raw = artifacts.get(ref['relative_path'])
            if raw is None:
                assembly._gap('role_consumption_unavailable')
            record = assembly._decode(raw)
            assembly._keys(record, {'frame', 'generation', 'resources', 'images', 'image_tensor',
                                   'prompt_sha256', 'token_status', 'token_capture'}, exact=False)
            if type(record['frame']) is not int or record['frame'] != frame:
                assembly._bad('role_consumption_identity_differs')
            resources, generation = record['resources'], record['generation']
            if type(resources) is not dict or type(generation) is not dict:
                assembly._gap('role_consumption_fields_unavailable')
            if set(generation) - set(_GENERATION_FIELDS) - {'capture_timing_ms'}:
                assembly._gap('unregistered_projection_field')
            if type(record['images']) is not list:
                assembly._bad('invalid_consumed_images')
            images = []
            for image in record['images']:
                assembly._keys(image, set(_IMAGE_FIELDS), exact=False)
                if (type(image['sensor_id']) is not str or not image['sensor_id']
                        or any(type(image[key]) is not int for key in
                               ('capture_frame', 'native_frame', 'available_frame', 'width', 'height'))
                        or image['native_frame'] < 0 or image['width'] <= 0 or image['height'] <= 0
                        or not assembly._hash(image['rgb_sha256']) or not assembly._hash(image['png_sha256'])):
                    assembly._bad('invalid_consumed_image')
                images.append({key: image[key] for key in _IMAGE_FIELDS})
            tensor = record['image_tensor']
            assembly._keys(tensor, set(_TENSOR_FIELDS), exact=False)
            if type(tensor['nbytes']) is not int or tensor['nbytes'] < 0 or not assembly._hash(tensor['sha256']):
                assembly._bad('invalid_consumed_tensor')
            query.update(query_frame=frame, request_sha256=record.get('request_sha256'),
                         prompt_sha256=record['prompt_sha256'], model_id=resources.get('model_id'),
                         revision=resources.get('revision'),
                         generation={key: generation.get(key) for key in _GENERATION_FIELDS},
                         images=images, tensor={key: tensor[key] for key in _TENSOR_FIELDS},
                         tokens=_token_summary(record))
            query_frames.add(frame)
        elif query_frame is not None and query_frame < frame and query_frame in query_frames:
            query['cache_from_frame'] = query_frame
        projected = {'frame': frame, 'native_frame': prior['native_frame'], 'time_ns': frame * step_ns,
            'time_basis': 'derived_from_registered_clock',
            'context': {key: deepcopy(context[key]) for key in _CONTEXT_FIELDS},
            'decision': {'policy_called': following.get('policy_called'),
                         'proposed_intent': deepcopy(decision.get('proposed_intent')) if type(decision) is dict else None,
                         'submission_status': following.get('submission_status'),
                         'scheduler_after': deepcopy(following.get('scheduler_after')),
                         'issued_command': deepcopy(following.get('issued_command'))},
            'control_readback': deepcopy(controls[frame]), 'query': query}
        _projection_frame(projected, actor_id, episode_id)
        result.append(projected)
    return result


def _run(request_bytes, expected_request_sha256, assembly_request_bytes, expected_assembly_request_sha256,
         assembly_result_bytes, expected_assembly_result_sha256, episode_report_bytes,
         expected_episode_report_sha256, ports):
    values = {'result': 'unknown', 'issues': [], 'scope': None, 'actor_id': None, 'request_sha256': None,
              'assembly_result_sha256': None, 'episode_report': None, 'input_snapshot_sha256': None,
              'file_refs_sha256': None,
              'role_subset_bytes': None, 'role_subset_sha256': None, 'file_checks': [],
              'session_finish_status': 'unknown', 'supervisor_confirmation': 'unknown', 'frames': [],
              'projection_bytes': None, 'projection_sha256': None}
    blocked = False
    opened = False
    stage = 'request'
    receipt = None
    confirmation = None
    read_refs, completed_refs, cached = {}, set(), {}
    used_count = used_bytes = 0
    projected = None
    pending_exception = None

    def note(which, kind, code, *, frame=None, field=None, blocking=True):
        nonlocal blocked
        values['issues'].append({'stage': which, 'kind': kind, 'code': code,
                                 'frame': frame if type(frame) is int else None,
                                 'field': field if type(field) is str else None})
        if blocking:
            blocked = True

    def problem(which, exc, *, blocking=True):
        note(which, exc.kind, exc.code, blocking=blocking)
        for code in exc.secondary:
            note(which, 'gap', code, blocking=blocking)

    def port_call(method, *args):
        nonlocal opened
        opened = True
        try:
            return method(*args)
        except (OSError, ValueError, EOFError):
            assembly._gap('reader_open_failed')

    try:
        if type(request_bytes) is bytes:
            values['request_sha256'] = sha256(request_bytes).hexdigest()
        values['request_sha256'] = _digest_bytes(request_bytes, expected_request_sha256, label='view_request')
        view_request = _request(request_bytes)
        if view_request['challenge'] is None:
            note('reader_session', 'gap', 'view_challenge_unavailable', blocking=False)
        stage = 'assembly_request'
        preparation = assembly._prepare_assembly_request(
            assembly_request_bytes, expected_request_sha256=expected_assembly_request_sha256)
        for item in preparation['issues']:
            note(item['stage'], item['kind'], item['code'], frame=item['frame'],
                 blocking=item['stage'] != 'reader_session')
        prepared = preparation['prepared']
        if prepared is None:
            raise _Stop()
        if (view_request['assembly_request_sha256'] != expected_assembly_request_sha256
                or view_request['scope'] != prepared['scope']
                or view_request['file_refs_sha256'] != preparation['file_refs_sha256']):
            assembly._bad('view_assembly_binding_differs')
        if (view_request['challenge'] is not None
                and view_request['challenge'] == prepared['challenge']):
            assembly._bad('view_challenge_reused')
        values['scope'], values['actor_id'] = deepcopy(prepared['scope']), view_request['actor_id']
        if prepared['expected_binding'] is None:
            assembly._gap('external_file_binding_unavailable')
        if (view_request['expected_binding_sha256'] != preparation['binding_sha256']
                or prepared['expected_binding'] != preparation['binding_sha256']):
            assembly._bad('view_file_binding_differs')
        if view_request['last_frame'] > prepared['seal']['last_frame']:
            assembly._gap('boundary_outside_frame_seal')
        stage = 'assembly_result'
        result_digest = _digest_bytes(assembly_result_bytes, expected_assembly_result_sha256, label='assembly_result')
        values['assembly_result_sha256'] = result_digest
        if view_request['assembly_result_sha256'] != result_digest:
            assembly._bad('view_assembly_result_binding_differs')
        stage = 'episode_report'
        report_digest = _digest_bytes(episode_report_bytes, expected_episode_report_sha256, label='episode_report')
        if view_request['episode_report_sha256'] != report_digest:
            assembly._bad('view_report_binding_differs')
        stage = 'assembly_result'
        outer, conflicts = _assembly_result(assembly_result_bytes, prepared, preparation, episode_report_bytes,
                                           expected_assembly_request_sha256, view_request['actor_id'])
        for code, frame in conflicts:
            note('assembly_result', 'mismatch', code, frame=frame)
        stage = 'episode_report'
        report, actual = _report(episode_report_bytes, prepared, preparation, view_request['actor_id'])
        values['episode_report'] = _role_summary(report, prepared, view_request['actor_id'])
        values['input_snapshot_sha256'] = report['input_snapshot_sha256']
        values['file_refs_sha256'] = report['file_refs_sha256']
        role_report = next(role for role in report['roles'] if role['actor_id'] == view_request['actor_id'])
        report_conflict = any(item['kind'] == 'mismatch' for item in report['issues']) or any(
            role_report[section]['status'] == 'failed'
            or any(item['kind'] == 'mismatch' for item in role_report[section]['issues'])
            for section in ('input', 'control'))
        known_conflict = bool(conflicts) or report_conflict
        for item in report['issues']:
            if item['kind'] == 'mismatch':
                note('episode_report', 'mismatch', 'episode_global_mismatch')
            elif known_conflict:
                note('episode_report', 'gap', 'episode_global_gap', blocking=False)
        for section in ('input', 'control'):
            mismatches = 0
            for item in role_report[section]['issues']:
                locally_resolved = (section == 'input' and item.get('code') in
                    ('role_consumption_gap', 'role_image_dimensions_unavailable', 'role_model_identity_unavailable'))
                if item['kind'] == 'mismatch':
                    mismatches += 1
                    note('role_' + section, 'mismatch', 'role_report_mismatch', frame=item.get('frame'))
                elif known_conflict or not locally_resolved:
                    note('role_' + section, 'gap', 'role_report_gap', frame=item.get('frame'), blocking=False)
            if role_report[section]['status'] == 'failed' and not mismatches:
                note('role_' + section, 'mismatch', 'role_report_mismatch')
        if known_conflict:
            for item in outer['issues']:
                if item['kind'] == 'gap' and item['actor_id'] in (None, view_request['actor_id']):
                    code = 'assembly_global_gap' if item['actor_id'] is None else 'assembly_role_gap'
                    note('assembly_result', 'gap', code, frame=item['frame'], blocking=False)
            raise _Stop()
        scope, limits, roots = prepared['scope'], prepared['limits'], prepared['roots']
        capture_refs = prepared['capture_refs']

        def read_registry():
            nonlocal used_count, used_bytes
            if used_count >= limits['max_files']:
                assembly._gap('total_file_limit_exceeded')
            raw = port_call(ports.read_registry, prepared['anchor'])
            if type(raw) is bytes and (len(raw) > limits['max_file_bytes']
                                      or used_bytes + len(raw) > limits['max_total_bytes']):
                assembly._gap('total_file_limit_exceeded')
            registry = _registry(raw, scope, roots)
            used_count += 1
            used_bytes += len(raw)
            return registry

        def read_file(method, argument, ref, root):
            nonlocal used_count, used_bytes
            key = (root, ref['relative_path'])
            projected_ref = {'root': root, **{name: ref[name] for name in ('relative_path', 'nbytes', 'sha256')}}
            if key not in actual:
                assembly._gap('report_input_unavailable')
            if actual[key] != projected_ref:
                assembly._bad('report_input_reference_differs')
            if key in cached:
                return cached[key]
            if (used_count >= limits['max_files'] or ref['nbytes'] > limits['max_file_bytes']
                    or used_bytes + ref['nbytes'] > limits['max_total_bytes']):
                assembly._gap('total_file_limit_exceeded')
            read_refs[(root, None, ref['relative_path'])] = ref
            observation = {'eof_status': 'unknown', 'close_status': 'unknown'}
            check = {**projected_ref, **observation}
            values['file_checks'].append(check)
            try:
                manager = port_call(method, argument)
                raw = assembly._read_verified_stream(manager, ref, limit=limits['max_file_bytes'],
                                                      observation=observation)
                completed_refs.add((root, None, ref['relative_path']))
                used_count += 1
                used_bytes += len(raw)
                cached[key] = raw
                return raw
            finally:
                check.update(observation)

        stage = 'registry'
        registry = read_registry()
        stage = 'run_spec'
        run_raw = read_file(ports.open_trace_run_spec, prepared['spec_ref'], prepared['spec_ref_small'], 'trace')
        spec = assembly._decode(run_raw)
        if type(spec) is not dict or assembly._canonical(spec) != assembly._canonical(registry['run_spec']):
            assembly._bad('actual_run_spec_differs')
        actors, role_ids = _roles(spec, scope, limits['max_roles'])
        actor_id = view_request['actor_id']
        if actor_id not in role_ids:
            assembly._bad('role_actor_not_registered')
        stage = 'capture_manifest'
        manifest_raw = read_file(ports.open_capture_manifest, prepared['manifest_ref'], prepared['manifest_ref'], 'capture')
        manifest, partitions = _partitions(manifest_raw, scope)
        if manifest['status'] == 'incomplete':
            note('capture_manifest', 'gap', 'capture_manifest_incomplete', blocking=False)

        def capture(name, permission, method):
            ref = capture_refs.get(name)
            item = partitions.get(('capture', name))
            if ref is None or item is None:
                assembly._gap('capture_partition_unavailable')
            if item.get('permission') is None or item.get('sha256') is None:
                assembly._gap('capture_partition_metadata_unavailable')
            if item['permission'] != permission or item['sha256'] != ref['sha256']:
                assembly._bad('capture_partition_identity_differs')
            raw = read_file(method, ref, ref, 'capture')
            if 'nbytes' in item and (type(item['nbytes']) is not int or item['nbytes'] != len(raw)):
                assembly._bad('capture_partition_size_differs')
            return raw, item

        def capture_rows(name, permission, method):
            raw, item = capture(name, permission, method)
            rows = assembly._rows(raw)
            if item.get('count') is None or manifest['item_counts'].get(name) is None:
                assembly._gap('capture_row_count_unavailable')
            if (type(item['count']) is not int or item['count'] != len(rows)
                    or type(manifest['item_counts'][name]) is not int
                    or manifest['item_counts'][name] != len(rows)):
                assembly._bad('capture_row_count_differs')
            return rows

        stage = 'control'
        controls = capture_rows('control/readbacks.jsonl', 'control_audit', ports.open_control)
        selected = []
        for row in controls:
            capture_row = row.get('capture')
            if type(capture_row) is not dict or capture_row.get('episode_id') is None:
                assembly._gap('control_capture_unavailable')
            if capture_row['episode_id'] != scope['episode_id']:
                assembly._bad('control_episode_differs')
            name = capture_row.get('actor_id')
            if type(name) is not str or not name:
                assembly._gap('control_actor_unavailable')
            if name not in actors:
                assembly._bad('control_actor_not_registered')
            if name == actor_id:
                selected.append(row)
        selected_frames = [row['capture'].get('frame') for row in selected]
        if (any(type(frame) is not int or frame < 0 for frame in selected_frames)
                or selected_frames != sorted(set(selected_frames))):
            assembly._bad('role_control_frames_differ')
        control_ref = {'root': 'capture', **capture_refs['control/readbacks.jsonl']}

        stage = 'role_input'
        role_port = port_call(ports.bind_role, actor_id)
        prefix = 'roles/' + sha256(actor_id.encode('utf-8')).hexdigest() + '/'
        permission = 'role:' + actor_id
        role_rows = {name: capture_rows(prefix + name, permission, role_port.open_file)
                     for name in ('before.jsonl', 'after.jsonl', 'scheduler_submissions.jsonl', 'sensors.jsonl')}
        before, after = role_rows['before.jsonl'], role_rows['after.jsonl']
        sensors = role_rows['sensors.jsonl']
        if any(row.get('sensor_id') != 'role_' + actor_id for row in sensors):
            assembly._gap('multiple_role_sensors_unsupported')
        for row in sensors:
            native, frame = row.get('native_frame'), row.get('capture_frame')
            if type(native) is not int or type(frame) is not int:
                assembly._bad('role_sensor_identity_or_timing_differs')
            if native < 0:
                assembly._bad('negative_native_frame')
            if frame < -spec['scene']['warmup_frames'] or frame > prepared['seal']['last_frame']:
                assembly._bad('role_sensor_outside_frozen_range')

        artifacts = {}
        def read_artifact(name, digest):
            assembly._path(name)
            if not name.startswith(prefix):
                assembly._bad('role_artifact_outside_permission')
            ref = capture_refs.get(name)
            if ref is None or digest != ref['sha256']:
                assembly._bad('role_artifact_reference_differs')
            raw, item = capture(name, permission, role_port.open_file)
            if type(item.get('count')) is not int or item['count'] != 1:
                assembly._bad('invalid_role_artifact_count')
            if name.endswith('.json'):
                record = assembly._decode(raw)
                assembly._keys(record, {'episode_id', 'actor_id', 'frame'}, exact=False)
                if (record['episode_id'] != scope['episode_id'] or record['actor_id'] != actor_id
                        or type(record['frame']) is not int or record['frame'] < 0):
                    assembly._bad('role_consumption_identity_differs')
            artifacts[name] = raw
            return raw

        audit = m05_audit.audit_streams(actors[actor_id], spec['clock'], scope['episode_id'], before, after,
                                       role_rows['scheduler_submissions.jsonl'], sensors, read_artifact)
        if audit.get('result') != 'passed':
            assembly._gap('role_reconstruction_incomplete')
        if audit.get('image_dimensions_vs_config') == 'different':
            assembly._bad('role_image_dimensions_differ')
        if audit.get('model_identity_vs_config') == 'different':
            assembly._bad('role_model_identity_differs')
        if audit.get('frames', 0) <= view_request['last_frame']:
            assembly._gap('role_prefix_coverage_incomplete')
        input_metrics = role_report['input']['metrics']
        for key in ('frames', 'queries', 'queries_with_pending_intent', 'image_dimensions_vs_config',
                    'model_identity_vs_config', 'recorded_weight_sha256', 'recorded_weight_consistency',
                    'weight_manifest_binding'):
            if key not in input_metrics:
                assembly._gap('role_report_metric_unavailable')
            if assembly._canonical(input_metrics[key]) != assembly._canonical(audit.get(key)):
                assembly._bad('role_report_reconstruction_differs')
        if (bool(audit.get('consumption_gaps')) != any(item.get('code') == 'role_consumption_gap'
                                                       for item in role_report['input']['issues'])):
            assembly._bad('role_report_reconstruction_differs')
        gap_codes = set()
        for gap in audit.get('consumption_gaps', []):
            if gap in _SOURCE_GAPS or _SOURCE_GAP_PATTERN.fullmatch(gap):
                code = 'resource_provenance_unavailable'
            elif gap in ('capture timing image_encoding unavailable', 'capture timing tensor_copy unavailable',
                          'capture timing token_observation unavailable'):
                code = 'capture_timing_unavailable'
            elif gap == 'actual model tokens unavailable':
                continue
            elif gap == 'image arrival is missing or mismatched':
                code = 'image_arrival_binding_unavailable'
            else:
                code = 'unclassified_consumption_gap'
            if code not in gap_codes:
                note('role_input', 'gap', code, blocking=False)
                gap_codes.add(code)
        stage = 'control'
        control_audit = m05_control_audit.audit_role_control_rows(actor_id, scope['episode_id'], before, after, selected)
        if control_audit.get('result') == 'unknown':
            note('control', 'gap', 'role_control_attribution_unknown', blocking=False)
        control_metrics = role_report['control']['metrics']
        for key in ('observed_frames', 'observed_readbacks', 'command_id_origins'):
            if key not in control_metrics:
                assembly._gap('role_report_metric_unavailable')
            if assembly._canonical(control_metrics[key]) != assembly._canonical(control_audit.get(key)):
                assembly._bad('role_report_reconstruction_differs')
        stage = 'projection'
        projected = _project_frames(before, after, selected, artifacts, boundary=view_request['last_frame'],
                                    step_ns=spec['clock']['physics_step_ns'], actor_id=actor_id,
                                    episode_id=scope['episode_id'])
        for row in projected:
            query = row['query']
            if query['status'] == 'queried' and query['request_sha256'] is None:
                note('projection', 'gap', 'actual_request_unavailable', frame=row['frame'], blocking=False)
            if query['status'] == 'queried' and query['tokens']['status'] == 'unknown':
                note('projection', 'gap', 'input_tokens_unavailable', frame=row['frame'], blocking=False)
    except _Stop:
        pass
    except assembly._Evidence as exc:
        problem(stage, exc)
    except (m05_audit.AuditMismatch, m05_audit.EvidenceGap) as exc:
        note('role_input', 'mismatch' if isinstance(exc, m05_audit.AuditMismatch) else 'gap',
             'role_input_mismatch' if isinstance(exc, m05_audit.AuditMismatch) else 'role_input_unavailable')
    except (m05_control_audit.ControlMismatch, m05_control_audit.ControlGap) as exc:
        findings = exc.issues or [{'kind': 'mismatch' if isinstance(exc, m05_control_audit.ControlMismatch) else 'gap'}]
        for finding in findings:
            kind = finding.get('kind') if finding.get('kind') in ('mismatch', 'gap') else 'gap'
            note('control', kind, 'role_control_mismatch' if kind == 'mismatch' else 'role_control_unavailable',
                 frame=finding.get('frame'))
    except BaseException as exc:
        pending_exception = exc
    finally:
        if opened:
            try:
                receipt = ports.finish()
                values['session_finish_status'] = 'complete'
            except BaseException as close_error:
                values['session_finish_status'] = 'failed'
                if pending_exception is not None:
                    try:
                        pending_exception.__notes__ = [*getattr(pending_exception, '__notes__', []),
                            'reader finish also failed: ' + type(close_error).__name__]
                    except Exception:
                        pass
                elif blocked or isinstance(close_error, (OSError, ValueError, EOFError)):
                    note('reader_session', 'gap', 'reader_session_close_failed')
                else:
                    pending_exception = close_error
    if pending_exception is not None:
        raise pending_exception

    if opened:
        receiver = getattr(ports, 'receive_supervisor_confirmation', None)
        if callable(receiver) and values['session_finish_status'] == 'complete':
            try:
                confirmation = receiver(prepared['scope'], values['request_sha256'], view_request['challenge'])
            except (OSError, ValueError, EOFError):
                note('reader_session', 'gap', 'supervisor_confirmation_failed', blocking=False)
        session_request = dict(prepared['request'], reader_challenge=view_request['challenge'])
        def remember_session(which, exc, actor_id=None, frame=None):
            must_block = exc.kind == 'mismatch' or exc.code in ('reader_file_eof_unavailable',
                                                                'reader_session_reported_errors')
            problem(which, exc, blocking=must_block)
        receipt_sha = assembly._reader_session(receipt, confirmation, request=session_request,
            request_sha256=values['request_sha256'], read_refs=read_refs, completed_refs=completed_refs,
            remember=remember_session)
    else:
        receipt_sha = None

    if not blocked and projected is not None:
        selected_inputs = [actual[key] for key in sorted(cached) if key != ('capture', 'control/readbacks.jsonl')]
        control_selection = {'source_ref': control_ref, 'source_request_sha256': values['request_sha256'],
            'source_session_receipt_sha256': receipt_sha, 'actor_id': actor_id, 'row_frames': selected_frames,
            'selected_rows_sha256': sha256(assembly._canonical(selected)).hexdigest()}
        subset = {'schema_version': 'b099.role_prefix_subset.v1', 'scope': scope, 'actor_id': actor_id,
                  'actual_inputs': selected_inputs, 'control_selection': control_selection}
        values['role_subset_bytes'] = assembly._canonical(subset)
        values['role_subset_sha256'] = sha256(values['role_subset_bytes']).hexdigest()
        values['file_checks'].sort(key=lambda item: (item['root'], item['relative_path']))
        projection = {'schema_version': 'b099.role_prefix_projection.v1', 'scope': scope, 'actor_id': actor_id,
            'request_sha256': values['request_sha256'], 'assembly_result_sha256': result_digest,
            'episode_report_sha256': report_digest,
            'input_snapshot_sha256': report['input_snapshot_sha256'], 'file_refs_sha256': report['file_refs_sha256'],
            'role_subset_sha256': values['role_subset_sha256'], 'file_checks': values['file_checks'],
            'session_finish_status': values['session_finish_status'], 'frames': projected}
        values['projection_bytes'] = assembly._canonical(projection)
        values['projection_sha256'] = sha256(values['projection_bytes']).hexdigest()
        values['frames'] = projected
        values['result'] = 'ready'
    else:
        values['file_checks'].sort(key=lambda item: (item['root'], item['relative_path']))
        if any(item['kind'] == 'mismatch' for item in values['issues']):
            values['result'] = 'failed'
    return values


@contextmanager
def open_role_prefix_frames(request_bytes, *, expected_request_sha256, assembly_request_bytes,
                            expected_assembly_request_sha256, assembly_result_bytes,
                            expected_assembly_result_sha256, episode_report_bytes, expected_episode_report_sha256,
                            ports):
    values = _run(request_bytes, expected_request_sha256, assembly_request_bytes, expected_assembly_request_sha256,
                  assembly_result_bytes, expected_assembly_result_sha256, episode_report_bytes,
                  expected_episode_report_sha256, ports)
    view = RolePrefixView(values)
    try:
        yield view
    finally:
        view._release()
