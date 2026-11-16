"""Run committed B098/B099 code in an isolated, CUDA-disabled CPU fixture."""
import argparse
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[3]
BATCH=Path(__file__).resolve().parents[1]
OVERLAY=(
    'src/trajectory_game/behavior.py','src/trajectory_game/role_memory.py',
    'src/trajectory_game/role_vision.py','src/trajectory_game/role_vision_adapter.py',
    'batches/B098_action_memory_20261110/tests/test_role_model_capture.py',
    'batches/B098_action_memory_20261110/tests/test_role_capture_integration.py',
    'batches/B098_action_memory_20261110/tests/test_role_policy_query_evidence.py',
    'batches/B095_pedestrian_decision_20261110/tests/test_pure_visual_runtime.py',
    'batches/B091_layer_audit_20261105/configs/scenes/crossing_action_contract.json',
)
SSH_OPTIONS=['-o','ConnectTimeout=24','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1',
             '-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3',
             '-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no']


def run(shared,role,output):
    output=Path(output).resolve();results=(BATCH/'results').resolve()
    if output.parent!=results or output.exists():raise ValueError('output must be a new file in B099 results')
    shared=subprocess.check_output(['git','rev-parse',shared+'^{commit}'],cwd=ROOT,text=True).strip()
    role=subprocess.check_output(['git','rev-parse',role+'^{commit}'],cwd=ROOT,text=True).strip()
    archive=subprocess.check_output(['git','archive',shared,'src/trajectory_game'],cwd=ROOT)
    files={path:subprocess.check_output(['git','show',role+':'+path],cwd=ROOT) for path in OVERLAY}
    for path in ('batches/B099_ego_vla_20261110/tests/integration_role_pipeline_cpu.py',
                 'batches/B099_ego_vla_20261110/tests/integration_role_terminal_cpu.py',
                 'batches/B099_ego_vla_20261110/tests/integration_m05_pipeline_cpu.py',
                 'batches/B099_ego_vla_20261110/tests/test_capture_timing_fixture.py',
                 'batches/B099_ego_vla_20261110/tests/test_causal_capture.py'):
        files[path]=subprocess.check_output(['git','show',shared+':'+path],cwd=ROOT)
    hashes={path:hashlib.sha256(data).hexdigest() for path,data in files.items()}
    encoded=lambda data:base64.b64encode(data).decode('ascii')
    package={key:encoded(value) for key,value in files.items()}
    payload=f'''import base64,io,json,os,pathlib,sys,tarfile,tempfile,unittest
assert os.environ.get('CUDA_VISIBLE_DEVICES')==''
import torch
assert not torch.cuda.is_initialized()
results=[]
with tempfile.TemporaryDirectory(prefix='b099-b098-integration-') as directory:
    root=pathlib.Path(directory)
    with tarfile.open(fileobj=io.BytesIO(base64.b64decode({encoded(archive)!r})),mode='r:') as archive:
        for item in archive:
            if not item.isfile():continue
            path=pathlib.PurePosixPath(item.name)
            assert path.parts[:2]==('src','trajectory_game') and '..' not in path.parts
            target=root.joinpath(*path.parts);target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(archive.extractfile(item).read())
    for name,data in {package!r}.items():
        path=pathlib.PurePosixPath(name);assert '..' not in path.parts
        target=root.joinpath(*path.parts);target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes(base64.b64decode(data))
    sys.path[:0]=[str(root/'src'),str(root/'batches/B098_action_memory_20261110/tests'),str(root/'batches/B095_pedestrian_decision_20261110/tests'),str(root/'batches/B099_ego_vla_20261110/tests')]
    for name in ('test_role_model_capture','test_role_capture_integration','test_role_policy_query_evidence',
                 'integration_role_pipeline_cpu','integration_role_terminal_cpu','integration_m05_pipeline_cpu'):
        module=__import__(name);suite=unittest.defaultTestLoader.loadTestsFromModule(module)
        run=unittest.TextTestRunner(stream=sys.stdout,verbosity=2).run(suite)
        results.append(dict(name=name,count=run.testsRun,failures=len(run.failures),errors=len(run.errors),skipped=len(run.skipped)))
        assert not torch.cuda.is_initialized()
removed=not pathlib.Path(directory).exists()
print('INTEGRATION_RESULT='+json.dumps(dict(tests=results,cuda_initialized=torch.cuda.is_initialized(),temporary_removed=removed)))
assert all(x['failures']==0 and x['errors']==0 and x['skipped']==0 for x in results)
assert [x['count'] for x in results]==[14,4,3,3,2,3]
assert removed and not torch.cuda.is_initialized()
'''
    env=os.environ.copy()
    if not env.get('SSH_ASKPASS'):
        askpass=Path(env['USERPROFILE'])/'.ssh/desay-askpass.cmd'
        if not askpass.is_file():raise ValueError('local SSH askpass entry is unavailable')
        env['SSH_ASKPASS']=str(askpass)
    env['SSH_ASKPASS_REQUIRE']='force'
    command=['ssh',*SSH_OPTIONS,'desay@10.128.131.169','docker','exec','-i',
             '-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1',
             'xfs-grad-trajectory169-gpu4-v2',
             '/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_baseline_20261030/env/bin/python','-']
    result=subprocess.run(command,input=payload,text=True,encoding='utf-8',errors='replace',
                          stdout=subprocess.PIPE,stderr=subprocess.STDOUT,env=env,timeout=120)
    record={'schema':'b099_b098_role_integration_cpu.v1','created_at':datetime.datetime.now().astimezone().isoformat(),
            'shared_commit':shared,'role_commit':role,'shared_archive_sha256':hashlib.sha256(archive).hexdigest(),
            'overlay_sha256':hashes,'harness_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'exit_code':result.returncode,'output_sha256':hashlib.sha256(result.stdout.encode()).hexdigest(),
            'output':result.stdout,'gpu_runs':0,'physical_runs':0,'training_runs':0,
            'scope':'synthetic model and CPU tensors; no weights, GPU inference or CARLA'}
    with output.open('x',encoding='utf-8',newline='\n') as stream:
        json.dump(record,stream,ensure_ascii=False,indent=2);stream.write('\n')
    print(result.stdout);print('receipt='+str(output.relative_to(ROOT)))
    if result.returncode:raise SystemExit(result.returncode)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--shared',required=True);parser.add_argument('--role',required=True);parser.add_argument('--out',required=True)
    args=parser.parse_args();run(args.shared,args.role,args.out)
