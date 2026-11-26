"""Check queue dependency policies and GPU/source guards without remote execution."""
from pathlib import Path
from unittest.mock import patch
import contextlib
import hashlib
import importlib.util
import io
import json
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[1]


def main():
    source=ROOT/'tools/launch_after_run.py'
    spec=importlib.util.spec_from_file_location('queue_dependency_checked',source);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    cases=[('default_failed',None,'failed','ok',False),('default_passed',None,'passed','ok',True),
           ('terminal_failed','terminal','failed','ok',True),('terminal_passed','terminal','passed','ok',True),
           ('terminal_running','terminal','running','ok',False),('passed_running','passed','running','ok',False),
           ('wrong_GPU','terminal','failed','gpu',False),('wrong_container','terminal','failed','container',False),
           ('changed_source','terminal','failed','source',False)]
    records=[];work=ROOT/'work';work.mkdir(exist_ok=True)
    for name,policy,stage,change,expected in cases:
        with tempfile.TemporaryDirectory(dir=work,prefix='queue_guard_') as folder:
            root=Path(folder).resolve();assert root.is_relative_to(work.resolve());(root/'configs').mkdir();dependency=root/'previous';dependency.mkdir()
            (dependency/'status.json').write_text(json.dumps({'stage':stage}),encoding='utf-8')
            cfg={'gpu_index':4,'gpu_uuid':module.GPU,'client_container':'gpu4-test','source_files':['launch.py']}
            (root/'configs/server169.json').write_text(json.dumps(cfg),encoding='utf-8');(root/'configs/protocol.json').write_text('{}',encoding='utf-8');(root/'launch.py').write_text('pass\n',encoding='utf-8')
            commands=[];started=[]
            def output(command,**kwargs):
                commands.append(command)
                if command[0]=='nvidia-smi':
                    if change=='source':(root/'launch.py').write_text('changed\n',encoding='utf-8')
                    return ('wrong-GPU' if change=='gpu' else module.GPU)+', 0\n'
                assert command[:2]==['docker','inspect']
                ids=['wrong-GPU'] if change=='container' else [module.GPU]
                return json.dumps([{'HostConfig':{'DeviceRequests':[{'DeviceIDs':ids}]}}])
            class Child:
                pid=4321
                def __init__(self,command,**kwargs):started.append(command)
                def wait(self):return 0
            argv=['launch_after_run.py','--root',str(root),'--run-id','test_run','--protocol',str(root/'configs/protocol.json'),
                  '--dependency',str(dependency),'--dependency-pid','123','--source-commit','fixture']
            if policy is not None:argv+=['--dependency-status',policy]
            error=None
            with patch.object(sys,'argv',argv),patch.object(module,'same_process',lambda *args:False),patch.object(module.subprocess,'check_output',output),patch.object(module.subprocess,'Popen',Child),contextlib.redirect_stdout(io.StringIO()):
                try:module.main()
                except (ValueError,RuntimeError) as exception:error=str(exception)
            status=json.loads((root/'records/jobs/test_run.status.json').read_text())
            assert bool(started)==expected and (status['stage']=='completed')==expected,(name,status,error)
            if stage=='running' or name=='default_failed':assert not commands
            if change=='gpu':assert len(commands)==1
            if change=='source':assert len(commands)==1
            if change=='container':assert len(commands)==2
            receipt=json.loads((root/'records/jobs/test_run.json').read_text());assert receipt['dependency_status_policy']==(policy or 'passed')
            if expected:assert receipt['dependency_terminal_status']['stage']==stage
            records.append({'case':name,'dependency_stage':stage,'policy':policy or 'passed','launched_simulated_child':bool(started),'status':status['stage'],'error':error})
    result={'status':'passed','execution':'CPU fixtures; subprocesses and process checks replaced; no remote calls',
            'cases':records,'GPU4_UUID_and_container_guards':'passed','frozen_source_guard':'passed',
            'default_requires_passed_dependency':'passed','source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),
            'check_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (ROOT/'progress/reproductions/queue_dependency_checks.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','cases':len(records),'remote_operations':0}))


if __name__=='__main__':main()
