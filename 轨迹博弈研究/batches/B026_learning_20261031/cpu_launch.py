"""Freeze and supervise a bounded CPU-only fit inside the GPU4-isolated container."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import time
import traceback


def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def atomic(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,indent=2));temporary.replace(path)


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--run-id',required=True);parser.add_argument('--source-commit',required=True)
    args=parser.parse_args();assert re.fullmatch(r'[A-Za-z0-9_-]{1,80}',args.run_id)
    cfg=json.loads(args.config.read_text());root=Path(cfg['remote_root']);out=root/'runs'/args.run_id;out.mkdir(parents=True,exist_ok=False)
    assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    process=None;worker=None
    def requested_stop(signum,frame):raise KeyboardInterrupt('CPU fit stop requested')
    signal.signal(signal.SIGTERM,requested_stop);signal.signal(signal.SIGINT,requested_stop)
    def status(stage,**fields):atomic(out/'status.json',{'stage':stage,'updated_unix':time.time(),'supervisor_pid':os.getpid(),**fields})
    jobs=root/'records/jobs';jobs.mkdir(exist_ok=True)
    receipt={'run_id':args.run_id,'execution':'CPU only','server':cfg['server'],'container':cfg['client_container'],'supervisor_pid':os.getpid(),
             'source_commit':args.source_commit,'config':str(args.config),'output':str(out),'launched_unix':time.time()}
    atomic(jobs/(args.run_id+'.json'),receipt)
    try:
        status('preflight');inspection=json.loads(subprocess.check_output(['docker','inspect',cfg['client_container']],text=True))[0]
        assert inspection['HostConfig']['DeviceRequests'][0]['DeviceIDs']==[cfg['gpu_uuid']]
        source=out/'source';source.mkdir();frozen={}
        for name in cfg['source_files']:
            target=source/name;target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(root/name,target);frozen[name]=sha(target)
        (out/'source_sha256.json').write_text(json.dumps(frozen,indent=2))
        data=out/'data';data.mkdir();manifest=json.loads((root/cfg['dataset_manifest']).read_text())
        for name,original in [('dataset_manifest.json',root/cfg['dataset_manifest']),('intervention_pairs.json',root/cfg['intervention_pairs']),
                              ('data.npz',root/manifest['dataset_file'])]:shutil.copy2(original,data/name)
        assert sha(data/'data.npz')==manifest['dataset_sha256']
        (out/'config.json').write_text(json.dumps(cfg,indent=2));worker=source/'train.py'
        command=['docker','exec','-w',str(root),'-e','CUDA_VISIBLE_DEVICES=','-e','OMP_NUM_THREADS=4','-e','MKL_NUM_THREADS=4','-e','PYTHONDONTWRITEBYTECODE=1',cfg['client_container'],
                 str(Path(cfg['resources_root'])/'env/bin/python'),str(worker),'--config',str(source/cfg['training_protocol']),
                 '--manifest',str(data/'dataset_manifest.json'),'--dataset',str(data/'data.npz'),'--pairs',str(data/'intervention_pairs.json'),'--out',str(out)]
        receipt.update(command=command,source_sha256=frozen,dataset_sha256=manifest['dataset_sha256']);atomic(jobs/(args.run_id+'.json'),receipt)
        status('running_CPU_fit',command=command)
        with (out/'client.log').open('wb') as log:
            process=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
            code=process.wait(timeout=cfg['supervisor_timeout_s'])
        if code:raise RuntimeError('CPU trainer exited '+str(code))
        summary=json.loads((out/'training_summary.json').read_text());assert summary['status']=='passed'
        status('passed',result=str(out/'training_summary.json'));atomic(jobs/(args.run_id+'.status.json'),{'stage':'passed','supervisor_pid':os.getpid(),'updated_unix':time.time()})
    except BaseException:
        status('failed',error=traceback.format_exc());(out/'launcher_error.txt').write_text(traceback.format_exc())
        atomic(jobs/(args.run_id+'.status.json'),{'stage':'failed','supervisor_pid':os.getpid(),'updated_unix':time.time()});raise
    finally:
        if process is not None and process.poll() is None and worker is not None:
            code="from pathlib import Path;import os,signal\nworker="+repr(str(worker))+"\nfor p in Path('/proc').iterdir():\n if not p.name.isdigit():continue\n try:a=(p/'cmdline').read_bytes().split(bytes([0]))\n except OSError:continue\n if worker.encode() in a:\n  try:os.kill(int(p.name),signal.SIGTERM)\n  except ProcessLookupError:pass\n"
            subprocess.run(['docker','exec',cfg['client_container'],'python3','-c',code],capture_output=True,text=True,timeout=20)
            try:process.wait(timeout=10)
            except subprocess.TimeoutExpired:process.terminate();process.wait(timeout=5)


if __name__=='__main__':main()
