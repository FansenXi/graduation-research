"""Emit a hash-bound development matrix; never execute jobs or access a server."""
import argparse
import hashlib
import itertools
import json
from pathlib import Path
import sys

# Keep usable both as a script and via importlib in CPU contract tests.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_update_branch import arguments, Experiment


def build_plan(design_path, root):
    path = Path(design_path)
    raw = path.read_bytes()
    design = json.loads(raw)
    if design['split'] != 'development' or design['reserved_confirmation_enabled']:
        raise ValueError('This runner is for development only; confirmation must remain reserved')
    if design['checkpoint_steps'] != [100, 500] or design['diagnostic_checkpoint_steps'] != [0, 1]:
        raise ValueError('Runner checkpoint schedule differs from design')
    if design['evaluation_partition'] != 'exploratory_evaluation':
        raise ValueError('Runner partition differs from design')
    if design['probe_execution_enabled'] or design['automatic_batch_execution']:
        raise ValueError('Probes and automatic batch execution are not implemented')
    jobs = []
    first = design['first_batch']
    for replay, rate, seed in itertools.product(design['replay_fractions'], design['learning_rates'], design['seeds']):
        branch = f'dev-r{replay:g}-lr{rate:g}-s{seed}'.replace('.', 'p')
        argv = ['--root', str(root), '--branch-id', branch, '--seed', str(seed), '--reserve-gib', '6',
                '--learning-rate', str(rate), '--replay-fraction', str(replay),
                '--expected-parent-sha256', design['parent_identity_sha256'],
                '--expected-manifest-sha256', design['manifest_sha256']]
        # Use the actual runner parser and command builder to avoid a drifting second CLI.
        args = arguments(argv)
        run = Experiment(args)
        run.script = Path(root) / 'src/scripts/run_update_branch.py'
        first_batch = (seed == first['seed'] and rate == first['learning_rate']
                       and replay in first['replay_fractions'])
        jobs.append({
            'branch_id': branch, 'batch': 1 if first_batch else 2,
            'split': 'development', 'parent_lineage_id': design['parent_lineage_id'],
            'seed': seed, 'learning_rate': rate, 'replay_fraction': replay,
            'candidate_ids': [f'{branch}-step{step}' for step in design['checkpoint_steps']],
            'output': str(run.output),
            'runner_argv': [str(Path(root) / 'venv/bin/python'),
                            str(Path(root) / 'src/scripts/run_update_branch.py'), *argv],
            'zero_prepare_argv': run.training_command('zero-init', True),
            'training_argv': run.training_command(branch, False, run.analysis / 'zero-gate.json'),
            'execution_performed': False,
        })
    if len({job['branch_id'] for job in jobs}) != len(jobs):
        raise ValueError('Duplicate branch IDs')
    jobs.sort(key=lambda job: (job['batch'], job['branch_id']))
    return {
        'schema_version': 1, 'design_id': design['design_id'],
        'design_sha256': hashlib.sha256(raw).hexdigest(),
        'runner_sha256': hashlib.sha256(Path(__file__).with_name('run_update_branch.py').read_bytes()).hexdigest(),
        'expected_parent_identity_sha256': design['parent_identity_sha256'],
        'expected_manifest_sha256': design['manifest_sha256'],
        'branch_count': len(jobs), 'candidate_count': sum(len(j['candidate_ids']) for j in jobs),
        'parent_lineage_count': 1, 'first_batch_branches': sum(j['batch'] == 1 for j in jobs),
        'execution_performed': False, 'jobs': jobs,
        'limitations': [
            'This is a development matrix, not independent held-out update evidence.',
            'Batch 2 is a plan only. Review first-batch data quality and disk space before running it.',
            'No loop launches the matrix. The 150 GiB disk cannot retain all merged checkpoints.',
            'No short-probe implementation, release decision, or statistical acceptance is claimed.',
            'Historical pilot outputs are not silently reused as a fresh matrix run.',
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--design', default=str(Path(__file__).resolve().parents[1] / 'experiments/next_round/design.json'))
    parser.add_argument('--root', default='/root/autodl-tmp/graduation-research')
    parser.add_argument('--output', required=True, help='New plan file; refuses overwrite')
    args = parser.parse_args()
    plan = build_plan(args.design, args.root)
    with Path(args.output).open('x', encoding='utf-8') as stream:
        json.dump(plan, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write('\n')
    print(f"Prepared {plan['branch_count']} branches; first batch {plan['first_batch_branches']}; executed 0")


if __name__ == '__main__':
    main()
