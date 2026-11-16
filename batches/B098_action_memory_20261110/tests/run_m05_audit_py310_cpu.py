"""Run the registered synthetic M05 audit tests in the existing CPU-only container."""
import base64
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
from launch import CONTAINER, HOST, RESOURCES, SSH_OPTIONS, ssh_environment

SOURCE_REF = '3f21bd1'
CENTER_REF = '5fbf1ac'
SOURCE_PATHS = ('batches/B098_action_memory_20261110/m05_audit.py',
                'batches/B098_action_memory_20261110/tests/test_m05_audit.py')
FIXTURES = {
    'm05_fixture_cpu_v3.zip': 'f838afd8e54251a0ebdb03cbf9e59a19e2d5c8ee9763b15270054faa3a5f6d6d',
    'm05_fixture_cpu_v4.zip': '16c1e9f5b1ba157faa9f858c786ebf112071464dd76c5a9bc9db8e0e512198a1',
    'role_legacy_fixture_cpu_v1.zip': 'd241841c75d1eb353b642488918a6f64e546963c71e7de9e75aea4024661fb57',
    'role_legacy_fixture_cpu_v2.zip': 'bffb2e6eb76162f219694f21bd6111c7a610606f85aa5b173fe57036279e2e65',
}

REMOTE_PROGRAM = r'''
import base64, contextlib, hashlib, io, json, os, pathlib, platform, sys, tempfile, unittest
payload = json.loads(base64.b64decode(PAYLOAD).decode('utf-8'))
receipt = {'status': 'failed', 'python_version': sys.version.split()[0], 'python_executable': sys.executable,
           'platform': platform.platform(), 'cuda_visible_devices': os.environ.get('CUDA_VISIBLE_DEVICES'),
           'input_sha256': payload['hashes'], 'model_loaded': False, 'carla_started': False,
           'training_performed': False, 'temporary_directory_removed': False}
temporary_path = None
try:
    if receipt['cuda_visible_devices'] != '' or not receipt['python_version'].startswith('3.10.'):
        raise RuntimeError('unexpected Python version or CUDA visibility')
    import torch
    from PIL import __version__ as pillow_version
    receipt['torch_version'] = torch.__version__
    receipt['pillow_version'] = pillow_version
    receipt['cuda_initialized_before'] = torch.cuda.is_initialized()
    if receipt['cuda_initialized_before']:
        raise RuntimeError('CUDA was initialized before tests')
    with tempfile.TemporaryDirectory(prefix='b098_m05_cpu_') as directory:
        temporary_path = pathlib.Path(directory)
        batch = temporary_path.resolve() / 'batch'
        for relative, encoded in payload['files'].items():
            content = base64.b64decode(encoded, validate=True)
            if hashlib.sha256(content).hexdigest() != payload['hashes'][relative]:
                raise RuntimeError('synthetic input hash mismatch: ' + relative)
            target = batch.joinpath(*pathlib.PurePosixPath(relative).parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            suite = unittest.defaultTestLoader.discover(str(batch / 'tests'), pattern='test_m05_audit.py')
            result = unittest.TextTestRunner(stream=output, verbosity=2).run(suite)
        text = output.getvalue()
        receipt.update(tests_run=result.testsRun, failures=len(result.failures), errors=len(result.errors),
                       skipped=len(result.skipped), test_output=text,
                       test_output_sha256=hashlib.sha256(text.encode('utf-8')).hexdigest(),
                       cuda_initialized_after=torch.cuda.is_initialized())
    receipt['temporary_directory_removed'] = not temporary_path.exists()
    if (receipt['tests_run'] != 48 or receipt['failures'] or receipt['errors'] or receipt['skipped']
            or receipt['cuda_initialized_after'] or not receipt['temporary_directory_removed']):
        raise RuntimeError('synthetic regression did not meet its expected result')
    receipt['status'] = 'passed'
except Exception as exc:
    if temporary_path is not None:
        receipt['temporary_directory_removed'] = not temporary_path.exists()
    receipt['error'] = type(exc).__name__ + ': ' + str(exc)
print('B098_CPU_RECEIPT=' + json.dumps(receipt, ensure_ascii=False, sort_keys=True))
sys.exit(0 if receipt['status'] == 'passed' else 1)
'''


def _git_bytes(ref, path):
    return subprocess.check_output(['git', 'show', ref + ':' + path], cwd=ROOT)


def main():
    work = (BATCH / 'work').resolve()
    output = work / 'm05_audit_py310_cpu_v1.json'
    if output.exists():
        raise FileExistsError('CPU regression receipt already exists')
    source_commit = subprocess.check_output(['git', 'rev-parse', SOURCE_REF + '^{commit}'], cwd=ROOT, text=True).strip()
    center_commit = subprocess.check_output(['git', 'rev-parse', CENTER_REF + '^{commit}'], cwd=ROOT, text=True).strip()
    files, hashes = {}, {}
    for path in SOURCE_PATHS:
        raw = _git_bytes(SOURCE_REF, path)
        if raw != _git_bytes(CENTER_REF, path):
            raise ValueError('center source differs from the reviewed source: ' + path)
        relative = path.removeprefix('batches/B098_action_memory_20261110/')
        files[relative] = base64.b64encode(raw).decode('ascii')
        hashes[relative] = sha256(raw).hexdigest()
    for name, expected in FIXTURES.items():
        raw = (work / name).read_bytes()
        if sha256(raw).hexdigest() != expected:
            raise ValueError('synthetic fixture hash differs: ' + name)
        relative = 'work/' + name
        files[relative] = base64.b64encode(raw).decode('ascii')
        hashes[relative] = expected
    encoded = base64.b64encode(json.dumps({'files': files, 'hashes': hashes}).encode('utf-8')).decode('ascii')
    payload = 'PAYLOAD = ' + repr(encoded) + '\n' + REMOTE_PROGRAM
    command = ['ssh', *SSH_OPTIONS, HOST, 'docker', 'exec', '-i', '-e', 'CUDA_VISIBLE_DEVICES=',
               '-e', 'PYTHONDONTWRITEBYTECODE=1', CONTAINER, RESOURCES + '/env/bin/python', '-']
    receipt = {'status': 'failed', 'source_commit': source_commit, 'center_commit': center_commit,
               'container': CONTAINER, 'input_sha256': hashes}
    try:
        completed = subprocess.run(command, input=payload, text=True, capture_output=True,
                                   env=ssh_environment(), timeout=55)
        lines = [line.removeprefix('B098_CPU_RECEIPT=') for line in completed.stdout.splitlines()
                 if line.startswith('B098_CPU_RECEIPT=')]
        if len(lines) != 1:
            raise RuntimeError('container did not return exactly one CPU receipt; exit code ' + str(completed.returncode))
        remote = json.loads(lines[0])
        receipt.update(remote)
        if completed.returncode or remote.get('status') != 'passed' or remote.get('input_sha256') != hashes:
            receipt['status'] = 'failed'
            receipt['error'] = 'container CPU regression failed or its input hashes differ'
    except (OSError, subprocess.TimeoutExpired, ValueError, RuntimeError) as exc:
        receipt['status'] = 'failed'
        receipt['error'] = type(exc).__name__ + ': ' + str(exc)
    with output.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(receipt, stream, ensure_ascii=False, sort_keys=True, indent=2)
        stream.write('\n')
    print(json.dumps({'status': receipt['status'], 'tests_run': receipt.get('tests_run'),
                      'receipt': str(output)}, ensure_ascii=False))
    return 0 if receipt['status'] == 'passed' else 1


if __name__ == '__main__':
    raise SystemExit(main())
