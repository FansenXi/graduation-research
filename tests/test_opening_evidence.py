"""Evidence integrity and coverage checks for the bounded opening package."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from policy_verification.models import ValidationError
from scripts.reproduce_opening_evidence import audit_unit, build, pair_units


ROOT = Path(__file__).resolve().parents[1]


class OpeningEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.unit = dict(id='test', session='session', phase='development', role='development',
                         future_method_role='development_only', source_completed=True,
                         policy_sha256='parent', execution_config_sha256='config', cost={},
                         expected_cases=[dict(task=t, initial_state_id=0) for t in ('a', 'b')])
        self.rows = [dict(task=t, initial_state_id=0, initial_state_sha256=t + '-state',
                          seed=3, policy_sha256='parent', execution_config_sha256='config',
                          status='success', success=True, error=None) for t in ('a', 'b')]

    def test_completely_missing_task_is_visible(self):
        audit, _ = audit_unit(self.unit, self.rows[:1])
        self.assertEqual(audit['missing'], [('b', 0)])
        self.assertFalse(audit['usable_complete'])

    def test_technical_error_is_not_failure(self):
        self.rows[1].update(status='error', success=None, error='renderer')
        audit, parent = audit_unit(self.unit, self.rows)
        child = copy.deepcopy(parent)
        result = pair_units(dict(id='pair'), parent, child)['groups'][1]
        self.assertEqual(result['technical_error_pairs'], [0])
        self.assertEqual(result['valid_pairs'], 0)
        self.assertEqual(result['n00'], 0)
        self.assertFalse(audit['usable_complete'])

    def test_duplicate_run_rows_rejected(self):
        with self.assertRaises(ValidationError):
            audit_unit(self.unit, self.rows + self.rows[:1])

    def test_policy_identity_rejected(self):
        self.rows[0]['policy_sha256'] = 'wrong'
        with self.assertRaises(ValidationError):
            audit_unit(self.unit, self.rows)

    def test_pair_config_state_and_seed_rejected(self):
        _, parent = audit_unit(self.unit, self.rows)
        for field in ('initial_state_sha256', 'seed', 'execution_config_sha256'):
            child = copy.deepcopy(parent)
            child[('a', 0)][field] = 'different'
            with self.subTest(field=field), self.assertRaises(ValidationError):
                pair_units(dict(id='pair'), parent, child)

    def test_missing_counterpart_stays_unpaired(self):
        _, parent = audit_unit(self.unit, self.rows)
        child = {('a', 0): parent[('a', 0)]}
        group = pair_units(dict(id='pair'), parent, child)['groups'][1]
        self.assertEqual(group['missing_child'], [0])
        self.assertEqual(group['valid_pairs'], 0)

    def test_real_raw_records_reproduce_all_seven_published_cells(self):
        report = build(ROOT / 'experiments/opening-20261011/study.json')
        self.assertEqual(report['matrix_status_counts'], {'OBSERVED_COMPLETE': 7, 'UNMEASURED': 3})
        published = json.loads((ROOT / 'experiments/task-effects-20261011/task-effect-matrix.json').read_text())
        for expected in published['rows']:
            actual = next(r for r in report['matrix'] if r['task'] == expected['task']
                          and r['initial_state_pool'] == expected['initial_state_pool'])
            for field in ('valid_pairs', 'parent_successes', 'child_successes', 'n10', 'n01', 'net_success_change'):
                self.assertEqual(actual[field], expected[field])
        repeats = [c for c in report['comparisons'] if c['id'].startswith('task-comparison-20261011/repeat-')]
        self.assertEqual(len(repeats), 2)
        self.assertEqual([c['groups'][0]['valid_pairs'] for c in repeats], [20, 20])
        self.assertFalse(report['new_final_test_reserved'])
        self.assertEqual(report['decision'], 'UNDECIDED')

    def test_changed_source_rejected_before_reporting(self):
        import hashlib
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'rows.jsonl'
            source.write_bytes(b'original')
            manifest = dict(schema_version=1, sources={'rows.jsonl':
                            dict(bytes=8, sha256=hashlib.sha256(b'original').hexdigest())})
            (root / 'study.json').write_text(json.dumps(manifest))
            source.write_bytes(b'modified')
            with self.assertRaises(ValidationError):
                build(root / 'study.json')


if __name__ == '__main__':
    unittest.main()
