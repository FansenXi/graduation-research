"""Independent M05 reconstruction and adversarial evidence checks."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
import m05_audit as audit

FIXTURE = BATCH / 'work/m05_fixture_cpu_v3.zip'
FIXTURE_SHA = 'f838afd8e54251a0ebdb03cbf9e59a19e2d5c8ee9763b15270054faa3a5f6d6d'
LEGACY_FIXTURE = BATCH / 'work/role_legacy_fixture_cpu_v1.zip'
LEGACY_SHA = 'd241841c75d1eb353b642488918a6f64e546963c71e7de9e75aea4024661fb57'
MATCHED_FIXTURE = BATCH / 'work/m05_fixture_cpu_v4.zip'
MATCHED_SHA = '16c1e9f5b1ba157faa9f858c786ebf112071464dd76c5a9bc9db8e0e512198a1'
MATCHED_LEGACY_FIXTURE = BATCH / 'work/role_legacy_fixture_cpu_v2.zip'
MATCHED_LEGACY_SHA = 'bffb2e6eb76162f219694f21bd6111c7a610606f85aa5b173fe57036279e2e65'


class PromptAndFramesTests(unittest.TestCase):
    def test_prompt_keeps_model_json_order_and_unicode_escaping(self):
        state = {'actor_id': '行人', 'goal_ref': '目标'}
        history = [{'action': 'STOP', 'frame': 2, 'origin': 'query'}]
        candidates = [{'action': 'STOP'}, {'action': 'PROCEED'}]
        expected = ('You are a pedestrian who wants to reach the opposite side of a road. '
                    'These images show your own view from oldest to newest.\n'
                    'Image 1, 0.50 seconds ago: <image>\n'
                    'Your current action and execution state: {"actor_id":"\\u884c\\u4eba",'
                    '"goal_ref":"\\u76ee\\u6807"}\n'
                    'Your previous action records: [{"action":"STOP","frame":2,"origin":"query"}]\n'
                    'Repeating the same side step maintains its target, including after arrival. '
                    'You may choose a different action using the new images.\n'
                    'Choose your next action from these options:\n'
                    'STOP: stop and wait\nPROCEED: walk toward the opposite side\n'
                    'Reply only with a JSON object {"action":"ACTION_NAME"} using one listed action.')
        self.assertEqual(audit.reconstruct_prompt(12, [2], .05, 'B', state, history, candidates), expected)
        self.assertEqual(audit.canonical_bytes(state), '{"actor_id":"行人","goal_ref":"目标"}'.encode())

    def test_arrival_after_attention_cutoff_can_be_used_before_query(self):
        cfg = {'history_frames': 40, 'stride_frames': 20, 'attention_lag_frames': 1,
               'max_attention_lag_frames': 20}
        def sensor(frame, available):
            return {'schema_version': 'sensor_availability_capture.v1', 'actor_id': 'p', 'episode_id': 'e',
                    'sensor_id': 'role_p', 'capture_frame': frame, 'available_frame': available,
                    'native_frame': 100 + frame, 'availability': 'available', 'encoding': 'rgb8',
                    'content_sha256': 'a' * 64}
        sensors = [sensor(-20, -20), sensor(0, 21), sensor(20, 22)]
        selected = audit.select_images(sensors, actor_id='p', episode_id='e', frame=21,
                                       config=cfg, first_native=100)
        self.assertEqual([item['capture_frame'] for item in selected], [-20, 0])
        self.assertGreater(selected[-1]['available_frame'], 20)
        with self.assertRaisesRegex(audit.AuditMismatch, 'duplicate'):
            audit.select_images(sensors + [sensor(0, 21)], actor_id='p', episode_id='e',
                                frame=21, config=cfg, first_native=100)
        with self.assertRaisesRegex(audit.AuditMismatch, 'timing'):
            audit.select_images([dict(sensor(0, 0), native_frame=99)], actor_id='p', episode_id='e',
                                frame=21, config=cfg, first_native=100)

    def test_json_parser_rejects_duplicate_keys_and_nonfinite_values(self):
        with self.assertRaises(audit.AuditMismatch):
            audit._parse_json(b'{"x":1,"x":2}')
        with self.assertRaises(audit.AuditMismatch):
            audit._parse_json(b'{"x":NaN}')
        with self.assertRaises(audit.AuditMismatch):
            audit._parse_json('{"x":1}'.encode('utf-16'))
        self.assertFalse(audit._same({'frame': True}, {'frame': 1}))

    def test_historical_none_hides_and_recent_shows_choices(self):
        choices = [{'frame': 3, 'action': 'STOP'}]
        candidates = [{'action': 'STOP'}]
        none = audit.reconstruct_legacy_prompt(10, [0], .05, 'none', choices, candidates)
        recent = audit.reconstruct_legacy_prompt(10, [0], .05, 'recent', choices, candidates)
        self.assertIn('Your recent decisions: []\n', none)
        self.assertIn('Your recent decisions: [{"frame":3,"action":"STOP"}]\n', recent)
        self.assertNotIn('Repeating the same side step', none)
        self.assertNotIn('Repeating the same side step', recent)


@unittest.skipUnless(FIXTURE.is_file(), 'B099 synthetic fixture is not present in batch work')
class FixtureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if sha256(FIXTURE.read_bytes()).hexdigest() != FIXTURE_SHA:
            raise ValueError('B099 synthetic fixture hash differs')
        cls.archive = zipfile.ZipFile(FIXTURE)
        cls.addClassCleanup(cls.archive.close)

    def fixture(self, arm='F'):
        z = self.archive
        actor = json.loads(z.read(arm + '/role_actor_spec.json'))
        clock = json.loads(z.read(arm + '/clock_spec.json'))
        episode = json.loads(z.read(arm + '/run_spec.json'))['episodes'][0]['episode_id']
        role = 'roles/' + sha256(actor['actor_id'].encode()).hexdigest() + '/'
        def rows(name):
            return [json.loads(line) for line in z.read(arm + '/capture/' + role + name).splitlines()]
        return actor, clock, episode, rows('before.jsonl'), rows('after.jsonl'), rows('scheduler_submissions.jsonl'), rows('sensors.jsonl')

    def run_records(self, values, *, changed=None):
        actor, clock, episode, before, after, submissions, sensors = values
        changed = changed or {}
        def read(relative, expected):
            raw = changed.get(relative)
            if raw is None:
                raw = self.archive.read('F/capture/' + relative)
            if sha256(raw).hexdigest() != expected:
                raise audit.AuditMismatch('role artifact bytes differ from their recorded hash')
            return raw
        return audit.audit_streams(actor, clock, episode, before, after, submissions, sensors, read)

    def tamper_consumption(self, values, mutate, *, update_outer=True):
        after = values[4]
        ref = after[20]['consumed_evidence_ref']
        path = ref['relative_path']
        record = json.loads(self.archive.read('F/capture/' + path))
        mutate(record)
        record['request_sha256'] = sha256(audit.canonical_bytes(record['request'])).hexdigest()
        raw = audit.canonical_bytes(record) + b'\n'
        if update_outer:
            ref['sha256'] = sha256(raw).hexdigest()
            after[20]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = ref['sha256']
        return {path: raw}

    def test_all_six_recorded_groups_reconstruct(self):
        for arm in 'ABCDEF':
            with self.subTest(arm=arm):
                result = audit.audit_fixture(FIXTURE, arm)
                self.assertEqual((result['result'], result['frames'], result['queries']), ('passed', 82, 5))
                self.assertEqual(result['queries_with_pending_intent'], 3)
                self.assertFalse(result['formal_episode_complete'])
                self.assertIn('control_readback_provenance', result['unknown'])
                self.assertEqual(result['image_dimensions_vs_config'], 'different')
                self.assertEqual(result['image_dimension_mismatches'][0]['expected'], [640, 360])
                self.assertEqual(result['image_dimension_mismatches'][0]['actual'], [8, 6])
                self.assertEqual(result['model_identity_vs_config'], 'different')
                self.assertEqual(result['model_identity_mismatches'][0]['recorded']['model'], 'fixture')

    def test_request_tamper_without_outer_hash_update_fails(self):
        values = self.fixture()
        changed = self.tamper_consumption(values, lambda rec: rec['request']['action_contract'].__setitem__(
            'next_periodic_query_frame', 41), update_outer=False)
        with self.assertRaisesRegex(audit.AuditMismatch, 'artifact bytes'):
            self.run_records(values, changed=changed)

    def test_self_consistent_contract_and_side_goal_tampering_fails(self):
        for field in ('contract', 'side_goal', 'boolean_frame'):
            with self.subTest(field=field):
                values = self.fixture()
                def mutate(record):
                    request = record['request']
                    if field == 'contract':
                        request['action_contract']['next_periodic_query_frame'] += 1
                    elif field == 'side_goal':
                        candidate = next(c for c in request['candidates'] if c['action'] == 'SIDE_LEFT')
                        candidate['goal']['region']['center_sl_m'][0] += .2
                    else:
                        request['action_contract']['control_application_lag_frames'] = True
                changed = self.tamper_consumption(values, mutate)
                with self.assertRaisesRegex(audit.AuditMismatch, 'request differs'):
                    self.run_records(values, changed=changed)

    def test_rehashed_archive_and_manifest_still_fail_context_comparison(self):
        actor, _, _, _, after, _, _ = self.fixture()
        role = 'roles/' + sha256(actor['actor_id'].encode()).hexdigest() + '/'
        consumed_path = role + 'consumption/20.json'
        after_path = role + 'after.jsonl'
        record = json.loads(self.archive.read('F/capture/' + consumed_path))
        record['request']['action_contract']['next_periodic_query_frame'] += 1
        record['request_sha256'] = sha256(audit.canonical_bytes(record['request'])).hexdigest()
        consumed_raw = audit.canonical_bytes(record) + b'\n'
        digest = sha256(consumed_raw).hexdigest()
        after[20]['consumed_evidence_ref']['sha256'] = digest
        after[20]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = digest
        after_raw = b''.join(audit.canonical_bytes(item) + b'\n' for item in after)
        manifest = json.loads(self.archive.read('F/capture/manifest.json'))
        for item in manifest['partitions']:
            if item['relative_path'] == consumed_path:
                item['sha256'] = digest
                item['nbytes'] = len(consumed_raw)
            if item['relative_path'] == after_path:
                item['sha256'] = sha256(after_raw).hexdigest()
        replacements = {'F/capture/' + consumed_path: consumed_raw, 'F/capture/' + after_path: after_raw,
                        'F/capture/manifest.json': audit.canonical_bytes(manifest) + b'\n'}
        with TemporaryDirectory(prefix='m05-forged-', dir=BATCH / 'work') as directory:
            forged = Path(directory) / 'fixture.zip'
            with zipfile.ZipFile(forged, 'w', compression=zipfile.ZIP_DEFLATED) as out:
                for name in self.archive.namelist():
                    if name.startswith('F/'):
                        out.writestr(name, replacements.get(name, self.archive.read(name)))
            with self.assertRaisesRegex(audit.AuditMismatch, 'request differs.*action_contract'):
                audit.audit_fixture(forged, 'F')

    def test_deleting_a_valid_image_and_rehashing_prompt_fails(self):
        values = self.fixture()
        def mutate(record):
            removed = record['images'].pop(0)
            lines = record['prompt'].split('\n')
            lines.pop(1)
            for index in range(len(record['images'])):
                lines[index + 1] = lines[index + 1].replace(f'Image {index + 2},', f'Image {index + 1},', 1)
            record['prompt'] = '\n'.join(lines)
            record['prompt_sha256'] = sha256(record['prompt'].encode()).hexdigest()
            self.assertEqual(removed['capture_frame'], -20)
        changed = self.tamper_consumption(values, mutate)
        with self.assertRaisesRegex(audit.AuditMismatch, 'image selection'):
            self.run_records(values, changed=changed)

    def test_inserted_and_reordered_images_fail(self):
        for change in ('insert', 'reorder'):
            with self.subTest(change=change):
                values = self.fixture()
                def mutate(record):
                    if change == 'insert':
                        record['images'].append(deepcopy(record['images'][-1]))
                    else:
                        record['images'][0], record['images'][1] = record['images'][1], record['images'][0]
                changed = self.tamper_consumption(values, mutate)
                with self.assertRaisesRegex(audit.AuditMismatch, 'image selection'):
                    self.run_records(values, changed=changed)

    def test_preprocessing_tokens_and_attention_cutoff_are_checked(self):
        for name, expected in (('preprocessing', 'preprocessing'), ('tokens', 'token attention mask'),
                               ('cutoff', 'attention cutoff')):
            with self.subTest(name=name):
                values = self.fixture()
                def mutate(record):
                    if name == 'preprocessing':
                        record['generation']['preprocessing']['resize'][0] = 224
                    elif name == 'tokens':
                        record['token_capture']['attention_mask'][0][0] = 3
                    else:
                        record['attention_cutoff_frame'] += 1
                changed = self.tamper_consumption(values, mutate)
                with self.assertRaisesRegex(audit.AuditMismatch, expected):
                    self.run_records(values, changed=changed)

    def test_unknown_query_never_becomes_an_empty_history(self):
        values = self.fixture()
        values[4][20]['model_query_status'] = 'unknown'
        values[4][20]['consumed_evidence_ref'] = None
        with self.assertRaisesRegex(audit.EvidenceGap, 'query status is unknown'):
            self.run_records(values)

    def test_missing_paired_frame_is_unknown_and_duplicate_is_invalid(self):
        values = self.fixture()
        values[3].pop(20)
        values[4].pop(20)
        with self.assertRaisesRegex(audit.EvidenceGap, 'frame 20: role frame is missing'):
            self.run_records(values)
        values = self.fixture()
        values[3][20]['frame'] = 19
        with self.assertRaisesRegex(audit.AuditMismatch, 'duplicated or out of order'):
            self.run_records(values)

    def test_heading_change_on_cached_policy_frame_keeps_prior_candidates(self):
        values = self.fixture()
        values[3][5]['context']['own_feedback']['own_state']['body_heading_rad'] += .4
        result = self.run_records(values)
        self.assertEqual((result['result'], result['queries']), ('passed', 5))

    def test_cached_query_flag_and_response_cannot_be_changed(self):
        for field in ('queried', 'raw_response'):
            with self.subTest(field=field):
                values = self.fixture()
                evidence = values[4][5]['decision']['policy_evidence']
                evidence[field] = True if field == 'queried' else '{"action":"STOP"}'
                with self.assertRaisesRegex(audit.AuditMismatch, 'query flag|cached query frame or response'):
                    self.run_records(values)

    def test_role_memory_identity_and_completed_history_are_checked(self):
        for field in ('actor', 'frame', 'history_action', 'recent_action'):
            with self.subTest(field=field):
                values = self.fixture()
                snapshot = values[3][40]['memory_snapshot']
                if field == 'actor':
                    snapshot['actor_id'] = 'foreign_role'
                elif field == 'frame':
                    snapshot['frame'] = 39
                elif field == 'history_action':
                    snapshot['history'][0]['action'] = 'PROCEED'
                else:
                    snapshot['recent_choices'][0]['action'] = 'PROCEED'
                with self.assertRaisesRegex(audit.AuditMismatch, 'role memory'):
                    self.run_records(values)

    def test_decision_image_frames_and_prompt_hash_match_consumption(self):
        for field in ('prompt_sha256', 'frame_numbers', 'native_frames'):
            with self.subTest(field=field):
                values = self.fixture()
                evidence = values[4][40]['decision']['policy_evidence']
                evidence[field] = '0' * 64 if field == 'prompt_sha256' else [999]
                with self.assertRaisesRegex(audit.AuditMismatch, 'image frames or prompt hash'):
                    self.run_records(values)

    def test_decision_model_identity_must_match_consumption(self):
        values = self.fixture()
        values[4][40]['decision']['policy_evidence']['model'] = 'other_model'
        with self.assertRaisesRegex(audit.AuditMismatch, 'model identity differs'):
            self.run_records(values)

    def test_changed_reported_weight_is_detected_across_queries(self):
        values = self.fixture()
        def mutate(record):
            for key in ('weight_sha256', 'weight_sha256_pre', 'weight_sha256_post'):
                record['resources'][key] = 'c' * 64
        changed = self.tamper_consumption(values, mutate)
        for row in values[4][20:40]:
            if row['decision'] is not None and row['decision']['policy_evidence'].get('weight_sha256') is not None:
                row['decision']['policy_evidence']['weight_sha256'] = 'c' * 64
        with self.assertRaisesRegex(audit.AuditMismatch, 'weight SHA-256 changes between queries'):
            self.run_records(values, changed=changed)

    def test_missing_or_invalid_reported_weight_is_an_evidence_gap(self):
        for weight in (None, '', 'not-a-sha256', 'A' * 64):
            with self.subTest(weight=weight):
                values = self.fixture()
                changed = self.tamper_consumption(values, lambda record: record['resources'].__setitem__('weight_sha256', weight))
                with self.assertRaises(audit.EvidenceGap):
                    self.run_records(values, changed=changed)

    def test_weight_snapshot_status_is_checked_without_claiming_authentication(self):
        for status, post in (('pre_post_file_match', 'c' * 64), ('changed', 'c' * 64),
                             ('unavailable', 'c' * 64)):
            with self.subTest(status=status):
                values = self.fixture()
                def mutate(record):
                    record['resources']['weight_evidence_status'] = status
                    record['resources']['weight_sha256_post'] = post
                changed = self.tamper_consumption(values, mutate)
                with self.assertRaisesRegex(audit.AuditMismatch, 'weight file|weight file changed'):
                    self.run_records(values, changed=changed)
        values = self.fixture()
        changed = self.tamper_consumption(values, lambda record: record['resources'].__setitem__(
            'weight_sha256_post', 'not-a-sha256'))
        with self.assertRaisesRegex(audit.EvidenceGap, 'weight file snapshot is invalid'):
            self.run_records(values, changed=changed)
        values = self.fixture()
        changed = self.tamper_consumption(values, lambda record: record['resources'].__setitem__(
            'weight_sha256_post', None))
        with self.assertRaisesRegex(audit.EvidenceGap, 'weight file snapshots are unavailable'):
            self.run_records(values, changed=changed)
        values = self.fixture()
        changed = self.tamper_consumption(values, lambda record: record['resources'].__setitem__(
            'weight_evidence_status', 'unavailable'))
        result = self.run_records(values, changed=changed)
        self.assertIn('model_weight_pre_post_file_status_not_confirmed', result['consumption_gaps'])
        self.assertEqual(result['weight_manifest_binding'], 'unknown')
        self.assertEqual(result['model_identity_config_scope'], 'name_and_revision_only')

    def test_future_sensor_error_is_located_at_the_sensor_frame(self):
        values = self.fixture()
        future = next(item for item in values[6] if item['capture_frame'] == 80)
        future['native_frame'] += 1
        with self.assertRaisesRegex(audit.AuditMismatch, 'sensor frame 80'):
            self.run_records(values)

    def test_invalid_result_fallback_updates_the_next_policy_proposal(self):
        actor, _, _, before, after, _, _ = self.fixture()
        context = before[5]['context']
        previous = after[0]['decision']['proposed_intent']
        self.assertEqual(previous['action'], 'SIDE_LEFT')
        candidates = deepcopy(after[0]['decision']['candidates'])
        actual, selected = audit._selected_candidate(actor, context, previous, candidates, None, set())
        self.assertEqual((len(actual), selected['action']), (1, 'WAIT'))
        proposal = audit._next_proposal(actor, 5, previous, selected)
        self.assertEqual((proposal['sequence'], proposal['action'], proposal['replaces']),
                         (2, 'WAIT', previous['intent_id']))
        later = audit.reconstruct_candidates(actor, context, proposal)
        left = next(item for item in later if item['action'] == 'SIDE_LEFT')
        self.assertEqual(left['goal']['goal_ref'], 'ped_01.side_left.5')

    def test_cli_writes_diagnostic_only(self):
        with TemporaryDirectory(prefix='m05-audit-test-', dir=BATCH / 'work') as directory:
            target = Path(directory)
            target.rmdir()
            code = audit.main(['--fixture', str(FIXTURE), '--group', 'F', '--out', str(target)])
            report = json.loads((target / 'audit.json').read_text(encoding='utf-8'))
            self.assertEqual(code, 0)
            self.assertEqual(report['status'], 'diagnostic_reconstruction')
            self.assertFalse(report['formal_episode_complete'])

    def test_synthetic_pairs_compare_independently_rebuilt_groups(self):
        for left, right in (('A', 'B'), ('C', 'D'), ('D', 'E'), ('E', 'F')):
            with self.subTest(left=left, right=right):
                result = audit.audit_pair_fixtures(FIXTURE, left, FIXTURE, right, pair_id='synthetic')
                self.assertEqual((result['result'], result['common_input_prefix']), ('unknown', 'matched'))
                self.assertEqual(result['compared_frames'], 82)
                self.assertIsNone(result['first_proposal_or_queue_divergence'])
                self.assertIsNone(result['first_activation_or_role_feedback_divergence'])
                self.assertFalse(result['formal_pair_complete'])
                self.assertIn('terminal_coverage', result['unknown'])
                self.assertIn('token_decode_to_response', result['unknown'])

    def test_pair_separates_proposal_from_later_physical_divergence(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['after'][10]['decision']['proposed_intent']['action'] = 'STOP'
        right[1]['before'][15]['context']['own_feedback']['own_state']['position_sl_m'][0] += .1
        # Test the comparator with controlled traces; the public fixture entry
        # re-audits both streams before calling this comparator.
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual(result['first_proposal_or_queue_divergence'], 10)
        self.assertEqual(result['first_activation_or_role_feedback_divergence'], 15)
        self.assertEqual((result['common_input_prefix'], result['compared_frames']), ('matched', 11))
        right[1]['query_inputs'][20]['images'][0]['content_sha256'] = '0' * 64
        self.assertEqual(audit.compare_pair(left, right, pair_id='synthetic')['common_input_prefix'], 'matched')

    def test_pair_checks_first_divergent_frame_inputs_and_seed(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['after'][0]['decision']['proposed_intent']['action'] = 'STOP'
        right[1]['query_inputs'][0]['images'][0]['content_sha256'] = '0' * 64
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual(result['first_proposal_or_queue_divergence'], 0)
        self.assertEqual(result['common_input_prefix'], 'different')
        self.assertIn({'frame': 0, 'field': 'query_images_or_tensor'}, result['common_input_differences'])
        right[1]['spec']['episodes'][0]['seed'] += 1
        with self.assertRaisesRegex(audit.AuditMismatch, 'common conditions differ'):
            audit.compare_pair(left, right, pair_id='synthetic')

    def test_pair_detects_different_image_shape_with_same_rgb_and_tensor_hashes(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        image = right[1]['query_inputs'][20]['images'][0]
        self.assertEqual((image['width'], image['height']), (8, 6))
        image['width'], image['height'] = 6, 8
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual(result['result'], 'different')
        self.assertIn({'frame': 20, 'field': 'query_images_or_tensor'}, result['common_input_differences'])

    def test_activation_difference_does_not_itself_count_as_queue_divergence(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['before'][15]['context']['active_intent']['intent']['action'] = 'STOP'
        right[1]['after'][15]['scheduler_after']['active_intent']['intent']['action'] = 'STOP'
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertIsNone(result['first_proposal_or_queue_divergence'])
        self.assertEqual(result['first_activation_or_role_feedback_divergence'], 15)

    def test_physical_divergence_closes_prefix_before_later_decisions(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['before'][10]['context']['own_feedback']['own_state']['position_sl_m'][0] += .1
        right[1]['after'][20]['decision']['proposed_intent']['action'] = 'STOP'
        right[1]['query_inputs'][20]['images'][0]['content_sha256'] = '0' * 64
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual(result['first_activation_or_role_feedback_divergence'], 10)
        self.assertEqual(result['first_proposal_or_queue_divergence'], 20)
        self.assertEqual((result['common_input_prefix'], result['compared_frames']), ('matched', 10))
        self.assertEqual(result['proposal_frame_input_scope'], 'outside_common_prefix')

    def test_same_frame_physical_and_proposal_divergence_is_not_common_input(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['before'][20]['context']['own_feedback']['own_state']['position_sl_m'][0] += .1
        right[1]['after'][20]['decision']['proposed_intent']['action'] = 'STOP'
        right[1]['query_inputs'][20]['images'][0]['content_sha256'] = '0' * 64
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual((result['first_activation_or_role_feedback_divergence'],
                          result['first_proposal_or_queue_divergence']), (20, 20))
        self.assertEqual((result['compared_frames'], result['proposal_frame_input_scope']), (20, 'outside_common_prefix'))

    def test_different_initial_feedback_is_reported_with_no_common_frames(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['before'][0]['context']['own_feedback']['own_state']['position_sl_m'][0] += .1
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual((result['result'], result['compared_frames']), ('different', 0))
        self.assertIn({'frame': 0, 'field': 'initial_activation_or_role_feedback'}, result['common_input_differences'])

    def test_unequal_trace_lengths_without_divergence_remain_unknown(self):
        left = audit.audit_fixture(FIXTURE, 'A', return_trace=True)
        right = deepcopy(audit.audit_fixture(FIXTURE, 'B', return_trace=True))
        right[1]['before'] = right[1]['before'][:10]
        right[1]['after'] = right[1]['after'][:10]
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual((result['result'], result['coverage']), ('unknown', 'unequal_recorded_lengths'))
        self.assertEqual(result['compared_frames'], 10)

    def test_native_offsets_differ_across_independently_valid_runs(self):
        actor, _, _, before, after, submissions, sensors = self.fixture()
        role = 'roles/' + sha256(actor['actor_id'].encode()).hexdigest() + '/'
        replacements = {}
        for rows, name in ((before, 'before.jsonl'), (after, 'after.jsonl'),
                           (submissions, 'scheduler_submissions.jsonl'), (sensors, 'sensors.jsonl')):
            for row in rows:
                row['native_frame'] += 1000
                decision = row.get('decision')
                if decision is not None and 'native_frames' in decision['policy_evidence']:
                    decision['policy_evidence']['native_frames'] = [x + 1000 for x in decision['policy_evidence']['native_frames']]
            replacements[role + name] = rows
        for frame in (0, 20, 40, 60, 80):
            relative = role + f'consumption/{frame}.json'
            record = json.loads(self.archive.read('F/capture/' + relative))
            for image in record['images']:
                image['native_frame'] += 1000
            raw = audit.canonical_bytes(record) + b'\n'
            replacements[relative] = raw
            digest = sha256(raw).hexdigest()
            after[frame]['consumed_evidence_ref']['sha256'] = digest
            after[frame]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = digest
        for name in ('before.jsonl', 'after.jsonl', 'scheduler_submissions.jsonl', 'sensors.jsonl'):
            relative = role + name
            replacements[relative] = b''.join(audit.canonical_bytes(row) + b'\n' for row in replacements[relative])
        manifest = json.loads(self.archive.read('F/capture/manifest.json'))
        for item in manifest['partitions']:
            if item['relative_path'] in replacements:
                raw = replacements[item['relative_path']]
                item['sha256'] = sha256(raw).hexdigest()
                if 'nbytes' in item:
                    item['nbytes'] = len(raw)
        with TemporaryDirectory(prefix='m05-native-offset-', dir=BATCH / 'work') as directory:
            shifted = Path(directory) / 'fixture.zip'
            with zipfile.ZipFile(shifted, 'w', compression=zipfile.ZIP_DEFLATED) as out:
                for name in self.archive.namelist():
                    if name.startswith('F/'):
                        relative = name.removeprefix('F/capture/')
                        if name == 'F/capture/manifest.json':
                            raw = audit.canonical_bytes(manifest) + b'\n'
                        else:
                            raw = replacements[relative] if relative in replacements else self.archive.read(name)
                        out.writestr(name, raw)
            self.assertEqual(audit.audit_fixture(shifted, 'F')['result'], 'passed')
            pair = audit.audit_pair_fixtures(FIXTURE, 'F', shifted, 'F', pair_id='synthetic')
            self.assertEqual((pair['result'], pair['common_input_prefix']), ('unknown', 'matched'))
            self.assertIn('terminal_coverage', pair['unknown'])

    def test_pair_cli_reports_diagnostic_not_formal_acceptance(self):
        with TemporaryDirectory(prefix='m05-pair-test-', dir=BATCH / 'work') as directory:
            target = Path(directory)
            target.rmdir()
            code = audit.main(['--left-fixture', str(FIXTURE), '--left-group', 'A',
                               '--right-fixture', str(FIXTURE), '--right-group', 'B',
                               '--pair-id', 'synthetic', '--out', str(target)])
            report = json.loads((target / 'audit.json').read_text(encoding='utf-8'))
            self.assertEqual((code, report['status']), (1, 'diagnostic_pair'))
            self.assertEqual(report['common_input_prefix'], 'matched')
            self.assertFalse(report['formal_pair_complete'])


@unittest.skipUnless(MATCHED_FIXTURE.is_file(), 'B099 full-size synthetic fixture is not present in batch work')
class MatchedCameraFixtureTests(unittest.TestCase):
    def test_fixture_metadata_permission_failure_is_an_evidence_gap(self):
        with patch.object(Path, 'is_file', side_effect=PermissionError('fixture metadata unavailable')):
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be inspected') as caught:
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
        self.assertIsInstance(caught.exception.__cause__, PermissionError)
        with patch.object(Path, 'stat', side_effect=PermissionError(13, 'fixture metadata unavailable')):
            with self.assertRaises(audit.EvidenceGap):
                audit.audit_fixture(MATCHED_FIXTURE, 'A')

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
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be entered') as caught:
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
            self.assertIsInstance(caught.exception.__cause__, OSError)
        with patch.object(Path, 'open', return_value=FailedEnterAndClose()):
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be entered') as caught:
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
            self.assertEqual(str(caught.exception.__cause__), 'enter failed')
            self.assertIn('fixture close also failed: OSError', caught.exception.__notes__)
        with patch.object(Path, 'open', return_value=FailedExit(MATCHED_FIXTURE.read_bytes())):
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be closed') as caught:
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
            self.assertIsInstance(caught.exception.__cause__, OSError)
        with patch.object(Path, 'open', return_value=FailedExit(b'not a zip')):
            with self.assertRaises(audit.AuditMismatch) as caught:
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
            self.assertIn('fixture close also failed: OSError', caught.exception.__notes__)
        with patch.object(Path, 'open', return_value=SuppressingExit(b'not a zip')):
            with self.assertRaises(audit.AuditMismatch):
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
        with patch.object(Path, 'open', return_value=FailedReadAndExit()):
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be read') as caught:
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
            self.assertEqual(str(caught.exception.__cause__), 'read failed')
            self.assertIn('fixture close also failed: OSError', caught.exception.__notes__)

    def test_fixture_cli_records_secondary_close_failure(self):
        class FailedExit(BytesIO):
            def __exit__(self, *args):
                super().__exit__(*args)
                raise OSError('close failed')
        real_open = Path.open
        def open_fixture(path, *args, **kwargs):
            if path == MATCHED_FIXTURE and args and args[0] == 'rb':
                return FailedExit(b'not a zip')
            return real_open(path, *args, **kwargs)
        with TemporaryDirectory(prefix='m05-io-test-', dir=BATCH / 'work') as directory:
            target = Path(directory)
            self.assertEqual(target.resolve().parent, (BATCH / 'work').resolve())
            target.rmdir()
            with patch.object(Path, 'open', open_fixture):
                code = audit.main(['--fixture', str(MATCHED_FIXTURE), '--group', 'A', '--out', str(target)])
            report = json.loads((target / 'audit.json').read_text(encoding='utf-8'))
        self.assertEqual((code, report['result']), (1, 'failed'))
        self.assertIn('fixture close also failed: OSError', report['notes'])

    def test_unreadable_fixture_is_an_evidence_gap(self):
        with patch.object(Path, 'open', side_effect=PermissionError('fixture unavailable')):
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be opened'):
                audit.audit_fixture(MATCHED_FIXTURE, 'A')
        class FailedRead(BytesIO):
            def read(self, *args): raise OSError('fixture read interrupted')
        with patch.object(Path, 'open', return_value=FailedRead()):
            with self.assertRaisesRegex(audit.EvidenceGap, 'cannot be read'):
                audit.audit_fixture(MATCHED_FIXTURE, 'A')

    def test_fixture_hash_and_parser_use_the_same_bytes(self):
        original = MATCHED_FIXTURE.read_bytes()
        real_open = Path.open
        class ReplaceOnRewind(BytesIO):
            def seek(self, offset, whence=0):
                if offset == 0 and whence == 0 and self.tell() > 0:
                    super().seek(0); super().truncate(); super().write(b'changed archive')
                return super().seek(offset, whence)
        def open_fixture(path, *args, **kwargs):
            if path == MATCHED_FIXTURE and args and args[0] == 'rb':
                return ReplaceOnRewind(original)
            return real_open(path, *args, **kwargs)
        with patch.object(Path, 'open', open_fixture):
            result = audit.audit_fixture(MATCHED_FIXTURE, 'A')
        self.assertEqual((result['result'], result['fixture_sha256']), ('passed', MATCHED_SHA))

    def test_six_groups_match_frozen_camera_dimensions(self):
        self.assertEqual(sha256(MATCHED_FIXTURE.read_bytes()).hexdigest(), MATCHED_SHA)
        for group in 'ABCDEF':
            with self.subTest(group=group):
                result = audit.audit_fixture(MATCHED_FIXTURE, group)
                self.assertEqual((result['result'], result['frames'], result['queries']), ('passed', 82, 5))
                self.assertEqual(result['image_dimensions_vs_config'], 'matched')
                self.assertEqual(result['image_dimension_mismatches'], [])
                self.assertFalse(result['formal_episode_complete'])

    def test_full_size_pair_retains_unknown_terminal_coverage(self):
        result = audit.audit_pair_fixtures(MATCHED_FIXTURE, 'A', MATCHED_FIXTURE, 'B', pair_id='synthetic')
        self.assertEqual((result['common_input_prefix'], result['result']), ('matched', 'unknown'))
        self.assertEqual([item['image_dimensions_vs_config'] for item in result['inputs']], ['matched', 'matched'])
        self.assertEqual(result['recorded_weight_sha256_comparison'], 'matched')
        self.assertEqual(result['weight_manifest_binding'], 'unknown')
        self.assertIn('terminal_coverage', result['unknown'])
        self.assertFalse(result['formal_pair_complete'])

    def test_pair_with_no_recorded_weight_retains_unknown_comparison(self):
        left = audit.audit_fixture(MATCHED_FIXTURE, 'A', return_trace=True)
        right = audit.audit_fixture(MATCHED_FIXTURE, 'B', return_trace=True)
        left[0]['recorded_weight_sha256'] = None
        left[0]['recorded_weight_consistency'] = 'unknown'
        result = audit.compare_pair(left, right, pair_id='synthetic')
        self.assertEqual((result['recorded_weight_sha256_comparison'], result['common_conditions'],
                          result['common_input_prefix'], result['result']), ('unknown', 'unknown', 'unknown', 'unknown'))
        self.assertIn('between_run_recorded_weight_comparison', result['unknown'])

    def test_rehashed_pair_with_different_stable_weights_is_different(self):
        with TemporaryDirectory(prefix='m05-weight-pair-', dir=BATCH / 'work') as directory:
            forged = Path(directory) / 'fixture.zip'
            with zipfile.ZipFile(MATCHED_FIXTURE) as source, zipfile.ZipFile(forged, 'w', zipfile.ZIP_DEFLATED) as output:
                replacements = {}
                for group, weight in (('A', 'b' * 64), ('B', 'c' * 64)):
                    actor_path, spec_path = group + '/role_actor_spec.json', group + '/run_spec.json'
                    actor, spec = json.loads(source.read(actor_path)), json.loads(source.read(spec_path))
                    actor['behavior']['pure_visual_model'].update(model='fixture', revision='rev')
                    for item in spec['scene']['actors']:
                        if item['actor_id'] == actor['actor_id']:
                            item['behavior']['pure_visual_model'].update(model='fixture', revision='rev')
                    replacements[actor_path] = audit.canonical_bytes(actor) + b'\n'
                    replacements[spec_path] = audit.canonical_bytes(spec) + b'\n'
                    role = 'roles/' + sha256(actor['actor_id'].encode()).hexdigest() + '/'
                    prefix = group + '/capture/'
                    consumption_names = [name for name in source.namelist()
                                         if name.startswith(prefix + role + 'consumption/') and name.endswith('.json')]
                    hashes = {}
                    for name in consumption_names:
                        record = json.loads(source.read(name))
                        for key in ('weight_sha256', 'weight_sha256_pre', 'weight_sha256_post'):
                            record['resources'][key] = weight
                        raw = audit.canonical_bytes(record) + b'\n'
                        replacements[name] = raw
                        hashes[name.removeprefix(prefix)] = sha256(raw).hexdigest()
                    after_path = prefix + role + 'after.jsonl'
                    after = [json.loads(line) for line in source.read(after_path).splitlines()]
                    for row in after:
                        decision = row.get('decision')
                        if decision is not None:
                            evidence = decision['policy_evidence']
                            if evidence.get('weight_sha256') is not None:
                                evidence['weight_sha256'] = weight
                            ref = evidence.get('consumed_evidence_ref')
                            if ref is not None:
                                ref['sha256'] = hashes[ref['relative_path']]
                        ref = row.get('consumed_evidence_ref')
                        if ref is not None:
                            ref['sha256'] = hashes[ref['relative_path']]
                    replacements[after_path] = b''.join(audit.canonical_bytes(row) + b'\n' for row in after)
                    manifest_path = prefix + 'manifest.json'
                    manifest = json.loads(source.read(manifest_path))
                    for item in manifest['partitions']:
                        name = prefix + item['relative_path']
                        if name in replacements:
                            raw = replacements[name]
                            item['sha256'] = sha256(raw).hexdigest()
                            if 'nbytes' in item:
                                item['nbytes'] = len(raw)
                    replacements[manifest_path] = audit.canonical_bytes(manifest) + b'\n'
                for name in source.namelist():
                    if name.startswith(('A/', 'B/')):
                        output.writestr(name, replacements.get(name, source.read(name)))
            for group, weight in (('A', 'b' * 64), ('B', 'c' * 64)):
                single = audit.audit_fixture(forged, group)
                self.assertEqual(single['model_identity_vs_config'], 'matched')
                self.assertEqual((single['recorded_weight_consistency'], single['recorded_weight_sha256']),
                                 ('stable', weight))
                self.assertEqual(single['image_dimensions_vs_config'], 'matched')
            result = audit.audit_pair_fixtures(forged, 'A', forged, 'B', pair_id='synthetic')
            self.assertEqual((result['recorded_weight_sha256_comparison'], result['result']), ('different', 'different'))
            self.assertEqual((result['common_conditions'], result['common_input_prefix']), ('different', 'different'))
            self.assertIn({'frame': None, 'field': 'recorded_model_weight_sha256'}, result['common_input_differences'])
            self.assertEqual(result['weight_manifest_binding'], 'unknown')
            self.assertIn('model_weight_resource_manifest_binding', result['unknown'])
            self.assertFalse(result['formal_pair_complete'])


@unittest.skipUnless(LEGACY_FIXTURE.is_file(), 'B099 historical fixture is not present in batch work')
class HistoricalFixtureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if sha256(LEGACY_FIXTURE.read_bytes()).hexdigest() != LEGACY_SHA:
            raise ValueError('B099 historical fixture hash differs')
        cls.archive = zipfile.ZipFile(LEGACY_FIXTURE)
        cls.addClassCleanup(cls.archive.close)

    def test_both_historical_groups_reconstruct_without_claiming_v1_request(self):
        for group in ('historical_none', 'historical_recent'):
            with self.subTest(group=group):
                result = audit.audit_fixture(LEGACY_FIXTURE, group)
                self.assertEqual((result['result'], result['frames'], result['queries']), ('passed', 82, 5))
                self.assertNotIn('request_fields', result['verified'])
                self.assertIn('historical_actual_request_fields_not_in_v1_capture', result['unknown'])
                self.assertFalse(result['formal_episode_complete'])

    def test_rehashed_historical_prompt_history_tampering_is_rejected(self):
        group = 'historical_recent'
        actor = json.loads(self.archive.read(group + '/role_actor_spec.json'))
        role = 'roles/' + sha256(actor['actor_id'].encode()).hexdigest() + '/'
        consumed_path = role + 'consumption/20.json'
        after_path = role + 'after.jsonl'
        record = json.loads(self.archive.read(group + '/capture/' + consumed_path))
        old = 'Your recent decisions: [{"frame":0,"action":"SIDE_LEFT"}]'
        new = 'Your recent decisions: [{"frame":0,"action":"STOP"}]'
        self.assertIn(old, record['prompt'])
        record['prompt'] = record['prompt'].replace(old, new, 1)
        record['prompt_sha256'] = sha256(record['prompt'].encode()).hexdigest()
        consumed_raw = audit.canonical_bytes(record) + b'\n'
        digest = sha256(consumed_raw).hexdigest()
        after = [json.loads(line) for line in self.archive.read(group + '/capture/' + after_path).splitlines()]
        after[20]['consumed_evidence_ref']['sha256'] = digest
        after[20]['decision']['policy_evidence']['consumed_evidence_ref']['sha256'] = digest
        after[20]['decision']['policy_evidence']['prompt_sha256'] = record['prompt_sha256']
        after_raw = b''.join(audit.canonical_bytes(item) + b'\n' for item in after)
        manifest = json.loads(self.archive.read(group + '/capture/manifest.json'))
        for item in manifest['partitions']:
            if item['relative_path'] == consumed_path:
                item['sha256'] = digest
                item['nbytes'] = len(consumed_raw)
            if item['relative_path'] == after_path:
                item['sha256'] = sha256(after_raw).hexdigest()
        replacements = {group + '/capture/' + consumed_path: consumed_raw,
                        group + '/capture/' + after_path: after_raw,
                        group + '/capture/manifest.json': audit.canonical_bytes(manifest) + b'\n'}
        with TemporaryDirectory(prefix='m05-legacy-forged-', dir=BATCH / 'work') as directory:
            forged = Path(directory) / 'fixture.zip'
            with zipfile.ZipFile(forged, 'w', compression=zipfile.ZIP_DEFLATED) as out:
                for name in self.archive.namelist():
                    if name.startswith(group + '/'):
                        out.writestr(name, replacements.get(name, self.archive.read(name)))
            with self.assertRaisesRegex(audit.AuditMismatch, 'independently reconstructed prompt'):
                audit.audit_fixture(forged, group)


@unittest.skipUnless(MATCHED_LEGACY_FIXTURE.is_file(), 'B099 full-size historical fixture is not present in batch work')
class MatchedHistoricalFixtureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if sha256(MATCHED_LEGACY_FIXTURE.read_bytes()).hexdigest() != MATCHED_LEGACY_SHA:
            raise ValueError('B099 full-size historical fixture hash differs')

    def test_both_historical_groups_preserve_v1_request_gap(self):
        for group in ('historical_none', 'historical_recent'):
            with self.subTest(group=group):
                result = audit.audit_fixture(MATCHED_LEGACY_FIXTURE, group)
                self.assertEqual((result['result'], result['frames'], result['queries'],
                                  result['queries_with_pending_intent']), ('passed', 82, 5, 3))
                self.assertEqual(result['image_dimensions_vs_config'], 'matched')
                self.assertEqual(result['model_identity_vs_config'], 'different')
                self.assertIn('historical_actual_request_fields_not_in_v1_capture', result['unknown'])
                self.assertFalse(result['formal_episode_complete'])

    def test_historical_pair_preserves_unverified_coverage_and_request(self):
        result = audit.audit_pair_fixtures(MATCHED_LEGACY_FIXTURE, 'historical_none',
                                          MATCHED_LEGACY_FIXTURE, 'historical_recent', pair_id='synthetic')
        self.assertEqual((result['common_input_prefix'], result['compared_frames'], result['result']),
                         ('matched', 82, 'unknown'))
        self.assertIn('terminal_coverage', result['unknown'])
        self.assertIn('historical_actual_request_fields_not_in_v1_capture', result['unknown'])
        self.assertTrue(all(item['image_dimensions_vs_config'] == 'matched' for item in result['inputs']))
        self.assertTrue(all(item['model_identity_vs_config'] == 'different' for item in result['inputs']))
        self.assertFalse(result['formal_pair_complete'])


if __name__ == '__main__':
    unittest.main()
