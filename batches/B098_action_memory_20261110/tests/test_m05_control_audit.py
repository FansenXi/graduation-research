"""Exercise independent role-local control readback reconstruction."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
import m05_control_audit as audit


def typed(value):
    if isinstance(value, list):
        return {'type': 'vector', 'length': len(value), 'items': [typed(item) for item in value]}
    return {'type': 'bool' if type(value) is bool else 'int' if type(value) is int else 'float', 'value': value}


def fixture():
    actor, episode = 'p', 'e'
    control = {'speed_mps': 1.0, 'heading_rad': 0.0, 'direction_sl': [1.0, 0.0], 'jump': False}
    feedback_control = dict(control, heading_rad=2 * math.pi)
    actual = {'speed_mps': 1.0, 'direction_sl': [1.0, 0.0],
              'direction_world_xyz': [1.0, 0.0, 0.0], 'jump': False}
    def fields(values):
        return {key: typed(value) for key, value in values.items()}
    command = {'actor_id': actor, 'command_id': 'command_0', 'intent_id': 'intent_0',
               'issued_frame': 0, 'apply_frame': 1, 'valid_through_frame': 1,
               'control_type': 'walker', 'control_values': fields(control)}
    before, after, readbacks = [], [], []
    for frame in (0, 1):
        common = {'actor_id': actor, 'episode_id': episode, 'frame': frame, 'native_frame': 500 + frame}
        feedback = {'actor_id': actor, 'frame': frame, 'applied_command_id': 'command_0' if frame else None,
                    'control_readback': fields(feedback_control) if frame else {}}
        before.append(dict(common, schema_version='before_decision_capture.v1',
                           context={'own_feedback': feedback, 'applied_intent_id': 'intent_0' if frame else None}))
        after.append(dict(common, schema_version='after_decision_capture.v1',
                          issued_command=deepcopy(command) if not frame else None,
                          submission_status='accepted' if not frame else 'not_applicable'))
        capture = dict(common, schema_version='control_readback_capture.v1',
                       status='available' if frame else 'not_applicable', reason=None,
                       attributed_command_id='command_0' if frame else None,
                       command_id_origin='adapter_pending_attribution' if frame else 'unknown',
                       control_type='walker' if frame else None, control_values=fields(actual) if frame else None,
                       conversion={'frame_id': 'road_s_l_right_v1', 'axis_s_world_xy': [1.0, 0.0],
                                   'axis_l_world_xy': [0.0, 1.0]} if frame else None)
        comparison = {'status': 'matched', 'fields': {'speed_mps': 'matched', 'heading_rad': 'matched_periodic_derived',
                                                       'direction_sl': 'matched', 'jump': 'matched'}} if frame else {
                                                           'status': 'not_applicable', 'fields': {}}
        readbacks.append({'capture': capture, 'comparison': comparison})
    return actor, episode, before, after, readbacks


class ControlAuditTests(unittest.TestCase):
    def test_periodic_heading_and_pending_attribution_are_separate(self):
        result = audit.audit_role_control_rows(*fixture())
        self.assertEqual((result['result'], result['observed_frames'], result['observed_readbacks']), ('passed', 2, 1))
        self.assertEqual(result['command_id_origins']['adapter_pending_attribution'], 1)
        self.assertIn('backend_independent_command_identity', result['unknown'])
        self.assertIn('external_control_evidence_authentication', result['unknown'])
        self.assertFalse(result['formal_episode_complete'])

    def test_rotated_world_axes_project_to_the_recorded_road_direction(self):
        actor, episode, before, after, readbacks = fixture()
        readbacks[1]['capture']['conversion'].update(axis_s_world_xy=[0.0, 1.0], axis_l_world_xy=[-1.0, 0.0])
        readbacks[1]['capture']['control_values']['direction_world_xyz'] = typed([0.0, 1.0, 0.0])
        result = audit.audit_role_control_rows(actor, episode, before, after, readbacks)
        self.assertEqual(result['result'], 'passed')
        self.assertIn('road_axes_bound_to_frozen_scene', result['unknown'])

    def test_each_control_comparison_uses_its_own_tolerance(self):
        args = fixture()
        args[4][1]['capture']['control_values']['speed_mps'] = typed(1.000009)
        args[2][1]['context']['own_feedback']['control_readback']['speed_mps'] = typed(1.000018)
        self.assertEqual(audit.audit_role_control_rows(*args)['result'], 'passed')

    def test_heading_comparison_uses_recorded_road_direction(self):
        args = fixture()
        args[4][1]['capture']['control_values']['direction_sl'] = typed([1.0, 0.000008])
        args[4][1]['capture']['control_values']['direction_world_xyz'] = typed([1.0, 0.000008, 0.0])
        args[2][1]['context']['own_feedback']['control_readback']['direction_sl'] = typed([1.0, 0.000008])
        args[2][1]['context']['own_feedback']['control_readback']['heading_rad'] = typed(0.000016)
        self.assertEqual(audit.audit_role_control_rows(*args)['result'], 'passed')

    def test_unavailable_readback_preserves_direct_heading_evidence(self):
        for heading, error in ((0.000019, audit.ControlGap), (1.0, audit.ControlMismatch)):
            with self.subTest(heading=heading):
                args = fixture()
                args[4][1]['capture']['status'] = 'unavailable'
                args[2][1]['context']['own_feedback']['control_readback']['heading_rad'] = typed(heading)
                with self.assertRaises(error):
                    audit.audit_role_control_rows(*args)

    def test_backend_identifier_is_counted_but_not_externally_authenticated(self):
        args = fixture()
        args[4][1]['capture']['command_id_origin'] = 'backend_independent_id'
        result = audit.audit_role_control_rows(*args)
        self.assertEqual(result['command_id_origins']['backend_independent_id'], 1)
        self.assertIn('external_control_evidence_authentication', result['unknown'])

    def test_missing_control_stream_or_command_is_unknown(self):
        for mutation in ('missing_row', 'missing_command', 'unknown_submission', 'unavailable_readback',
                         'missing_readback_status', 'missing_comparison', 'unavailable_initial_readback', 'unknown_origin',
                         'missing_before_actor', 'missing_initial_control_type', 'missing_capture_reason', 'missing_typed_value'):
            with self.subTest(mutation=mutation):
                args = fixture()
                if mutation == 'missing_row': args[4].pop()
                elif mutation == 'missing_command': args[3][0]['issued_command'] = None
                elif mutation == 'unknown_submission': args[3][0]['submission_status'] = 'unknown'
                elif mutation == 'unavailable_readback': args[4][1]['capture']['status'] = 'unavailable'
                elif mutation == 'missing_readback_status': del args[4][1]['capture']['status']
                elif mutation == 'missing_comparison': del args[4][1]['comparison']['fields']
                elif mutation == 'unavailable_initial_readback': args[4][0]['capture']['status'] = 'unavailable'
                elif mutation == 'missing_before_actor': del args[2][1]['actor_id']
                elif mutation == 'missing_initial_control_type': del args[4][0]['capture']['control_type']
                elif mutation == 'missing_capture_reason': del args[4][1]['capture']['reason']
                elif mutation == 'missing_typed_value': del args[3][0]['issued_command']['control_values']['speed_mps']['value']
                else: args[4][1]['capture']['command_id_origin'] = 'unknown'
                with self.assertRaises(audit.ControlGap):
                    audit.audit_role_control_rows(*args)

    def test_identity_timing_and_command_links_are_independently_checked(self):
        for mutation in ('foreign_actor', 'wrong_episode', 'duplicate_frame', 'wrong_native', 'wrong_command',
                         'wrong_intent', 'wrong_apply_frame', 'boolean_apply_frame', 'boolean_feedback_frame', 'nonempty_initial'):
            with self.subTest(mutation=mutation):
                args = fixture()
                if mutation == 'foreign_actor': args[4][1]['capture']['actor_id'] = 'other'
                elif mutation == 'wrong_episode': args[4][1]['capture']['episode_id'] = 'other'
                elif mutation == 'duplicate_frame': args[4][1]['capture']['frame'] = 0
                elif mutation == 'wrong_native': args[4][1]['capture']['native_frame'] = 502
                elif mutation == 'wrong_command': args[4][1]['capture']['attributed_command_id'] = 'other'
                elif mutation == 'wrong_intent': args[2][1]['context']['applied_intent_id'] = 'other'
                elif mutation == 'wrong_apply_frame': args[3][0]['issued_command']['apply_frame'] = 2
                elif mutation == 'boolean_apply_frame': args[3][0]['issued_command']['apply_frame'] = True
                elif mutation == 'boolean_feedback_frame': args[2][1]['context']['own_feedback']['frame'] = True
                else: args[4][0]['capture']['attributed_command_id'] = 'command_0'
                with self.assertRaises(audit.ControlMismatch):
                    audit.audit_role_control_rows(*args)

    def test_values_axes_and_self_reported_comparison_cannot_hide_a_difference(self):
        for mutation in ('speed', 'feedback', 'heading', 'world_projection', 'axes', 'comparison'):
            with self.subTest(mutation=mutation):
                args = fixture()
                capture = args[4][1]['capture']
                if mutation == 'speed': capture['control_values']['speed_mps'] = typed(0.4)
                elif mutation == 'feedback': args[2][1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
                elif mutation == 'heading': args[2][1]['context']['own_feedback']['control_readback']['heading_rad'] = typed(1.0)
                elif mutation == 'world_projection': capture['control_values']['direction_world_xyz'] = typed([0.0, 1.0, 0.0])
                elif mutation == 'axes': capture['conversion']['axis_l_world_xy'] = [0.0, -1.0]
                else: args[4][1]['comparison']['fields']['jump'] = 'unavailable'
                with self.assertRaises(audit.ControlMismatch):
                    audit.audit_role_control_rows(*args)

    def test_missing_heading_and_invalid_typed_values_are_not_passes(self):
        args = fixture()
        args[4][1]['capture']['control_values']['direction_sl'] = typed([0.0, 0.0])
        args[4][1]['capture']['control_values']['direction_world_xyz'] = typed([0.0, 0.0, 0.0])
        args[3][0]['issued_command']['control_values']['direction_sl'] = typed([0.0, 0.0])
        args[2][1]['context']['own_feedback']['control_readback']['direction_sl'] = typed([0.0, 0.0])
        with self.assertRaisesRegex(audit.ControlGap, 'cannot establish a heading'):
            audit.audit_role_control_rows(*args)
        for bad in ({'type': 'float', 'value': float('nan')}, {'type': 'float', 'value': True},
                    {'type': 'vector', 'length': 2, 'items': []}):
            with self.subTest(bad=bad):
                args = fixture()
                args[4][1]['capture']['control_values']['speed_mps'] = bad
                with self.assertRaises(audit.ControlMismatch):
                    audit.audit_role_control_rows(*args)

    def test_three_matching_encodings_still_require_walker_field_semantics(self):
        for field, bad in (('speed_mps', True), ('speed_mps', -1.0), ('jump', 1),
                           ('direction_sl', [True, 0.0])):
            with self.subTest(field=field, bad=bad):
                args = fixture()
                args[3][0]['issued_command']['control_values'][field] = typed(bad)
                args[4][1]['capture']['control_values'][field] = typed(bad)
                args[2][1]['context']['own_feedback']['control_readback'][field] = typed(bad)
                with self.assertRaisesRegex(audit.ControlMismatch, 'invalid semantics'):
                    audit.audit_role_control_rows(*args)

    def test_command_past_the_observed_end_is_reported_unknown(self):
        args = fixture()
        args[3][1]['issued_command'] = deepcopy(args[3][0]['issued_command'])
        args[3][1]['issued_command'].update(command_id='command_1', issued_frame=1, apply_frame=2, valid_through_frame=2)
        args[3][1]['submission_status'] = 'accepted'
        result = audit.audit_role_control_rows(*args)
        self.assertIn('last_command_readback_outside_observed_frames', result['unknown'])

    def test_last_accepted_command_still_requires_id_intent_and_control_values(self):
        for missing in ('command_id', 'intent_id', 'control_values'):
            with self.subTest(missing=missing):
                args = fixture()
                command = deepcopy(args[3][0]['issued_command'])
                command.update(command_id='command_1', issued_frame=1, apply_frame=2, valid_through_frame=2)
                del command[missing]
                args[3][1].update(issued_command=command, submission_status='accepted')
                with self.assertRaises(audit.ControlGap) as caught:
                    audit.audit_role_control_rows(*args)
                self.assertTrue(any(issue['frame'] == 1 and issue['kind'] == 'gap' for issue in caught.exception.issues))


PROBE = BATCH / 'work/m05_control_fixture_probe_v1'


@unittest.skipUnless(PROBE.is_dir(), 'B099 recorder probe is not present in batch work')
class RealRecorderSyntheticTests(unittest.TestCase):
    def test_delayed_fixture_role_control_stream(self):
        role = PROBE / 'roles' / sha256(b'p').hexdigest()
        def rows(path):
            return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines()]
        before, after = rows(role / 'before.jsonl'), rows(role / 'after.jsonl')
        controls = [row for row in rows(PROBE / 'control/readbacks.jsonl') if row['capture']['actor_id'] == 'p']
        result = audit.audit_role_control_rows('p', 'fixture', before, after, controls)
        self.assertEqual((result['result'], result['observed_frames'], result['observed_readbacks']), ('passed', 4, 3))
        self.assertEqual(result['command_id_origins']['adapter_pending_attribution'], 3)
        self.assertFalse(result['formal_episode_complete'])


RECORDER_FIXTURE = BATCH / 'work/role_control_fixture_cpu_v1.zip'
RECORDER_SHA = '17e2910f6f678802548292999734db8db49cade8db2bebe5bf016cd95978f729'


@unittest.skipUnless(RECORDER_FIXTURE.is_file(), 'B099 control recorder fixture is not present in batch work')
class RecorderArchiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if sha256(RECORDER_FIXTURE.read_bytes()).hexdigest() != RECORDER_SHA:
            raise ValueError('B099 control recorder fixture hash differs')
        cls.archive = zipfile.ZipFile(RECORDER_FIXTURE)
        cls.addClassCleanup(cls.archive.close)

    def rows(self, group):
        prefix = group + '/capture/'
        role = prefix + 'roles/' + sha256(b'p').hexdigest() + '/'
        def read(name):
            return [json.loads(line) for line in self.archive.read(name).splitlines()]
        before, after = read(role + 'before.jsonl'), read(role + 'after.jsonl')
        readbacks = [row for row in read(prefix + 'control/readbacks.jsonl') if row['capture']['actor_id'] == 'p']
        return 'p', 'fixture', before, after, readbacks

    def test_complete_observed_fake_capture_is_role_local(self):
        result = audit.audit_role_control_rows(*self.rows('matched'))
        self.assertEqual((result['result'], result['observed_frames'], result['observed_readbacks']), ('passed', 4, 3))
        self.assertEqual(result['command_id_origins']['adapter_pending_attribution'], 3)
        self.assertFalse(result['formal_episode_complete'])

    def test_interrupted_readback_mismatch_is_not_hidden_by_missing_context(self):
        for spoofed_status in (False, True):
            with self.subTest(spoofed_status=spoofed_status):
                args = self.rows('mismatch')
                self.assertEqual((len(args[2]), len(args[3]), len(args[4])), (2, 2, 3))
                if spoofed_status:
                    args[4][2]['comparison']['status'] = 'matched'
                    args[4][2]['comparison']['fields']['speed_mps'] = 'matched'
                with self.assertRaisesRegex(audit.ControlMismatch, 'frame 2: .*readback differ: speed_mps'):
                    audit.audit_role_control_rows(*args)

    def test_matching_extra_readback_without_context_remains_unknown(self):
        args = self.rows('matched')
        args[2].pop()
        args[3].pop()
        with self.assertRaisesRegex(audit.ControlGap, 'different coverage'):
            audit.audit_role_control_rows(*args)

    def test_known_feedback_mismatch_is_not_hidden_by_later_missing_context(self):
        args = self.rows('matched')
        args[2].pop()
        args[3].pop()
        args[2][1]['context']['own_feedback']['control_readback']['speed_mps']['value'] = 0.5
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'speed_mps'
                            for item in caught.exception.issues))

    def test_earlier_gap_and_later_conflict_are_both_reported(self):
        args = self.rows('matched')
        del args[2][1]['context']['own_feedback']['control_readback']['speed_mps']
        args[4][2]['capture']['control_values']['speed_mps']['value'] = 0.5
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 2 and item['kind'] == 'mismatch' and item.get('field') == 'speed_mps'
                            for item in issues))

    def test_multiple_gaps_are_reported_together_without_becoming_a_conflict(self):
        args = self.rows('matched')
        for frame in (1, 2):
            del args[2][frame]['context']['own_feedback']['control_readback']['speed_mps']
        with self.assertRaises(audit.ControlGap) as caught:
            audit.audit_role_control_rows(*args)
        self.assertEqual({issue['frame'] for issue in caught.exception.issues}, {1, 2})
        self.assertTrue(all(issue['kind'] == 'gap' for issue in caught.exception.issues))

    def test_same_frame_context_gap_does_not_hide_readback_conflict(self):
        args = self.rows('matched')
        del args[2][1]['context']['own_feedback']
        args[4][1]['capture']['control_values']['speed_mps']['value'] = 0.5
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' for item in issues))

    def test_same_frame_comparison_gap_does_not_hide_feedback_conflict(self):
        args = self.rows('matched')
        del args[4][1]['comparison']['fields']
        args[2][1]['context']['own_feedback']['control_readback']['speed_mps']['value'] = 0.5
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' for item in issues))

    def test_same_frame_missing_speed_does_not_hide_jump_conflict(self):
        for source in ('command', 'readback', 'feedback'):
            with self.subTest(source=source):
                args = self.rows('matched')
                fields = (args[3][0]['issued_command']['control_values'] if source == 'command' else
                          args[4][1]['capture']['control_values'] if source == 'readback' else
                          args[2][1]['context']['own_feedback']['control_readback'])
                del fields['speed_mps']
                fields['jump'] = typed(True)
                with self.assertRaises(audit.ControlMismatch) as caught:
                    audit.audit_role_control_rows(*args)
                issues = caught.exception.issues
                self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' and item.get('field') == 'speed_mps'
                                    for item in issues))
                self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                                    for item in issues))

    def test_missing_intent_identity_does_not_hide_command_readback_conflict(self):
        args = self.rows('matched')
        del args[3][0]['issued_command']['intent_id']
        fields = args[4][1]['capture']['control_values']
        del fields['speed_mps']
        fields['jump'] = typed(True)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['kind'] == 'gap' and item.get('field') == 'intent_id' for item in issues))
        self.assertTrue(any(item['kind'] == 'gap' and item.get('field') == 'speed_mps' for item in issues))
        self.assertTrue(any(item['kind'] == 'mismatch' and item.get('field') == 'jump' for item in issues))

    def test_missing_readback_field_does_not_hide_feedback_intent_conflict(self):
        args = self.rows('matched')
        del args[4][1]['capture']['control_values']['speed_mps']
        args[2][1]['context']['applied_intent_id'] = 'other'
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['kind'] == 'gap' and item.get('field') == 'speed_mps' for item in issues))
        self.assertTrue(any(item['kind'] == 'mismatch' and item.get('field') == 'applied_intent_id' for item in issues))

    def test_missing_final_readback_does_not_hide_own_feedback_conflict(self):
        args = self.rows('matched')
        args[4].pop()
        args[2][3]['context']['own_feedback']['control_readback']['jump'] = typed(True)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 3 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                            for item in issues))

    def test_linked_readbacks_are_compared_without_original_command(self):
        for case in ('missing_command_row', 'missing_command_id'):
            with self.subTest(case=case):
                args = self.rows('matched')
                if case == 'missing_command_row':
                    args[3].pop(0)
                else:
                    del args[3][0]['issued_command']['command_id']
                args[2][1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
                with self.assertRaises(audit.ControlMismatch) as caught:
                    audit.audit_role_control_rows(*args)
                issues = caught.exception.issues
                self.assertTrue(any(item['kind'] == 'gap' for item in issues))
                self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                                    and item.get('command_id_origin') == 'adapter_pending_attribution' for item in issues))

    def test_unlinked_readbacks_do_not_claim_a_value_comparison(self):
        args = self.rows('matched')
        args[3].pop(0)
        args[2][1]['context']['own_feedback']['applied_command_id'] = 'another_command'
        args[2][1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch'
                            and item.get('field') == 'applied_command_id' for item in issues))
        self.assertFalse(any(item['frame'] == 1 and item.get('field') == 'jump' for item in issues))

    def test_missing_intent_context_does_not_hide_own_feedback_conflict(self):
        for status in ('available', 'unavailable'):
            with self.subTest(status=status):
                args = self.rows('matched')
                del args[2][1]['context']['applied_intent_id']
                args[2][1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
                args[4][1]['capture']['status'] = status
                with self.assertRaises(audit.ControlMismatch) as caught:
                    audit.audit_role_control_rows(*args)
                issues = caught.exception.issues
                self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap'
                                    and item.get('field') == 'applied_intent_id' for item in issues))
                self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                                    for item in issues))

    def test_missing_intermediate_readback_keeps_later_frames_aligned(self):
        args = self.rows('matched')
        args[4].pop(1)
        args[4][1]['capture']['control_values']['speed_mps']['value'] = 0.5
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 2 and item['kind'] == 'mismatch' and item.get('field') == 'speed_mps'
                            for item in issues))

    def test_missing_intermediate_before_row_keeps_later_frames_aligned(self):
        args = self.rows('matched')
        args[2].pop(1)
        args[4][2]['capture']['control_values']['speed_mps']['value'] = 0.5
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 2 and item['kind'] == 'mismatch' and item.get('field') == 'speed_mps'
                            for item in issues))

    def test_duplicate_and_out_of_order_rows_do_not_hide_later_conflicts(self):
        for mutation in ('duplicate', 'out_of_order'):
            with self.subTest(mutation=mutation):
                args = self.rows('matched')
                if mutation == 'duplicate':
                    args[4].insert(2, deepcopy(args[4][1]))
                else:
                    args[4][1], args[4][2] = args[4][2], args[4][1]
                row = next(item for item in args[4] if item['capture']['frame'] == 3)
                row['capture']['control_values']['speed_mps']['value'] = 0.5
                with self.assertRaises(audit.ControlMismatch) as caught:
                    audit.audit_role_control_rows(*args)
                issues = caught.exception.issues
                self.assertTrue(any(item['kind'] == 'mismatch' and mutation.replace('_', ' ') in item['reason']
                                    for item in issues))
                self.assertTrue(any(item['frame'] == 3 and item['kind'] == 'mismatch'
                                    and item.get('field') == 'speed_mps' for item in issues))

    def test_frame_missing_from_all_streams_is_a_gap(self):
        args = self.rows('matched')
        args[2].pop(1); args[3].pop(1); args[4].pop(1)
        with self.assertRaises(audit.ControlGap) as caught:
            audit.audit_role_control_rows(*args)
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in caught.exception.issues))

    def test_duplicate_initial_frame_is_a_conflict_even_if_initial_identity_is_ambiguous(self):
        args = self.rows('matched')
        args[2].insert(1, deepcopy(args[2][0]))
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 0 and item['kind'] == 'mismatch' for item in issues))
        self.assertTrue(any(item['kind'] == 'gap' and 'initial native' in item['reason'] for item in issues))

    def test_unavailable_readback_does_not_hide_command_feedback_conflict(self):
        args = self.rows('matched')
        args[4][1]['capture']['status'] = 'unavailable'
        args[2][1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'gap' for item in issues))
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                            for item in issues))

    def test_invalid_capture_identity_does_not_hide_command_feedback_conflict(self):
        args = self.rows('matched')
        args[4][1]['capture']['actor_id'] = 'other'
        args[2][1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                            for item in issues))

    def test_missing_speed_does_not_hide_heading_conflict(self):
        args = fixture()
        args[3][0]['issued_command']['control_values']['direction_sl'] = typed([0.000001, 0.0])
        fields = args[4][1]['capture']['control_values']
        del fields['speed_mps']
        fields['direction_sl'] = typed([0.0, 0.000001])
        fields['direction_world_xyz'] = typed([0.0, 0.000001, 0.0])
        feedback = args[2][1]['context']['own_feedback']['control_readback']
        feedback['direction_sl'] = typed([0.0, 0.000001])
        feedback['heading_rad'] = typed(math.pi / 2)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['kind'] == 'gap' and item.get('field') == 'speed_mps' for item in issues))
        self.assertTrue(any(item['kind'] == 'mismatch' and item.get('field') == 'heading_rad' for item in issues))

    def test_interrupted_readback_checks_each_available_field(self):
        args = self.rows('mismatch')
        fields = args[4][2]['capture']['control_values']
        del fields['speed_mps']
        fields['jump'] = typed(True)
        with self.assertRaises(audit.ControlMismatch) as caught:
            audit.audit_role_control_rows(*args)
        issues = caught.exception.issues
        self.assertTrue(any(item['frame'] == 2 and item['kind'] == 'gap' and item.get('field') == 'speed_mps'
                            for item in issues))
        self.assertTrue(any(item['frame'] == 2 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                            for item in issues))

    def test_trailing_command_is_checked_when_context_stream_is_incomplete(self):
        for mutation in ('missing_id', 'invalid_jump'):
            with self.subTest(mutation=mutation):
                args = self.rows('matched')
                args[2].pop()
                args[4].pop()
                command = deepcopy(args[3][2]['issued_command'])
                command.update(command_id='p.command.3', issued_frame=3, apply_frame=4, valid_through_frame=4)
                if mutation == 'missing_id': del command['command_id']
                else: command['control_values']['jump'] = typed(1)
                args[3][3].update(issued_command=command, submission_status='accepted')
                error = audit.ControlGap if mutation == 'missing_id' else audit.ControlMismatch
                with self.assertRaises(error) as caught:
                    audit.audit_role_control_rows(*args)
                self.assertTrue(any(item['frame'] == 3 for item in caught.exception.issues))

    def test_fixture_reader_checks_own_partitions_and_retains_unknown_anchor(self):
        result = audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
        self.assertEqual((result['result'], result['observed_frames'], result['observed_readbacks']), ('passed', 4, 3))
        self.assertEqual((result['fixture_sha256'], result['embedded_partition_integrity']), (RECORDER_SHA, 'matched'))
        self.assertEqual((result['capture_manifest_status'], result['external_anchor_authentication']),
                         ('incomplete', 'not_checked'))
        with self.assertRaisesRegex(audit.ControlMismatch, 'frame 2: .*readback differ: speed_mps'):
            audit.audit_control_fixture(RECORDER_FIXTURE, 'mismatch', 'p', 'fixture')
        with self.assertRaises(audit.ControlGap):
            audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'absent_actor', 'fixture')

    def test_unreadable_fixture_is_an_evidence_gap(self):
        with patch.object(Path, 'open', side_effect=PermissionError('fixture unavailable')):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be opened'):
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
        class FailedRead(BytesIO):
            def read(self, *args): raise OSError('fixture read interrupted')
        with patch.object(Path, 'open', return_value=FailedRead()):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be read'):
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')

    def test_fixture_metadata_permission_failure_is_an_evidence_gap(self):
        with patch.object(Path, 'is_file', side_effect=PermissionError('fixture metadata unavailable')):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be inspected') as caught:
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
        self.assertIsInstance(caught.exception.__cause__, PermissionError)
        with patch.object(Path, 'stat', side_effect=PermissionError(13, 'fixture metadata unavailable')):
            with self.assertRaises(audit.ControlGap):
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')

    def test_fixture_stream_lifecycle_errors_preserve_primary(self):
        class LegacyError(Exception):
            add_note = None
        legacy = LegacyError('primary')
        audit._note_fixture_close_failure(legacy, OSError('close failed'))
        self.assertIn('fixture close also failed: OSError', legacy.__notes__)
        class FailedEnter(BytesIO):
            def __enter__(self): raise OSError('enter failed')
        class FailedEnterAndClose(FailedEnter):
            def close(self):
                if self.closed: return
                super().close()
                raise OSError('close failed')
        class FailedExit(BytesIO):
            def __exit__(self, *args):
                super().__exit__(*args)
                raise OSError('close failed')
        class FailedReadAndExit(FailedExit):
            def read(self, *args): raise OSError('read failed')
        class SuppressingExit(BytesIO):
            def __exit__(self, *args):
                super().__exit__(*args)
                return True
        with patch.object(Path, 'open', return_value=FailedEnter()):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be entered') as caught:
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
            self.assertIsInstance(caught.exception.__cause__, OSError)
        with patch.object(Path, 'open', return_value=FailedEnterAndClose()):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be entered') as caught:
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
            self.assertEqual(str(caught.exception.__cause__), 'enter failed')
            self.assertIn('fixture close also failed: OSError', caught.exception.__notes__)
        with patch.object(Path, 'open', return_value=FailedExit(RECORDER_FIXTURE.read_bytes())):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be closed') as caught:
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
            self.assertIsInstance(caught.exception.__cause__, OSError)
        with patch.object(Path, 'open', return_value=FailedExit(b'not a zip')):
            with self.assertRaises(audit.ControlMismatch) as caught:
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
            self.assertIn('fixture close also failed: OSError', caught.exception.__notes__)
        with patch.object(Path, 'open', return_value=SuppressingExit(b'not a zip')):
            with self.assertRaises(audit.ControlMismatch):
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
        with patch.object(Path, 'open', return_value=FailedReadAndExit()):
            with self.assertRaisesRegex(audit.ControlGap, 'cannot be read') as caught:
                audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
            self.assertEqual(str(caught.exception.__cause__), 'read failed')
            self.assertIn('fixture close also failed: OSError', caught.exception.__notes__)

    def test_fixture_hash_and_parser_use_the_same_bytes(self):
        original = RECORDER_FIXTURE.read_bytes()
        real_open = Path.open
        class ReplaceOnRewind(BytesIO):
            def seek(self, offset, whence=0):
                if offset == 0 and whence == 0 and self.tell() > 0:
                    super().seek(0); super().truncate(); super().write(b'changed archive')
                return super().seek(offset, whence)
        def open_fixture(path, *args, **kwargs):
            if path == RECORDER_FIXTURE and args and args[0] == 'rb':
                return ReplaceOnRewind(original)
            return real_open(path, *args, **kwargs)
        with patch.object(Path, 'open', open_fixture):
            result = audit.audit_control_fixture(RECORDER_FIXTURE, 'matched', 'p', 'fixture')
        self.assertEqual((result['result'], result['fixture_sha256']), ('passed', RECORDER_SHA))

    def test_fixture_reader_rejects_embedded_integrity_and_semantic_tampering(self):
        role = 'roles/' + sha256(b'p').hexdigest() + '/'
        before_path, control_path = role + 'before.jsonl', 'control/readbacks.jsonl'
        for mutation in ('hash', 'permission', 'missing_permission', 'count', 'missing_count', 'missing_episode', 'invalid_status',
                         'duplicate_partition', 'duplicate_json_key',
                         'rehash_feedback', 'unidentified_actor', 'unsafe_path', 'unused_physical'):
            with self.subTest(mutation=mutation), TemporaryDirectory(prefix='m05-control-archive-', dir=BATCH / 'work') as directory:
                self.assertEqual(Path(directory).resolve().parent, (BATCH / 'work').resolve())
                path = Path(directory) / 'fixture.zip'
                files = {name: self.archive.read(name) for name in self.archive.namelist()}
                prefix = 'matched/capture/'
                manifest_path = prefix + 'manifest.json'
                manifest = json.loads(files[manifest_path])
                by_path = {item['relative_path']: item for item in manifest['partitions']}
                if mutation == 'hash':
                    files[prefix + before_path] += b' '
                elif mutation == 'permission':
                    by_path[before_path]['permission'] = 'role:other'
                elif mutation == 'missing_permission':
                    del by_path[before_path]['permission']
                elif mutation == 'count':
                    by_path[before_path]['count'] += 1
                elif mutation == 'missing_count':
                    del by_path[before_path]['count']
                elif mutation == 'missing_episode':
                    del manifest['episode_id']
                elif mutation == 'invalid_status':
                    manifest['status'] = 'arbitrary'
                elif mutation == 'duplicate_partition':
                    manifest['partitions'].append(deepcopy(by_path[before_path]))
                elif mutation == 'duplicate_json_key':
                    pass
                elif mutation == 'rehash_feedback':
                    rows = [json.loads(line) for line in files[prefix + before_path].splitlines()]
                    rows[1]['context']['own_feedback']['control_readback']['speed_mps']['value'] = 0.5
                    raw = b''.join(json.dumps(row, separators=(',', ':'), sort_keys=True).encode() + b'\n' for row in rows)
                    files[prefix + before_path] = raw
                    by_path[before_path]['sha256'] = sha256(raw).hexdigest()
                elif mutation == 'unidentified_actor':
                    rows = [json.loads(line) for line in files[prefix + control_path].splitlines()]
                    foreign = next(row for row in rows if row['capture']['actor_id'] != 'p')
                    del foreign['capture']['actor_id']
                    raw = b''.join(json.dumps(row, separators=(',', ':'), sort_keys=True).encode() + b'\n' for row in rows)
                    files[prefix + control_path] = raw
                    by_path[control_path]['sha256'] = sha256(raw).hexdigest()
                elif mutation == 'unsafe_path':
                    files['matched/capture/../unexpected'] = b''
                else:
                    files[prefix + 'evaluation/physical.jsonl'] = b'not used by the role audit\n'
                raw_manifest = json.dumps(manifest, separators=(',', ':'), sort_keys=True).encode()
                if mutation == 'duplicate_json_key':
                    raw_manifest = raw_manifest[:-1] + b',"episode_id":"fixture"}'
                files[manifest_path] = raw_manifest + b'\n'
                with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as output:
                    for name, raw in files.items():
                        output.writestr(name, raw)
                if mutation == 'unused_physical':
                    self.assertEqual(audit.audit_control_fixture(path, 'matched', 'p', 'fixture')['result'], 'passed')
                elif mutation in ('unidentified_actor', 'missing_permission', 'missing_count', 'missing_episode'):
                    with self.assertRaises(audit.ControlGap):
                        audit.audit_control_fixture(path, 'matched', 'p', 'fixture')
                else:
                    with self.assertRaises(audit.ControlMismatch):
                        audit.audit_control_fixture(path, 'matched', 'p', 'fixture')

    def test_rehashed_zip_keeps_feedback_conflicts_when_records_are_missing(self):
        role = 'roles/' + sha256(b'p').hexdigest() + '/'
        before_path, control_path = role + 'before.jsonl', 'control/readbacks.jsonl'
        for case in ('missing_readback', 'missing_intent_available', 'missing_intent_unavailable'):
            with self.subTest(case=case), TemporaryDirectory(prefix='m05-control-gap-', dir=BATCH / 'work') as directory:
                self.assertEqual(Path(directory).resolve().parent, (BATCH / 'work').resolve())
                path = Path(directory) / 'fixture.zip'
                files = {name: self.archive.read(name) for name in self.archive.namelist()}
                prefix = 'matched/capture/'
                manifest_path = prefix + 'manifest.json'
                manifest = json.loads(files[manifest_path])
                by_path = {item['relative_path']: item for item in manifest['partitions']}
                before = [json.loads(line) for line in files[prefix + before_path].splitlines()]
                frame = 3 if case == 'missing_readback' else 1
                before[frame]['context']['own_feedback']['control_readback']['jump'] = typed(True)
                if case != 'missing_readback':
                    del before[frame]['context']['applied_intent_id']
                raw_before = b''.join(json.dumps(row, separators=(',', ':'), sort_keys=True).encode() + b'\n' for row in before)
                files[prefix + before_path] = raw_before
                by_path[before_path]['sha256'] = sha256(raw_before).hexdigest()
                if 'nbytes' in by_path[before_path]:
                    by_path[before_path]['nbytes'] = len(raw_before)
                if case in ('missing_readback', 'missing_intent_unavailable'):
                    controls = [json.loads(line) for line in files[prefix + control_path].splitlines()]
                    if case == 'missing_readback':
                        controls = [row for row in controls if not (row['capture']['actor_id'] == 'p'
                                                                   and row['capture']['frame'] == frame)]
                    else:
                        target = next(row for row in controls if row['capture']['actor_id'] == 'p'
                                      and row['capture']['frame'] == frame)
                        target['capture']['status'] = 'unavailable'
                        target['comparison'] = {'status': 'unavailable', 'fields': {}}
                    raw_controls = b''.join(json.dumps(row, separators=(',', ':'), sort_keys=True).encode() + b'\n'
                                            for row in controls)
                    files[prefix + control_path] = raw_controls
                    by_path[control_path]['sha256'] = sha256(raw_controls).hexdigest()
                    by_path[control_path]['count'] = len(controls)
                    manifest['item_counts'][control_path] = len(controls)
                    if 'nbytes' in by_path[control_path]:
                        by_path[control_path]['nbytes'] = len(raw_controls)
                files[manifest_path] = json.dumps(manifest, separators=(',', ':'), sort_keys=True).encode() + b'\n'
                with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as output:
                    for name, raw in files.items():
                        output.writestr(name, raw)
                with self.assertRaises(audit.ControlMismatch) as caught:
                    audit.audit_control_fixture(path, 'matched', 'p', 'fixture')
                issues = caught.exception.issues
                self.assertTrue(any(item['kind'] == 'gap' for item in issues))
                self.assertTrue(any(item['frame'] == frame and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                                    for item in issues))

    def test_rehashed_zip_compares_linked_readbacks_without_original_command(self):
        role = 'roles/' + sha256(b'p').hexdigest() + '/'
        before_path, after_path = role + 'before.jsonl', role + 'after.jsonl'
        for case in ('missing_command_row', 'missing_command_id'):
            with self.subTest(case=case), TemporaryDirectory(prefix='m05-control-link-', dir=BATCH / 'work') as directory:
                self.assertEqual(Path(directory).resolve().parent, (BATCH / 'work').resolve())
                path = Path(directory) / 'fixture.zip'
                files = {name: self.archive.read(name) for name in self.archive.namelist()}
                prefix = 'matched/capture/'
                manifest_path = prefix + 'manifest.json'
                manifest = json.loads(files[manifest_path])
                by_path = {item['relative_path']: item for item in manifest['partitions']}
                before = [json.loads(line) for line in files[prefix + before_path].splitlines()]
                after = [json.loads(line) for line in files[prefix + after_path].splitlines()]
                before[1]['context']['own_feedback']['control_readback']['jump'] = typed(True)
                if case == 'missing_command_row':
                    after.pop(0)
                else:
                    del after[0]['issued_command']['command_id']
                for relative, rows in ((before_path, before), (after_path, after)):
                    raw = b''.join(json.dumps(row, separators=(',', ':'), sort_keys=True).encode() + b'\n' for row in rows)
                    files[prefix + relative] = raw
                    by_path[relative]['sha256'] = sha256(raw).hexdigest()
                    by_path[relative]['count'] = len(rows)
                    manifest['item_counts'][relative] = len(rows)
                    if 'nbytes' in by_path[relative]:
                        by_path[relative]['nbytes'] = len(raw)
                files[manifest_path] = json.dumps(manifest, separators=(',', ':'), sort_keys=True).encode() + b'\n'
                with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as output:
                    for name, raw in files.items():
                        output.writestr(name, raw)
                with self.assertRaises(audit.ControlMismatch) as caught:
                    audit.audit_control_fixture(path, 'matched', 'p', 'fixture')
                issues = caught.exception.issues
                self.assertTrue(any(item['kind'] == 'gap' for item in issues))
                self.assertTrue(any(item['frame'] == 1 and item['kind'] == 'mismatch' and item.get('field') == 'jump'
                                    and item.get('command_id_origin') == 'adapter_pending_attribution' for item in issues))


if __name__ == '__main__':
    unittest.main()
