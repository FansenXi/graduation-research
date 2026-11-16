"""Single-role prefix tests using only synthetic capture bytes and memory ports."""

from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys
import unittest

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
sys.path.insert(0, str(BATCH / 'tests'))
import m05_role_prefix as prefix
from test_m05_episode_audit import FIXTURES, add_second_complete_role, canonical, jsonl, make_bundle
from test_m05_role_assembly import (MemoryPorts, add_external, change_consumption, execute, make_case,
                                    resource_manifest)


def make_view_case(data=None, *, actor='ped_01', boundary=1, assembled=None):
    if assembled is None:
        request, global_ports = make_case(data)
        full = execute(request, global_ports)
    else:
        request, global_ports, full = assembled
    report = full['role_diagnostic']
    assembly_bytes, result_bytes, report_bytes = canonical(request), canonical(full), canonical(report)
    view = {'schema_version': 'b099.role_prefix_view_request.v1', 'pair_id': 'synthetic-pair',
        'plan_sha256': 'd' * 64, 'side': 'left', 'scope': request['scope'], 'actor_id': actor,
        'first_frame': 0, 'last_frame': boundary, 'assembly_request_sha256': sha256(assembly_bytes).hexdigest(),
        'assembly_result_sha256': sha256(result_bytes).hexdigest(),
        'episode_report_sha256': sha256(report_bytes).hexdigest(), 'file_refs_sha256': full['file_refs_sha256'],
        'expected_binding_sha256': full['binding_sha256'], 'challenge': 'c' * 64}
    ports = MemoryPorts(global_ports.registry, global_ports.run_spec, global_ports.manifest, global_ports.files)
    return view, assembly_bytes, result_bytes, report_bytes, ports


def replace_report(case, report):
    view, assembly_bytes, result_bytes, _, ports = case
    full = json.loads(result_bytes)
    full['role_diagnostic'] = report
    report_bytes, result_bytes = canonical(report), canonical(full)
    view['episode_report_sha256'] = sha256(report_bytes).hexdigest()
    view['assembly_result_sha256'] = sha256(result_bytes).hexdigest()
    return view, assembly_bytes, result_bytes, report_bytes, ports


def replace_result(case, full):
    view, assembly_bytes, _, report_bytes, ports = case
    result_bytes = canonical(full)
    view['assembly_result_sha256'] = sha256(result_bytes).hexdigest()
    return view, assembly_bytes, result_bytes, report_bytes, ports


def open_view(case, *, expected='correct'):
    view, assembly_bytes, result_bytes, report_bytes, ports = case
    raw = canonical(view)
    digest = sha256(raw).hexdigest() if expected == 'correct' else expected
    return prefix.open_role_prefix_frames(raw, expected_request_sha256=digest,
        assembly_request_bytes=assembly_bytes, expected_assembly_request_sha256=sha256(assembly_bytes).hexdigest(),
        assembly_result_bytes=result_bytes, expected_assembly_result_sha256=sha256(result_bytes).hexdigest(),
        episode_report_bytes=report_bytes, expected_episode_report_sha256=sha256(report_bytes).hexdigest(),
        ports=ports)


