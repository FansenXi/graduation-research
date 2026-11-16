"""Combine the committed shared capture with current role code in a temporary CPU fixture."""
import base64
from hashlib import sha256
from pathlib import Path
import subprocess
import sys

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
sys.path.insert(0,str(BATCH))
from launch import CONTAINER,HOST,RESOURCES,SSH_OPTIONS,ssh_environment

SHARED_COMMIT='c8b792e'


def encoded(data):return base64.b64encode(data).decode('ascii')


def main():
    archive=subprocess.check_output(['git','archive',SHARED_COMMIT,'src/trajectory_game'],cwd=ROOT)
    files={}
    for relative in ('src/trajectory_game/behavior.py','src/trajectory_game/role_memory.py',
                     'src/trajectory_game/role_vision.py','src/trajectory_game/role_vision_adapter.py',
                     'batches/B098_action_memory_20261110/tests/test_role_model_capture.py',
                     'batches/B098_action_memory_20261110/tests/test_role_capture_integration.py'):
        data=(ROOT/relative).read_bytes();files[relative]=encoded(data)
        print(relative+' sha256='+sha256(data).hexdigest(),flush=True)
    payload=f'''import base64, io, os, pathlib, sys, tarfile, tempfile, unittest
assert os.environ.get('CUDA_VISIBLE_DEVICES')==''
import torch
assert not torch.cuda.is_initialized()
with tempfile.TemporaryDirectory(prefix='b098-role-cpu-') as directory:
    root=pathlib.Path(directory)
    with tarfile.open(fileobj=io.BytesIO(base64.b64decode({encoded(archive)!r})),mode='r:') as archive:
        for item in archive:
            if not item.isfile():continue
            path=pathlib.PurePosixPath(item.name)
            assert path.parts[:2]==('src','trajectory_game') and '..' not in path.parts
            target=root.joinpath(*path.parts);target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(archive.extractfile(item).read())
    for relative,data in {files!r}.items():
        target=root.joinpath(*pathlib.PurePosixPath(relative).parts)
        target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(base64.b64decode(data))
    sys.path[:0]=[str(root/'src'),str(root/'batches/B098_action_memory_20261110/tests')]
    import test_role_capture_integration
    result=unittest.TextTestRunner(stream=sys.stdout,verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(test_role_capture_integration))
    assert result.wasSuccessful() and result.testsRun==4 and not result.skipped
    assert not torch.cuda.is_initialized()
    print('cuda_initialized='+str(torch.cuda.is_initialized()))
'''
    command=['ssh',*SSH_OPTIONS,HOST,'docker','exec','-i','-e','CUDA_VISIBLE_DEVICES=',
             '-e','PYTHONDONTWRITEBYTECODE=1',CONTAINER,RESOURCES+'/env/bin/python','-']
    result=subprocess.run(command,input=payload,text=True,env=ssh_environment(),timeout=120)
    if result.returncode:raise SystemExit(result.returncode)


if __name__=='__main__':main()
