"""Check the pinned preparation package and print a future smoke command. No training or downloads."""
import argparse
import ast
import hashlib
import json
import shlex
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def validate_package():
    cfg = json.loads((ROOT / 'pilot.json').read_text(encoding='utf-8'))
    lock = json.loads((ROOT / 'source_lock.json').read_text(encoding='utf-8'))
    for item in lock['files']:
        if 'error' in item:
            raise ValueError(f"Unresolved source: {item['path']}")
        path = ROOT / 'upstream' / item['repo'] / item['path']
        if hashlib.sha256(path.read_bytes()).hexdigest() != item['sha256']:
            raise ValueError(f'Source changed: {path}')
    for filename, expected in lock.get('model_config_hashes', {}).items():
        if hashlib.sha256((ROOT / 'upstream/parent' / filename).read_bytes()).hexdigest() != expected:
            raise ValueError(f'Model configuration changed: {filename}')
    source = ROOT / 'upstream/oft/experiments/robot/libero/run_libero_eval.py'
    tree = ast.parse(source.read_text(encoding='utf-8'))
    config_class = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'GenerateConfig')
    fields = {n.target.id for n in config_class.body if isinstance(n, ast.AnnAssign)}
    unknown = set(cfg['official_smoke_eval']) - fields
    if unknown:
        raise ValueError(f'Unsupported upstream flags: {unknown}')
    task_tree = ast.parse((ROOT / 'upstream/libero/libero/libero/benchmark/libero_suite_task_map.py').read_text())
    tasks = next(ast.literal_eval(n.value) for n in task_tree.body
                 if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'libero_task_map' for t in n.targets))
    selected = [cfg['target_task']] + cfg['old_tasks']
    if len(set(selected)) != len(selected) or not set(selected) <= set(tasks[cfg['suite']]):
        raise ValueError('Unknown or duplicate selected task')
    parts = cfg['initial_state_partition']
    groups = [set(range(*parts[k])) for k in ['history', 'exploratory_evaluation', 'reserved_confirmation']]
    if any(groups[i] & groups[j] for i in range(3) for j in range(i)):
        raise ValueError('Initial-state partitions overlap')
    if max(set.union(*groups)) >= parts['minimum_pool_size']:
        raise ValueError('Initial-state index exceeds required pool size')
    model_files = {x['rfilename'] for x in lock['models']['parent']['siblings']}
    if not set(cfg['parent_components']) <= model_files:
        raise ValueError('Required parent component missing from public metadata')
    stats = json.loads((ROOT / 'upstream/parent/dataset_statistics.json').read_text())
    if cfg['official_smoke_eval']['unnorm_key'] not in stats:
        raise ValueError('Missing normalization key')
    return cfg, lock


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-dir', help='Future Linux OFT checkout directory')
    parser.add_argument('--parent-dir', help='Future local pinned model snapshot directory')
    parser.add_argument('--output-dir', help='Future new output directory')
    args = parser.parse_args()
    cfg, lock = validate_package()
    print('PASS: source hashes, task names, CLI fields, component metadata, disjoint planned splits.')
    print('NOT VERIFIED: environment installation, model loading, actual initial-state count, inference or training.')
    print('Parent revision:', lock['models']['parent']['revision'])
    print('OFT commit:', lock['repositories']['oft']['commit'])
    supplied = [args.repo_dir, args.parent_dir, args.output_dir]
    if any(supplied) and not all(supplied):
        parser.error('Supply --repo-dir, --parent-dir and --output-dir together')
    if all(supplied):
        flags = dict(cfg['official_smoke_eval'])
        flags.update(pretrained_checkpoint=args.parent_dir, local_log_dir=args.output_dir,
                     run_id_note='pilot-parent-smoke-10episodes')
        cmd = ['python', 'experiments/robot/libero/run_libero_eval.py']
        for name, value in flags.items():
            cmd.extend(['--'+name, str(value)])
        print('Working directory:', args.repo_dir)
        print(shlex.join(cmd))
        print('Scope: 1 initial state per task for all 10 tasks; official smoke only, not selected-task evaluation.')


if __name__ == '__main__':
    main()
