"""Exercise the episode compositor using role-local synthetic capture bytes."""

from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest
import zipfile

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
import m05_episode_audit as audit

FIXTURES = {
    'm05': (BATCH / 'work/m05_fixture_cpu_v4.zip',
            '16c1e9f5b1ba157faa9f858c786ebf112071464dd76c5a9bc9db8e0e512198a1'),
    'legacy': (BATCH / 'work/role_legacy_fixture_cpu_v2.zip',
               'bffb2e6eb76162f219694f21bd6111c7a610606f85aa5b173fe57036279e2e65'),
}


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def typed(value):
    if isinstance(value, list):
        return {'type': 'vector', 'length': len(value), 'items': [typed(item) for item in value]}
    return {'type': 'bool' if type(value) is bool else 'int' if type(value) is int else 'float', 'value': value}


def jsonl(rows):
    return b''.join(canonical(row) + b'\n' for row in rows)


def binding(scope, refs):
    return sha256(canonical({'scope': scope, 'file_refs': refs})).hexdigest()


def seal(data):
    """Seal the current synthetic capture contents, preserving missing files as gaps."""
    manifest = deepcopy(data['manifest'])
    for item in manifest['partitions']:
        path = item['relative_path']
        if item.get('root', 'capture') != 'capture' or path not in data['files']:
            continue
        raw = data['files'][path]
        item['sha256'] = sha256(raw).hexdigest()
        if 'nbytes' in item:
            item['nbytes'] = len(raw)
        if path.endswith('.jsonl'):
            count = len(raw.splitlines())
            item['count'] = count
            manifest['item_counts'][path] = count
    manifest_raw = canonical(manifest)
    spec_raw = canonical(data['actual_spec'])
    registry_raw = canonical(data['registry'])
    scope = dict(data['scope'], registry_sha256=sha256(registry_raw).hexdigest())
    refs = []
    for item in manifest['partitions']:
        path = item['relative_path']
        if item.get('root', 'capture') != 'capture' or path not in data['files']:
            continue
        raw = data['files'][path]
        refs.append({'root': 'capture', 'relative_path': path, 'nbytes': len(raw), 'sha256': sha256(raw).hexdigest()})
    refs.sort(key=lambda item: (item['root'], item['relative_path']))
    file_refs = {'run_spec': {'root': 'trace', 'relative_path': 'resolved_run_spec.json',
                              'nbytes': len(spec_raw), 'sha256': sha256(spec_raw).hexdigest()},
                 'capture_manifest': {'root': 'capture', 'relative_path': 'manifest.json',
                                      'nbytes': len(manifest_raw), 'sha256': sha256(manifest_raw).hexdigest()},
                 'capture_inputs': refs}
    return {'scope': scope, 'registry_bytes': registry_raw, 'run_spec_bytes': spec_raw,
            'capture_manifest_bytes': manifest_raw, 'file_refs': file_refs,
            'expected_binding_sha256': binding(scope, file_refs), 'capture_files': dict(data['files'])}


