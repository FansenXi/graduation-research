"""Run role-consumption tests on CPU in the existing isolated container."""
import base64
from hashlib import sha256
from pathlib import Path
import subprocess
import sys

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
from launch import CONTAINER,HOST,REMOTE_ROOT,RESOURCES,SSH_OPTIONS,ssh_environment


def encoded(path):return base64.b64encode(path.read_bytes()).decode('ascii')
def digest(path):return sha256(path.read_bytes()).hexdigest()


def main():
    source=REMOTE_ROOT+'/b098_paired_20261110_v1/source'
    adapter=ROOT/'src/trajectory_game/role_vision_adapter.py'
    vision=ROOT/'src/trajectory_game/role_vision.py'
    memory=ROOT/'src/trajectory_game/role_memory.py'
    model=ROOT/'src/trajectory_game/role_model_adapter.py'
    test=BATCH/'tests/test_role_model_capture.py'
    payload=f'''import base64, hashlib, os, pathlib, sys, types, unittest
source=pathlib.Path({source!r})
assert os.environ.get('CUDA_VISIBLE_DEVICES')==''
assert hashlib.sha256((source/'src/trajectory_game/role_model_adapter.py').read_bytes()).hexdigest()=={digest(model)!r}
sys.path.insert(0,str(source/'src'))
import torch
assert not torch.cuda.is_initialized()
for name,filename,data in [('trajectory_game.role_memory','role_memory.py',{encoded(memory)!r}),
                           ('trajectory_game.role_vision','role_vision.py',{encoded(vision)!r}),
                           ('trajectory_game.role_vision_adapter','role_vision_adapter.py',{encoded(adapter)!r})]:
    module=types.ModuleType(name);module.__package__='trajectory_game';module.__file__=str(source/'src/trajectory_game'/filename)
    sys.modules[name]=module
    exec(compile(base64.b64decode(data),module.__file__,'exec'),module.__dict__)
tests=types.ModuleType('test_role_model_capture');tests.__file__=str(source/'batches/B098_action_memory_20261110/tests/test_role_model_capture.py')
sys.modules[tests.__name__]=tests
exec(compile(base64.b64decode({encoded(test)!r}),tests.__file__,'exec'),tests.__dict__)
result=unittest.TextTestRunner(stream=sys.stdout,verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(tests))
print('torch_version='+torch.__version__)
print('cuda_initialized='+str(torch.cuda.is_initialized()))
assert result.wasSuccessful() and result.testsRun==14 and not result.skipped
assert not torch.cuda.is_initialized()
'''
    command=['ssh',*SSH_OPTIONS,HOST,'docker','exec','-i','-e','CUDA_VISIBLE_DEVICES=',
             '-e','PYTHONDONTWRITEBYTECODE=1',CONTAINER,RESOURCES+'/env/bin/python','-']
    result=subprocess.run(command,input=payload,text=True,env=ssh_environment(),timeout=120)
    if result.returncode:raise SystemExit(result.returncode)


if __name__=='__main__':main()
