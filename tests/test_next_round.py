"""CPU contracts preventing silent configuration changes and premature execution."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('next_round', ROOT / 'scripts/plan_next_round.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class NextRoundTests(unittest.TestCase):
    def setUp(self):
        self.design = ROOT / 'experiments/next_round/design.json'
        self.plan = module.build_plan(self.design, '/tmp/not-created-next-round')

    def test_matrix_groups_siblings_and_preserves_full_factorial(self):
        self.assertEqual((self.plan['branch_count'], self.plan['candidate_count'], self.plan['parent_lineage_count']), (12, 24, 1))
        jobs = self.plan['jobs']
        self.assertEqual(len({(j['seed'], j['learning_rate'], j['replay_fraction']) for j in jobs}), 12)
        self.assertEqual(len({j['output'] for j in jobs}), 12)
        first = [j for j in jobs if j['batch'] == 1]
        self.assertEqual({j['replay_fraction'] for j in first}, {0., .5})
        self.assertEqual({(j['seed'], j['learning_rate']) for j in first}, {(1702, 5e-5)})

    def test_training_and_zero_seed_match_actual_receipt_expectations(self):
        for job in self.plan['jobs']:
            for key in ('zero_prepare_argv', 'training_argv'):
                argv = job[key]
                for flag, value in [('--pilot_seed', job['seed']), ('--pilot_replay_fraction', job['replay_fraction']), ('--learning_rate', job['learning_rate'])]:
                    self.assertEqual(float(argv[argv.index(flag)+1]), value)
            args = module.arguments(job['runner_argv'][2:])
            run = module.Experiment(args)
            self.assertEqual(run.state['training']['seed'], job['seed'])
            self.assertEqual(run.state['training']['learning_rate'], job['learning_rate'])
            self.assertEqual(run.state['training']['replay_fraction'], job['replay_fraction'])
            self.assertFalse(job['execution_performed'])

    def test_invalid_configs_fail_before_execution(self):
        argv = self.plan['jobs'][0]['runner_argv'][2:]
        for flag, value in [('--learning-rate', 'nan'), ('--replay-fraction', '1'), ('--seed', '-1'), ('--branch-id', '../escape'), ('--reserve-gib', 'inf'), ('--expected-parent-sha256', 'bad')]:
            with self.subTest(flag=flag), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    module.arguments([*argv, flag, value])

    def test_confirmation_and_probe_flags_cannot_silently_run(self):
        design = json.loads(self.design.read_text())
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'design.json'
            for field in ('reserved_confirmation_enabled', 'probe_execution_enabled', 'automatic_batch_execution'):
                changed = {**design, field: True}
                path.write_text(json.dumps(changed))
                with self.subTest(field=field), self.assertRaises(ValueError):
                    module.build_plan(path, folder)

    def test_dry_run_requires_no_runtime_or_existing_remote_paths(self):
        with tempfile.TemporaryDirectory() as folder:
            missing = Path(folder) / 'absent'
            argv = self.plan['jobs'][0]['runner_argv'][2:]
            result = subprocess.run([sys.executable, str(ROOT / 'scripts/run_update_branch.py'),
                                     *argv, '--root', str(missing), '--print-plan'], capture_output=True, text=True, check=True)
            self.assertFalse(json.loads(result.stdout)['execution_performed'])
            self.assertFalse(missing.exists())

    def test_plan_file_cannot_be_overwritten(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'plan.json'
            argv = [sys.executable, str(ROOT / 'scripts/plan_next_round.py'), '--output', str(path)]
            subprocess.run(argv, capture_output=True, check=True)
            before = path.read_bytes()
            repeated = subprocess.run(argv, capture_output=True)
            self.assertNotEqual(repeated.returncode, 0)
            self.assertEqual(path.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