def make_bundle(group='A'):
    kind = 'legacy' if group.startswith('historical_') else 'm05'
    path, expected = FIXTURES[kind]
    if sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError('synthetic fixture hash differs')
    with zipfile.ZipFile(path) as archive:
        spec = json.loads(archive.read(group + '/run_spec.json'))
        actor = next(item for item in spec['scene']['actors'] if item['behavior'].get('kind') == 'pure_visual_role')
        actor_id, episode = actor['actor_id'], spec['episodes'][0]['episode_id']
        prefix = 'roles/' + sha256(actor_id.encode()).hexdigest() + '/'
        root = group + '/capture/'
        manifest = json.loads(archive.read(root + 'manifest.json'))
        def rows(name):
            return [json.loads(line) for line in archive.read(root + prefix + name).splitlines()]
        before, after = rows('before.jsonl')[:2], rows('after.jsonl')[:2]
        submissions = [item for item in rows('scheduler_submissions.jsonl') if item['frame'] < 2]
        sensors = [item for item in rows('sensors.jsonl') if item['available_frame'] <= 1]
        consumption_path = after[0]['consumed_evidence_ref']['relative_path']
        consumption = json.loads(archive.read(root + consumption_path))
        cfg = actor['behavior']['pure_visual_model']
        cfg['model'], cfg['revision'] = consumption['resources']['model_id'], consumption['resources']['revision']
        intent_id, command_id = actor_id + '.intent.0', actor_id + '.command.0'
        controls = {'speed_mps': typed(0.0), 'direction_sl': typed([1.0, 0.0]), 'jump': typed(False)}
        after[0]['issued_command'] = {'actor_id': actor_id, 'command_id': command_id, 'intent_id': intent_id,
            'issued_frame': 0, 'apply_frame': 1, 'valid_through_frame': 1,
            'control_type': 'walker', 'control_values': deepcopy(controls)}
        after[0]['submission_status'] = 'accepted'
        context = before[1]['context']
        context['applied_intent_id'] = intent_id
        context['own_feedback']['applied_command_id'] = command_id
        context['own_feedback']['control_readback'] = deepcopy(controls)
        before[1]['memory_snapshot']['current'].update(status='stopped', applied_intent_id=intent_id,
            active_first_control_readback_frame=1, active_first_motion_feedback_frame=1)
        native = before[0]['native_frame']
        def capture(frame):
            available = frame == 1
            return {'schema_version': 'control_readback_capture.v1', 'episode_id': episode, 'actor_id': actor_id,
                'frame': frame, 'native_frame': native + frame, 'status': 'available' if available else 'not_applicable',
                'reason': None, 'command_id_origin': 'adapter_pending_attribution' if available else 'unknown',
                'control_type': 'walker' if available else None, 'attributed_command_id': command_id if available else None,
                'control_values': dict(deepcopy(controls), direction_world_xyz=typed([1.0, 0.0, 0.0])) if available else None,
                'conversion': {'frame_id': 'road_s_l_right_v1', 'axis_s_world_xy': [1.0, 0.0],
                               'axis_l_world_xy': [0.0, 1.0]} if available else None}
        control_rows = [{'capture': capture(0), 'comparison': {'status': 'not_applicable', 'fields': {}}},
                        {'capture': capture(1), 'comparison': {'status': 'matched', 'fields': {
                            'speed_mps': 'matched', 'direction_sl': 'matched', 'jump': 'matched'}}}]
        files = {prefix + 'before.jsonl': jsonl(before), prefix + 'after.jsonl': jsonl(after),
                 prefix + 'scheduler_submissions.jsonl': jsonl(submissions), prefix + 'sensors.jsonl': jsonl(sensors),
                 'control/readbacks.jsonl': jsonl(control_rows), consumption_path: archive.read(root + consumption_path)}
        for image in consumption['images']:
            files[image['relative_path']] = archive.read(root + image['relative_path'])
        tensor_path = consumption['image_tensor']['relative_path']
        files[tensor_path] = archive.read(root + tensor_path)
        manifest['partitions'] = [item for item in manifest['partitions'] if item['relative_path'] in files]
        manifest['partitions'].append({'relative_path': 'control/readbacks.jsonl', 'permission': 'control_audit',
                                       'count': 2, 'sha256': sha256(files['control/readbacks.jsonl']).hexdigest()})
        manifest['item_counts'] = {key: value for key, value in manifest['item_counts'].items() if key in files}
        manifest['item_counts']['control/readbacks.jsonl'] = 2
    scope = {'schema_version': 'replay_run_scope.v1', 'plan_id': 'synthetic-plan', 'run_id': 'synthetic-run',
             'episode_id': episode, 'episode_attempt_id': 'synthetic-attempt'}
    registry = {'schema_version': 'capture_run_registry.v2',
                **{key: scope[key] for key in ('plan_id', 'run_id', 'episode_id', 'episode_attempt_id')},
                'run_spec': deepcopy(spec), 'run_spec_sha256': sha256(canonical(spec)).hexdigest()}
    return {'scope': scope, 'registry': registry, 'actual_spec': deepcopy(spec), 'manifest': manifest,
            'files': files, 'prefix': prefix}


