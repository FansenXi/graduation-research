"""Exercise synthetic stage-gate and owned-process planning without dispatch."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import unittest

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
import m05_supervisor as supervisor


def digest(value):
    return sha256(value.encode('utf-8')).hexdigest()


class StageGateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = 'batches/B098_action_memory_20261110/records/m05_execution_schedule_v1.json'
        cls.schedule = subprocess.check_output(['git', 'show', '42ca42d:' + path], cwd=ROOT)
        if sha256(cls.schedule).hexdigest() != supervisor.SCHEDULE_SHA256:
            raise ValueError('registered schedule hash differs')
        cls.rows = [row for row in json.loads(cls.schedule)['trials'] if row['stage'] == 1]

    def fixture(self, tier='trusted_host'):
        binding = {'plan_id': 'plan_1', 'schedule_sha256': supervisor.SCHEDULE_SHA256,
                   'source_manifest_sha256': digest('source'), 'model_resources_sha256': digest('models'),
                   'gpu_uuid': supervisor.GPU_UUID, 'cleanup_tier': tier,
                   'run_spec_sha256_by_episode': {row['episode_id']: digest('spec_' + row['episode_id'])
                                                   for row in self.rows}}
        receipts, attempts = [], []
        for row in self.rows:
            episode = row['episode_id']
            run_id, attempt_id = 'run_' + episode, 'attempt_' + episode
            identity = {'plan_id': binding['plan_id'], 'episode_id': episode, 'run_id': run_id,
                        'attempt_id': attempt_id, 'run_spec_sha256': binding['run_spec_sha256_by_episode'][episode]}
            checks = {name: dict(identity, status='verified', sha256=digest(name + '_' + episode))
                      for name in supervisor.CHECKS}
            for name in ('role_audit', 'evaluation_replay'):
                checks[name].update(main_trace_sha256=checks['main_trace']['sha256'],
                                    capture_sha256=checks['capture']['sha256'])
            checks['cleanup'].update(evidence_tier=tier,
                                     lifecycle_coverage='unobserved' if tier == 'trusted_host' else 'verified_complete',
                                     lifecycle_proof_sha256=None if tier == 'trusted_host' else digest('lifecycle_' + episode),
                                     resource_checks={name: 'verified' for name in supervisor.RESOURCE_CHECKS})
            receipt = {'schema_version': 'b098.m05_stage1_receipt_diagnostic.v2', 'status': 'accepted',
                       'plan_id': binding['plan_id'], 'schedule_sha256': binding['schedule_sha256'],
                       'source_manifest_sha256': binding['source_manifest_sha256'],
                       'model_resources_sha256': binding['model_resources_sha256'],
                       'gpu_uuid': binding['gpu_uuid'], 'cleanup_tier': tier, 'episode_id': episode,
                       'seed': row['seed'], 'repeat': row['repeat'], 'pair_id': row['pair_id'],
                       'group': row['group'], 'run_id': run_id, 'attempt_id': attempt_id,
                       'run_spec_sha256': identity['run_spec_sha256'], 'checks': checks}
            receipts.append(receipt)
            attempts.append({'plan_id': binding['plan_id'], 'episode_id': episode, 'run_id': run_id,
                             'attempt_id': attempt_id, 'attempt_index': 1, 'status': 'accepted', 'reason': None})
        return receipts, binding, attempts

    def test_all_scheduled_receipts_are_diagnostic_only_for_both_tiers(self):
        for tier in supervisor.TIERS:
            with self.subTest(tier=tier):
                receipts, binding, attempts = self.fixture(tier)
                result = supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)
                self.assertEqual((result['stage1_coverage'], result['accepted_episodes']), ('consistent', 16))
                self.assertEqual((result['cleanup_tier'], result['external_authentication']), (tier, 'not_checked'))
                self.assertFalse(result['dispatch_ready'])

    def test_schedule_source_gpu_and_scope_mismatches_fail_closed(self):
        for mutation in ('schedule', 'source', 'model', 'gpu', 'tier', 'runspec', 'seed', 'pair', 'group'):
            with self.subTest(mutation=mutation):
                receipts, binding, attempts = self.fixture()
                schedule = self.schedule
                if mutation == 'schedule': schedule += b' '
                elif mutation == 'source': receipts[0]['source_manifest_sha256'] = digest('other')
                elif mutation == 'model': receipts[0]['model_resources_sha256'] = digest('other')
                elif mutation == 'gpu': receipts[0]['gpu_uuid'] = 'GPU-other'
                elif mutation == 'tier': receipts[0]['checks']['cleanup']['evidence_tier'] = 'enhanced'
                elif mutation == 'runspec': receipts[0]['run_spec_sha256'] = digest('other')
                elif mutation == 'seed': receipts[0]['seed'] += 1
                elif mutation == 'pair': receipts[0]['pair_id'] = 'wrong'
                else: receipts[0]['group'] = 'wrong'
                with self.assertRaises(supervisor.SupervisorEvidenceError):
                    supervisor.check_stage1_receipts(schedule, receipts, binding, attempts)

    def test_missing_duplicate_or_unverified_evidence_is_rejected(self):
        for mutation in ('missing', 'duplicate_episode', 'unknown_capture', 'wrong_attempt', 'wrong_trace', 'wrong_capture'):
            with self.subTest(mutation=mutation):
                receipts, binding, attempts = self.fixture()
                if mutation == 'missing': receipts.pop()
                elif mutation == 'duplicate_episode': receipts[-1] = deepcopy(receipts[0])
                elif mutation == 'unknown_capture': receipts[0]['checks']['capture']['status'] = 'unknown'
                elif mutation == 'wrong_attempt': receipts[0]['checks']['device']['attempt_id'] = 'other_attempt'
                elif mutation == 'wrong_trace': receipts[0]['checks']['role_audit']['main_trace_sha256'] = digest('other')
                else: receipts[0]['checks']['evaluation_replay']['capture_sha256'] = digest('other')
                with self.assertRaises(supervisor.SupervisorEvidenceError):
                    supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)

    def test_each_cleanup_resource_must_be_verified(self):
        for resource in supervisor.RESOURCE_CHECKS:
            with self.subTest(resource=resource):
                receipts, binding, attempts = self.fixture()
                receipts[0]['checks']['cleanup']['resource_checks'][resource] = 'unknown'
                with self.assertRaisesRegex(supervisor.SupervisorEvidenceError, 'resource release'):
                    supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)
        for mutation in ('missing', 'extra'):
            with self.subTest(mutation=mutation):
                receipts, binding, attempts = self.fixture()
                checks = receipts[0]['checks']['cleanup']['resource_checks']
                if mutation == 'missing': del checks['lock_released']
                else: checks['unregistered'] = 'verified'
                with self.assertRaises(supervisor.SupervisorEvidenceError):
                    supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)

    def test_lifecycle_proof_matches_frozen_tier(self):
        receipts, binding, attempts = self.fixture('trusted_host')
        receipts[0]['checks']['cleanup'].update(lifecycle_coverage='verified_complete',
                                                lifecycle_proof_sha256=digest('complete'))
        self.assertEqual(supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)['status'],
                         'diagnostic_only')
        for tier, coverage, proof in (
            ('enhanced', 'unobserved', None),
            ('enhanced', 'verified_complete', None),
            ('enhanced', 'verified_complete', 'not-a-hash'),
            ('trusted_host', 'unobserved', digest('misleading')),
            ('trusted_host', 'unknown', None),
        ):
            with self.subTest(tier=tier, coverage=coverage, proof=proof):
                receipts, binding, attempts = self.fixture(tier)
                receipts[0]['checks']['cleanup'].update(lifecycle_coverage=coverage, lifecycle_proof_sha256=proof)
                with self.assertRaises(supervisor.SupervisorEvidenceError):
                    supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)

    def test_old_cleanup_receipt_schema_is_rejected(self):
        receipts, binding, attempts = self.fixture()
        receipts[0]['schema_version'] = 'b098.m05_stage1_receipt_diagnostic.v1'
        with self.assertRaisesRegex(supervisor.SupervisorEvidenceError, 'accepted diagnostic'):
            supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)

    def test_failed_attempt_precedes_selected_attempt_and_ids_are_unique(self):
        receipts, binding, attempts = self.fixture()
        accepted = attempts[0]
        failed = dict(accepted, run_id='failed_run', attempt_id='failed_attempt', attempt_index=1,
                      status='failed', reason='capture evidence unavailable')
        accepted['attempt_index'] = 2
        attempts.append(failed)
        result = supervisor.check_stage1_receipts(self.schedule, receipts, binding, attempts)
        self.assertEqual(result['attempts'], 17)
        self.assertEqual(result['retry_adjudication'], 'not_independently_verified')
        for mutation in ('gap', 'reuse_run', 'reuse_attempt', 'unresolved', 'blank_reason', 'after_acceptance'):
            with self.subTest(mutation=mutation):
                rows = deepcopy(attempts)
                if mutation == 'gap': rows[-1]['attempt_index'] = 3
                elif mutation == 'reuse_run': rows[-1]['run_id'] = rows[1]['run_id']
                elif mutation == 'reuse_attempt': rows[-1]['attempt_id'] = rows[1]['attempt_id']
                elif mutation == 'unresolved': rows[-1]['status'] = 'incomplete'
                elif mutation == 'blank_reason': rows[-1]['reason'] = ' \t '
                else: rows[-1]['attempt_index'], rows[0]['attempt_index'] = 2, 1
                with self.assertRaises(supervisor.SupervisorEvidenceError):
                    supervisor.check_stage1_receipts(self.schedule, receipts, binding, rows)

    def test_formal_supervisor_refuses_without_reading_package(self):
        with self.assertRaisesRegex(RuntimeError, 'not yet implemented'):
            supervisor.main(['--package', 'not_a_real_package', '--slot-id', 'synthetic'])


class CleanupPlanTests(unittest.TestCase):
    @staticmethod
    def process(pid, parent, *, start=None, pgid=100, boot='boot1', namespace='ns1', container='container1'):
        return {'pid': pid, 'start_ticks': start or pid * 10, 'pgid': pgid, 'parent_pid': parent,
                'parent_start_ticks': parent * 10 if parent is not None else None,
                'boot_id': boot, 'pid_namespace': namespace, 'container_id': container}

    def test_owned_descendants_are_planned_first_without_group_signals(self):
        root = self.process(100, 1)
        child = self.process(101, 100)
        grandchild = self.process(102, 101)
        outsider = self.process(999, 1, pgid=100, container='other')
        result = supervisor.plan_owned_cleanup([root, child, grandchild], [root, child, grandchild, outsider],
                                               tier='trusted_host')
        self.assertEqual([item['pid'] for item in result['targets']], [102, 101, 100])
        self.assertEqual(result['lifecycle_coverage'], 'not_established')
        self.assertFalse(result['signals_sent'])
        self.assertFalse(result['dispatch_ready'])

    def test_identity_conflicts_and_unknown_descendants_never_become_targets(self):
        root, child = self.process(100, 1), self.process(101, 100)
        for mutation in ('reused_pid', 'changed_group', 'unknown_child'):
            with self.subTest(mutation=mutation):
                observed = [deepcopy(root), deepcopy(child)]
                if mutation == 'reused_pid': observed[1]['start_ticks'] += 1
                elif mutation == 'changed_group': observed[1]['pgid'] += 1
                else: observed.append(self.process(102, 101))
                result = supervisor.plan_owned_cleanup([root, child], observed, tier='enhanced')
                self.assertEqual(result['targets'], [])
                self.assertTrue(result['identity_conflicts'] or result['unverified_descendants'])
                self.assertFalse(result['signals_sent'])

    def test_exited_process_and_namespace_mismatch_are_separate(self):
        root, child = self.process(100, 1), self.process(101, 100)
        result = supervisor.plan_owned_cleanup([root, child], [root], tier='trusted_host')
        self.assertEqual(result['exited_pids'], [101])
        self.assertEqual([item['pid'] for item in result['targets']], [100])
        with self.assertRaisesRegex(supervisor.SupervisorEvidenceError, 'one boot and PID namespace'):
            supervisor.plan_owned_cleanup([root], [dict(root, pid_namespace='ns2')], tier='trusted_host')
        with self.assertRaises(supervisor.SupervisorEvidenceError):
            supervisor.plan_owned_cleanup([root, dict(child, parent_pid=101)], [root], tier='trusted_host')

    def test_reused_parent_cannot_establish_a_descendant_relationship(self):
        root, child = self.process(100, 1), self.process(101, 100)
        child['parent_start_ticks'] += 1
        with self.assertRaisesRegex(supervisor.SupervisorEvidenceError, 'parent process identity mismatch'):
            supervisor.plan_owned_cleanup([root, child], [root, child], tier='trusted_host')


if __name__ == '__main__':
    unittest.main()
