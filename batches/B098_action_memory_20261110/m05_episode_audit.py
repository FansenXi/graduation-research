"""Compose role-input and control diagnostics over externally supplied bytes."""

from hashlib import sha256
import json
import math
import re

import m05_audit
import m05_control_audit


_HASH = re.compile(r'[0-9a-f]{64}\Z')
_ROLE_PATH = re.compile(r'roles/[0-9a-f]{64}/.+\Z')
_CONTROL_PATH = 'control/readbacks.jsonl'
_CONTROL_FIELDS = frozenset(('speed_mps', 'direction_sl', 'direction_world_xyz', 'heading_rad', 'jump',
                             'applied_command_id', 'applied_intent_id', 'intent_id', 'control_type',
                             'command_id_origin', 'reason'))
_ORIGINS = frozenset(('adapter_pending_attribution', 'backend_independent_id'))
_UNKNOWN = ('external_file_authentication', 'sensor_stream_completeness', 'rgb_to_tensor_recomputation',
            'token_decode_to_response', 'runtime_source_and_device', 'model_weight_resource_manifest_binding',
            'external_control_evidence_authentication', 'road_axes_bound_to_frozen_scene',
            'terminal_and_resource_cleanup', 'motion_causality')


class _Problem(Exception):
    def __init__(self, kind, code):
        super().__init__(code)
        self.kind = kind
        self.code = code


def _bad(code):
    raise _Problem('mismatch', code)


def _gap(code):
    raise _Problem('gap', code)


def _json_value(value, seen=None):
    """Validate JSON before serialization, including keys and numeric types."""
    seen = set() if seen is None else seen
    if value is None or type(value) in (str, bool, int):
        return
    if type(value) is float:
        if not math.isfinite(value):
            _bad('nonfinite_json')
        return
    if type(value) not in (dict, list):
        _bad('invalid_json_type')
    identity = id(value)
    if identity in seen:
        _bad('cyclic_json')
    seen.add(identity)
    try:
        if type(value) is dict:
            if any(type(key) is not str for key in value):
                _bad('invalid_json_key')
            for item in value.values():
                _json_value(item, seen)
        else:
            for item in value:
                _json_value(item, seen)
    finally:
        seen.remove(identity)


def _canonical(value):
    _json_value(value)
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'),
                          allow_nan=False).encode('utf-8')
    except (TypeError, ValueError, UnicodeEncodeError, OverflowError):
        _bad('invalid_json_value')


def _decode(raw):
    if raw is None:
        _gap('file_unavailable')
    if type(raw) is not bytes:
        _bad('file_bytes_not_immutable')
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                _bad('duplicate_json_key')
            result[key] = value
        return result
    def number(text):
        value = float(text)
        if not math.isfinite(value):
            _bad('nonfinite_json')
        return value
    def constant(_text):
        _bad('nonfinite_json')
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=pairs, parse_float=number,
                           parse_constant=constant)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OverflowError):
        _bad('invalid_json')
    _json_value(value)
    return value


def _rows(raw):
    lines = raw.splitlines()
    if any(not line.strip() for line in lines):
        _bad('blank_jsonl_row')
    values = [_decode(line) for line in lines]
    if any(type(value) is not dict for value in values):
        _bad('invalid_jsonl_row')
    return values


def _keys(value, required, *, exact=False):
    if value is None:
        _gap('object_unavailable')
    if type(value) is not dict:
        _bad('invalid_object')
    if not required <= set(value):
        _gap('object_fields_unavailable')
    if exact and set(value) != required:
        _bad('unexpected_object_fields')


def _path(value):
    if (type(value) is not str or not value or any(char in value for char in ('\\', ':', '\x00'))
            or value.startswith('/') or any(part in ('', '.', '..') for part in value.split('/'))):
        _bad('invalid_relative_path')
    return value


def _hash(value):
    return type(value) is str and _HASH.fullmatch(value) is not None


def _ref(value, root):
    _keys(value, {'root', 'relative_path', 'nbytes', 'sha256'}, exact=True)
    if value['root'] != root:
        _bad('file_root_differs')
    _path(value['relative_path'])
    if type(value['nbytes']) is not int or value['nbytes'] < 0 or not _hash(value['sha256']):
        _bad('invalid_file_reference')
    return value


def _issue(stage, kind, code, actor_id=None, frame=None, field=None, origin=None):
    if type(frame) is not int or frame < 0:
        frame = None
    return {'stage': stage, 'kind': kind, 'code': code, 'actor_id': actor_id, 'frame': frame,
            'field': field if field in _CONTROL_FIELDS else None,
            'command_id_origin': origin if origin in _ORIGINS else None}