@unittest.skipUnless(all(path.is_file() for path, _ in FIXTURES.values()), 'synthetic role fixtures are unavailable')
class RolePrefixTests(unittest.TestCase):
    def test_target_role_projection_has_tokens_controls_and_scoped_reads(self):
        case = make_view_case()
        ports = case[-1]
        with open_view(case) as view:
            self.assertEqual(view.result, 'ready')
            self.assertEqual(view.actor_id, 'ped_01')
            self.assertEqual(view.session_finish_status, 'complete')
            self.assertEqual(view.supervisor_confirmation, 'unknown')
            self.assertEqual(len(view.frames), 2)
            first, second = view.frames
            self.assertEqual((first['frame'], second['time_ns']), (0, 50_000_000))
            self.assertEqual(first['query']['status'], 'queried')
            self.assertEqual(first['query']['tokens']['status'], 'captured')
            self.assertEqual(first['query']['tokens']['input_ids']['shape'], [1, 2])
            self.assertEqual(second['query']['status'], 'not_queried')
            self.assertIsNone(second['query']['tokens'])
            self.assertIsNone(second['query']['cache_from_frame'])
            self.assertEqual(first['decision']['issued_command']['command_id'], 'shared.command.0')
            self.assertEqual(second['control_readback']['capture']['attributed_command_id'], 'shared.command.0')
            self.assertEqual(second['control_readback']['capture']['command_id_origin'], 'adapter_pending_attribution')
            self.assertEqual(sha256(view.role_subset_bytes).hexdigest(), view.role_subset_sha256)
            self.assertEqual(sha256(view.projection_bytes).hexdigest(), view.projection_sha256)
            subset = json.loads(view.role_subset_bytes)
            projection = json.loads(view.projection_bytes)
            self.assertEqual(projection['role_subset_sha256'], view.role_subset_sha256)
            self.assertEqual(projection['assembly_result_sha256'], view.assembly_result_sha256)
            self.assertEqual(view.assembly_result_sha256, sha256(case[2]).hexdigest())
            self.assertEqual(subset['control_selection']['row_frames'], [0, 1])
            self.assertEqual(subset['control_selection']['source_request_sha256'], view.request_sha256)
            self.assertIsNone(subset['control_selection']['source_session_receipt_sha256'])
            self.assertTrue(all(item['eof_status'] == item['close_status'] == 'complete'
                                for item in view.file_checks))
            self.assertEqual(view.episode_report['roles'][0]['input']['status'], 'unknown')
            self.assertIn('resource_provenance_unavailable', [item['code'] for item in view.issues])
            self.assertNotIn('unclassified_consumption_gap', [item['code'] for item in view.issues])
        self.assertEqual(ports.finish_count, 1)
        self.assertIn(('bind_role', 'ped_01'), ports.calls)
        self.assertNotIn(('bind_role', 'ped_02'), ports.calls)
        self.assertFalse(any(kind == 'role:ped_02' for kind, _ in ports.calls))
        self.assertFalse(any(path and (path.startswith('evaluation/') or path == 'steps.jsonl')
                             for _, path in ports.calls))

    def test_view_is_detached_and_closes_on_context_exit(self):
        case = make_view_case()
        with open_view(case) as view:
            frames = view.frames
            frames[0]['context']['task'] = None
            self.assertIsNotNone(view.frames[0]['context']['task'])
            with self.assertRaises(AttributeError):
                view.result = 'failed'
            with self.assertRaises(AttributeError):
                _ = view._values
            projection_bytes = view.projection_bytes
        self.assertIsInstance(projection_bytes, bytes)
        with self.assertRaises(ValueError):
            _ = view.frames

    def test_invalid_or_missing_request_digest_never_calls_ports(self):
        for expected, status in (('0' * 64, 'failed'), (None, 'unknown')):
            with self.subTest(expected=expected):
                case = make_view_case()
                with open_view(case, expected=expected) as view:
                    self.assertEqual(view.result, status)
                    self.assertIsNone(view.scope)
                    self.assertIsNone(view.actor_id)
                    self.assertIsNone(view.projection_bytes)
                    self.assertEqual(view.frames, [])
                self.assertEqual(case[-1].calls, [])
                self.assertEqual(case[-1].finish_count, 0)

    def test_malformed_view_request_values_return_diagnostics(self):
        base = make_view_case()
        for field in base[0]:
            for value in (None, False, 0, '', [], {}, ['x']):
                with self.subTest(field=field, value=value):
                    ports = MemoryPorts(base[-1].registry, base[-1].run_spec, base[-1].manifest, base[-1].files)
                    case = (deepcopy(base[0]), base[1], base[2], base[3], ports)
                    case[0][field] = deepcopy(value)
                    with open_view(case) as view:
                        self.assertIn(view.result, ('ready', 'failed', 'unknown'))
                        if view.result != 'ready':
                            self.assertIsNone(view.projection_bytes)

    def test_duplicate_json_keys_and_noncanonical_bytes_stop_before_ports(self):
        case = make_view_case()
        for raw in (b'{"schema_version":"b099.role_prefix_view_request.v1","schema_version":"x"}',
                    b'{ "schema_version": "b099.role_prefix_view_request.v1" }'):
            with self.subTest(raw=raw):
                ports = MemoryPorts(case[-1].registry, case[-1].run_spec, case[-1].manifest, case[-1].files)
                with prefix.open_role_prefix_frames(raw, expected_request_sha256=sha256(raw).hexdigest(),
                        assembly_request_bytes=case[1], expected_assembly_request_sha256=sha256(case[1]).hexdigest(),
                        assembly_result_bytes=case[2], expected_assembly_result_sha256=sha256(case[2]).hexdigest(),
                        episode_report_bytes=case[3], expected_episode_report_sha256=sha256(case[3]).hexdigest(),
                        ports=ports) as view:
                    self.assertEqual(view.result, 'failed')
                    self.assertIsNone(view.projection_bytes)
                self.assertEqual(ports.calls, [])

    def test_missing_challenge_allows_local_projection_with_unknown_source(self):
        case = make_view_case()
        case[0]['challenge'] = None
        with open_view(case) as view:
            self.assertEqual(view.result, 'ready')
            self.assertEqual(view.supervisor_confirmation, 'unknown')
            self.assertIn('view_challenge_unavailable', [item['code'] for item in view.issues])
        self.assertEqual(case[-1].finish_count, 1)

    def test_reusing_assembly_challenge_is_rejected_before_reads(self):
        case = make_view_case()
        case[0]['challenge'] = json.loads(case[1])['reader_challenge']
        with open_view(case) as view:
            self.assertEqual(view.result, 'failed')
            self.assertIn('view_challenge_reused', [item['code'] for item in view.issues])
        self.assertEqual(case[-1].calls, [])

    def test_nonblocking_gap_does_not_hide_unexpected_finish_error(self):
        case = make_view_case()
        case[0]['challenge'] = None
        def fail_finish():
            raise RuntimeError('unexpected finish failure')
        case[-1].finish = fail_finish
        with self.assertRaisesRegex(RuntimeError, 'unexpected finish failure'):
            with open_view(case):
                pass

    def test_target_role_is_fixed_per_invocation(self):
        case = make_view_case(actor='ped_02')
        with open_view(case) as view:
            self.assertEqual(view.result, 'ready')
            self.assertEqual(view.actor_id, 'ped_02')
        self.assertIn(('bind_role', 'ped_02'), case[-1].calls)
        self.assertNotIn(('bind_role', 'ped_01'), case[-1].calls)
        self.assertFalse(any(kind == 'role:ped_01' for kind, _ in case[-1].calls))

    def test_episode_summary_exposes_only_the_target_role_and_shared_references(self):
        for actor, other in (('ped_01', 'ped_02'), ('ped_02', 'ped_01')):
            with self.subTest(actor=actor):
                case = make_view_case(actor=actor)
                original = json.loads(case[3])
                self.assertEqual([item['actor_id'] for item in original['roles']], ['ped_01', 'ped_02'])
                with open_view(case) as view:
                    self.assertEqual(view.result, 'ready')
                    summary = view.episode_report
                    self.assertEqual(summary['schema_version'], 'b098.role_episode_summary.v1')
                    self.assertEqual(summary['status'], 'diagnostic_role_episode_summary')
                    self.assertEqual([item['actor_id'] for item in summary['roles']], [actor])
                    self.assertEqual(summary['input_snapshot_sha256'], original['input_snapshot_sha256'])
                    self.assertLess(len(summary['actual_inputs']), len(original['actual_inputs']))
                    encoded = canonical(summary)
                    self.assertNotIn(other.encode(), encoded)
                    self.assertNotIn(sha256(other.encode()).hexdigest().encode(), encoded)
                    self.assertTrue(all(set(item) == {'stage', 'kind', 'code', 'frame', 'field'}
                                        for item in summary['issues']))

    def test_summary_sanitizes_global_and_target_free_text(self):
        case = make_view_case()
        report = json.loads(case[3])
        report['issues'][0]['code'] = 'SYNTHETIC_OTHER_ROLE_SECRET'
        report['unknown'].append('SYNTHETIC_OTHER_ROLE_SECRET')
        report['roles'][0]['input']['unknown'].append('SYNTHETIC_OTHER_ROLE_SECRET')
        case = replace_report(case, report)
        with open_view(case) as view:
            self.assertEqual(view.result, 'ready')
            encoded = canonical(view.episode_report)
            self.assertNotIn(b'SYNTHETIC_OTHER_ROLE_SECRET', encoded)
            self.assertIn('episode_summary_marker_unavailable',
                          [item['code'] for item in view.episode_report['issues']])
            self.assertIn('role_summary_marker_unavailable',
                          [item['code'] for item in view.episode_report['roles'][0]['input']['issues']])

    def test_target_report_preserves_mismatch_and_gap_together(self):
        data = add_second_complete_role(make_bundle())
        actor = next(item for item in data['actual_spec']['scene']['actors'] if item['actor_id'] == 'ped_01')
        actor['behavior']['pure_visual_model']['camera']['width'] = 800
        data['registry']['run_spec'] = deepcopy(data['actual_spec'])
        data['registry']['run_spec_sha256'] = sha256(canonical(data['actual_spec'])).hexdigest()
        case = make_view_case(data)
        report = json.loads(case[3])
        report['roles'][0]['input']['issues'].append({'stage': 'role_input', 'kind': 'gap',
            'code': 'synthetic_unavailable', 'actor_id': 'ped_01', 'frame': 0, 'field': None,
            'command_id_origin': None})
        case = replace_report(case, report)
        with open_view(case) as view:
            self.assertEqual(view.result, 'failed')
            self.assertIsNone(view.projection_bytes)
            self.assertTrue({'role_report_gap', 'role_report_mismatch'} <= {item['code'] for item in view.issues})
            summary = view.episode_report
            issues = summary['roles'][0]['input']['issues']
            self.assertTrue({'role_report_gap', 'role_report_mismatch'} <= {item['code'] for item in issues})
            self.assertNotIn('ped_02', canonical(summary).decode())
        self.assertEqual(case[-1].calls, [])

    def test_outer_conflict_preserves_target_and_global_gaps(self):
        data = add_second_complete_role(make_bundle())
        request, ports = make_case(data)
        manifest = resource_manifest(request, data)
        actor = next(item for item in manifest['actors'] if item['actor_id'] == 'ped_01')
        next(item for item in actor['files'] if item['kind'] == 'model_weight')['sha256'] = 'f' * 64
        add_external(request, ports, 'resource_manifest_ref', manifest)
        full = execute(request, ports)
        full['issues'].append({'stage': 'source_resources', 'kind': 'gap', 'code': 'synthetic_target_gap',
                               'actor_id': 'ped_01', 'frame': 0})
        full['issues'].append({'stage': 'source_resources', 'kind': 'gap', 'code': 'SYNTHETIC_OTHER_ROLE',
                               'actor_id': 'ped_02', 'frame': 0})
        case = make_view_case(assembled=(request, ports, full))
        with open_view(case) as view:
            self.assertEqual(view.result, 'failed')
            self.assertIsNone(view.projection_bytes)
            codes = [item['code'] for item in view.issues]
            self.assertIn('assembly_role_mismatch', codes)
            self.assertIn('assembly_role_gap', codes)
            self.assertIn('assembly_global_gap', codes)
            self.assertNotIn(b'SYNTHETIC_OTHER_ROLE', canonical(view.issues))
            self.assertEqual([item['actor_id'] for item in view.episode_report['roles']], ['ped_01'])
        self.assertEqual(case[-1].calls, [])

    def test_unregistered_control_capture_never_reaches_a_view(self):
        data = add_second_complete_role(make_bundle())
        path = 'control/readbacks.jsonl'
        rows = [json.loads(line) for line in data['files'][path].splitlines()]
        row = next(item for item in rows if item['capture']['actor_id'] == 'ped_01'
                   and item['capture']['frame'] == 1)
        row['capture']['foreign_role_payload'] = {'actor_id': 'ped_02', 'secret': 'SYNTHETIC_OTHER_ROLE'}
        data['files'][path] = jsonl(rows)
        case = make_view_case(data)
        with open_view(case) as view:
            self.assertEqual(view.result, 'unknown')
            self.assertEqual(view.frames, [])
            self.assertIsNone(view.projection_bytes)
            self.assertIn('unregistered_projection_field', [item['code'] for item in view.issues])
            self.assertNotIn(b'SYNTHETIC_OTHER_ROLE', canonical(view.episode_report))
        self.assertEqual(case[-1].finish_count, 1)
        self.assertFalse(any(kind == 'role:ped_02' for kind, _ in case[-1].calls))

    def test_unregistered_generation_metadata_never_reaches_a_view(self):
        data = add_second_complete_role(make_bundle())
        change_consumption(data, 'ped_01', lambda value: value['generation'].update(
            foreign_role_payload={'actor_id': 'ped_02', 'secret': 'SYNTHETIC_OTHER_ROLE'}))
        case = make_view_case(data)
        with open_view(case) as view:
            self.assertEqual(view.result, 'unknown')
            self.assertEqual(view.frames, [])
            self.assertIsNone(view.projection_bytes)
            self.assertIn('unregistered_projection_field', [item['code'] for item in view.issues])
        self.assertEqual(case[-1].finish_count, 1)

    def test_unregistered_nested_projection_fields_are_rejected(self):
        with open_view(make_view_case()) as view:
            frames = view.frames
        paths = [
            (0, ('context', 'own_feedback')), (0, ('context', 'own_feedback', 'own_state')),
            (0, ('context', 'task')), (0, ('context', 'task', 'final_goal')),
            (0, ('context', 'task', 'final_goal', 'region')), (0, ('context', 'active_intent')),
            (0, ('context', 'active_intent', 'intent')), (0, ('context', 'scheduler_snapshot')),
            (0, ('decision', 'proposed_intent')), (0, ('decision', 'proposed_intent', 'goal_snapshot')),
            (0, ('decision', 'scheduler_after', 'pending_intents', 0)),
            (0, ('decision', 'scheduler_after', 'pending_intents', 0, 'intent')),
            (0, ('decision', 'issued_command')), (0, ('decision', 'issued_command', 'control_values')),
            (0, ('decision', 'issued_command', 'control_values', 'speed_mps')),
            (1, ('control_readback',)), (1, ('control_readback', 'capture')),
            (1, ('control_readback', 'capture', 'control_values')),
            (1, ('control_readback', 'capture', 'conversion')),
            (1, ('control_readback', 'comparison')), (1, ('control_readback', 'comparison', 'fields')),
            (0, ('query',)), (0, ('query', 'generation')), (0, ('query', 'generation', 'preprocessing')),
            (0, ('query', 'images', 0)), (0, ('query', 'tensor')),
            (0, ('query', 'tokens')), (0, ('query', 'tokens', 'input_ids')),
        ]
        for frame, path in paths:
            with self.subTest(path=path):
                row = deepcopy(frames[frame])
                target = row
                for part in path:
                    target = target[part]
                target['foreign_role_payload'] = {'actor_id': 'ped_02', 'secret': 'SYNTHETIC_OTHER_ROLE'}
                with self.assertRaises(prefix.assembly._Evidence) as caught:
                    prefix._projection_frame(row, 'ped_01', 'episode')
                self.assertEqual((caught.exception.kind, caught.exception.code),
                                 ('gap', 'unregistered_projection_field'))

    def test_projection_rejects_cross_role_identity_and_free_form_reason(self):
        with open_view(make_view_case()) as view:
            first, second = view.frames
        first['context']['task']['final_goal']['owner_actor_id'] = 'ped_02'
        with self.assertRaises(prefix.assembly._Evidence) as caught:
            prefix._projection_frame(first, 'ped_01', 'episode')
        self.assertEqual((caught.exception.kind, caught.exception.code),
                         ('mismatch', 'projection_role_identity_differs'))
        second['control_readback']['capture']['reason'] = 'SYNTHETIC_OTHER_ROLE'
        with self.assertRaises(prefix.assembly._Evidence) as caught:
            prefix._projection_frame(second, 'ped_01', 'episode')
        self.assertEqual((caught.exception.kind, caught.exception.code),
                         ('gap', 'projection_reason_unavailable'))

    def test_registered_plan_and_optional_command_details_are_allowed(self):
        with open_view(make_view_case()) as view:
            row = view.frames[0]
        intent_id = row['context']['active_intent']['intent']['intent_id']
        row['context']['active_plan'] = {'actor_id': 'ped_01', 'plan_id': 'ped_01.plan.0',
            'intent_id': intent_id, 'frame_id': 'road_s_l_right_v1', 'generated_frame': 0,
            'valid_from_frame': 1, 'valid_until_frame': 2, 'phase': 'MOVE', 'samples': [
                {'frame': 1, 'position_sl_m': [18.0, 2.7], 'speed_mps': 0.2, 'heading_rad': 0.0,
                 'walker_command_speed_mps': None}], 'evidence': {}}
        row['context']['own_feedback']['tracking_error'] = {'speed_mps': 0.1}
        command = row['decision']['issued_command']
        command['plan_id'] = 'ped_01.plan.0'
        command['saturation'] = {'reference_speed_mps': 0.2, 'reference_heading_rad': 0.0,
                                 'rate_limited': False}
        prefix._projection_frame(row, 'ped_01', 'episode')
        for path in (('context', 'active_plan', 'evidence'), ('decision', 'issued_command', 'saturation')):
            with self.subTest(path=path):
                altered = deepcopy(row)
                target = altered
                for part in path:
                    target = target[part]
                target['foreign_role_payload'] = {'actor_id': 'ped_02'}
                with self.assertRaises(prefix.assembly._Evidence) as caught:
                    prefix._projection_frame(altered, 'ped_01', 'episode')
                self.assertEqual((caught.exception.kind, caught.exception.code),
                                 ('gap', 'unregistered_projection_field'))

    def test_malformed_nested_values_return_diagnostics(self):
        with open_view(make_view_case()) as view:
            frames = view.frames
        paths = [(0, ('context', 'own_feedback', 'own_state', 'position_sl_m')),
                 (0, ('context', 'task', 'final_goal', 'owner_actor_id')),
                 (0, ('context', 'scheduler_snapshot', 'pending_intents')),
                 (0, ('decision', 'issued_command', 'control_values', 'speed_mps')),
                 (1, ('control_readback', 'capture', 'conversion')),
                 (0, ('query', 'generation', 'preprocessing')),
                 (0, ('query', 'tokens', 'input_ids', 'shape'))]
        for frame, path in paths:
            for value in (None, False, 0, '', [], {}, ['x']):
                with self.subTest(path=path, value=value):
                    row = deepcopy(frames[frame])
                    target = row
                    for part in path[:-1]:
                        target = target[part]
                    target[path[-1]] = deepcopy(value)
                    try:
                        prefix._projection_frame(row, 'ped_01', 'episode')
                    except prefix.assembly._Evidence:
                        pass

    def test_unlocalized_inner_failure_cannot_become_ready(self):
        case = make_view_case()
        report = json.loads(case[3])
        report['result'] = 'failed'
        case = replace_report(case, report)
        with open_view(case) as view:
            self.assertEqual(view.result, 'failed')
            self.assertIn('assembly_result_state_differs', [item['code'] for item in view.issues])
        self.assertEqual(case[-1].calls, [])

    def test_one_frame_projection_still_reads_complete_role_files(self):
        case = make_view_case(boundary=0)
        with open_view(case) as view:
            self.assertEqual(view.result, 'ready')
            self.assertEqual(len(view.frames), 1)
            self.assertEqual(view.frames[0]['control_readback']['capture']['status'], 'not_applicable')
            self.assertEqual(view.frames[0]['decision']['issued_command']['apply_frame'], 1)
        self.assertTrue(any(path and path.endswith('/after.jsonl') for _, path in case[-1].calls))

    def test_frame_seal_boundary_gap_stops_before_reads(self):
        case = make_view_case(boundary=2)
        with open_view(case) as view:
            self.assertEqual(view.result, 'unknown')
            self.assertIn('boundary_outside_frame_seal', [item['code'] for item in view.issues])
            self.assertIsNone(view.projection_bytes)
        self.assertEqual(case[-1].calls, [])

    def test_scope_and_report_binding_fail_before_reads(self):
        for kind in ('scope', 'report_snapshot'):
            with self.subTest(kind=kind):
                case = make_view_case()
                view, assembly_bytes, _, report_bytes, ports = case
                if kind == 'scope':
                    view['scope'] = dict(view['scope'], episode_attempt_id='other-attempt')
                else:
                    report = json.loads(report_bytes)
                    report['input_snapshot_sha256'] = '0' * 64
                    case = replace_report(case, report)
                with open_view(case) as result:
                    self.assertEqual(result.result, 'failed')
                    self.assertIsNone(result.projection_bytes)
                self.assertEqual(ports.calls, [])

    def test_reconstructed_metrics_must_match_same_role_report(self):
        case = make_view_case()
        view, assembly_bytes, _, report_bytes, ports = case
        report = json.loads(report_bytes)
        report['roles'][0]['input']['metrics']['queries'] += 1
        case = replace_report(case, report)
        with open_view(case) as result:
            self.assertEqual(result.result, 'failed')
            self.assertIn('role_report_reconstruction_differs', [item['code'] for item in result.issues])
            self.assertIsNone(result.projection_bytes)
        self.assertEqual(ports.finish_count, 1)

    def test_boolean_frames_are_not_accepted_as_integers(self):
        for case in ('consumption_frame', 'image_frame', 'query_frame'):
            with self.subTest(case=case):
                data = add_second_complete_role(make_bundle())
                if case == 'consumption_frame':
                    change_consumption(data, 'ped_01', lambda value: value.update(frame=False))
                elif case == 'image_frame':
                    change_consumption(data, 'ped_01', lambda value: value['images'][1].update(capture_frame=False))
                else:
                    name = data['prefix'] + 'after.jsonl'
                    rows = [json.loads(line) for line in data['files'][name].splitlines()]
                    rows[0]['decision']['policy_evidence']['query_frame'] = False
                    data['files'][name] = jsonl(rows)
                view_case = make_view_case(data)
                with open_view(view_case) as view:
                    self.assertEqual(view.result, 'failed')
                    self.assertIn({'consumption_frame': 'assembly_role_mismatch',
                                   'image_frame': 'invalid_consumed_image',
                                   'query_frame': 'invalid_query_frame'}[case], [item['code'] for item in view.issues])

    def test_missing_role_file_and_stream_failures_do_not_create_projection(self):
        for kind in ('missing', 'read_and_close', 'truncate', 'close'):
            with self.subTest(kind=kind):
                case = make_view_case()
                ports = case[-1]
                path = 'roles/' + sha256(b'ped_01').hexdigest() + '/sensors.jsonl'
                if kind == 'missing':
                    del ports.files[path]
                else:
                    ports.failures[path] = kind
                with open_view(case) as view:
                    self.assertEqual(view.result, 'failed' if kind == 'truncate' else 'unknown')
                    self.assertIsNone(view.projection_bytes)
                    if kind == 'read_and_close':
                        codes = [item['code'] for item in view.issues]
                        self.assertIn('reader_stream_failed', codes)
                        self.assertIn('reader_close_failed', codes)
                self.assertEqual(ports.finish_count, 1)

    def test_finish_failure_preserves_primary_and_blocks_projection(self):
        case = make_view_case()
        ports = case[-1]
        def fail_finish():
            raise OSError('synthetic finish failure')
        ports.finish = fail_finish
        with open_view(case) as view:
            self.assertEqual(view.result, 'unknown')
            self.assertEqual(view.session_finish_status, 'failed')
            self.assertIsNone(view.projection_bytes)
            self.assertIn('reader_session_close_failed', [item['code'] for item in view.issues])

    def test_unexpected_primary_survives_unexpected_finish_failure(self):
        case = make_view_case()
        ports = case[-1]
        def fail_open(_ref):
            raise RuntimeError('primary synthetic failure')
        def fail_finish():
            raise RuntimeError('secondary synthetic failure')
        ports.open_trace_run_spec, ports.finish = fail_open, fail_finish
        with self.assertRaisesRegex(RuntimeError, 'primary synthetic failure') as caught:
            with open_view(case):
                pass
        self.assertTrue(any('reader finish also failed' in note for note in getattr(caught.exception, '__notes__', [])))

    def test_source_receipt_replay_is_rejected_and_self_report_stays_unknown(self):
        for stale in (False, True):
            with self.subTest(stale=stale):
                case = make_view_case()
                view_request, assembly_bytes, _, _, ports = case
                ports.request = json.loads(assembly_bytes)
                ports.request['reader_challenge'] = view_request['challenge']
                ports.request_sha = sha256(canonical(view_request)).hexdigest()
                ports.generate_receipt = ports.confirm = True
                if stale:
                    ports.receipt_mutator = lambda value: value.update(reader_challenge='a' * 64)
                with open_view(case) as view:
                    if stale:
                        self.assertEqual(view.result, 'failed')
                        self.assertIn('reader_session_binding_differs', [item['code'] for item in view.issues])
                    else:
                        self.assertEqual(view.result, 'ready')
                        self.assertEqual(view.supervisor_confirmation, 'unknown')
                        self.assertIn('supervisor_channel_authentication_unavailable',
                                      [item['code'] for item in view.issues])

    def test_session_receipt_file_identity_type_and_eof_are_checked(self):
        for case in ('identity', 'hardlink', 'directory', 'eof'):
            with self.subTest(case=case):
                view_case = make_view_case()
                view_request, assembly_bytes, _, _, ports = view_case
                ports.request = json.loads(assembly_bytes)
                ports.request['reader_challenge'] = view_request['challenge']
                ports.request_sha = sha256(canonical(view_request)).hexdigest()
                ports.generate_receipt = True
                def alter(receipt):
                    item = next(row for row in receipt['files'] if row['root'] == 'trace')
                    if case == 'identity':
                        item['file_identity_before'] = item['file_identity_after'] = {
                            'kind': 'posix_dev_ino', 'device': 1, 'file': 999}
                    elif case in ('hardlink', 'directory'):
                        field, value = ('nlink', 2) if case == 'hardlink' else ('mode', 0o040755)
                        item['metadata_before'][field] = item['metadata_after'][field] = value
                    else:
                        item['eof'] = False
                ports.receipt_mutator = alter
                with open_view(view_case) as view:
                    self.assertEqual(view.result, 'unknown' if case == 'eof' else 'failed')
                    self.assertIsNone(view.projection_bytes)
                    expected = {'identity': 'run_spec_reader_identity_differs',
                                'hardlink': 'reader_file_type_or_links_differ',
                                'directory': 'reader_file_type_or_links_differ',
                                'eof': 'reader_file_eof_unavailable'}[case]
                    self.assertIn(expected, [item['code'] for item in view.issues])

    def test_camera_conflict_in_global_report_blocks_target_only(self):
        data = add_second_complete_role(make_bundle())
        actor = next(item for item in data['actual_spec']['scene']['actors'] if item['actor_id'] == 'ped_01')
        actor['behavior']['pure_visual_model']['camera']['width'] = 800
        data['registry']['run_spec'] = deepcopy(data['actual_spec'])
        data['registry']['run_spec_sha256'] = sha256(canonical(data['actual_spec'])).hexdigest()
        bad = make_view_case(deepcopy(data), actor='ped_01')
        with open_view(bad) as view:
            self.assertEqual(view.result, 'failed')
            self.assertIn('role_report_mismatch', [item['code'] for item in view.issues])
        self.assertEqual(bad[-1].calls, [])
        other = make_view_case(deepcopy(data), actor='ped_02')
        with open_view(other) as view:
            self.assertEqual(view.result, 'ready')
            self.assertEqual(view.episode_report['result'], 'failed')

    def test_outer_resource_conflicts_are_attributed_to_the_role(self):
        for conflict_actor in ('ped_01', 'ped_02', 'both'):
            with self.subTest(conflict_actor=conflict_actor):
                data = add_second_complete_role(make_bundle())
                request, ports = make_case(data)
                manifest = resource_manifest(request, data)
                for actor in manifest['actors']:
                    if conflict_actor in (actor['actor_id'], 'both'):
                        weight = next(item for item in actor['files'] if item['kind'] == 'model_weight')
                        weight['sha256'] = 'f' * 64
                add_external(request, ports, 'resource_manifest_ref', manifest)
                full = execute(request, ports)
                self.assertEqual(full['result'], 'failed')
                self.assertEqual(full['role_diagnostic']['result'], 'unknown')
                self.assertTrue(any(item['code'] == 'role_weight_digest_differs' and item['kind'] == 'mismatch'
                                    for item in full['issues']))
                for actor in ('ped_01', 'ped_02'):
                    case = make_view_case(actor=actor, assembled=(request, ports, full))
                    with open_view(case) as view:
                        if conflict_actor in (actor, 'both'):
                            self.assertEqual(view.result, 'failed')
                            self.assertIn('assembly_role_mismatch', [item['code'] for item in view.issues])
                            self.assertIsNone(view.projection_bytes)
                            self.assertEqual(case[-1].calls, [])
                        else:
                            self.assertEqual(view.result, 'ready')
                            self.assertEqual(view.assembly_result_sha256, sha256(case[2]).hexdigest())

    def test_outer_global_reader_conflict_blocks_every_role(self):
        data = add_second_complete_role(make_bundle())
        request, ports = make_case(data)
        ports.generate_receipt = True
        def alter(receipt):
            item = next(row for row in receipt['files'] if row['root'] == 'trace')
            item['file_identity_after']['file'] = 999
        ports.receipt_mutator = alter
        full = execute(request, ports)
        self.assertEqual(full['result'], 'failed')
        self.assertEqual(full['role_diagnostic']['result'], 'unknown')
        for actor in ('ped_01', 'ped_02'):
            case = make_view_case(actor=actor, assembled=(request, ports, full))
            with open_view(case) as view:
                self.assertEqual(view.result, 'failed')
                self.assertIn('assembly_global_mismatch', [item['code'] for item in view.issues])
                self.assertIsNone(view.projection_bytes)
            self.assertEqual(case[-1].calls, [])

    def test_outer_unlocalized_failure_and_inconsistent_state_stop_before_reads(self):
        for kind, code in (('failed_without_issue', 'assembly_unlocalized_failure'),
                           ('unknown_with_mismatch', 'assembly_result_state_differs'),
                           ('unregistered_actor', 'assembly_issue_actor_not_registered')):
            with self.subTest(kind=kind):
                case = make_view_case()
                full = json.loads(case[2])
                if kind == 'failed_without_issue':
                    full['result'] = 'failed'
                else:
                    full['issues'].append({'stage': 'source_resources', 'kind': 'mismatch',
                        'code': 'synthetic_conflict', 'actor_id': 'intruder' if kind == 'unregistered_actor'
                        else 'ped_02', 'frame': None})
                case = replace_result(case, full)
                with open_view(case) as view:
                    self.assertEqual(view.result, 'failed')
                    self.assertIn(code, [item['code'] for item in view.issues])
                    self.assertIsNone(view.projection_bytes)
                self.assertEqual(case[-1].calls, [])

    def test_outer_actor_check_cannot_hide_target_conflict(self):
        for actor in ('ped_01', 'ped_02'):
            case = make_view_case(actor=actor)
            full = json.loads(case[2])
            full['result'] = 'failed'
            full['checks']['source_resources']['status'] = 'different'
            full['checks']['source_resources']['actors'][1]['status'] = 'different'
            case = replace_result(case, full)
            with open_view(case) as view:
                self.assertEqual(view.result, 'failed' if actor == 'ped_02' else 'ready')
                if actor == 'ped_02':
                    self.assertIn('assembly_role_mismatch', [item['code'] for item in view.issues])
            if actor == 'ped_02':
                self.assertEqual(case[-1].calls, [])

    def test_outer_result_accepts_additional_bound_fields(self):
        case = make_view_case()
        full = json.loads(case[2])
        full['additional_diagnostic'] = {'synthetic': True}
        full['checks']['additional_check'] = {'status': 'unknown'}
        case = replace_result(case, full)
        with open_view(case) as view:
            self.assertEqual(view.result, 'ready')

    def test_outer_result_hash_and_embedded_report_binding_are_checked(self):
        for kind, code in (('external_digest', 'assembly_result_digest_differs'),
                           ('request_digest', 'view_assembly_result_binding_differs'),
                           ('embedded_report', 'assembly_episode_report_differs')):
            with self.subTest(kind=kind):
                case = make_view_case()
                view, assembly_bytes, result_bytes, report_bytes, ports = case
                if kind == 'request_digest':
                    view['assembly_result_sha256'] = '0' * 64
                if kind == 'embedded_report':
                    full = json.loads(result_bytes)
                    full['role_diagnostic']['input_snapshot_sha256'] = '0' * 64
                    case = replace_result(case, full)
                    view, assembly_bytes, result_bytes, report_bytes, ports = case
                raw = canonical(view)
                digest = '0' * 64 if kind == 'external_digest' else sha256(result_bytes).hexdigest()
                with prefix.open_role_prefix_frames(raw, expected_request_sha256=sha256(raw).hexdigest(),
                        assembly_request_bytes=assembly_bytes,
                        expected_assembly_request_sha256=sha256(assembly_bytes).hexdigest(),
                        assembly_result_bytes=result_bytes, expected_assembly_result_sha256=digest,
                        episode_report_bytes=report_bytes,
                        expected_episode_report_sha256=sha256(report_bytes).hexdigest(), ports=ports) as result:
                    self.assertEqual(result.result, 'failed')
                    self.assertIn(code, [item['code'] for item in result.issues])
                    self.assertIsNone(result.projection_bytes)
                self.assertEqual(ports.calls, [])

    def test_cross_role_artifact_reference_is_never_opened(self):
        data = add_second_complete_role(make_bundle())
        name = data['prefix'] + 'after.jsonl'
        rows = [json.loads(line) for line in data['files'][name].splitlines()]
        other = 'roles/' + sha256(b'ped_02').hexdigest() + '/consumption/0.json'
        rows[0]['consumed_evidence_ref']['relative_path'] = other
        rows[0]['decision']['policy_evidence']['consumed_evidence_ref']['relative_path'] = other
        data['files'][name] = jsonl(rows)
        case = make_view_case(data)
        view_request, assembly_bytes, _, report_bytes, ports = case
        report = json.loads(report_bytes)
        report['roles'][0]['input']['status'] = 'unknown'
        report['roles'][0]['input']['issues'] = []
        report['result'] = 'unknown'
        case = replace_report(case, report)
        full = json.loads(case[2])
        full['result'] = 'unknown'
        full['issues'] = [item for item in full['issues'] if item['kind'] != 'mismatch']
        for check in full['checks'].values():
            if check['status'] == 'different':
                check['status'] = 'unknown'
            for group in ('roles', 'actors'):
                for item in check.get(group, []):
                    if item['status'] == 'different':
                        item['status'] = 'unknown'
        case = replace_result(case, full)
        with open_view(case) as view:
            self.assertEqual(view.result, 'failed')
            self.assertIn('role_artifact_outside_permission', [item['code'] for item in view.issues])
        self.assertNotIn(('role:ped_01', other), ports.calls)
        self.assertFalse(any(kind == 'role:ped_02' for kind, _ in ports.calls))

    def test_input_tokens_are_hashed_and_generated_tokens_are_excluded(self):
        summaries = []
        for case in ('baseline', 'input_change', 'mask_change', 'output_change', 'unavailable'):
            data = add_second_complete_role(make_bundle())
            if case == 'input_change':
                change_consumption(data, 'ped_01', lambda value: value['token_capture']['input_ids'][0].__setitem__(0, 99))
            elif case == 'mask_change':
                change_consumption(data, 'ped_01', lambda value: value['token_capture']['attention_mask'][0].__setitem__(0, 0))
            elif case == 'output_change':
                change_consumption(data, 'ped_01', lambda value: value['token_capture']['generated_token_ids'][0].__setitem__(0, 99))
            elif case == 'unavailable':
                change_consumption(data, 'ped_01', lambda value: value.update(token_status='unknown', token_capture=None))
            view_case = make_view_case(data)
            with open_view(view_case) as view:
                self.assertEqual(view.result, 'ready')
                summaries.append(view.frames[0]['query']['tokens'])
        self.assertNotEqual(summaries[0]['input_ids']['sha256'], summaries[1]['input_ids']['sha256'])
        self.assertNotEqual(summaries[0]['attention_mask']['sha256'], summaries[2]['attention_mask']['sha256'])
        self.assertEqual(summaries[0], summaries[3])
        self.assertEqual(summaries[4], {'status': 'unknown', 'input_ids': None, 'attention_mask': None})

    def test_consumption_gaps_do_not_hide_required_input_uncertainty(self):
        for gap, code in (('image arrival is missing or mismatched', 'image_arrival_binding_unavailable'),
                          ('unrecognized input capture gap', 'unclassified_consumption_gap')):
            with self.subTest(gap=gap):
                data = add_second_complete_role(make_bundle())
                change_consumption(data, 'ped_01', lambda value: value['capture_gaps'].append(gap))
                case = make_view_case(data)
                with open_view(case) as view:
                    self.assertEqual(view.result, 'ready')
                    self.assertIn(code, [item['code'] for item in view.issues])

    def test_legacy_queries_keep_actual_request_unknown(self):
        for mode in ('historical_none', 'historical_recent'):
            with self.subTest(mode=mode):
                case = make_view_case(make_bundle(mode))
                with open_view(case) as view:
                    self.assertEqual(view.result, 'ready')
                    self.assertIsNone(view.frames[0]['query']['request_sha256'])
                    self.assertIn('actual_request_unavailable', [item['code'] for item in view.issues])


if __name__ == '__main__':
    unittest.main()
