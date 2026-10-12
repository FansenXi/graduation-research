"""Independent boundary tests for policy-update evidence and planning."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from policy_verification.storage import load_workspace
from policy_verification.analysis import validate_workspace, compare_policies
from policy_verification.planning import plan_tests
from policy_verification.models import ValidationError


class SystemContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'workspace'
        self.path.mkdir()
        self.registry = {'schema_version': 1, 'policies': [
            {'policy_id': 'parent', 'policy_sha256': 'a'*64, 'evidence_kind': 'real'},
            {'policy_id': 'child', 'policy_sha256': 'b'*64,
             'parent_policy_id': 'parent', 'evidence_kind': 'real'},
        ]}
        self.evidence = []
        for policy, digest, success in [('parent', 'a'*64, True), ('child', 'b'*64, False)]:
            self.evidence.append({
                'evidence_id': policy+'-0', 'policy_id': policy, 'policy_sha256': digest,
                'task': 'put_bowl', 'condition': 'nominal', 'initial_state_id': 0,
                'initial_state_sha256': 'c'*64, 'seed': 17,
                'execution_config_sha256': 'd'*64,
                'status': 'success' if success else 'failure', 'success': success,
                'evidence_kind': 'real',
            })
        self.costs = []
        self.candidates = [
            {'candidate_id': 'probe-'+str(i), 'parent_policy_id': 'parent', 'child_policy_id': 'child',
             'task': 'put_bowl', 'condition': 'nominal',
             'initial_state_id': i, 'initial_state_sha256': str(i)*64, 'seed': 17,
             'execution_config_sha256': 'd'*64, 'estimated_cost': cost,
             'cost_unit': 'seconds', 'drift_score': score, 'risk_score': score,
             'uncertainty_score': .5}
            for i, cost, score in [(1, 3., .9), (2, 2., .4), (3, 8., .1)]
        ]
        self.save()

    def save(self):
        (self.path/'registry.json').write_text(json.dumps(self.registry))
        (self.path/'evidence.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in self.evidence))
        (self.path/'costs.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in self.costs))
        (self.path/'candidates.json').write_text(json.dumps({'schema_version': 1, 'candidates': self.candidates}))

    def validate(self):
        return validate_workspace(load_workspace(self.path))

    def test_valid_fixed_pool_stays_undecided(self):
        self.validate()
        result = compare_policies(load_workspace(self.path), 'parent', 'child')
        self.assertEqual(result['decision'], 'UNDECIDED')
        self.assertEqual(result['aggregate']['n10'], 1)
        self.assertEqual(result['aggregate']['q_loss'], 1)
        self.assertEqual(result['aggregate']['delta'], -1)

    def test_pair_hash_and_execution_mismatch_cannot_be_aggregated(self):
        for field in ['initial_state_sha256', 'execution_config_sha256']:
            with self.subTest(field=field):
                original = self.evidence[1][field]
                self.evidence[1][field] = 'e'*64
                self.save()
                with self.assertRaises(ValidationError):
                    compare_policies(load_workspace(self.path), 'parent', 'child')
                self.evidence[1][field] = original

    def test_technical_error_is_not_a_failed_task(self):
        self.evidence[1].update(status='error', success=None, error='render failed')
        self.save()
        report = compare_policies(load_workspace(self.path), 'parent', 'child')
        self.assertEqual(report['aggregate']['technical_error_pairs'], 1)
        self.assertEqual(report['aggregate']['valid_pairs'], 0)
        self.assertIsNone(report['aggregate']['delta'])
        self.assertFalse(report['aggregate']['complete'])

    def test_missing_counterpart_is_explicit(self):
        self.evidence.pop()
        self.save()
        report = compare_policies(load_workspace(self.path), 'parent', 'child')
        self.assertFalse(report['aggregate']['complete'])
        self.assertEqual(report['aggregate']['valid_pairs'], 0)
        self.assertEqual(report['unmatched_evidence'][0]['missing_policy'], 'child')

    def test_budget_bounds_and_strategy_determinism(self):
        workspace = load_workspace(self.path)
        for strategy in ['uniform', 'drift', 'risk-uncertainty']:
            with self.subTest(strategy=strategy):
                plan = plan_tests(workspace, 'parent', 'child', strategy, 5)
                self.assertEqual(plan, plan_tests(workspace, 'parent', 'child', strategy, 5))
                self.assertLessEqual(plan['planned_cost'], 5)
                self.assertEqual(sum(row['estimated_cost'] for row in plan['selected']), plan['planned_cost'])
                self.assertEqual(plan['decision'], 'UNDECIDED')
                self.assertFalse(plan['execution_performed'])
                self.assertEqual({r['candidate_id'] for r in plan['selected']}, {'probe-1', 'probe-2'})
        self.assertEqual(plan_tests(workspace, 'parent', 'child', 'uniform', 0)['selected'], [])

    def test_candidate_scores_are_bound_to_update(self):
        self.registry['policies'].append({'policy_id': 'other-child', 'policy_sha256': 'f'*64,
                                         'parent_policy_id': 'parent', 'evidence_kind': 'real'})
        self.candidates[0]['child_policy_id'] = 'other-child'
        self.save()
        plan = plan_tests(load_workspace(self.path), 'parent', 'child', 'drift', 20)
        self.assertNotIn('probe-1', [r['candidate_id'] for r in plan['selected']])

    def test_completed_pairs_are_not_scheduled_again(self):
        candidate = dict(self.candidates[0])
        candidate.update(candidate_id='completed', initial_state_id=0, initial_state_sha256='c'*64)
        self.candidates.append(candidate)
        self.save()
        plan = plan_tests(load_workspace(self.path), 'parent', 'child', 'drift', 50)
        self.assertNotIn('completed', [r['candidate_id'] for r in plan['selected']])
        self.assertIn({'candidate_id': 'completed', 'reason': 'already_complete_pair'}, plan['excluded'])

    def test_incomplete_run_receipt_stays_visible(self):
        self.evidence[1]['provenance'] = {'source_completed': False}
        self.save()
        report = compare_policies(load_workspace(self.path), 'parent', 'child')
        self.assertFalse(report['aggregate']['complete'])
        self.assertEqual(report['decision'], 'UNDECIDED')

    def test_missing_costs_are_unknown(self):
        report = compare_policies(load_workspace(self.path), 'parent', 'child')
        self.assertEqual(report['historical_costs']['totals_by_evidence_kind_and_unit'], {})
        self.assertIn('unknown', report['historical_costs']['coverage'])

    def test_large_budget_does_not_erase_small_selected_cost(self):
        self.candidates = [dict(self.candidates[0], estimated_cost=1)]
        self.save()
        plan = plan_tests(load_workspace(self.path), 'parent', 'child', 'uniform', 1e30)
        self.assertEqual(len(plan['selected']), 1)
        self.assertEqual(plan['planned_cost'], 1)

    def test_tiny_cost_does_not_allow_budget_overspend(self):
        self.candidates = [dict(self.candidates[0], candidate_id='a', estimated_cost=1e-30),
                           dict(self.candidates[1], candidate_id='b', estimated_cost=1)]
        self.save()
        plan = plan_tests(load_workspace(self.path), 'parent', 'child', 'uniform', 1)
        self.assertEqual([r['candidate_id'] for r in plan['selected']], ['a'])

    def test_recorded_wall_cost_status_reaches_report(self):
        self.registry['policies'][0]['metadata'] = {'wall_cost_status': 'unavailable'}
        self.save()
        report = compare_policies(load_workspace(self.path), 'parent', 'child')
        receipt = next(r for r in report['source_receipts'] if r['policy_id'] == 'parent')
        self.assertEqual(receipt['cost_status'], 'unavailable')

    def test_integer_cost_units_keep_exact_counts(self):
        self.costs = [{'cost_id': 'steps', 'scope_id': 'run-steps', 'category': 'evaluation',
                       'amount': 2**53+1, 'unit': 'env_steps', 'evidence_kind': 'real',
                       'policy_id': 'parent'}]
        self.save()
        report = compare_policies(load_workspace(self.path), 'parent', 'child')
        total = report['historical_costs']['totals_by_evidence_kind_and_unit']['real']['env_steps']
        self.assertEqual(total, 2**53+1)
        self.assertIsInstance(total, int)

    def test_policy_content_mismatch_rejected(self):
        self.evidence[1]['policy_sha256'] = 'e'*64
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_duplicate_evidence_rejected(self):
        self.evidence.append(dict(self.evidence[0]))
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_status_and_success_must_agree(self):
        self.evidence[1]['success'] = True
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_real_registry_cannot_swallow_synthetic_evidence(self):
        self.evidence[1]['evidence_kind'] = 'synthetic'
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_missing_ancestor_rejected(self):
        self.registry['policies'][1]['parent_policy_id'] = 'missing'
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_lineage_cycle_rejected(self):
        self.registry['policies'][0]['parent_policy_id'] = 'child'
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_nonfinite_and_negative_candidate_cost_rejected(self):
        for bad in [float('nan'), float('inf'), -1, True]:
            with self.subTest(bad=bad):
                self.candidates[0]['estimated_cost'] = bad
                self.save()
                with self.assertRaises(ValidationError): self.validate()

    def test_overlapping_cost_scope_rejected(self):
        self.costs = [
            {'cost_id': identifier, 'scope_id': 'same-run', 'category': category,
             'amount': amount, 'unit': 'seconds', 'evidence_kind': 'real', 'policy_id': 'parent'}
            for identifier, category, amount in [('wall', 'wall', 10), ('inference', 'inference', 3)]
        ]
        self.save()
        with self.assertRaises(ValidationError): self.validate()

    def test_plan_rejects_invalid_budget(self):
        workspace = load_workspace(self.path)
        for bad in [-1, float('nan'), float('inf'), True]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValidationError):
                    plan_tests(workspace, 'parent', 'child', 'uniform', bad)

    def test_cli_demo_refuses_overwrite(self):
        demo = Path(self.temp.name)/'demo'
        command = [sys.executable, '-m', 'policy_verification', 'demo', '--workspace', str(demo)]
        first = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr)
        before = {p.name: p.read_bytes() for p in demo.iterdir() if p.is_file()}
        second = subprocess.run(command, capture_output=True, text=True)
        self.assertNotEqual(second.returncode, 0)
        self.assertEqual(before, {p.name: p.read_bytes() for p in demo.iterdir() if p.is_file()})


if __name__ == '__main__':
    unittest.main()
