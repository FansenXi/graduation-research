"""Server-side dependency wait and traceable dispatch for a GPU4 batch."""
from pathlib import Path
import argparse
import hashlib
import json
import subprocess
import time

GPU='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'


def atomic(path,value):
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(value,indent=2))
    temp.replace(path)


def same_process(pid,run_id):
    try:arguments=(Path('/proc')/str(pid)/'cmdline').read_bytes().split(b'\0')
    except FileNotFoundError:return False
    return run_id.encode() in arguments


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--root',type=Path,required=True)
    parser.add_argument('--run-id',required=True)
    parser.add_argument('--protocol',type=Path,required=True)
    parser.add_argument('--dependency',type=Path,required=True)
    parser.add_argument('--dependency-pid',type=int,required=True)
    parser.add_argument('--dependency-status',choices=['passed','terminal'],default='passed')
    parser.add_argument('--source-commit',required=True)
    parser.add_argument('--source-package',type=Path)
    args=parser.parse_args()
    root=args.root.resolve();config=root/'configs/server169.json'
    cfg=json.loads(config.read_text())
    if cfg['gpu_index']!=4 or cfg['gpu_uuid']!=GPU:raise ValueError('GPU4 restriction')
    if (root/'runs'/args.run_id).exists():raise FileExistsError('Run already exists')
    logs=root/'logs';logs.mkdir(exist_ok=True)
    jobs=root/'records/jobs';jobs.mkdir(parents=True,exist_ok=True)
    receipt=jobs/(args.run_id+'.json');status_path=jobs/(args.run_id+'.status.json')
    import os
    source_files=set(root.glob('*.py'))|set((root/'trajectory_game').rglob('*.py'))|{root/name for name in cfg.get('source_files',[])}|{config,args.protocol}
    if args.source_package is not None:source_files.add(args.source_package.resolve())
    hashes={str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(source_files)}
    record={'run_id':args.run_id,'queue_pid':os.getpid(),'dependency':str(args.dependency),
        'dependency_pid':args.dependency_pid,'source_commit':args.source_commit,'queued_unix':time.time(),
        'dependency_status_policy':args.dependency_status,
        'source_sha256':hashes,'gpu_uuid':GPU,'config':str(config),'protocol':str(args.protocol),
        'output':str(root/'runs'/args.run_id),'log':str(logs/(args.run_id+'.launcher.log'))}
    if args.source_package is not None:
        record['source_package_sha256']=hashes[str(args.source_package.resolve().relative_to(root))]
    atomic(receipt,record)
    def status(stage,**values):
        data={'stage':stage,'updated_unix':time.time(),**values}
        atomic(status_path,data);print(json.dumps(data),flush=True)
    try:
        deadline=time.monotonic()+14400
        status('waiting_dependency',verified_pid=same_process(args.dependency_pid,args.dependency.name))
        while same_process(args.dependency_pid,args.dependency.name):
            if time.monotonic()>deadline:raise TimeoutError('Dependency wait exceeded four hours')
            time.sleep(15)
        terminal=json.loads((args.dependency/'status.json').read_text())
        accepted=['passed'] if args.dependency_status=='passed' else ['passed','failed']
        if terminal['stage'] not in accepted:raise RuntimeError('Dependency has no accepted terminal state: '+str(terminal))
        record['dependency_terminal_status']=terminal
        atomic(receipt,record)
        status('waiting_gpu4')
        while True:
            line=subprocess.check_output(['nvidia-smi','-i',GPU,'--query-gpu=uuid,memory.used',
                                          '--format=csv,noheader,nounits'],text=True).strip()
            uuid,memory=line.split(',')
            if uuid.strip()!=GPU:raise ValueError('Unexpected physical GPU')
            if int(memory.strip())<512:break
            if time.monotonic()>deadline:raise TimeoutError('GPU4 remains occupied')
            time.sleep(15)
        for rel,expected in hashes.items():
            if hashlib.sha256((root/rel).read_bytes()).hexdigest()!=expected:
                raise RuntimeError('Queued source changed: '+rel)
        inspect=json.loads(subprocess.check_output(['docker','inspect',cfg['client_container']],text=True))[0]
        if inspect['HostConfig']['DeviceRequests'][0]['DeviceIDs']!=[GPU]:raise ValueError('Container GPU binding differs')
        command=['python3',str(root/'launch.py'),'--config',str(config),'--protocol',str(args.protocol),'--run-id',args.run_id]
        with Path(record['log']).open('wb') as log:
            child=subprocess.Popen(command,cwd=root,stdin=subprocess.DEVNULL,stdout=log,
                                   stderr=subprocess.STDOUT,start_new_session=True)
        record.update(supervisor_pid=child.pid,command=command,launched_unix=time.time())
        atomic(receipt,record);status('running',supervisor_pid=child.pid)
        code=child.wait()
        status('completed' if code==0 else 'failed',supervisor_pid=child.pid,exit_code=code)
    except Exception as error:
        status('failed',error=repr(error))
        raise


if __name__=='__main__':main()