def add_second_complete_role(data):
    """Clone the two-frame A sample as another role in the same synthetic episode."""
    actor = next(item for item in data['actual_spec']['scene']['actors']
                 if item['behavior'].get('kind') == 'pure_visual_role')
    actor2 = json.loads(json.dumps(actor).replace('ped_01', 'ped_02'))
    data['actual_spec']['scene']['actors'].append(actor2)
    data['registry']['run_spec'] = deepcopy(data['actual_spec'])
    data['registry']['run_spec_sha256'] = sha256(canonical(data['actual_spec'])).hexdigest()
    prefix1 = data['prefix']
    prefix2 = 'roles/' + sha256(b'ped_02').hexdigest() + '/'
    control_path = 'control/readbacks.jsonl'
    for name in (prefix1 + 'before.jsonl', prefix1 + 'after.jsonl', control_path):
        data['files'][name] = data['files'][name].replace(b'ped_01.command.0', b'shared.command.0')
    entries = [deepcopy(item) for item in data['manifest']['partitions']
               if item['relative_path'].startswith(prefix1)]
    for old in list(data['files']):
        if not old.startswith(prefix1):
            continue
        new = prefix2 + old[len(prefix1):]
        raw = data['files'][old]
        if old.endswith(('.json', '.jsonl')):
            raw = raw.replace(prefix1.encode(), prefix2.encode()).replace(b'ped_01', b'ped_02')
        data['files'][new] = raw
    consumption_path = prefix2 + 'consumption/0.json'
    consumption = json.loads(data['files'][consumption_path])
    consumption['request_sha256'] = sha256(canonical(consumption['request'])).hexdigest()
    data['files'][consumption_path] = canonical(consumption) + b'\n'
    digest = sha256(data['files'][consumption_path]).hexdigest()
    after_path = prefix2 + 'after.jsonl'
    after = [json.loads(line) for line in data['files'][after_path].splitlines()]
    after[0]['consumed_evidence_ref']['sha256'] = digest
    after[0]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = digest
    data['files'][after_path] = jsonl(after)
    for item in entries:
        item['relative_path'] = item['relative_path'].replace(prefix1, prefix2, 1)
        item['permission'] = 'role:ped_02'
        data['manifest']['partitions'].append(item)
    controls1 = [json.loads(line) for line in data['files'][control_path].splitlines()]
    controls2 = json.loads(json.dumps(controls1).replace('ped_01', 'ped_02'))
    data['files'][control_path] = jsonl(controls1 + controls2)
    return data


def problems(report):
    result = list(report['issues'])
    for role in report['roles']:
        result.extend(role['input']['issues'])
        result.extend(role['control']['issues'])
    return result


