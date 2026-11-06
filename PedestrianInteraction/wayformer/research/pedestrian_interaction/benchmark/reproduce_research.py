"""Verify the research package and replay registered CPU stages into fresh runs."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def load(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def save(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def project_path(root, relative):
    path = (root / relative).resolve()
    if Path(relative).is_absolute() or not path.is_relative_to(root):
        raise ValueError('Registry path leaves project root')
    return path


def verify_entry(root, entry):
    path = project_path(root, entry['path'])
    if not path.is_file() or digest(path) != entry['sha256']:
        raise ValueError('Artifact missing or changed: ' + entry['path'])
    return path


def prepare_stage(root, registry, stage_id, output):
    stage = next(s for s in registry['stages'] if s['id'] == stage_id)
    if stage['kind'] != 'CPU':
        raise ValueError('Automatic replay accepts CPU stages only')
    launcher_path = verify_entry(root, stage['launcher'])
    launcher = load(launcher_path)
    snapshots = launcher_path.parent / '_sources'
    for name, expected in launcher['source_hashes'].items():
        source = (snapshots / name).resolve()
        if not source.is_relative_to(snapshots.resolve()) or not source.is_file() or digest(source) != expected:
            raise ValueError('Frozen source changed: ' + name)
    original = launcher['command']
    source_index = next(i for i, value in enumerate(original) if value.endswith('.py'))
    command = [sys.executable] + [value.replace(registry['canonical_remote_root'], str(root)) for value in original[source_index:]]
    if command.count('--output') != 1:
        raise ValueError('Registered stage has ambiguous output')
    destination = Path(output).resolve()
    batch_runs = root / 'batches/B056_delivery/runs'
    if not destination.is_relative_to(batch_runs) or destination == batch_runs or destination.exists():
        raise ValueError('Replay needs a fresh directory under B056_delivery/runs')
    command[command.index('--output') + 1] = str(destination / 'results')
    return command, launcher, destination


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--registry', default='batches/B056_delivery/reproduce.json')
    p.add_argument('--verify', action='store_true')
    p.add_argument('--plan', action='store_true')
    p.add_argument('--run')
    p.add_argument('--output', type=Path)
    args = p.parse_args()
    root = args.root.resolve()
    registry_path = project_path(root, args.registry)
    registry = load(registry_path)
    if sum((args.verify, args.plan, bool(args.run))) != 1:
        p.error('Choose exactly one of --verify, --plan, --run')
    if args.verify:
        for entry in registry['artifacts']:
            verify_entry(root, entry)
        print(json.dumps(dict(status='VERIFIED', artifacts=len(registry['artifacts']), registry_sha256=digest(registry_path))))
    elif args.plan:
        print(json.dumps(dict(status='PLAN_ONLY', stages=[dict(id=s['id'], kind=s['kind'], description=s['description']) for s in registry['stages']], training_enabled=False), ensure_ascii=False))
    else:
        if args.output is None:
            p.error('--run needs --output')
        command, launcher, destination = prepare_stage(root, registry, args.run, args.output)
        destination.mkdir(parents=True, exist_ok=False)
        env = dict(os.environ, CUDA_VISIBLE_DEVICES='', OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1', NUMBA_NUM_THREADS='1', PYTHONDONTWRITEBYTECODE='1')
        save(destination / 'replay.json', dict(stage=args.run, command=command, historical_source_commit=launcher['source_commit'], source_hashes=launcher['source_hashes'], registry_sha256=digest(registry_path), entry_sha256=digest(__file__), started_at=datetime.datetime.now(datetime.timezone.utc).isoformat(), gpus_used=[], optimizer_steps=0))
        with (destination / 'run.log').open('w', encoding='utf-8') as log:
            result = subprocess.run(command, env=env, stdout=log, stderr=subprocess.STDOUT, check=False)
        receipt = dict(status='COMPLETE' if result.returncode == 0 else 'FAILED', exit_code=result.returncode, finished_at=datetime.datetime.now(datetime.timezone.utc).isoformat(), stage=args.run)
        save(destination / 'exit.json', receipt)
        print(json.dumps(receipt))
        if result.returncode:
            raise SystemExit(result.returncode)


if __name__ == '__main__':
    main()
