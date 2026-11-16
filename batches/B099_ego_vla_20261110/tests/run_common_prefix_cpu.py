"""Run committed synthetic prefix tests in the CPU-only Linux container."""
import argparse
import base64
from datetime import datetime
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[3]
BATCH = Path(__file__).resolve().parents[1]
FILES = ('batches/B099_ego_vla_20261110/tools/compare_common_prefix.py',
         'batches/B099_ego_vla_20261110/tests/test_common_prefix.py',
         'batches/B099_ego_vla_20261110/tests/test_common_prefix_point_cpu.py',
         'batches/B099_ego_vla_20261110/tests/run_common_prefix_cpu.py',
         'batches/B099_ego_vla_20261110/configs/protocol_v2.json',
         'batches/B045_modular_mvp_20261102/configs/point_rule_pilot.json')


def run(commit, output):
    output = Path(output).resolve()
    if output.parent != (BATCH / 'results').resolve() or output.exists():
        raise ValueError('output must be a new B099 result')
    commit = subprocess.check_output(['git', 'rev-parse', commit + '^{commit}'], cwd=ROOT, text=True).strip()
    tracked = subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', commit, 'src/trajectory_game'],
                                      cwd=ROOT, text=True, encoding='utf-8').splitlines()
    paths = FILES + tuple(path for path in tracked if path.endswith('.py'))
    frozen = {path: subprocess.check_output(['git', 'show', commit + ':' + path], cwd=ROOT) for path in paths}
    encoded = {path: base64.b64encode(value).decode('ascii') for path, value in frozen.items()}
    payload = f"""import base64,json,os,pathlib,sys,tempfile,unittest
assert os.environ.get('CUDA_VISIBLE_DEVICES') == ''
with tempfile.TemporaryDirectory(prefix='b099-prefix-tests-') as directory:
    root=pathlib.Path(directory)
    for name,value in {encoded!r}.items():
        path=root.joinpath(*pathlib.PurePosixPath(name).parts)
        path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(base64.b64decode(value))
    sys.path[:0]=[str(root/'src'),str(root/'batches/B099_ego_vla_20261110/tests')]
    import test_common_prefix,test_common_prefix_point_cpu
    suite=unittest.TestSuite(unittest.defaultTestLoader.loadTestsFromModule(item)
                             for item in (test_common_prefix,test_common_prefix_point_cpu))
    result=unittest.TextTestRunner(stream=sys.stdout,verbosity=2).run(suite)
    clean='torch' not in sys.modules and 'carla' not in sys.modules
removed=not pathlib.Path(directory).exists()
print('PREFIX_CPU_RESULT='+json.dumps({{'count':result.testsRun,'failures':len(result.failures),
    'errors':len(result.errors),'skipped':len(result.skipped),'temporary_removed':removed,
    'torch_imported':'torch' in sys.modules,'carla_imported':'carla' in sys.modules}}))
assert result.wasSuccessful() and result.testsRun == 32 and not result.skipped and clean and removed
"""
    env = os.environ.copy()
    if not env.get('SSH_ASKPASS'):
        askpass = Path(env['USERPROFILE']) / '.ssh/desay-askpass.cmd'
        if not askpass.is_file():
            raise ValueError('local SSH askpass entry is unavailable')
        env['SSH_ASKPASS'] = str(askpass)
    env['SSH_ASKPASS_REQUIRE'] = 'force'
    command = ['ssh', '-o', 'ConnectTimeout=24', '-o', 'StrictHostKeyChecking=yes', '-o', 'NumberOfPasswordPrompts=1',
               '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', 'PreferredAuthentications=password',
               '-o', 'PubkeyAuthentication=no', 'desay@10.128.131.169', 'docker', 'exec', '-i',
               '-e', 'CUDA_VISIBLE_DEVICES=', '-e', 'PYTHONDONTWRITEBYTECODE=1', 'xfs-grad-trajectory169-gpu4-v2',
               '/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_baseline_20261030/env/bin/python', '-']
    result = subprocess.run(command, input=payload, cwd=ROOT, env=env, text=True, encoding='utf-8',
                            errors='replace', stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
    record = {'schema': 'b099_common_prefix_cpu.v1', 'created_at': datetime.now().astimezone().isoformat(),
              'source_commit': commit, 'source_sha256': {key: sha256(value).hexdigest() for key, value in frozen.items()},
              'exit_code': result.returncode, 'output': result.stdout,
              'scope': 'Synthetic projections; CPU only; no model weights, CARLA or CUDA.'}
    with output.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(record, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    print(result.stdout)
    if result.returncode:
        raise SystemExit(result.returncode)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--commit', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    run(args.commit, args.out)
