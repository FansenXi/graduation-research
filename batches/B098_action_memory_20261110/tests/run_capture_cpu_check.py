"""Run the capture unit tests in the existing container with CUDA disabled."""
import base64
from hashlib import sha256
from pathlib import Path
import subprocess
import sys

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
from launch import CONTAINER, HOST, REMOTE_ROOT, RESOURCES, SSH_OPTIONS, ssh_environment


def encoded(path):return base64.b64encode(path.read_bytes()).decode('ascii')
def digest(path):return sha256(path.read_bytes()).hexdigest()


def main():
    remote_source=REMOTE_ROOT+'/b098_paired_20261110_v1/source'
    capture=BATCH/'supplement_capture.py';tests=BATCH/'tests/test_supplement_capture.py'
    vision=ROOT/'src/trajectory_game/role_vision_adapter.py'
    model=ROOT/'src/trajectory_game/role_model_adapter.py'
    payload=f'''import base64, hashlib, os, pathlib, sys, types, unittest
source=pathlib.Path({remote_source!r})
assert os.environ.get('CUDA_VISIBLE_DEVICES')==''
for name,expected in { {'src/trajectory_game/role_vision_adapter.py':digest(vision),'src/trajectory_game/role_model_adapter.py':digest(model)}!r}.items():
    assert hashlib.sha256((source/name).read_bytes()).hexdigest()==expected, name
sys.path.insert(0,str(source/'src'))
import torch
assert not torch.cuda.is_initialized()
capture=types.ModuleType('supplement_capture')
capture.__file__=str(source/'batches/B098_action_memory_20261110/supplement_capture.py')
sys.modules[capture.__name__]=capture
exec(compile(base64.b64decode({encoded(capture)!r}),capture.__file__,'exec'),capture.__dict__)
tests=types.ModuleType('test_supplement_capture')
tests.__file__=str(source/'batches/B098_action_memory_20261110/tests/test_supplement_capture.py')
sys.modules[tests.__name__]=tests
exec(compile(base64.b64decode({encoded(tests)!r}),tests.__file__,'exec'),tests.__dict__)
result=unittest.TextTestRunner(stream=sys.stdout,verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(tests))
print('torch_version='+torch.__version__)
print('cuda_initialized='+str(torch.cuda.is_initialized()))
assert result.wasSuccessful() and result.testsRun==5 and not result.skipped
assert not torch.cuda.is_initialized()
'''
    command=['ssh',*SSH_OPTIONS,HOST,'docker','exec','-i','-e','CUDA_VISIBLE_DEVICES=',
             '-e','PYTHONDONTWRITEBYTECODE=1',CONTAINER,RESOURCES+'/env/bin/python','-']
    result=subprocess.run(command,input=payload,text=True,env=ssh_environment(),timeout=120)
    if result.returncode:raise SystemExit(result.returncode)


if __name__=='__main__':main()
