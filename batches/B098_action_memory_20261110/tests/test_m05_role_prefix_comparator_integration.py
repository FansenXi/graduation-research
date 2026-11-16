"""CPU integration between real B098 prefix views and the B099 pure comparator."""

from contextlib import ExitStack
from copy import deepcopy
from hashlib import sha256
import importlib.util
import json
import os
from pathlib import Path
import unittest

from test_m05_episode_audit import FIXTURES, add_second_complete_role, canonical, jsonl, make_bundle
from test_m05_role_assembly import add_external, change_consumption, execute, make_case, resource_manifest
from test_m05_role_prefix import make_view_case, open_view


ROOT = Path(__file__).resolve().parents[3]
COMPARATOR = Path(os.environ.get('B099_PREFIX_COMPARATOR_PATH',
    ROOT / 'batches/B099_ego_vla_20261110/tools/compare_role_prefix.py'))


def digest(raw):
    return sha256(raw).hexdigest()


def compare_cases(*, altered_tokens=False, missing_tokens=False, weight_conflict=False, forged_projection=None,
                  boundary_command=False):
    spec = importlib.util.spec_from_file_location('b099_role_prefix_for_integration', COMPARATOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    base = add_second_complete_role(make_bundle())
    prepared = {}
    for name in ('left', 'right'):
        data = deepcopy(base)
        data['scope']['run_id'] = data['registry']['run_id'] = 'synthetic-' + name
        data['scope']['episode_attempt_id'] = data['registry']['episode_attempt_id'] = 'attempt-' + name
        if boundary_command:
            for actor in ('ped_01', 'ped_02'):
                path = 'roles/' + digest(actor.encode()) + '/after.jsonl'
                rows = [json.loads(line) for line in data['files'][path].splitlines()]
                rows[1]['issued_command'] = dict(rows[0]['issued_command'], command_id=actor + '.boundary.1',
                    issued_frame=1, apply_frame=2, valid_through_frame=2)
                rows[1]['submission_status'] = 'accepted'
                data['files'][path] = jsonl(rows)
        if name == 'right' and altered_tokens:
            change_consumption(data, 'ped_01',
                lambda value: value['token_capture']['input_ids'][0].__setitem__(0, 99))
        if name == 'right' and missing_tokens:
            change_consumption(data, 'ped_01', lambda value: value.update(token_status='unknown', token_capture=None))
        request, ports = make_case(data)
        if name == 'right' and weight_conflict:
            manifest = resource_manifest(request, data)
            actor = next(item for item in manifest['actors'] if item['actor_id'] == 'ped_02')
            next(item for item in actor['files'] if item['kind'] == 'model_weight')['sha256'] = 'f' * 64
            add_external(request, ports, 'resource_manifest_ref', manifest)
        prepared[name] = (request, ports, execute(request, ports))
    plan = {'schema_version': 'b099.role_prefix_pair_plan.v1', 'pair_id': 'synthetic-pair',
        'protocol_sha256': 'a' * 64, 'boundary_frame': 1, 'physics_step_ns': 50_000_000,
        'ego_actor_id': 'ego', 'role_actor_ids': ['ped_01', 'ped_02'], 'png_bytes_must_match': False,
        'run_identity_fields': [], 'ego_method_fields': []}
    for name, (request, ports, _) in prepared.items():
        plan[name] = {'scope': request['scope'], 'arm': 'N', 'run_spec_sha256': digest(ports.run_spec)}
    plan_bytes = canonical(plan)
    expected_refs, expected_requests, sides, counts = {}, {}, {}, {}
    with ExitStack() as stack:
        for name, (request, ports, full) in prepared.items():
            expected_refs[name] = {'root': 'trace', **{key: request['run_spec_ref'][key]
                for key in ('relative_path', 'nbytes', 'sha256')}}
            expected_requests[name] = {}
            side = {'schema_version': 'b099.role_prefix_side.v1', 'scope': request['scope'],
                'registry_bytes': ports.registry, 'run_spec_bytes': ports.run_spec,
                'assembly_request_bytes': canonical(request), 'assembly_result_bytes': canonical(full),
                'episode_report_bytes': canonical(full['role_diagnostic']), 'role_views': []}
            for actor in plan['role_actor_ids']:
                case = make_view_case(actor=actor, assembled=(request, ports, full))
                case[0].update(plan_sha256=digest(plan_bytes), side=name)
                view = stack.enter_context(open_view(case))
                view_bytes = canonical(case[0])
                expected_requests[name][actor] = digest(view_bytes)
                item = {'actor_id': actor, 'result': view.result, 'issues': view.issues,
                    'view_request_bytes': view_bytes, 'view_request_sha256': view.request_sha256,
                    'role_subset_bytes': view.role_subset_bytes, 'role_subset_sha256': view.role_subset_sha256,
                    'projection_bytes': view.projection_bytes, 'projection_sha256': view.projection_sha256}
                if name == 'right' and actor == 'ped_01' and forged_projection is not None:
                    projection = json.loads(item['projection_bytes'])
                    first = projection['frames'][0]
                    if forged_projection == 'sensor_actor':
                        first['query']['images'][0]['sensor_id'] = 'role_ped_02'
                    elif forged_projection == 'policy_decision':
                        first['decision']['policy_called'] = False
                    elif forged_projection == 'initial_control':
                        first['control_readback']['capture']['control_type'] = 'walker'
                    elif forged_projection == 'boundary_timing':
                        projection['frames'][1]['decision']['issued_command']['apply_frame'] = 3
                    elif forged_projection == 'foreign_control_payload':
                        projection['frames'][1]['control_readback']['capture']['foreign_role_payload'] = {
                            'actor_id': 'ped_02', 'secret': 'SYNTHETIC_OTHER_ROLE'}
                    elif forged_projection == 'own_state_actor':
                        first['context']['own_feedback']['own_state']['actor_id'] = 'ped_02'
                    elif forged_projection == 'goal_actor':
                        first['context']['task']['final_goal']['owner_actor_id'] = 'ped_02'
                    elif forged_projection in ('unknown_submission', 'unknown_submission_timing',
                                               'unknown_submission_feedback'):
                        first['decision']['submission_status'] = 'unknown'
                        if forged_projection == 'unknown_submission_timing':
                            first['decision']['issued_command']['apply_frame'] = 3
                        elif forged_projection == 'unknown_submission_feedback':
                            feedback = projection['frames'][1]['context']['own_feedback']['control_readback']
                            feedback['speed_mps']['value'] = 0.5
                    elif forged_projection == 'owner_gap_goal_difference':
                        goal = first['context']['task']['final_goal']
                        goal['owner_actor_id'] = None
                        goal['region']['center_sl_m'][0] += 0.1
                    elif forged_projection in ('missing_command_speed', 'missing_speed_direction_differs'):
                        controls = first['decision']['issued_command']['control_values']
                        controls['speed_mps'] = None
                        if forged_projection == 'missing_speed_direction_differs':
                            controls['direction_sl'] = {'type': 'vector', 'length': 2, 'items': [
                                {'type': 'float', 'value': 0.0}, {'type': 'float', 'value': 1.0}]}
                    elif forged_projection in ('unknown_query', 'unknown_query_sensor', 'unknown_query_tensor',
                                               'unknown_query_sampling', 'unknown_query_missing_width',
                                               'unknown_query_missing_nbytes', 'unknown_query_missing_arm',
                                               'unknown_query_missing_width_sensor_conflict',
                                               'unknown_query_missing_nbytes_dtype_conflict',
                                               'unknown_query_missing_arm_sampling_conflict'):
                        query = first['query']
                        query['status'] = 'unknown'
                        if forged_projection == 'unknown_query_sensor':
                            query['images'][0]['sensor_id'] = 'role_ped_02'
                        elif forged_projection == 'unknown_query_tensor':
                            query['tensor']['nbytes'] += 2
                        elif forged_projection == 'unknown_query_sampling':
                            query['generation']['do_sample'] = True
                        elif forged_projection in ('unknown_query_missing_width',
                                                   'unknown_query_missing_width_sensor_conflict'):
                            query['images'][0]['width'] = None
                            if forged_projection.endswith('sensor_conflict'):
                                query['images'][0]['sensor_id'] = 'role_ped_02'
                        elif forged_projection in ('unknown_query_missing_nbytes',
                                                   'unknown_query_missing_nbytes_dtype_conflict'):
                            query['tensor']['nbytes'] = None
                            if forged_projection.endswith('dtype_conflict'):
                                query['tensor']['dtype'] = 'float32'
                        elif forged_projection in ('unknown_query_missing_arm',
                                                   'unknown_query_missing_arm_sampling_conflict'):
                            query['generation']['m05_arm'] = None
                            if forged_projection.endswith('sampling_conflict'):
                                query['generation']['do_sample'] = True
                    else:
                        raise ValueError('unknown synthetic projection mutation')
                    item['projection_bytes'] = canonical(projection)
                    item['projection_sha256'] = digest(item['projection_bytes'])
                side['role_views'].append(item)
                counts[(name, actor)] = (view.result, list(case[-1].calls), view.frames)
            sides[name] = side
        result = module.compare_role_prefix(plan_bytes, expected_plan_sha256=digest(plan_bytes),
            expected_run_spec_refs=expected_refs, expected_view_requests=expected_requests, **sides)
    return result, counts


@unittest.skipUnless(COMPARATOR.is_file() and all(path.is_file() for path, _ in FIXTURES.values()),
                     'B099 comparator or synthetic role fixture is unavailable')
class RolePrefixComparatorIntegrationTests(unittest.TestCase):
    def test_two_real_scoped_views_compare(self):
        result, counts = compare_cases()
        self.assertEqual(result['result'], 'matched', result)
        self.assertEqual([role['status'] for role in result['roles']], ['matched', 'matched'])
        self.assertEqual(result['source_authentication'], 'unknown')
        self.assertFalse(result['formal_pair_complete'])
        for (_, actor), (status, calls, frames) in counts.items():
            self.assertEqual(status, 'ready')
            self.assertFalse(any(kind.startswith('role:') and kind != 'role:' + actor for kind, _ in calls))
            self.assertTrue(frames[0]['decision']['policy_called'])
            self.assertIsNotNone(frames[0]['decision']['proposed_intent'])
            self.assertEqual(frames[0]['query']['status'], 'queried')
            self.assertEqual(frames[0]['control_readback']['capture']['status'], 'not_applicable')
            self.assertEqual(frames[0]['context']['own_feedback']['own_state']['actor_id'], actor)
            self.assertEqual(frames[0]['context']['task']['actor_id'], actor)
            self.assertEqual(frames[0]['context']['task']['final_goal']['owner_actor_id'], actor)
            self.assertEqual([image['sensor_id'] for image in frames[0]['query']['images']],
                             ['role_' + actor, 'role_' + actor])
            self.assertEqual([(image['capture_frame'], image['available_frame'])
                              for image in frames[0]['query']['images']], [(-20, -20), (0, 0)])
            self.assertTrue(all(image['native_frame'] == frames[0]['native_frame'] + image['capture_frame']
                                for image in frames[0]['query']['images']))
            self.assertFalse(frames[1]['decision']['policy_called'])
            self.assertIsNone(frames[1]['decision']['proposed_intent'])
            self.assertEqual(frames[1]['query']['status'], 'not_queried')

    def test_forged_view_fields_are_rejected(self):
        for forged, code in (('sensor_actor', 'query_sensor_actor_differs'),
                             ('policy_decision', 'role_policy_decision_differs'),
                             ('initial_control', 'initial_control_differs'),
                             ('boundary_timing', 'command_timing_differs'),
                             ('foreign_control_payload', 'projection_field_not_registered')):
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged, boundary_command=forged == 'boundary_timing')
                role = next(item for item in result['roles'] if item['actor_id'] == 'ped_01')
                self.assertEqual(result['result'], 'failed', result)
                self.assertEqual(role['status'], 'failed')
                self.assertIn(code, [item['code'] for item in role['issues']])

    def test_boundary_command_is_valid_without_future_readback(self):
        result, counts = compare_cases(boundary_command=True)
        self.assertEqual(result['result'], 'matched', result)
        for (_, actor), (status, _, frames) in counts.items():
            self.assertEqual(status, 'ready')
            command = frames[1]['decision']['issued_command']
            self.assertEqual((command['actor_id'], command['issued_frame'], command['apply_frame']), (actor, 1, 2))
        self.assertIn('input_until_readback', result['unknown'])

    def test_cross_role_own_state_and_goal_bindings_fail_only_that_role(self):
        for forged, field in (('own_state_actor', 'context.own_feedback'), ('goal_actor', 'context.task')):
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged)
                roles = {item['actor_id']: item for item in result['roles']}
                diagnostic = {actor: (item['status'], item['issues']) for actor, item in roles.items()}
                self.assertEqual(result['result'], 'failed', diagnostic)
                self.assertEqual(roles['ped_01']['status'], 'failed')
                self.assertEqual(roles['ped_02']['status'], 'matched')
                self.assertTrue(any(item['code'] == 'role_ownership_differs' and item['field'] == field
                                    and item['frame'] == 0 for item in roles['ped_01']['issues']))

    def test_unknown_submission_preserves_known_control_conflicts(self):
        for forged, code in (('unknown_submission_timing', 'command_timing_differs'),
                             ('unknown_submission_feedback', 'feedback_capture_values_differ')):
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged)
                roles = {item['actor_id']: item for item in result['roles']}
                self.assertEqual(result['result'], 'failed', result)
                self.assertEqual(roles['ped_01']['status'], 'failed')
                self.assertEqual(roles['ped_02']['status'], 'matched')
                self.assertIn(code, [item['code'] for item in roles['ped_01']['issues']])
        result, _ = compare_cases(forged_projection='unknown_submission')
        roles = {item['actor_id']: item for item in result['roles']}
        self.assertEqual(result['result'], 'unknown', result)
        self.assertEqual(roles['ped_01']['status'], 'unknown')
        self.assertEqual(roles['ped_02']['status'], 'matched')
        self.assertIn('command_submission_unknown', [item['code'] for item in roles['ped_01']['issues']])

    def test_missing_goal_owner_does_not_mask_known_goal_difference(self):
        result, _ = compare_cases(forged_projection='owner_gap_goal_difference')
        roles = {item['actor_id']: item for item in result['roles']}
        self.assertEqual(result['result'], 'different', result)
        self.assertEqual(roles['ped_01']['status'], 'different')
        self.assertEqual(roles['ped_02']['status'], 'matched')
        self.assertEqual(roles['ped_01']['first_difference'], {'frame': 0, 'field': 'context'})
        self.assertTrue(any(item['code'] == 'role_ownership_unavailable' and item['field'] == 'context.task'
                            and item['frame'] == 0 for item in roles['ped_01']['issues']))

    def test_partial_command_keeps_gap_and_observed_direction_difference(self):
        for forged, expected in (('missing_command_speed', 'unknown'),
                                 ('missing_speed_direction_differs', 'different')):
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged)
                roles = {item['actor_id']: item for item in result['roles']}
                self.assertEqual(result['result'], expected, result)
                self.assertEqual(roles['ped_01']['status'], expected)
                self.assertEqual(roles['ped_02']['status'], 'matched')

    def test_unknown_query_preserves_known_input_conflicts(self):
        for forged, code in (('unknown_query_sensor', 'query_sensor_actor_differs'),
                             ('unknown_query_tensor', 'tensor_metadata_differs'),
                             ('unknown_query_sampling', 'generation_sampling_differs')):
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged)
                roles = {item['actor_id']: item for item in result['roles']}
                self.assertEqual(result['result'], 'failed', result)
                self.assertEqual(roles['ped_01']['status'], 'failed')
                self.assertEqual(roles['ped_02']['status'], 'matched')
                self.assertIn(code, [item['code'] for item in roles['ped_01']['issues']])
        result, _ = compare_cases(forged_projection='unknown_query')
        roles = {item['actor_id']: item for item in result['roles']}
        diagnostic = {actor: (item['status'], item['issues']) for actor, item in roles.items()}
        self.assertEqual(result['result'], 'unknown', diagnostic)
        self.assertEqual(roles['ped_01']['status'], 'unknown')
        self.assertEqual(roles['ped_02']['status'], 'matched')

    def test_unknown_query_with_missing_input_fields_remains_unknown(self):
        for forged in ('unknown_query_missing_width', 'unknown_query_missing_nbytes', 'unknown_query_missing_arm'):
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged)
                roles = {item['actor_id']: item for item in result['roles']}
                diagnostic = {actor: (item['status'], item['issues']) for actor, item in roles.items()}
                self.assertEqual(result['result'], 'unknown', diagnostic)
                self.assertEqual(roles['ped_01']['status'], 'unknown')
                self.assertEqual(roles['ped_02']['status'], 'matched')

    def test_unknown_query_missing_field_does_not_hide_another_conflict(self):
        cases = ('unknown_query_missing_width_sensor_conflict', 'unknown_query_missing_nbytes_dtype_conflict',
                 'unknown_query_missing_arm_sampling_conflict')
        for forged in cases:
            with self.subTest(forged=forged):
                result, _ = compare_cases(forged_projection=forged)
                roles = {item['actor_id']: item for item in result['roles']}
                diagnostic = {actor: (item['status'], item['issues']) for actor, item in roles.items()}
                self.assertEqual(result['result'], 'failed', diagnostic)
                self.assertEqual(roles['ped_01']['status'], 'failed')
                self.assertEqual(roles['ped_02']['status'], 'matched')

    def test_changed_input_tokens_are_detected(self):
        result, _ = compare_cases(altered_tokens=True)
        self.assertEqual(result['result'], 'different', result)
        role = next(item for item in result['roles'] if item['actor_id'] == 'ped_01')
        self.assertEqual(role['status'], 'different')
        self.assertEqual(role['first_difference'], {'frame': 0, 'field': 'tokens'})
        self.assertEqual(next(item for item in result['roles'] if item['actor_id'] == 'ped_02')['status'], 'matched')

    def test_missing_tokens_keep_local_comparison_unknown(self):
        result, _ = compare_cases(missing_tokens=True)
        role = next(item for item in result['roles'] if item['actor_id'] == 'ped_01')
        self.assertEqual(role['status'], 'unknown', result)
        self.assertEqual(result['result'], 'unknown')
        self.assertEqual(next(item for item in result['roles'] if item['actor_id'] == 'ped_02')['status'], 'matched')

    def test_outer_conflict_preserves_other_role_but_fails_overall(self):
        result, counts = compare_cases(weight_conflict=True)
        self.assertEqual(counts[('right', 'ped_01')][0], 'ready')
        self.assertEqual(counts[('right', 'ped_02')][0], 'failed')
        self.assertEqual(result['result'], 'failed', result)
        self.assertEqual([item['status'] for item in result['roles']], ['matched', 'failed'])


if __name__ == '__main__':
    unittest.main()
