"""Synthetic role-pair contracts; no files or model processes are used."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch


BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH / 'tools'))
import compare_role_prefix as pairer


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def ref(root, path, raw):
    return {'root': root, 'relative_path': path, 'nbytes': len(raw), 'sha256': sha(raw)}


def without_root(value):
    return {key: value[key] for key in ('relative_path', 'nbytes', 'sha256')}


def scope(name, registry):
    return {'schema_version': 'replay_run_scope.v1', 'plan_id': 'pair-plan', 'run_id': name,
            'episode_id': 'episode-' + name, 'episode_attempt_id': 'attempt-' + name,
            'registry_sha256': sha(registry)}


def no_query():
    return {'status': 'not_queried', 'cache_from_frame': None, 'query_frame': None, 'request_sha256': None,
            'prompt_sha256': None, 'model_id': None, 'revision': None, 'generation': None, 'images': None,
            'tensor': None, 'tokens': None}


def query(native, *, actor='ped', token='same', token_status='captured', png='same'):
    captured = {'status': 'captured', 'input_ids': {'shape': [1, 3], 'sha256': sha(canonical([token, 2, 3]))},
                'attention_mask': {'shape': [1, 3], 'sha256': sha(canonical([[1, 1, 1]]))}}
    if token_status == 'unknown':
        captured = {'status': 'unknown', 'input_ids': None, 'attention_mask': None}
    return {'status': 'queried', 'cache_from_frame': None, 'query_frame': 0,
            'request_sha256': sha(b'request'), 'prompt_sha256': sha(b'prompt'), 'model_id': 'model',
            'revision': 'revision', 'generation': {'memory_mode': 'm05', 'm05_arm': 'A',
                'candidate_actions': ['WAIT', 'PROCEED'], 'do_sample': False, 'grammar': 'finite_json_actions.v1',
                'max_new_tokens': 32, 'preprocessing': {'color_mode': 'RGB', 'resize': [448, 448],
                    'resampling': 'bicubic', 'layout': 'CHW', 'dtype': 'bfloat16', 'divisor': 255.0,
                    'mean': [0.485, 0.456, 0.406], 'std': [0.229, 0.224, 0.225]}},
            'images': [{'sensor_id': 'role_' + actor, 'capture_frame': 0, 'native_frame': native,
                        'available_frame': 0, 'width': 640, 'height': 480,
                        'rgb_sha256': sha(b'rgb'), 'png_sha256': sha(png.encode('utf-8'))}],
            'tensor': {'shape': [1, 3, 448, 448], 'dtype': 'bfloat16', 'byte_order': 'little',
                       'nbytes': 1 * 3 * 448 * 448 * 2, 'sha256': sha(b'tensor')}, 'tokens': captured}


def frame(actor, episode, native, *, queried=False, token='same', token_status='captured', png='same'):
    feedback = {'actor_id': actor, 'frame': 0, 'own_state': {'actor_id': actor, 'position_sl_m': [0., 0.],
                'velocity_sl_m': [0., 0.], 'body_heading_rad': 0., 'motion_heading_rad': None,
                'box_vertices_sl_m': [], 'availability': 'live'},
                'applied_command_id': None, 'control_readback': {}, 'tracking_error': {}}
    capture = {'schema_version': 'control_readback_capture.v1', 'episode_id': episode, 'actor_id': actor,
               'frame': 0, 'native_frame': native, 'attributed_command_id': None, 'command_id_origin': 'unknown',
               'control_type': None, 'control_values': None, 'status': 'not_applicable', 'reason': None,
               'conversion': None}
    return {'frame': 0, 'native_frame': native, 'time_ns': 0, 'time_basis': 'derived_from_registered_clock',
            'context': {'own_feedback': feedback,
                        'task': {'actor_id': actor, 'final_goal': {'owner_actor_id': actor, 'goal_ref': actor + '.final',
                                 'region': {'center_sl_m': [0., 0.], 'radius_m': 0.5}, 'kind': 'final'},
                                 'allowed_temporary_goals': [], 'own_task_status': 'active'}, 'active_intent': None,
                        'active_plan': None, 'scheduler_snapshot': None, 'applied_intent_id': None},
            'decision': {'policy_called': bool(queried),
                         'proposed_intent': {'actor_id': actor, 'intent_id': actor + '.query.intent.1', 'sequence': 1,
                                             'action': 'WAIT', 'goal_ref': actor + '.final', 'desired_speed_mps': 0.,
                                             'proposed_frame': 0, 'replaces': None, 'goal_snapshot': None} if queried else None,
                         'submission_status': 'not_applicable',
                         'scheduler_after': None, 'issued_command': None},
            'control_readback': {'capture': capture, 'comparison': {'status': 'not_applicable', 'fields': {}}},
            'query': query(native, actor=actor, token=token, token_status=token_status, png=png) if queried else no_query()}


def typed(value):
    if type(value) is bool:
        return {'type': 'bool', 'value': value}
    if type(value) is int:
        return {'type': 'int', 'value': value}
    if type(value) is float:
        return {'type': 'float', 'value': value}
    return {'type': 'vector', 'length': len(value), 'items': [typed(item) for item in value]}


def walker_frames(name, actor, episode, native, boundary, *, queried=False, token='same', token_status='captured', png='same'):
    intent_id = name + '.' + actor + '.intent.0'
    intent = {'actor_id': actor, 'intent_id': intent_id, 'sequence': 0, 'action': 'WAIT',
              'goal_ref': actor + '.final', 'desired_speed_mps': 0., 'proposed_frame': 0,
              'replaces': None, 'goal_snapshot': None}
    rows = []
    for index in range(boundary + 1):
        item = frame(actor, episode, native + index, queried=queried and index == 0,
                     token=token, token_status=token_status, png=png)
        item.update(frame=index, time_ns=index * 50000000)
        feedback = item['context']['own_feedback']; feedback['frame'] = index
        active = {'intent': copy.deepcopy(intent), 'activated_frame': 0, 'age_frames': index}
        plan_id = name + '.' + actor + '.plan.' + str(index)
        active_plan = {'actor_id': actor, 'plan_id': plan_id, 'intent_id': intent_id, 'frame_id': 'road',
                       'generated_frame': index, 'valid_from_frame': index + 1, 'valid_until_frame': index + 1,
                       'phase': 'wait', 'samples': [], 'evidence': {}}
        item['context'].update(active_intent=active, active_plan=active_plan,
                               scheduler_snapshot={'actor_id': actor, 'frame': index,
                                                   'active_intent': copy.deepcopy(active), 'pending_intents': []})
        command_values = {'speed_mps': typed(0.0), 'direction_sl': typed([1.0, 0.0]), 'jump': typed(False)}
        command = {'actor_id': actor, 'command_id': name + '.' + actor + '.control.' + str(index),
                   'plan_id': plan_id, 'intent_id': intent_id, 'issued_frame': index,
                   'apply_frame': index + 1, 'valid_through_frame': index + 1, 'control_type': 'walker',
                   'control_values': command_values, 'saturation': {}}
        item['decision'].update(submission_status='accepted', issued_command=command,
                                scheduler_after=copy.deepcopy(item['context']['scheduler_snapshot']))
        if index:
            previous = name + '.' + actor + '.control.' + str(index - 1)
            feedback['applied_command_id'] = previous; feedback['control_readback'] = copy.deepcopy(command_values)
            item['context']['applied_intent_id'] = intent_id
            capture = item['control_readback']['capture']
            capture.update(frame=index, native_frame=native + index, attributed_command_id=previous,
                           command_id_origin='adapter_pending_attribution', control_type='walker', status='available',
                           control_values=dict(copy.deepcopy(command_values), direction_world_xyz=typed([1.0, 0.0, 0.0])),
                           conversion={'frame_id': 'road_s_l_right_v1', 'axis_s_world_xy': [1.0, 0.0],
                                       'axis_l_world_xy': [0.0, 1.0]})
            item['control_readback']['comparison'] = {'status': 'matched', 'fields': {}}
        rows.append(item)
    return rows


def make_pair(*, roles=True, queried=False, token_right='same', token_status='captured', png_right='same',
              png_match=False, ego_right='native', role_memory_right='A', role_problem=None, outer_problem=None,
              other_role_problem=None, two_roles=False, challenge=None, boundary=0):
    specs = {}; raw_specs = {}; registries = {}; scopes = {}; refs = {}
    role_ids = (['ped', 'ped2'] if two_roles else ['ped']) if roles else []
    for name in ('left', 'right'):
        actors = [{'actor_id': 'ego', 'behavior': {'kind': 'native' if name == 'left' else ego_right}}]
        for actor in role_ids:
            actors.append({'actor_id': actor, 'behavior': {'kind': 'pure_visual_role', 'pure_visual_model': {
                'model': 'model', 'revision': 'revision', 'memory_mode': 'm05',
                'm05_arm': 'A' if name == 'left' or actor != 'ped' else role_memory_right,
                'camera': {'width': 640, 'height': 480}}}})
        spec = {'episodes': [{'episode_id': 'episode-' + name}], 'scene': {'actors': actors},
                'clock': {'physics_step_ns': 50000000}}
        registry = {'schema_version': 'capture_run_registry.v2', 'plan_id': 'pair-plan', 'run_id': name,
                    'episode_id': 'episode-' + name, 'episode_attempt_id': 'attempt-' + name,
                    'run_spec': spec, 'run_spec_sha256': sha(canonical(spec))}
        specs[name] = spec; raw_specs[name] = canonical(spec); registries[name] = canonical(registry)
        scopes[name] = scope(name, registries[name]); refs[name] = ref('trace', 'resolved_run_spec.json', raw_specs[name])
    identity = {'path': '/episodes/0/episode_id', 'left': {'present': True, 'value': 'episode-left'},
                'right': {'present': True, 'value': 'episode-right'}}
    methods = []
    if ego_right != 'native':
        methods = [{'path': '/scene/actors/0/behavior/kind', 'left': {'present': True, 'value': 'native'},
                    'right': {'present': True, 'value': ego_right}}]
    plan = {'schema_version': 'b099.role_prefix_pair_plan.v1', 'pair_id': 'pair', 'protocol_sha256': 'a' * 64,
            'boundary_frame': boundary, 'physics_step_ns': 50000000, 'ego_actor_id': 'ego',
            'role_actor_ids': role_ids, 'png_bytes_must_match': png_match,
            'left': {'scope': scopes['left'], 'arm': 'N', 'run_spec_sha256': sha(canonical(specs['left']))},
            'right': {'scope': scopes['right'], 'arm': 'G' if ego_right != 'native' else 'N',
                      'run_spec_sha256': sha(canonical(specs['right']))},
            'run_identity_fields': [identity], 'ego_method_fields': methods}
    plan_bytes = canonical(plan); plan_sha = sha(plan_bytes); sides = {}; expected_views = {'left': {}, 'right': {}}
    for name in ('left', 'right'):
        side = {'schema_version': 'b099.role_prefix_side.v1', 'scope': scopes[name], 'registry_bytes': registries[name],
                'run_spec_bytes': raw_specs[name], 'assembly_request_bytes': None, 'episode_report_bytes': None,
                'assembly_result_bytes': None, 'role_views': []}
        if roles:
            manifest_ref = ref('capture', 'manifest.json', b'manifest')
            control_ref = ref('capture', 'control/readbacks.jsonl', b'control')
            role_refs = {actor: ref('capture', 'roles/' + sha(actor.encode('utf-8')) + '/before.jsonl',
                                    ('role-before-' + actor).encode('utf-8')) for actor in role_ids}
            capture_refs = sorted([manifest_ref, control_ref, *role_refs.values()], key=lambda item: (item['root'], item['relative_path']))
            file_refs = {'run_spec': refs[name], 'capture_manifest': manifest_ref,
                         'capture_inputs': [value for value in capture_refs if value != manifest_ref]}
            file_refs_sha = sha(canonical(file_refs)); binding_sha = sha(canonical({'scope': scopes[name], 'file_refs': file_refs}))
            assembly = {'schema_version': 'm05.role_assembly_request.v1', 'scope': scopes[name],
                        'run_spec_ref': dict(without_root(refs[name]), file_identity=None, identity_basis='unavailable'),
                        'capture_manifest_ref': without_root(manifest_ref),
                        'capture_inputs': [without_root(value) for value in capture_refs],
                        'expected_binding_sha256': binding_sha}
            assembly_bytes = canonical(assembly); side['assembly_request_bytes'] = assembly_bytes
            actual_inputs = sorted([refs[name], *capture_refs], key=lambda item: (item['root'], item['relative_path']))
            snapshot = sha(canonical({'scope': scopes[name], 'file_refs_sha256': file_refs_sha, 'actual_inputs': actual_inputs}))
            metrics = {'frames': boundary + 1, 'queries': 1 if queried else 0,
                       'image_dimensions_vs_config': 'matched' if queried else 'unknown',
                       'model_identity_vs_config': 'matched' if queried else 'unknown'}
            role_results = []
            for actor in role_ids:
                part = {'status': 'unknown', 'issues': [], 'verified': [], 'unknown': ['source'], 'metrics': copy.deepcopy(metrics)}
                control_part = {'status': 'unknown', 'issues': [], 'verified': [], 'unknown': ['source'], 'metrics': {}}
                if role_problem and name == 'right' and actor == 'ped':
                    part['status'] = 'failed'; part['issues'] = [{'kind': 'mismatch', 'code': role_problem}]
                role_results.append({'actor_id': actor, 'input': part, 'control': control_part})
            report = {'schema_version': 'episode_role_audit.v1', 'status': 'diagnostic_episode_role_audit',
                      'result': 'failed' if any(item['input']['status'] == 'failed' for item in role_results) else 'unknown',
                      'scope': scopes[name],
                      'registry_sha256': scopes[name]['registry_sha256'], 'file_refs_sha256': file_refs_sha,
                      'binding_sha256': binding_sha, 'input_snapshot_sha256': snapshot, 'actual_inputs': actual_inputs,
                      'roles': role_results, 'issues': [],
                      'unknown': ['source'], 'formal_episode_complete': False}
            report_bytes = canonical(report); side['episode_report_bytes'] = report_bytes
            checks = {key: {'status': 'unknown'} for key in ('request', 'registry', 'run_spec', 'capture_manifest',
                'reader_session', 'warmup', 'terminal', 'source_resources', 'preprocessing')}
            outer_issues = []
            conflict_actor = 'ped2' if other_role_problem else 'ped'
            conflict_code = other_role_problem or outer_problem
            if conflict_code and name == 'right':
                checks['source_resources']['status'] = 'different'
                checks['source_resources']['actors'] = [{'actor_id': conflict_actor, 'status': 'different'}]
                outer_issues.append({'stage': 'source_resources', 'kind': 'mismatch', 'code': conflict_code,
                                     'actor_id': conflict_actor, 'frame': None})
            outer = {'schema_version': 'm05.role_assembly_result.v1', 'status': 'diagnostic_role_assembly',
                     'result': 'failed' if outer_issues or report['result'] == 'failed' else 'unknown',
                     'request_sha256': sha(assembly_bytes), 'scope': scopes[name], 'file_refs_sha256': file_refs_sha,
                     'binding_sha256': binding_sha, 'reader_session_sha256': None, 'checks': checks,
                     'role_diagnostic': report, 'issues': outer_issues, 'unknown': ['external_request_authentication'],
                     'formal_episode_complete': False}
            outer_bytes = canonical(outer); side['assembly_result_bytes'] = outer_bytes
            for actor in role_ids:
                role_ref = role_refs[actor]
                view_request = {'schema_version': 'b099.role_prefix_view_request.v1', 'pair_id': 'pair',
                            'plan_sha256': plan_sha, 'side': name, 'scope': scopes[name], 'actor_id': actor,
                            'first_frame': 0, 'last_frame': boundary, 'assembly_request_sha256': sha(assembly_bytes),
                            'assembly_result_sha256': sha(outer_bytes),
                            'episode_report_sha256': sha(report_bytes), 'file_refs_sha256': file_refs_sha,
                            'expected_binding_sha256': binding_sha, 'challenge': challenge}
                view_bytes = canonical(view_request); view_sha = sha(view_bytes); expected_views[name][actor] = view_sha
                subset_inputs = sorted([refs[name], manifest_ref, role_ref], key=lambda item: (item['root'], item['relative_path']))
                selection = {'source_ref': control_ref, 'source_request_sha256': view_sha,
                         'source_session_receipt_sha256': None, 'actor_id': actor, 'row_frames': list(range(boundary + 1)),
                         'selected_rows_sha256': sha(b'selected-rows')}
                subset = {'schema_version': 'b099.role_prefix_subset.v1', 'scope': scopes[name], 'actor_id': actor,
                      'actual_inputs': subset_inputs, 'control_selection': selection}
                subset_bytes = canonical(subset)
                checks = [dict(value, eof_status='complete', close_status='complete') for value in
                      sorted([*subset_inputs, control_ref], key=lambda item: (item['root'], item['relative_path']))]
                projection = {'schema_version': 'b099.role_prefix_projection.v1', 'scope': scopes[name], 'actor_id': actor,
                          'request_sha256': view_sha, 'assembly_result_sha256': sha(outer_bytes),
                          'episode_report_sha256': sha(report_bytes),
                          'input_snapshot_sha256': snapshot, 'file_refs_sha256': file_refs_sha,
                          'role_subset_sha256': sha(subset_bytes), 'file_checks': checks,
                          'session_finish_status': 'complete', 'frames': walker_frames(name, actor, scopes[name]['episode_id'],
                              100 if name == 'left' else 500, boundary, queried=queried,
                              token=token_right if name == 'right' else 'same', token_status=token_status,
                              png=png_right if name == 'right' else 'same') if boundary else
                              [frame(actor, scopes[name]['episode_id'], 100 if name == 'left' else 500,
                                     queried=queried, token=token_right if name == 'right' else 'same',
                                     token_status=token_status, png=png_right if name == 'right' else 'same')]}
                projection_bytes = canonical(projection)
                side['role_views'].append({'actor_id': actor, 'result': 'ready', 'issues': [], 'view_request_bytes': view_bytes,
                                   'view_request_sha256': view_sha, 'role_subset_bytes': subset_bytes,
                                   'role_subset_sha256': sha(subset_bytes), 'projection_bytes': projection_bytes,
                                   'projection_sha256': sha(projection_bytes)})
        sides[name] = side
    return {'plan_bytes': plan_bytes, 'expected_plan_sha256': plan_sha, 'expected_run_spec_refs': refs,
            'expected_view_requests': expected_views, 'left': sides['left'], 'right': sides['right']}


def change_projection(args, name, update):
    item = args[name]['role_views'][0]
    projection = json.loads(item['projection_bytes'])
    update(projection)
    item['projection_bytes'] = canonical(projection); item['projection_sha256'] = sha(item['projection_bytes'])


def change_subset(args, name, update):
    item = args[name]['role_views'][0]
    subset = json.loads(item['role_subset_bytes'])
    update(subset)
    item['role_subset_bytes'] = canonical(subset); item['role_subset_sha256'] = sha(item['role_subset_bytes'])
    change_projection(args, name, lambda value: value.update(role_subset_sha256=item['role_subset_sha256']))


def change_report(args, name, update, *, outer_result=None, outer_update=None):
    side = args[name]
    report = json.loads(side['episode_report_bytes'])
    update(report)
    side['episode_report_bytes'] = canonical(report)
    outer = json.loads(side['assembly_result_bytes'])
    outer['role_diagnostic'] = report
    if outer_result is not None:
        outer['result'] = outer_result
    if outer_update is not None:
        outer_update(outer)
    side['assembly_result_bytes'] = canonical(outer)
    for item in side['role_views']:
        request = json.loads(item['view_request_bytes'])
        request['episode_report_sha256'] = sha(side['episode_report_bytes'])
        request['assembly_result_sha256'] = sha(side['assembly_result_bytes'])
        item['view_request_bytes'] = canonical(request)
        item['view_request_sha256'] = sha(item['view_request_bytes'])
        args['expected_view_requests'][name][item['actor_id']] = item['view_request_sha256']
        subset = json.loads(item['role_subset_bytes'])
        subset['control_selection']['source_request_sha256'] = item['view_request_sha256']
        item['role_subset_bytes'] = canonical(subset)
        item['role_subset_sha256'] = sha(item['role_subset_bytes'])
        projection = json.loads(item['projection_bytes'])
        projection.update(request_sha256=item['view_request_sha256'], role_subset_sha256=item['role_subset_sha256'],
                          episode_report_sha256=request['episode_report_sha256'],
                          assembly_result_sha256=request['assembly_result_sha256'])
        item['projection_bytes'] = canonical(projection)
        item['projection_sha256'] = sha(item['projection_bytes'])


class RolePrefixTests(unittest.TestCase):
    def test_empty_roles_require_matching_run_specs(self):
        result = pairer.compare_role_prefix(**make_pair(roles=False))
        self.assertEqual((result['result'], result['role_status']), ('matched', 'not_applicable'))
        self.assertEqual((result['source_authentication'], result['formal_pair_complete']), ('unknown', False))

    def test_role_with_distinct_native_origins_can_match_locally(self):
        result = pairer.compare_role_prefix(**make_pair(queried=True))
        self.assertEqual((result['result'], result['roles'][0]['status']), ('matched', 'matched'))
        self.assertEqual(result['roles'][0]['compared_through'], 0)
        self.assertFalse(result['formal_pair_complete'])
        json.dumps(result, allow_nan=False)

    def test_per_run_command_ids_are_aligned_through_own_feedback(self):
        result = pairer.compare_role_prefix(**make_pair(boundary=2, queried=True))
        self.assertEqual((result['result'], result['roles'][0]['status']), ('matched', 'matched'))
        self.assertEqual(result['roles'][0]['compared_through'], 2)
        self.assertIsNone(result['roles'][0]['first_difference'])

    def test_control_attribution_conflict_and_unknown_are_distinct(self):
        args = make_pair(boundary=2)
        change_projection(args, 'right', lambda value: value['frames'][1]['control_readback']['capture']
                          .update(attributed_command_id='wrong'))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair(boundary=2)
        change_projection(args, 'right', lambda value: value['frames'][1]['control_readback']['capture']
                          .update(command_id_origin='unknown'))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_missing_feedback_identity_does_not_hide_capture_conflict(self):
        args = make_pair(two_roles=True, boundary=1)
        def change(value):
            row = value['frames'][1]
            del row['context']['own_feedback']['actor_id']
            row['control_readback']['capture']['actor_id'] = 'ped2'
        change_projection(args, 'right', change)
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                         ('failed', ['failed', 'matched']))

    def test_missing_frame_sections_do_not_hide_other_conflicts_or_differences(self):
        args = make_pair(two_roles=True, queried=True, boundary=1)
        change_projection(args, 'left', lambda item: item['frames'][0].update(query=None))
        change_projection(args, 'right', lambda item: item['frames'][0]['context']['task']['final_goal']
                          .update(owner_actor_id='ped2'))
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                         ('failed', ['failed', 'matched']))
        for section in ('context', 'decision'):
            with self.subTest(section=section):
                args = make_pair(queried=True, boundary=1)
                def change(item):
                    row = item['frames'][0]
                    row[section] = None
                    if section == 'context':
                        row['decision']['proposed_intent']['actor_id'] = 'ped2'
                    else:
                        row['context']['task']['final_goal']['owner_actor_id'] = 'ped2'
                change_projection(args, 'right', change)
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        for missing in ('query', 'image', 'token'):
            with self.subTest(missing=missing):
                args = make_pair(queried=True, boundary=1)
                def remove(item):
                    query = item['frames'][0]['query']
                    if missing == 'query':
                        item['frames'][0]['query'] = None
                    elif missing == 'image':
                        query['images'][0] = None
                    else:
                        query['tokens']['input_ids'] = None
                change_projection(args, 'left', remove)
                if missing == 'query':
                    change_projection(args, 'right', lambda item: item['frames'][0]['context']['own_feedback']
                                      ['own_state']['position_sl_m'].__setitem__(0, 0.5))
                else:
                    change_projection(args, 'right', lambda item: item['frames'][0]['query']
                                      .update(prompt_sha256=sha(b'changed-prompt')))
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'different')

    def test_known_difference_survives_later_coverage_gap(self):
        args = make_pair(boundary=2)
        def alter(value):
            value['frames'][0]['context']['own_feedback']['own_state']['position_sl_m'][0] = 0.2
            value['frames'].pop()
        change_projection(args, 'right', alter)
        result = pairer.compare_role_prefix(**args)
        self.assertEqual(result['result'], 'different')
        self.assertEqual(result['roles'][0]['first_difference']['frame'], 0)
        self.assertEqual(result['roles'][0]['first_difference_scope'], 'first_in_complete_prefix')

    def test_earlier_gap_limits_first_difference_claim(self):
        args = make_pair(boundary=2)
        def alter(value):
            value['frames'][2]['context']['own_feedback']['own_state']['position_sl_m'][0] = 0.2
            value['frames'].pop(0)
        change_projection(args, 'right', alter)
        result = pairer.compare_role_prefix(**args)
        self.assertEqual(result['result'], 'different')
        self.assertEqual(result['roles'][0]['first_difference']['frame'], 2)
        self.assertEqual(result['roles'][0]['first_difference_scope'], 'first_observed')

    def test_boundary_command_does_not_require_future_readback(self):
        args = make_pair(boundary=2)
        change_projection(args, 'right', lambda value: value['frames'][2]['decision']['issued_command']
                          ['control_values']['speed_mps'].update(value=0.2))
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], result['roles'][0]['first_difference']['frame']), ('different', 2))

    def test_initial_readback_must_really_be_not_applicable(self):
        for field, value in (('control_type', 'walker'), ('reason', 'bad'),
                             ('command_id_origin', 'backend_independent_id'), ('conversion', {})):
            with self.subTest(field=field):
                args = make_pair()
                for name in ('left', 'right'):
                    change_projection(args, name, lambda item: item['frames'][0]['control_readback']['capture']
                                      .update({field: value}))
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair()
        change_projection(args, 'right', lambda item: item['frames'][0]['context']['own_feedback']
                          .update(control_readback=None))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_boundary_command_is_still_validated_without_future_readback(self):
        args = make_pair(boundary=2)
        for side in ('left', 'right'):
            change_projection(args, side, lambda value: value['frames'][2]['decision']['issued_command']
                              .update(issued_frame=1))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair(boundary=2)
        change_projection(args, 'right', lambda value: value['frames'][2]['decision'].update(issued_command=None))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_unknown_submission_does_not_hide_known_command_or_feedback_conflicts(self):
        for target in ('command_actor', 'command_frame', 'command_value', 'feedback_value'):
            with self.subTest(target=target):
                args = make_pair(two_roles=True, boundary=1)
                def change(value):
                    decision = value['frames'][0]['decision']
                    decision['submission_status'] = 'unknown'
                    if target == 'command_actor':
                        decision['issued_command']['actor_id'] = 'ped2'
                    elif target == 'command_frame':
                        decision['issued_command']['issued_frame'] = 1
                    elif target == 'command_value':
                        decision['issued_command']['control_values']['speed_mps']['value'] = -1.0
                    else:
                        value['frames'][1]['context']['own_feedback']['control_readback']['speed_mps']['value'] = 2.0
                for side in ('left', 'right'):
                    change_projection(args, side, change)
                result = pairer.compare_role_prefix(**args)
                self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                                 ('failed', ['failed', 'matched']))
        args = make_pair(boundary=1)
        for side in ('left', 'right'):
            change_projection(args, side, lambda value: value['frames'][0]['decision']
                              .update(submission_status='unknown'))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        for missing in ('control_values', 'speed_mps'):
            with self.subTest(missing=missing):
                args = make_pair(boundary=1)
                def remove(value):
                    command = value['frames'][0]['decision']['issued_command']
                    if missing == 'control_values':
                        command['control_values'] = None
                    else:
                        command['control_values']['speed_mps'] = None
                change_projection(args, 'right', remove)
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        args = make_pair(boundary=1)
        def missing_with_direction_difference(value):
            values = value['frames'][0]['decision']['issued_command']['control_values']
            values['speed_mps'] = None
            values['direction_sl'] = typed([0.0, 1.0])
        change_projection(args, 'right', missing_with_direction_difference)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'different')

    def test_native_gap_stays_unknown_without_hiding_known_difference(self):
        args = make_pair(boundary=2)
        def alter(value):
            value['frames'][1]['native_frame'] += 1
            value['frames'][1]['control_readback']['capture']['native_frame'] += 1
            value['frames'][0]['context']['own_feedback']['own_state']['position_sl_m'][0] = 0.2
        change_projection(args, 'right', alter)
        result = pairer.compare_role_prefix(**args)
        self.assertEqual(result['result'], 'different')
        self.assertEqual(result['roles'][0]['first_difference_scope'], 'first_in_complete_prefix')

    def test_token_difference_and_missing_token_are_distinct(self):
        result = pairer.compare_role_prefix(**make_pair(queried=True, token_right='changed'))
        self.assertEqual((result['result'], result['roles'][0]['first_difference']['field']), ('different', 'tokens'))
        result = pairer.compare_role_prefix(**make_pair(queried=True, token_status='unknown'))
        self.assertEqual((result['result'], result['roles'][0]['status']), ('unknown', 'unknown'))

    def test_unknown_query_does_not_hide_known_input_conflicts(self):
        for target in ('sensor', 'tensor', 'sampling', 'token_extension'):
            with self.subTest(target=target):
                args = make_pair(two_roles=True, queried=True)
                def change(value):
                    query = value['frames'][0]['query']
                    query['status'] = 'unknown'
                    if target == 'sensor':
                        query['images'][0]['sensor_id'] = 'role_ped2'
                    elif target == 'tensor':
                        query['tensor']['nbytes'] += 2
                    elif target == 'sampling':
                        query['generation']['do_sample'] = True
                    else:
                        query['tokens']['generated_token_ids'] = [1, 2, 3]
                change_projection(args, 'right', change)
                result = pairer.compare_role_prefix(**args)
                self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                                 ('failed', ['failed', 'matched']))
        args = make_pair(queried=True)
        change_projection(args, 'right', lambda value: value['frames'][0]['query'].update(status='unknown'))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_missing_query_fields_remain_unknown_without_hiding_conflicts(self):
        targets = ('query_frame', 'arm', 'sensor', 'capture_frame', 'native_frame', 'available_frame', 'width',
                   'height', 'tensor_shape', 'dtype', 'byte_order', 'nbytes', 'token_shape', 'token_status')
        for target in targets:
            with self.subTest(target=target):
                args = make_pair(queried=True)
                def remove(value):
                    query = value['frames'][0]['query']
                    if target == 'query_frame':
                        query['query_frame'] = None
                    elif target == 'arm':
                        query['generation']['m05_arm'] = None
                    elif target == 'sensor':
                        query['images'][0]['sensor_id'] = None
                    elif target in ('capture_frame', 'native_frame', 'available_frame', 'width', 'height'):
                        query['images'][0][target] = None
                    elif target == 'tensor_shape':
                        query['tensor']['shape'] = None
                    elif target in ('dtype', 'byte_order', 'nbytes'):
                        query['tensor'][target] = None
                    elif target == 'token_shape':
                        query['tokens']['input_ids']['shape'] = None
                    else:
                        query['tokens']['status'] = None
                change_projection(args, 'right', remove)
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        args = make_pair(queried=True)
        def missing_and_wrong(value):
            query = value['frames'][0]['query']
            query['images'][0]['width'] = None
            query['images'][0]['sensor_id'] = 'role_ped2'
        change_projection(args, 'right', missing_and_wrong)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair(queried=True)
        for side, origin in (('left', 100), ('right', 500)):
            change_projection(args, side, lambda value: value['frames'][0]['query']['images'][0]
                              .update(capture_frame=-20, available_frame=-20, native_frame=origin - 20))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'matched')

    def test_png_encoding_only_affects_requested_strict_comparison(self):
        self.assertEqual(pairer.compare_role_prefix(**make_pair(queried=True, png_right='different'))['result'], 'matched')
        self.assertEqual(pairer.compare_role_prefix(**make_pair(queried=True, png_right='different', png_match=True))['result'], 'different')

    def test_unregistered_ego_method_is_unknown_without_public_override(self):
        args = make_pair(ego_right='recovery')
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        with patch.object(pairer, '_EGO_METHOD_FIELDS', frozenset({'/scene/actors/0/behavior/kind'})):
            self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'matched')

    def test_role_memory_difference_is_not_an_allowed_ego_change(self):
        result = pairer.compare_role_prefix(**make_pair(role_memory_right='B'))
        self.assertEqual(result['result'], 'different')

    def test_role_audit_mismatch_precedes_other_source_gaps(self):
        result = pairer.compare_role_prefix(**make_pair(queried=True, role_problem='camera_dimensions_differ'))
        self.assertEqual((result['result'], result['roles'][0]['status']), ('failed', 'failed'))

    def test_outer_weight_conflict_is_not_hidden_by_inner_unknown(self):
        result = pairer.compare_role_prefix(**make_pair(outer_problem='role_weight_digest_differs'))
        self.assertEqual((result['result'], result['roles'][0]['status']), ('failed', 'failed'))

    def test_failed_report_requires_a_localizable_cause(self):
        for outer in ('unknown', 'failed'):
            for name in ('left', 'right'):
                with self.subTest(outer=outer, side=name):
                    args = make_pair(two_roles=True)
                    change_report(args, name, lambda report: report.update(result='failed'), outer_result=outer)
                    result = pairer.compare_role_prefix(**args)
                    self.assertEqual(result['result'], 'failed')
                    self.assertIn('episode_report_failure_unexplained', [item['code'] for item in result['issues']])
        args = make_pair(two_roles=True)
        def localized(report):
            report['result'] = 'failed'
            report['roles'][1]['input']['status'] = 'failed'
        change_report(args, 'right', localized, outer_result='failed')
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                         ('failed', ['matched', 'failed']))

    def test_missing_spec_does_not_hide_registry_or_assembly_conflicts(self):
        args = make_pair(two_roles=True)
        args['right']['run_spec_bytes'] = None
        args['right']['registry_bytes'] += b' '
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair(two_roles=True, other_role_problem='role_weight_digest_differs')
        args['right']['run_spec_bytes'] = None
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                         ('failed', ['unknown', 'failed']))
        args = make_pair(roles=False)
        args['right']['run_spec_bytes'] = None
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], result['role_status']), ('unknown', 'unknown'))
        args = make_pair()
        args['expected_run_spec_refs']['right'] = None
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        args['right']['registry_bytes'] += b' '
        result = pairer.compare_role_prefix(**args)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('registry_digest_differs', [item['code'] for item in result['issues']])
        args = make_pair()
        args['right']['scope'] = None
        args['right']['registry_bytes'] += b' '
        result = pairer.compare_role_prefix(**args)
        self.assertEqual(result['result'], 'failed')
        self.assertIn('registry_digest_differs', [item['code'] for item in result['issues']])

    def test_other_role_conflict_keeps_target_local_result_and_fails_pair(self):
        result = pairer.compare_role_prefix(**make_pair(two_roles=True, other_role_problem='role_weight_digest_differs'))
        self.assertEqual(result['result'], 'failed')
        self.assertEqual([(item['actor_id'], item['status']) for item in result['roles']],
                         [('ped', 'matched'), ('ped2', 'failed')])
        args = make_pair(two_roles=True, other_role_problem='role_weight_digest_differs')
        change_report(args, 'right', lambda report: None, outer_update=lambda outer: outer['checks'].pop('terminal'))
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                         ('failed', ['unknown', 'failed']))
        args = make_pair()
        change_report(args, 'right', lambda report: None, outer_update=lambda outer: outer['checks'].pop('terminal'))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_role_subset_cannot_reference_another_role_partition(self):
        args = make_pair(two_roles=True)
        report = json.loads(args['right']['episode_report_bytes'])
        prefix = 'roles/' + sha(b'ped2') + '/'
        other = next(item for item in report['actual_inputs'] if item['relative_path'].startswith(prefix))
        def add_other(value):
            value['actual_inputs'].append(other)
            value['actual_inputs'].sort(key=lambda item: (item['root'], item['relative_path']))
        change_subset(args, 'right', add_other)
        result = pairer.compare_role_prefix(**args)
        self.assertEqual(result['result'], 'failed')
        self.assertEqual([(item['actor_id'], item['status']) for item in result['roles']],
                         [('ped', 'failed'), ('ped2', 'matched')])

    def test_query_cannot_use_another_roles_sensor_or_skip_policy_call(self):
        args = make_pair(two_roles=True, queried=True)
        change_projection(args, 'right', lambda item: item['frames'][0]['query']['images'][0]
                          .update(sensor_id='role_ped2'))
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], result['roles'][0]['status'], result['roles'][1]['status']),
                         ('failed', 'failed', 'matched'))
        args = make_pair(queried=True)
        change_projection(args, 'right', lambda item: item['frames'][0]['decision']
                          .update(policy_called=False, proposed_intent=None))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')

    def test_cross_role_state_and_goals_fail_even_when_both_sides_agree(self):
        for target in ('state', 'final_goal', 'temporary_goal', 'proposed_goal'):
            with self.subTest(target=target):
                args = make_pair(two_roles=True, queried=True)
                def change(value):
                    row = value['frames'][0]
                    if target == 'state':
                        row['context']['own_feedback']['own_state']['actor_id'] = 'ped2'
                    elif target == 'final_goal':
                        row['context']['task']['final_goal']['owner_actor_id'] = 'ped2'
                    elif target == 'temporary_goal':
                        row['context']['task']['allowed_temporary_goals'] = [{'owner_actor_id': 'ped2'}]
                    else:
                        row['decision']['proposed_intent']['goal_snapshot'] = {'owner_actor_id': 'ped2'}
                for side in ('left', 'right'):
                    change_projection(args, side, change)
                result = pairer.compare_role_prefix(**args)
                self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                                 ('failed', ['failed', 'matched']))

    def test_cross_role_scheduler_and_intent_fail_independently(self):
        for target in ('active', 'scheduler', 'pending', 'after', 'plan', 'proposed'):
            with self.subTest(target=target):
                args = make_pair(two_roles=True, queried=True, boundary=1)
                def change(value):
                    row = value['frames'][0]
                    if target == 'active':
                        row['context']['active_intent']['intent']['actor_id'] = 'ped2'
                    elif target == 'scheduler':
                        row['context']['scheduler_snapshot']['actor_id'] = 'ped2'
                    elif target == 'pending':
                        row['context']['scheduler_snapshot']['pending_intents'] = [{'intent': {'actor_id': 'ped2'}}]
                    elif target == 'after':
                        row['decision']['scheduler_after']['actor_id'] = 'ped2'
                    elif target == 'plan':
                        row['context']['active_plan']['actor_id'] = 'ped2'
                    else:
                        row['decision']['proposed_intent']['actor_id'] = 'ped2'
                for side in ('left', 'right'):
                    change_projection(args, side, change)
                result = pairer.compare_role_prefix(**args)
                self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                                 ('failed', ['failed', 'matched']))

    def test_unregistered_nested_fields_cannot_match_even_on_both_sides(self):
        targets = ('feedback', 'state', 'tracking', 'task', 'goal', 'region', 'intent', 'scheduler',
                   'pending', 'plan', 'sample', 'plan_evidence', 'command', 'saturation', 'typed',
                   'capture', 'control_values', 'conversion', 'comparison', 'comparison_fields')
        for target in targets:
            with self.subTest(target=target):
                args = make_pair(two_roles=True, queried=True, boundary=1)
                def change(value):
                    first, second = value['frames'][0], value['frames'][1]
                    context, decision = first['context'], first['decision']
                    marker = {'other_actor': 'ped2'}
                    if target == 'feedback':
                        context['own_feedback']['extra'] = marker
                    elif target == 'state':
                        context['own_feedback']['own_state']['extra'] = marker
                    elif target == 'tracking':
                        context['own_feedback']['tracking_error']['extra'] = marker
                    elif target == 'task':
                        context['task']['extra'] = marker
                    elif target == 'goal':
                        context['task']['final_goal']['extra'] = marker
                    elif target == 'region':
                        context['task']['final_goal']['region'] = {'center_sl_m': [0.0, 0.0], 'radius_m': 1.0,
                                                                   'extra': marker}
                    elif target == 'intent':
                        context['active_intent']['intent']['extra'] = marker
                    elif target == 'scheduler':
                        context['scheduler_snapshot']['extra'] = marker
                    elif target == 'pending':
                        context['scheduler_snapshot']['pending_intents'] = [
                            {'intent': copy.deepcopy(context['active_intent']['intent']), 'extra': marker}]
                    elif target == 'plan':
                        context['active_plan']['extra'] = marker
                    elif target == 'sample':
                        context['active_plan']['samples'] = [{'frame': 0, 'extra': marker}]
                    elif target == 'plan_evidence':
                        context['active_plan']['evidence'] = {'extra': marker}
                    elif target == 'command':
                        decision['issued_command']['extra'] = marker
                    elif target == 'saturation':
                        decision['issued_command']['saturation']['extra'] = marker
                    elif target == 'typed':
                        decision['issued_command']['control_values']['speed_mps']['extra'] = marker
                    elif target == 'capture':
                        second['control_readback']['capture']['extra'] = marker
                    elif target == 'control_values':
                        second['control_readback']['capture']['control_values']['extra'] = marker
                    elif target == 'conversion':
                        second['control_readback']['capture']['conversion']['extra'] = marker
                    elif target == 'comparison':
                        second['control_readback']['comparison']['extra'] = marker
                    else:
                        second['control_readback']['comparison']['fields']['extra'] = marker
                for side in ('left', 'right'):
                    change_projection(args, side, change)
                result = pairer.compare_role_prefix(**args)
                self.assertEqual((result['result'], [item['status'] for item in result['roles']]),
                                 ('failed', ['failed', 'matched']))
        args = make_pair(boundary=1)
        def optional_sample(value):
            value['frames'][0]['context']['active_plan']['samples'] = [
                {'frame': 0, 'position_sl_m': [0.0, 0.0], 'speed_mps': 0.0, 'heading_rad': 0.0}]
        for side in ('left', 'right'):
            change_projection(args, side, optional_sample)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'matched')
        args = make_pair(boundary=1)
        def free_text_reason(value):
            value['frames'][1]['control_readback']['capture'].update(status='unavailable',
                command_id_origin='unknown', reason='unregistered free text')
        change_projection(args, 'right', free_text_reason)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_missing_role_ownership_is_unknown_and_does_not_hide_conflict(self):
        for target in ('state', 'state_actor', 'feedback_actor', 'feedback_frame', 'task', 'task_actor', 'goal_owner',
                       'temporary', 'active_actor', 'scheduler_actor', 'scheduler_active_actor', 'scheduler_pending',
                       'motion_frame', 'after_actor', 'proposed_actor'):
            with self.subTest(target=target):
                args = make_pair(queried=True, boundary=1)
                def change(value):
                    row = value['frames'][0]
                    if target == 'state':
                        row['context']['own_feedback']['own_state'] = None
                    elif target == 'state_actor':
                        del row['context']['own_feedback']['own_state']['actor_id']
                    elif target == 'feedback_actor':
                        del row['context']['own_feedback']['actor_id']
                    elif target == 'feedback_frame':
                        del row['context']['own_feedback']['frame']
                    elif target == 'task':
                        row['context']['task']['final_goal'] = None
                    elif target == 'task_actor':
                        del row['context']['task']['actor_id']
                    elif target == 'goal_owner':
                        del row['context']['task']['final_goal']['owner_actor_id']
                    elif target == 'temporary':
                        del row['context']['task']['allowed_temporary_goals']
                    elif target == 'active_actor':
                        del row['context']['active_intent']['intent']['actor_id']
                    elif target == 'scheduler_actor':
                        del row['context']['scheduler_snapshot']['actor_id']
                    elif target == 'scheduler_active_actor':
                        del row['context']['scheduler_snapshot']['active_intent']['intent']['actor_id']
                    elif target == 'scheduler_pending':
                        del row['context']['scheduler_snapshot']['pending_intents']
                    elif target == 'motion_frame':
                        del row['context']['active_plan']['generated_frame']
                    elif target == 'after_actor':
                        del row['decision']['scheduler_after']['actor_id']
                    else:
                        del row['decision']['proposed_intent']['actor_id']
                change_projection(args, 'right', change)
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        args = make_pair()
        def missing_and_wrong(value):
            row = value['frames'][0]
            row['context']['own_feedback']['own_state'] = None
            row['context']['task']['final_goal']['owner_actor_id'] = 'ped2'
        change_projection(args, 'right', missing_and_wrong)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')

        for target in ('state', 'goal', 'scheduler'):
            with self.subTest(missing_with_known_difference=target):
                args = make_pair(boundary=1)
                def missing_with_difference(value):
                    context = value['frames'][0]['context']
                    if target == 'state':
                        state = context['own_feedback']['own_state']
                        del state['actor_id']
                        state['position_sl_m'][0] = 0.5
                    elif target == 'goal':
                        goal = context['task']['final_goal']
                        del goal['owner_actor_id']
                        goal['goal_ref'] = 'other-goal'
                    else:
                        scheduler = context['scheduler_snapshot']
                        del scheduler['actor_id']
                        scheduler['pending_intents'] = [{'intent': {'actor_id': 'ped', 'action': 'WAIT'}}]
                change_projection(args, 'right', missing_with_difference)
                result = pairer.compare_role_prefix(**args)
                self.assertEqual(result['result'], 'different')
                self.assertEqual(result['roles'][0]['first_difference']['frame'], 0)
        for target in ('state_velocity', 'goal_region', 'intent_action', 'plan_samples', 'null_velocity', 'null_action'):
            with self.subTest(missing_on_both_sides=target):
                args = make_pair(boundary=1)
                def remove(value):
                    context = value['frames'][0]['context']
                    if target == 'state_velocity':
                        del context['own_feedback']['own_state']['velocity_sl_m']
                    elif target == 'goal_region':
                        del context['task']['final_goal']['region']
                    elif target == 'intent_action':
                        del context['active_intent']['intent']['action']
                        del context['scheduler_snapshot']['active_intent']['intent']['action']
                    elif target == 'null_velocity':
                        context['own_feedback']['own_state']['velocity_sl_m'] = None
                    elif target == 'null_action':
                        context['active_intent']['intent']['action'] = None
                        context['scheduler_snapshot']['active_intent']['intent']['action'] = None
                    else:
                        del context['active_plan']['samples']
                for side in ('left', 'right'):
                    change_projection(args, side, remove)
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_outer_result_must_bind_the_original_request_and_inner_report(self):
        args = make_pair()
        outer = json.loads(args['right']['assembly_result_bytes'])
        outer['role_diagnostic']['result'] = 'failed'
        args['right']['assembly_result_bytes'] = canonical(outer)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair()
        args['right']['assembly_result_bytes'] = None
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_failed_view_with_missing_request_is_not_downgraded(self):
        args = make_pair()
        item = args['right']['role_views'][0]
        item.update(result='failed', view_request_bytes=None, role_subset_bytes=None, role_subset_sha256=None,
                    projection_bytes=None, projection_sha256=None)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')

    def test_projection_hash_and_session_failures_do_not_match(self):
        args = make_pair()
        args['right']['role_views'][0]['projection_bytes'] += b' '
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair()
        change_projection(args, 'right', lambda value: value.update(session_finish_status='failed'))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')
        for missing in ('read', 'finish', 'role_report'):
            with self.subTest(missing=missing):
                args = make_pair()
                if missing == 'role_report':
                    change_report(args, 'right', lambda report: report['roles'][0]['input']['metrics']
                                  .update(frames=None))
                def conflicting_check(value):
                    checks = value['file_checks']
                    checks[1]['sha256'] = 'f' * 64
                    if missing == 'read':
                        checks[0]['eof_status'] = 'unknown'
                    elif missing == 'finish':
                        value['session_finish_status'] = 'unknown'
                change_projection(args, 'right', conflicting_check)
                self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')

    def test_projected_readback_must_belong_to_selected_control_rows(self):
        args = make_pair(boundary=2)
        change_subset(args, 'right', lambda value: value['control_selection']['row_frames'].remove(1))
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')

    def test_view_required_gap_differs_from_source_only_gap(self):
        args = make_pair()
        issue = {'stage': 'view', 'kind': 'gap', 'code': 'reader_challenge_unavailable', 'frame': None, 'field': None}
        args['right']['role_views'][0]['issues'].append(issue)
        result = pairer.compare_role_prefix(**args)
        self.assertEqual((result['result'], result['source_authentication']), ('matched', 'unknown'))
        args = make_pair()
        issue = {'stage': 'view', 'kind': 'gap', 'code': 'required_input_unavailable', 'frame': 0, 'field': None}
        args['right']['role_views'][0]['issues'].append(issue)
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'unknown')

    def test_digest_mismatch_and_invalid_json_fail(self):
        args = make_pair()
        args['expected_plan_sha256'] = 'f' * 64
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')
        args = make_pair(); args['plan_bytes'] = b'{"pair_id":1,"pair_id":2}'
        args['expected_plan_sha256'] = sha(args['plan_bytes'])
        self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'failed')

    def test_no_files_or_network_are_opened(self):
        args = make_pair()
        with patch('builtins.open', side_effect=AssertionError('unexpected file access')):
            self.assertEqual(pairer.compare_role_prefix(**args)['result'], 'matched')


if __name__ == '__main__':
    unittest.main()