@unittest.skipUnless(all(path.is_file() for path, _ in FIXTURES.values()), 'synthetic role fixtures are unavailable')
class EpisodeAuditTests(unittest.TestCase):
    def test_same_episode_composes_actual_input_and_control_auditors(self):
        for group in ('A', 'B', 'C', 'D', 'E', 'F', 'historical_none', 'historical_recent'):
            with self.subTest(group=group):
                result = audit.audit_episode_bytes(**seal(make_bundle(group)))
                self.assertEqual((result['result'], result['formal_episode_complete']), ('unknown', False))
                role = result['roles'][0]
                self.assertEqual((role['input']['status'], role['control']['status']), ('unknown', 'passed'))
                self.assertIn('role_consumption_gap', [item['code'] for item in role['input']['issues']])
                self.assertIn('prompt', role['input']['verified'])
                self.assertEqual((role['input']['metrics']['frames'], role['control']['metrics']['observed_readbacks']), (2, 1))
                self.assertEqual(role['control']['metrics']['command_id_origins']['adapter_pending_attribution'], 1)
                self.assertIn('external_file_authentication', result['unknown'])
                self.assertIn('terminal_and_resource_cleanup', result['unknown'])

    def test_complete_reported_consumption_keeps_remaining_source_unknown(self):
        data = make_bundle()
        after_path = data['prefix'] + 'after.jsonl'
        after = [json.loads(line) for line in data['files'][after_path].splitlines()]
        path = after[0]['consumed_evidence_ref']['relative_path']
        consumption = json.loads(data['files'][path])
        consumption['capture_gaps'] = []
        raw = canonical(consumption) + b'\n'
        digest = sha256(raw).hexdigest()
        after[0]['consumed_evidence_ref']['sha256'] = digest
        after[0]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = digest
        data['files'][path], data['files'][after_path] = raw, jsonl(after)
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual((result['roles'][0]['input']['status'], result['roles'][0]['control']['status']),
                         ('passed', 'passed'))
        self.assertEqual(result['result'], 'unknown')
        self.assertIn('model_weight_resource_manifest_binding', result['unknown'])

    def test_input_binding_detects_complete_cross_attempt_replacement(self):
        first = seal(make_bundle())
        data = make_bundle()
        data['scope']['episode_attempt_id'] = 'other-attempt'
        data['registry']['episode_attempt_id'] = 'other-attempt'
        other = seal(data)
        other['expected_binding_sha256'] = first['expected_binding_sha256']
        result = audit.audit_episode_bytes(**other)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('external_binding_differs', [item['code'] for item in result['issues']])
        self.assertEqual(result['actual_inputs'], [])
        self.assertEqual(result['roles'], [])

    def test_missing_binding_is_a_gap_and_keeps_independent_checks(self):
        args = seal(make_bundle())
        args['expected_binding_sha256'] = None
        result = audit.audit_episode_bytes(**args)
        self.assertEqual(result['result'], 'unknown')
        self.assertIn('external_binding_unavailable', [item['code'] for item in result['issues']])
        self.assertEqual(result['roles'][0]['control']['status'], 'passed')

    def test_actual_input_digest_is_stable_across_mapping_order(self):
        args = seal(make_bundle())
        first = audit.audit_episode_bytes(**args)
        args['capture_files'] = dict(reversed(list(args['capture_files'].items())))
        second = audit.audit_episode_bytes(**args)
        self.assertEqual(first['input_snapshot_sha256'], second['input_snapshot_sha256'])
        self.assertEqual(first['actual_inputs'], second['actual_inputs'])

    def test_run_spec_comparison_keeps_json_types(self):
        for registered, actual in ((True, 1), (1, 1.0)):
            with self.subTest(registered=registered, actual=actual):
                data = make_bundle()
                data['registry']['run_spec']['synthetic_type'] = registered
                data['registry']['run_spec_sha256'] = sha256(canonical(data['registry']['run_spec'])).hexdigest()
                data['actual_spec']['synthetic_type'] = actual
                result = audit.audit_episode_bytes(**seal(data))
                self.assertEqual(result['result'], 'failed')
                self.assertIn('actual_run_spec_differs', [item['code'] for item in result['issues']])
                self.assertEqual(result['roles'], [])

    def test_unknown_actor_control_is_not_silently_filtered(self):
        data = make_bundle()
        path = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        foreign = deepcopy(rows[1])
        foreign['capture']['actor_id'] = 'unregistered'
        rows.append(foreign)
        data['files'][path] = jsonl(rows)
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['result'], 'failed')
        self.assertIn('control_actor_not_registered', [item['code'] for item in result['issues']])
        self.assertEqual(result['roles'][0]['control']['status'], 'passed')

    def test_other_registered_actor_with_same_command_id_is_filtered(self):
        data = make_bundle()
        path = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        other = deepcopy(rows[1])
        other['capture']['actor_id'] = 'ego'
        other['capture']['control_values']['jump'] = typed(True)
        rows.append(other)
        data['files'][path] = jsonl(rows)
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['result'], 'unknown')
        self.assertEqual(result['roles'][0]['control']['status'], 'passed')

    def test_other_registered_actor_from_another_episode_is_reported(self):
        data = make_bundle()
        path = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        other = deepcopy(rows[1])
        other['capture'].update(actor_id='ego', episode_id='other-episode')
        rows.append(other)
        data['files'][path] = jsonl(rows)
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['result'], 'failed')
        self.assertIn('control_episode_differs', [item['code'] for item in result['issues']])

    def test_missing_second_role_does_not_contaminate_first_role(self):
        data = make_bundle()
        actor = next(item for item in data['actual_spec']['scene']['actors']
                     if item['behavior'].get('kind') == 'pure_visual_role')
        actor = json.loads(json.dumps(actor).replace('ped_01', 'ped_02'))
        data['actual_spec']['scene']['actors'].append(actor)
        data['registry']['run_spec'] = deepcopy(data['actual_spec'])
        data['registry']['run_spec_sha256'] = sha256(canonical(data['actual_spec'])).hexdigest()
        path = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        other = deepcopy(rows[1])
        other['capture']['actor_id'] = 'ped_02'
        rows.append(other)
        data['files'][path] = jsonl(rows)
        result = audit.audit_episode_bytes(**seal(data))
        roles = {item['actor_id']: item for item in result['roles']}
        self.assertEqual(roles['ped_01']['control']['status'], 'passed')
        self.assertEqual(roles['ped_02']['control']['status'], 'unknown')
        self.assertTrue(any(item['kind'] == 'gap' for item in roles['ped_02']['input']['issues']))
        self.assertEqual(result['result'], 'unknown')

    def test_two_complete_roles_with_shared_command_id_are_isolated(self):
        data = add_second_complete_role(make_bundle())
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['result'], 'unknown')
        self.assertEqual([role['actor_id'] for role in result['roles']], ['ped_01', 'ped_02'])
        for role in result['roles']:
            self.assertEqual(role['control']['status'], 'passed')
            self.assertEqual(role['control']['metrics']['observed_readbacks'], 1)
            self.assertIn('prompt', role['input']['verified'])
            self.assertEqual(role['input']['metrics']['frames'], 2)

    def test_second_role_conflict_does_not_contaminate_first(self):
        data = add_second_complete_role(make_bundle())
        path = 'control/readbacks.jsonl'
        controls = [json.loads(line) for line in data['files'][path].splitlines()]
        controls[-1]['capture']['control_values']['jump'] = typed(True)
        data['files'][path] = jsonl(controls)
        result = audit.audit_episode_bytes(**seal(data))
        roles = {role['actor_id']: role for role in result['roles']}
        self.assertEqual(result['result'], 'failed')
        self.assertEqual(roles['ped_01']['control']['status'], 'passed')
        self.assertEqual(roles['ped_02']['control']['status'], 'failed')
        self.assertTrue(any(item['field'] == 'jump' and item['kind'] == 'mismatch'
                            for item in roles['ped_02']['control']['issues']))

    def test_input_failure_and_control_field_conflict_are_both_reported(self):
        data = make_bundle()
        before_path, control_path = data['prefix'] + 'before.jsonl', 'control/readbacks.jsonl'
        before = [json.loads(line) for line in data['files'][before_path].splitlines()]
        before[1]['context']['task']['final_goal']['goal_ref'] = 'forged'
        data['files'][before_path] = jsonl(before)
        controls = [json.loads(line) for line in data['files'][control_path].splitlines()]
        controls[1]['capture']['control_values']['jump'] = typed(True)
        data['files'][control_path] = jsonl(controls)
        result = audit.audit_episode_bytes(**seal(data))
        role = result['roles'][0]
        self.assertEqual((role['input']['status'], role['control']['status']), ('failed', 'failed'))
        self.assertTrue(any(item['kind'] == 'mismatch' and item['frame'] == 1 and item['field'] == 'jump'
                            for item in role['control']['issues']))
        self.assertNotIn('forged', json.dumps(result))

    def test_missing_control_keeps_command_feedback_conflict(self):
        data = make_bundle()
        before_path = data['prefix'] + 'before.jsonl'
        before = [json.loads(line) for line in data['files'][before_path].splitlines()]
        before[1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
        data['files'][before_path] = jsonl(before)
        args = seal(data)
        del args['capture_files']['control/readbacks.jsonl']
        result = audit.audit_episode_bytes(**args)
        items = result['roles'][0]['control']['issues']
        self.assertTrue(any(item['kind'] == 'gap' for item in items))
        self.assertTrue(any(item['kind'] == 'mismatch' and item['field'] == 'jump' for item in items))

    def test_unread_evaluation_bytes_are_not_required(self):
        args = seal(make_bundle())
        args['file_refs']['capture_inputs'].append({'root': 'capture', 'relative_path': 'evaluation/physical.jsonl',
                                                    'nbytes': 7, 'sha256': sha256(b'private').hexdigest()})
        args['file_refs']['capture_inputs'].sort(key=lambda item: (item['root'], item['relative_path']))
        args['expected_binding_sha256'] = binding(args['scope'], args['file_refs'])
        result = audit.audit_episode_bytes(**args)
        self.assertIn('prompt', result['roles'][0]['input']['verified'])
        self.assertFalse(any(item['relative_path'].startswith('evaluation/') for item in result['actual_inputs']))
        args['capture_files']['evaluation/physical.jsonl'] = b'private'
        result = audit.audit_episode_bytes(**args)
        self.assertIn('capture_file_outside_permission', [item['code'] for item in result['issues']])

    def test_consumption_reference_cannot_cross_into_evaluation(self):
        data = make_bundle()
        path = data['prefix'] + 'after.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        rows[0]['consumed_evidence_ref']['relative_path'] = 'evaluation/physical.jsonl'
        rows[0]['decision']['policy_evidence']['consumed_evidence_ref']['relative_path'] = 'evaluation/physical.jsonl'
        data['files'][path] = jsonl(rows)
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['roles'][0]['input']['status'], 'failed')
        self.assertEqual(result['roles'][0]['control']['status'], 'passed')
        self.assertFalse(any(item['relative_path'].startswith('evaluation/') for item in result['actual_inputs']))

    def test_bytes_and_role_ownership_are_checked(self):
        data = make_bundle()
        args = seal(data)
        path = data['prefix'] + 'before.jsonl'
        args['capture_files'][path] += b' '
        result = audit.audit_episode_bytes(**args)
        self.assertEqual(result['result'], 'failed')
        self.assertTrue(any(item['code'] == 'file_bytes_differ' for item in problems(result)))
        data = make_bundle()
        entry = next(item for item in data['manifest']['partitions'] if item['relative_path'] == path)
        entry['permission'] = 'role:another'
        result = audit.audit_episode_bytes(**seal(data))
        self.assertTrue(any(item['code'] == 'capture_partition_permission_or_hash_differs' for item in problems(result)))

    def test_missing_consumption_hash_cannot_be_replaced_by_manifest_hash(self):
        data = make_bundle()
        path = data['prefix'] + 'after.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        rows[0]['consumed_evidence_ref']['sha256'] = None
        rows[0]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = None
        data['files'][path] = jsonl(rows)
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['roles'][0]['input']['status'], 'unknown')
        self.assertTrue(any(item['kind'] == 'gap' for item in result['roles'][0]['input']['issues']))
        self.assertEqual(result['roles'][0]['control']['status'], 'passed')

    def test_missing_sensor_or_consumption_preserves_control_result(self):
        for kind in ('sensors', 'consumption'):
            with self.subTest(kind=kind):
                data = make_bundle()
                args = seal(data)
                if kind == 'sensors':
                    path = data['prefix'] + 'sensors.jsonl'
                else:
                    after = [json.loads(line) for line in data['files'][data['prefix'] + 'after.jsonl'].splitlines()]
                    path = after[0]['consumed_evidence_ref']['relative_path']
                del args['capture_files'][path]
                result = audit.audit_episode_bytes(**args)
                self.assertEqual(result['roles'][0]['input']['status'], 'unknown')
                self.assertEqual(result['roles'][0]['control']['status'], 'passed')
                self.assertTrue(any(item['kind'] == 'gap' for item in result['roles'][0]['input']['issues']))

    def test_frozen_model_mismatch_is_a_conflict(self):
        data = make_bundle()
        actor = next(item for item in data['actual_spec']['scene']['actors']
                     if item['behavior'].get('kind') == 'pure_visual_role')
        actor['behavior']['pure_visual_model']['model'] = 'different-model'
        data['registry']['run_spec'] = deepcopy(data['actual_spec'])
        data['registry']['run_spec_sha256'] = sha256(canonical(data['actual_spec'])).hexdigest()
        result = audit.audit_episode_bytes(**seal(data))
        self.assertEqual(result['result'], 'failed')
        self.assertIn('role_model_identity_differs', [item['code'] for item in result['roles'][0]['input']['issues']])

    def test_missing_role_configuration_is_a_gap_and_control_still_runs(self):
        for missing in ('motion', 'pure_visual_model', 'clock_step', 'final_goal'):
            with self.subTest(missing=missing):
                data = make_bundle()
                spec = data['actual_spec']
                actor = next(item for item in spec['scene']['actors']
                             if item['behavior'].get('kind') == 'pure_visual_role')
                if missing == 'motion':
                    del actor['motion']
                elif missing == 'pure_visual_model':
                    del actor['behavior']['pure_visual_model']
                elif missing == 'clock_step':
                    del spec['clock']['physics_step_ns']
                else:
                    del actor['task']['final_goal']
                data['registry']['run_spec'] = deepcopy(spec)
                data['registry']['run_spec_sha256'] = sha256(canonical(spec)).hexdigest()
                result = audit.audit_episode_bytes(**seal(data))
                self.assertEqual(result['roles'][0]['input']['status'], 'unknown')
                self.assertEqual(result['roles'][0]['control']['status'], 'passed')
                self.assertTrue(any(item['kind'] == 'gap' for item in result['roles'][0]['input']['issues']))

    def test_overflowing_role_numbers_are_reported_without_stopping_control(self):
        for field in ('clock', 'stop_speed'):
            with self.subTest(field=field):
                data = make_bundle()
                spec = data['actual_spec']
                actor = next(item for item in spec['scene']['actors']
                             if item['behavior'].get('kind') == 'pure_visual_role')
                if field == 'clock':
                    spec['clock']['physics_step_ns'] = 10 ** 400
                else:
                    actor['motion']['stop_speed_epsilon'] = 10 ** 400
                data['registry']['run_spec'] = deepcopy(spec)
                data['registry']['run_spec_sha256'] = sha256(canonical(spec)).hexdigest()
                result = audit.audit_episode_bytes(**seal(data))
                self.assertEqual(result['roles'][0]['input']['status'], 'failed')
                self.assertEqual(result['roles'][0]['control']['status'], 'passed')
                self.assertIn('invalid_role_configuration', [item['code'] for item in result['roles'][0]['input']['issues']])

    def test_unrecognized_scope_field_is_not_echoed(self):
        args = seal(make_bundle())
        args['scope']['unexpected'] = 'private-model-content'
        result = audit.audit_episode_bytes(**args)
        self.assertEqual(result['result'], 'failed')
        self.assertNotIn('private-model-content', json.dumps(result))

    def test_duplicate_refs_and_nonfinite_json_are_rejected(self):
        args = seal(make_bundle())
        args['file_refs']['capture_inputs'].append(deepcopy(args['file_refs']['capture_inputs'][0]))
        args['expected_binding_sha256'] = binding(args['scope'], args['file_refs'])
        result = audit.audit_episode_bytes(**args)
        self.assertIn('duplicate_file_reference', [item['code'] for item in result['issues']])
        for raw, code in ((b'{"frame":1e999}\n', 'nonfinite_json'),
                          (b'{"frame":1,"frame":2}\n', 'duplicate_json_key')):
            with self.subTest(code=code):
                data = make_bundle()
                data['files'][data['prefix'] + 'sensors.jsonl'] = raw
                result = audit.audit_episode_bytes(**seal(data))
                self.assertTrue(any(item['code'] == code for item in problems(result)))


if __name__ == '__main__':
    unittest.main()