def _sub_result():
    return {'status': 'unknown', 'issues': [], 'verified': [], 'unknown': [], 'metrics': {}}


def _sub_issue(result, stage, problem, actor_id, *, frame=None, field=None, origin=None):
    result['issues'].append(_issue(stage, problem.kind, problem.code, actor_id, frame, field, origin))


def _sub_status(result):
    if any(item['kind'] == 'mismatch' for item in result['issues']):
        result['status'] = 'failed'
    elif result['issues']:
        result['status'] = 'unknown'


def _role_configuration(actor, clock):
    """Check fields needed before the independent input auditor enters its frame loop."""
    _keys(clock, {'physics_step_ns', 'control_application_lag_frames'})
    _keys(actor, {'behavior', 'motion', 'task', 'reaction_delay'})
    _keys(actor['behavior'], {'pure_visual_model', 'semantic_speed_tolerance_mps'})
    _keys(actor['motion'], {'stop_speed_epsilon', 'desired_speed_mps', 'max_speed_mps', 'acceleration_limit',
                            'deceleration_limit', 'heading_rate_limit'})
    _keys(actor['task'], {'final_goal', 'temporary_goals'})
    final_goal = actor['task']['final_goal']
    _keys(final_goal, {'goal_ref', 'owner_actor_id', 'kind', 'region'})
    if final_goal['owner_actor_id'] != actor['actor_id'] or final_goal['kind'] != 'final':
        _bad('role_goal_ownership_differs')
    _keys(actor['reaction_delay'], {'kind'})
    _keys(actor['behavior']['pure_visual_model'], {'memory_mode', 'enabled_actions', 'side_step_distance_m',
          'side_step_radius_m', 'query_period_frames', 'history_frames', 'stride_frames', 'attention_lag_frames',
          'max_attention_lag_frames', 'min_images', 'camera', 'model', 'revision', 'max_new_tokens'})
    _keys(actor['behavior']['pure_visual_model']['camera'], {'width', 'height'})
    step = clock['physics_step_ns']
    if type(step) is not int or step <= 0 or type(actor['task']['temporary_goals']) is not list:
        _bad('invalid_role_configuration')
    for goal in actor['task']['temporary_goals']:
        _keys(goal, {'goal_ref', 'owner_actor_id', 'kind', 'region'})
        if goal['owner_actor_id'] != actor['actor_id'] or goal['kind'] != 'temporary':
            _bad('role_goal_ownership_differs')
    stop = actor['motion']['stop_speed_epsilon']
    try:
        if (not math.isfinite(step / 1e9) or type(stop) not in (int, float)
                or not math.isfinite(stop) or stop < 0):
            _bad('invalid_role_configuration')
    except OverflowError:
        _bad('invalid_role_configuration')


