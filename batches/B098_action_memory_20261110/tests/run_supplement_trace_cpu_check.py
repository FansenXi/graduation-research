"""Run supplemental logits and preprocessing tests on CPU in the existing container."""
import base64
from hashlib import sha256
from pathlib import Path
import subprocess
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
from launch import CONTAINER, HOST, REMOTE_ROOT, RESOURCES, SSH_OPTIONS, ssh_environment


def encoded(path):return base64.b64encode(path.read_bytes()).decode('ascii')
def digest(path):return sha256(path.read_bytes()).hexdigest()


def main():
    source=REMOTE_ROOT+'/b098_paired_20261110_v1/source'
    paths={'supplement':BATCH/'supplement.py','supplement_capture':BATCH/'supplement_capture.py',
           'supplement_trace':BATCH/'supplement_trace.py','supplement_worker':BATCH/'supplement_worker.py',
           'test_supplement_trace':BATCH/'tests/test_supplement_trace.py'}
    contents={name:encoded(path) for name,path in paths.items()}
    required={'src/trajectory_game/role_vision_adapter.py':digest(ROOT/'src/trajectory_game/role_vision_adapter.py'),
              'src/trajectory_game/role_model_adapter.py':digest(ROOT/'src/trajectory_game/role_model_adapter.py'),
              'batches/B098_action_memory_20261110/probe.py':digest(BATCH/'probe.py')}
    payload=f'''import base64,hashlib,os,pathlib,sys,types,unittest
source=pathlib.Path({source!r})
assert os.environ.get('CUDA_VISIBLE_DEVICES')==''
for name,expected in {required!r}.items():
    assert hashlib.sha256((source/name).read_bytes()).hexdigest()==expected, name
sys.path.insert(0,str(source/'src'))
import torch
assert not torch.cuda.is_initialized()
contents={contents!r}
for name in ('supplement','supplement_capture','supplement_trace','supplement_worker','test_supplement_trace'):
    module=types.ModuleType(name)
    relative='batches/B098_action_memory_20261110/'+('tests/' if name.startswith('test_') else '')+name+'.py'
    module.__file__=str(source/relative);sys.modules[name]=module
    exec(compile(base64.b64decode(contents[name]),module.__file__,'exec'),module.__dict__)
result=unittest.TextTestRunner(stream=sys.stdout,verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(sys.modules['test_supplement_trace']))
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
