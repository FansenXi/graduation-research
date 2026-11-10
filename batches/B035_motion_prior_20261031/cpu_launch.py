"""Run a frozen CPU-only prior study with copied small data and checkpoints."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import time


def read(path):
    return json.loads(path.read_text())


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False)+'\n')


def main():
    parser = argparse.ArgumentParser()
    for name in ['config', 'protocol', 'source-package']:
        parser.add_argument('--'+name, type=Path, required=True)
    for name in ['run-id', 'source-sha256', 'source-commit']:
        parser.add_argument('--'+name, required=True)
    args = parser.parse_args(); cfg, protocol = read(args.config), read(args.protocol)
    root = Path(cfg['remote_root']); out = root/'runs'/args.run_id
    assert root.parent == Path('/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches')
    assert cfg['server'] == '10.128.131.169' and cfg['gpu_index'] == 4
    assert sha(args.source_package) == args.source_sha256
    assert not out.exists(); out.mkdir(parents=True)
    source = out/'source'; source.mkdir()
    with tarfile.open(args.source_package) as archive:
        members = archive.getmembers(); assert len({m.name for m in members}) == len(members)
        for member in members:
            assert member.isfile() and (source/member.name).resolve().is_relative_to(source)
        archive.extractall(source)
    frozen = {p.relative_to(source).as_posix(): sha(p) for p in source.rglob('*') if p.is_file()}
    assert frozen['configs/server169.json'] == sha(args.config) and frozen['configs/cpu_v1.json'] == sha(args.protocol)
    write(out/'source_sha256.json', frozen)
    write(out/'config.json', {**cfg, 'baseline_protocol': protocol, 'source_commit': args.source_commit,
                             'source_package_sha256': args.source_sha256, 'CPU_only': True})
    def status(stage, **values):
        write(out/'status.json', {'stage': stage, 'updated_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), **values})
    status('preparing_CPU_inputs')
    for name in ['data', 'models', 'references']:
        (out/name).mkdir()
    inputs = {}
    for name, source_name in cfg['data_sources'].items():
        target = out/'data'/name; shutil.copyfile(source_name, target); inputs['data/'+name] = sha(target)
    for mode, source_name in cfg['checkpoint_sources'].items():
        target = out/'models'/(mode+'.pt'); shutil.copyfile(source_name, target)
        inputs['models/'+mode+'.pt'] = sha(target); assert sha(target) == protocol['checkpoints'][mode]
    for name in ['test_predictions.npz', 'projected_predictions.npz']:
        target = out/'references'/name; shutil.copyfile(root/'records'/name, target); inputs['references/'+name] = sha(target)
    write(out/'input_sha256.json', inputs)
    container = json.loads(subprocess.check_output(['docker', 'inspect', cfg['client_container']], text=True))[0]
    assert container['HostConfig']['DeviceRequests'][0]['DeviceIDs'] == [cfg['gpu_uuid']]
    command = ['docker', 'exec', '-e', 'CUDA_VISIBLE_DEVICES=', '-e', 'PYTHONDONTWRITEBYTECODE=1',
               '-e', 'OMP_NUM_THREADS='+str(protocol['CPU_threads']), cfg['client_container'],
               str(Path(cfg['resources_root'])/'env/bin/python'), str(source/'evaluate.py'),
               '--config', str(source/'configs/cpu_v1.json'), '--dataset', str(out/'data/data.npz'),
               '--manifest', str(out/'data/dataset_manifest.json'), '--pairs', str(out/'data/intervention_pairs.json'),
               '--models', str(out/'models'), '--reference', str(out/'references/test_predictions.npz'),
               '--projected-reference', str(out/'references/projected_predictions.npz'), '--out', str(out)]
    status('running_CPU_validation_and_test'); started = time.time()
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=protocol['maximum_wall_s']+30)
    except subprocess.TimeoutExpired as error:
        write(out/'execution.json', {'command': command, 'CPU_only': True, 'started_unix': started,
                                   'ended_unix': time.time(), 'error': str(error)})
        status('failed', reason='CPU process exceeded its registered wall budget')
        raise
    write(out/'execution.json', {'command': command, 'source_package_sha256': args.source_sha256,
                               'source_commit': args.source_commit, 'CPU_only': True, 'started_unix': started,
                               'ended_unix': time.time(), 'returncode': result.returncode,
                               'stdout': result.stdout, 'stderr': result.stderr})
    if result.returncode:
        status('failed', returncode=result.returncode)
        raise RuntimeError(result.stderr)
    assert read(out/'evaluation.json')['status'] == 'passed'
    status('passed', result=str(out/'summary.json'))
    print(result.stdout)


if __name__ == '__main__':
    main()