def audit_episode_bytes(scope, *, registry_bytes, run_spec_bytes, capture_manifest_bytes,
                        file_refs, expected_binding_sha256, capture_files):
    """Return a diagnostic result; external origin and episode completion stay unknown."""
    report = {'schema_version': 'episode_role_audit.v1', 'status': 'diagnostic_episode_role_audit',
              'result': 'unknown', 'scope': None, 'registry_sha256': None, 'file_refs_sha256': None,
              'binding_sha256': None, 'input_snapshot_sha256': None, 'actual_inputs': [], 'roles': [],
              'issues': [], 'unknown': list(_UNKNOWN), 'formal_episode_complete': False}
    actual = {}

    def global_issue(problem, stage='input'):
        report['issues'].append(_issue(stage, problem.kind, problem.code))

    def finish():
        report['actual_inputs'] = [actual[key] for key in sorted(actual)]
        if report['scope'] is not None and report['file_refs_sha256'] is not None:
            snapshot = {'scope': report['scope'], 'file_refs_sha256': report['file_refs_sha256'],
                        'actual_inputs': report['actual_inputs']}
            report['input_snapshot_sha256'] = sha256(_canonical(snapshot)).hexdigest()
        issues = list(report['issues'])
        for role in report['roles']:
            issues.extend(role['input']['issues'])
            issues.extend(role['control']['issues'])
        if any(item['kind'] == 'mismatch' for item in issues):
            report['result'] = 'failed'
        return report

    def verified_bytes(ref, raw):
        if raw is None:
            _gap('file_unavailable')
        if type(raw) is not bytes:
            _bad('file_bytes_not_immutable')
        digest = sha256(raw).hexdigest()
        if len(raw) != ref['nbytes'] or digest != ref['sha256']:
            _bad('file_bytes_differ')
        key = (ref['root'], ref['relative_path'])
        actual[key] = {'root': key[0], 'relative_path': key[1], 'nbytes': len(raw), 'sha256': digest}
        return raw

    try:
        scope = _decode(_canonical(scope))
        refs = _decode(_canonical(file_refs))
        scope_fields = {'schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id', 'registry_sha256'}
        _keys(scope, scope_fields, exact=True)
        if (scope['schema_version'] != 'replay_run_scope.v1' or not _hash(scope['registry_sha256'])
                or any(type(scope[key]) is not str or not scope[key]
                       for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id'))):
            _bad('invalid_run_scope')
        report['scope'] = scope
        _keys(refs, {'run_spec', 'capture_manifest', 'capture_inputs'}, exact=True)
        report['file_refs_sha256'] = sha256(_canonical(refs)).hexdigest()
        report['binding_sha256'] = sha256(_canonical({'scope': scope, 'file_refs': refs})).hexdigest()
        if expected_binding_sha256 is None:
            global_issue(_Problem('gap', 'external_binding_unavailable'), 'source')
        elif not _hash(expected_binding_sha256) or expected_binding_sha256 != report['binding_sha256']:
            _bad('external_binding_differs')

        spec_ref = _ref(refs['run_spec'], 'trace')
        manifest_ref = _ref(refs['capture_manifest'], 'capture')
        if type(refs['capture_inputs']) is not list:
            _bad('invalid_capture_references')
        inputs = {}
        seen = {(spec_ref['root'], spec_ref['relative_path']),
                (manifest_ref['root'], manifest_ref['relative_path'])}
        if len(seen) != 2:
            _bad('duplicate_file_reference')
        ordered = []
        for entry in refs['capture_inputs']:
            entry = _ref(entry, 'capture')
            key = (entry['root'], entry['relative_path'])
            if key in seen:
                _bad('duplicate_file_reference')
            seen.add(key)
            ordered.append(key)
            inputs[entry['relative_path']] = entry
        if ordered != sorted(ordered):
            _bad('unordered_capture_references')
        if type(capture_files) is not dict:
            _bad('invalid_capture_files')
        files = dict(capture_files)
        for path, raw in files.items():
            _path(path)
            if (path != _CONTROL_PATH and not _ROLE_PATH.fullmatch(path)) or path not in inputs:
                _bad('capture_file_outside_permission')
            if type(raw) is not bytes:
                _bad('file_bytes_not_immutable')

        if registry_bytes is None:
            _gap('registry_unavailable')
        if type(registry_bytes) is not bytes:
            _bad('file_bytes_not_immutable')
        report['registry_sha256'] = sha256(registry_bytes).hexdigest()
        if report['registry_sha256'] != scope['registry_sha256']:
            _bad('registry_sha256_differs')
        registry = _decode(registry_bytes)
        _keys(registry, {'schema_version', 'plan_id', 'run_id', 'episode_id', 'episode_attempt_id',
                         'run_spec', 'run_spec_sha256'})
        if _canonical(registry) != registry_bytes or registry['schema_version'] != 'capture_run_registry.v2':
            _bad('invalid_registry')
        if any(registry[key] != scope[key] for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id')):
            _bad('registry_scope_differs')
        registered_spec = registry['run_spec']
        if type(registered_spec) is not dict or not _hash(registry['run_spec_sha256']):
            _bad('invalid_registered_run_spec')
        registered_bytes = _canonical(registered_spec)
        if sha256(registered_bytes).hexdigest() != registry['run_spec_sha256']:
            _bad('registered_run_spec_sha256_differs')
        spec = _decode(verified_bytes(spec_ref, run_spec_bytes))
        if type(spec) is not dict or _canonical(spec) != registered_bytes:
            _bad('actual_run_spec_differs')
        _keys(spec, {'episodes', 'scene', 'clock'})
        episodes, scene, clock = spec['episodes'], spec['scene'], spec['clock']
        if type(episodes) is not list or len(episodes) != 1 or type(episodes[0]) is not dict:
            _bad('invalid_episode_configuration')
        if episodes[0].get('episode_id') != scope['episode_id']:
            _bad('episode_scope_differs')
        _keys(scene, {'actors'})
        if type(scene['actors']) is not list or type(clock) is not dict:
            _bad('invalid_scene_configuration')
        actors = {}
        roles = []
        for actor in scene['actors']:
            _keys(actor, {'actor_id', 'behavior'})
            actor_id = actor['actor_id']
            if type(actor_id) is not str or not actor_id or actor_id in actors or type(actor['behavior']) is not dict:
                _bad('invalid_actor_configuration')
            actors[actor_id] = actor
            if actor['behavior'].get('kind') == 'pure_visual_role':
                roles.append(actor)
        valid_role_prefixes = {'roles/' + sha256(actor_id.encode('utf-8')).hexdigest() + '/' for actor_id in actors}
        for path in files:
            if path != _CONTROL_PATH and not any(path.startswith(prefix) for prefix in valid_role_prefixes):
                _bad('capture_actor_not_registered')

        manifest = _decode(verified_bytes(manifest_ref, capture_manifest_bytes))
        _keys(manifest, {'schema_version', 'episode_id', 'status', 'partitions', 'item_counts'})
        if (manifest['schema_version'] != 'evidence_capture_manifest.v1'
                or manifest['episode_id'] != scope['episode_id'] or manifest['status'] not in ('complete', 'incomplete')):
            _bad('capture_manifest_identity_differs')
        if type(manifest['partitions']) is not list or type(manifest['item_counts']) is not dict:
            _bad('invalid_capture_manifest')
        if manifest['status'] == 'incomplete':
            global_issue(_Problem('gap', 'capture_manifest_incomplete'), 'capture')
        partitions = {}
        for item in manifest['partitions']:
            _keys(item, {'relative_path'})
            relative = _path(item['relative_path'])
            root = item.get('root', 'capture')
            if root not in ('capture', 'trace'):
                _bad('invalid_partition_root')
            key = (root, relative)
            if key in partitions:
                _bad('duplicate_capture_partition')
            partitions[key] = item
    except _Problem as problem:
        global_issue(problem, 'source')
        return finish()

    def capture_bytes(relative, permission, *, expected_hash=None):
        _path(relative)
        ref = inputs.get(relative)
        item = partitions.get(('capture', relative))
        if ref is None or item is None:
            _gap('capture_partition_unavailable')
        if item.get('permission') is None or item.get('sha256') is None:
            _gap('capture_partition_metadata_unavailable')
        if item['permission'] != permission or not _hash(item['sha256']):
            _bad('capture_partition_permission_or_hash_differs')
        if item['sha256'] != ref['sha256'] or (expected_hash is not None and expected_hash != ref['sha256']):
            _bad('capture_partition_hash_differs')
        raw = verified_bytes(ref, files.get(relative))
        if 'nbytes' in item and (type(item['nbytes']) is not int or item['nbytes'] != len(raw)):
            _bad('capture_partition_size_differs')
        return raw, item

    row_cache = {}
    def capture_rows(relative, permission):
        if relative in row_cache:
            value = row_cache[relative]
            if isinstance(value, _Problem):
                raise value
            return value
        try:
            raw, item = capture_bytes(relative, permission)
            values = _rows(raw)
            if item.get('count') is None or manifest['item_counts'].get(relative) is None:
                _gap('capture_row_count_unavailable')
            if (type(item['count']) is not int or item['count'] != len(values)
                    or type(manifest['item_counts'][relative]) is not int
                    or manifest['item_counts'][relative] != len(values)):
                _bad('capture_row_count_differs')
            row_cache[relative] = values
            return values
        except _Problem as problem:
            row_cache[relative] = problem
            raise

    control_problem = None
    control_by_actor = {actor_id: [] for actor_id in actors}
    try:
        controls = capture_rows(_CONTROL_PATH, 'control_audit')
        for row in controls:
            capture = row.get('capture')
            if type(capture) is not dict:
                global_issue(_Problem('gap', 'control_capture_unavailable'), 'control')
                continue
            if capture.get('episode_id') is None:
                global_issue(_Problem('gap', 'control_episode_unavailable'), 'control')
                continue
            if capture['episode_id'] != scope['episode_id']:
                global_issue(_Problem('mismatch', 'control_episode_differs'), 'control')
                continue
            if type(capture.get('actor_id')) is not str or not capture['actor_id']:
                global_issue(_Problem('gap', 'control_actor_unavailable'), 'control')
            elif capture['actor_id'] not in actors:
                global_issue(_Problem('mismatch', 'control_actor_not_registered'), 'control')
            else:
                control_by_actor[capture['actor_id']].append(row)
    except _Problem as problem:
        control_problem = problem

    if not roles:
        global_issue(_Problem('gap', 'role_actor_unavailable'), 'role')
    for actor in sorted(roles, key=lambda item: item['actor_id']):
        actor_id = actor['actor_id']
        prefix = 'roles/' + sha256(actor_id.encode('utf-8')).hexdigest() + '/'
        permission = 'role:' + actor_id
        result = {'actor_id': actor_id, 'input': _sub_result(), 'control': _sub_result()}
        report['roles'].append(result)
        role_rows = {}
        row_problems = {}
        for name in ('before.jsonl', 'after.jsonl', 'scheduler_submissions.jsonl', 'sensors.jsonl'):
            try:
                role_rows[name] = capture_rows(prefix + name, permission)
            except _Problem as problem:
                row_problems[name] = problem
                _sub_issue(result['input'], 'role_input', problem, actor_id)

        try:
            _role_configuration(actor, clock)
        except _Problem as problem:
            _sub_issue(result['input'], 'role_input', problem, actor_id)

        if not row_problems and not result['input']['issues']:
            def read_artifact(relative, expected_hash):
                try:
                    if type(relative) is not str or not relative.startswith(prefix):
                        _bad('role_artifact_outside_permission')
                    if expected_hash is None:
                        _gap('role_artifact_hash_unavailable')
                    if not _hash(expected_hash):
                        _bad('invalid_role_artifact_hash')
                    raw, item = capture_bytes(relative, permission, expected_hash=expected_hash)
                    if item.get('count') != 1 or type(item.get('count')) is not int:
                        _bad('invalid_role_artifact_count')
                    if relative.endswith('.json'):
                        _decode(raw)
                    return raw
                except _Problem as problem:
                    error = m05_audit.AuditMismatch if problem.kind == 'mismatch' else m05_audit.EvidenceGap
                    raise error(problem.code) from problem
            try:
                value = m05_audit.audit_streams(actor, clock, scope['episode_id'], role_rows['before.jsonl'],
                    role_rows['after.jsonl'], role_rows['scheduler_submissions.jsonl'], role_rows['sensors.jsonl'],
                    read_artifact)
                out = result['input']
                out['status'] = 'passed'
                out['verified'] = list(value['verified'])
                out['unknown'] = list(value['unknown'])
                for key in ('frames', 'queries', 'queries_with_pending_intent', 'image_dimensions_vs_config',
                            'model_identity_vs_config', 'recorded_weight_sha256', 'recorded_weight_consistency',
                            'weight_manifest_binding'):
                    out['metrics'][key] = value.get(key)
                for key, code in (('image_dimensions_vs_config', 'role_image_dimensions'),
                                  ('model_identity_vs_config', 'role_model_identity')):
                    if value.get(key) == 'different':
                        _sub_issue(out, 'role_input', _Problem('mismatch', code + '_differs'), actor_id)
                    elif value.get(key) != 'matched':
                        _sub_issue(out, 'role_input', _Problem('gap', code + '_unavailable'), actor_id)
                if value.get('consumption_gaps'):
                    _sub_issue(out, 'role_input', _Problem('gap', 'role_consumption_gap'), actor_id)
            except (m05_audit.AuditMismatch, m05_audit.EvidenceGap) as exc:
                kind = 'mismatch' if isinstance(exc, m05_audit.AuditMismatch) else 'gap'
                match = re.match(r'frame (\d+):', str(exc))
                _sub_issue(result['input'], 'role_input', _Problem(kind, 'role_input_' + kind), actor_id,
                           frame=int(match.group(1)) if match else None)
        _sub_status(result['input'])

        control_result = result['control']
        if control_problem is not None:
            _sub_issue(control_result, 'control', control_problem, actor_id)
        for name in ('before.jsonl', 'after.jsonl'):
            if name in row_problems:
                _sub_issue(control_result, 'control', row_problems[name], actor_id)
        if 'before.jsonl' in role_rows:
            try:
                value = m05_control_audit.audit_role_control_rows(
                    actor_id, scope['episode_id'], role_rows['before.jsonl'], role_rows.get('after.jsonl', []),
                    control_by_actor[actor_id])
                control_result['status'] = value['result']
                control_result['unknown'] = list(value['unknown'])
                for key in ('observed_frames', 'observed_readbacks', 'command_id_origins'):
                    control_result['metrics'][key] = value[key]
            except (m05_control_audit.ControlMismatch, m05_control_audit.ControlGap) as exc:
                findings = exc.issues or [{'kind': 'mismatch' if isinstance(exc, m05_control_audit.ControlMismatch)
                                           else 'gap'}]
                for finding in findings:
                    kind = finding.get('kind') if finding.get('kind') in ('mismatch', 'gap') else 'gap'
                    _sub_issue(control_result, 'control', _Problem(kind, 'control_' + kind), actor_id,
                               frame=finding.get('frame'), field=finding.get('field'),
                               origin=finding.get('command_id_origin'))
        _sub_status(control_result)
    return finish()
