"""Freeze and dispatch one CARLA stereo capture on the isolated physical GPU4."""
import argparse
import ast
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import time
import traceback

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]
GPU='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'


def _sha(data):return hashlib.sha256(data).hexdigest()


def _remote(run):
    import fcntl
    import signal
    import socket
    import xml.etree.ElementTree as ET
    cfg=json.loads((run/'source/configs/probe.json').read_text());r=cfg['resources'];out=run/'output';server=None;lock=None;proof=None;error=None;cleanup=None
    assert r['server']=='10.128.131.169' and r['gpu_index']==4 and r['gpu_uuid']==GPU
    def command(args):return subprocess.check_output(args,text=True,timeout=30).strip()
    def card():return command(['nvidia-smi','-i',GPU,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'])
    try:
        lock=open(r['gpu_lock'],'rb');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        before=card();fields=[x.strip() for x in before.split(',')]
        if fields!=['4',GPU,'0','0']:raise RuntimeError('GPU4 is occupied: '+before)
        info=json.loads(command(['docker','inspect',r['container']]))[0]
        ids=[gpu for request in info['HostConfig']['DeviceRequests'] for gpu in request['DeviceIDs']]
        if info['State']['Status']!='running' or ids!=[GPU]:raise RuntimeError('Container not running or GPU device exposure differs')
        for port in (r['rpc_port'],r['streaming_port'],r['rpc_port']+2):
            with socket.socket() as sock:sock.bind(('127.0.0.1',port))
        (run/'preflight.json').write_text(json.dumps({'card':before,'container_gpu_device_ids':ids,'lock_acquired':True,'ports_free':True},indent=2)+'\n')
        home=run/'home';home.mkdir();icd=run/'nvidia_icd.json'
        icd.write_text(json.dumps({'file_format_version':'1.0.0','ICD':{'library_path':'libEGL_nvidia.so.0','api_version':'1.3.204'}}))
        env={'DISPLAY':'','WAYLAND_DISPLAY':'','HOME':str(home),'XDG_CACHE_HOME':str(home/'.cache'),'VK_ICD_FILENAMES':str(icd),
             'LD_LIBRARY_PATH':r['host_runtime_libs'],'OMP_NUM_THREADS':str(r['cpu_threads']),'CUDA_VISIBLE_DEVICES':GPU}
        docker=['docker','exec','-w',r['carla_root']]
        for key,value in env.items():docker+=['-e',key+'='+value]
        server_cmd=docker+[r['container'],'bash',r['carla_root']+'/CarlaUE4.sh','-RenderOffScreen','-nosound',
            '-carla-rpc-port='+str(r['rpc_port']),'-carla-streaming-port='+str(r['streaming_port']),'-graphicsadapter=0','-quality-level='+r['quality']]
        with (run/'carla.log').open('wb') as log:
            server=subprocess.Popen(server_cmd,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
        (run/'server_pid.txt').write_text(str(server.pid)+'\n');deadline=time.monotonic()+r['server_ready_timeout_s']
        while True:
            if server.poll() is not None:raise RuntimeError(f'CARLA process exited {server.returncode}')
            with socket.socket() as sock:
                sock.settimeout(.3);ready=sock.connect_ex(('127.0.0.1',r['rpc_port']))==0
            if ready:break
            if time.monotonic()>deadline:raise TimeoutError('CARLA server readiness timeout')
            time.sleep(1)
        for _ in range(15):
            top=command(['docker','top',r['container'],'-eo','pid,args']);port='-carla-rpc-port='+str(r['rpc_port'])
            pids={int(line.split()[0]) for line in top.splitlines()[1:] if 'CarlaUE4' in line and port in line}
            xml=ET.fromstring(command(['nvidia-smi','-q','-x']));records=[]
            for gpu in xml.findall('gpu'):
                for process in gpu.findall('./processes/process_info'):
                    pid=int(process.findtext('pid','-1'))
                    if pid in pids:records.append({'pid':pid,'gpu_uuid':gpu.findtext('uuid'),'process_type':process.findtext('type')})
            if records:
                if any(x['gpu_uuid']!=GPU for x in records):raise RuntimeError('Renderer on wrong physical GPU')
                proof={'renderer_pids':sorted(pids),'records':records};break
            time.sleep(1)
        if proof is None:raise RuntimeError('No renderer NVML attribution')
        (run/'renderer_gpu_attribution.json').write_text(json.dumps(proof,indent=2)+'\n')
        client_cmd=['docker','exec','-w',r['carla_root'],'-e','PYTHONDONTWRITEBYTECODE=1',r['container'],r['client_python'],
                    str(run/'source/capture.py'),'--config',str(run/'source/configs/probe.json'),'--out',str(out)]
        with (run/'client.log').open('wb') as log:
            client=subprocess.run(client_cmd,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,timeout=r['client_timeout_s'])
        if client.returncode:raise RuntimeError('Capture client failed; see client.log')
        summary=json.loads((out/'capture_summary.json').read_text())
        if summary['status']!='passed' or summary['training_performed']:raise RuntimeError('Capture summary failed')
    except BaseException:
        error=traceback.format_exc()
    finally:
        if server is not None:
            stop='''import json,os,signal,time\nfrom pathlib import Path\nclient={client!r};port={port!r};targets=[]\nfor p in Path('/proc').iterdir():\n if not p.name.isdigit() or int(p.name)==os.getpid():continue\n try:a=(p/'cmdline').read_bytes().split(bytes([0]))\n except OSError:continue\n if client.encode() in a or (port.encode() in a and any(b'CarlaUE4' in x for x in a)):targets.append((p,a))\ndef live():\n r=[]\n for p,a in targets:\n  try:\n   if (p/'cmdline').read_bytes().split(bytes([0]))==a:r.append(int(p.name))\n  except OSError:pass\n return r\ndef send(ids,sig):\n for pid in ids:\n  try:os.kill(pid,sig)\n  except ProcessLookupError:pass\ninitial=live();send(initial,signal.SIGTERM);end=time.monotonic()+7\nwhile live() and time.monotonic()<end:time.sleep(.1)\nforced=live();send(forced,signal.SIGKILL);end=time.monotonic()+4\nwhile live() and time.monotonic()<end:time.sleep(.1)\nremaining=live();print(json.dumps(dict(signaled=initial,forced=forced,remaining=remaining)));raise SystemExit(bool(remaining))\n'''.format(client=str(run/'source/capture.py'),port='-carla-rpc-port='+str(r['rpc_port']))
            try:
                done=subprocess.run(['docker','exec',r['container'],'python3','-c',stop],capture_output=True,text=True,timeout=20)
                (run/'cleanup.log').write_text(done.stdout+done.stderr)
                if done.returncode:raise RuntimeError('Owned-process cleanup failed')
                cleanup=json.loads(done.stdout)
                try:server.wait(timeout=12)
                except subprocess.TimeoutExpired:
                    os.killpg(server.pid,signal.SIGTERM);server.wait(timeout=5)
            except BaseException:
                error=(error or '')+'\nCleanup failure:\n'+traceback.format_exc()
        after=None
        if lock is not None:
            try:
                for _ in range(20):
                    after=card()
                    if [x.strip() for x in after.split(',')][2:] == ['0','0']:break
                    time.sleep(1)
                if after and [x.strip() for x in after.split(',')][2:] != ['0','0'] and server is not None:
                    error=(error or '')+'\nGPU4 did not return idle after cleanup: '+after
            except BaseException:error=(error or '')+'\nGPU post-check failed:\n'+traceback.format_exc()
            lock.close()
    receipt={'status':'failed' if error else 'passed','run':str(run),'renderer_gpu':proof,'cleanup':cleanup,'gpu4_after':after,
             'capture_summary':None if error else summary,'error':error}
    (run/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n')
    print(json.dumps(receipt),flush=True)
    return 1 if error else 0


def main():
    p=argparse.ArgumentParser();p.add_argument('--run-id');p.add_argument('--remote',type=Path);args=p.parse_args()
    if args.remote:return _remote(args.remote)
    if not args.run_id or not re.fullmatch('[a-z0-9_-]+',args.run_id):p.error('A lowercase run-id is required')
    files={f.name:f for f in BATCH.glob('*.py')};files.update({'configs/'+f.name:f for f in (BATCH/'configs').glob('*.json')})
    files.update({name:BATCH/name for name in ['batch.json','architecture.md','modules.json','pipeline.svg']})
    hashes={};buffer=io.BytesIO()
    with tarfile.open(fileobj=buffer,mode='w:gz') as tar:
        for name,path in sorted(files.items()):
            data=path.read_bytes()
            if path.suffix=='.py':ast.parse(data.decode('utf8'),filename=name)
            if path.suffix=='.json':json.loads(data)
            hashes[name]=_sha(data);item=tarfile.TarInfo(name);item.size=len(data);tar.addfile(item,io.BytesIO(data))
    cfg=json.loads((BATCH/'configs/probe.json').read_text(encoding='utf8'));root=cfg['resources']['remote_root']
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    boot='''import base64,hashlib,io,json,os,tarfile\nfrom pathlib import Path\nroot=Path({root!r});run=root/'runs'/{runid!r};run.mkdir(parents=True,exist_ok=False);src=run/'source';src.mkdir()\nhashes={hashes!r}\nwith tarfile.open(fileobj=io.BytesIO(base64.b64decode({data!r}))) as tar:\n for item in tar:\n  path=(src/item.name).resolve();assert item.isfile() and path.is_relative_to(src) and item.name in hashes\n  data=tar.extractfile(item).read();assert hashlib.sha256(data).hexdigest()==hashes[item.name]\n  path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(data)\n(run/'source_sha256.json').write_text(json.dumps(hashes,indent=2)+'\\n');(run/'source_commit.txt').write_text({commit!r}+'\\n')\nos.execv('/usr/bin/python3',['python3',str(src/'launch.py'),'--remote',str(run)])\n'''.format(root=root,runid=args.run_id,hashes=hashes,data=base64.b64encode(buffer.getvalue()).decode(),commit=commit)
    ssh=['ssh','-o','ConnectTimeout=20','-o','StrictHostKeyChecking=yes','-o','NumberOfPasswordPrompts=1','-o','PreferredAuthentications=password','-o','PubkeyAuthentication=no','desay@10.128.131.169','python3','-']
    result=subprocess.run(ssh,input=boot.encode(),capture_output=True,timeout=600)
    if not result.stdout:raise RuntimeError(result.stderr.decode(errors='replace'))
    receipt=json.loads(result.stdout);receipt['source_commit']=commit;receipt['source_sha256']=hashes
    local=BATCH/'records/receipts'/args.run_id;local.mkdir(parents=True,exist_ok=False)
    (local/'receipt.json').write_text(json.dumps(receipt,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
    print(json.dumps({'status':receipt['status'],'run':receipt['run'],'gpu4_after':receipt['gpu4_after'],'error':receipt['error']}))
    return result.returncode


if __name__=='__main__':raise SystemExit(main())
