"""Remote, single-lock supervisor for two independently attributed workers."""
from datetime import datetime, timezone
try:
    import fcntl
except ImportError:
    fcntl=None
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import time
import traceback
import xml.etree.ElementTree as ET


def sha(data):return sha256(data).hexdigest()
def file_sha(path):
    h=sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def write_new(path,data):
    temporary=path.with_name('.'+path.name+'.tmp.'+str(os.getpid()))
    try:
        with temporary.open('xb') as stream:
            stream.write(data);stream.flush();os.fsync(stream.fileno())
        os.link(temporary,path)
    finally:
        if temporary.exists():temporary.unlink()


def write_json(path,data):write_new(path,(json.dumps(data,indent=2,ensure_ascii=True,allow_nan=False)+'\n').encode())


def verified_archive(blob):
    with tarfile.open(fileobj=io.BytesIO(blob),mode='r:gz') as tar:
        members=tar.getmembers();named={item.name:item for item in members}
        if len(named)!=len(members) or 'manifest.json' not in named:raise ValueError('duplicate or missing archive members')
        manifest=json.load(tar.extractfile(named['manifest.json']))
        if set(named)!=set(manifest['files_sha256'])|{'manifest.json'}:raise ValueError('archive member list differs')
        files={}
        for name,expected in manifest['files_sha256'].items():
            item=named[name];path=Path(name)
            if not item.isfile() or path.is_absolute() or '..' in path.parts:raise ValueError('unsafe archive member')
            data=tar.extractfile(item).read()
            if sha(data)!=expected:raise ValueError('archive member hash mismatch')
            files[name]=data
    return manifest,files


def find_worker(top,worker_path,process,lookup):
    matches=[]
    for line in top.splitlines()[1:]:
        parts=line.strip().split(maxsplit=1)
        if len(parts)==2 and worker_path in parts[1] and f'--process {process}' in parts[1]:
            matches.append(int(parts[0]))
    if len(matches)>1:raise ValueError('multiple worker processes match')
    if not matches:return None
    host_pid=matches[0]
    try:proc=lookup(host_pid)
    except FileNotFoundError:return None
    if not proc['namespace_pids']:raise ValueError('worker PID namespace unavailable')
    return {'host_pid':host_pid,'container_pid':proc['namespace_pids'][-1],
            'start_ticks':proc['start_ticks'],'process_start_utc':proc['process_start_utc']}


def process_proof(top,xml,worker_path,process,ready,lookup,required_uuid):
    found=find_worker(top,worker_path,process,lookup)
    if found is None:return None
    host_pid=found['host_pid'];gpus=[]
    for gpu in ET.fromstring(xml).findall('gpu'):
        for item in gpu.findall('./processes/process_info'):
            if int(item.findtext('pid','-1'))==host_pid:gpus.append(gpu.findtext('uuid'))
    if not gpus:return None
    if gpus!=[required_uuid]:raise ValueError('worker uses an unexpected physical GPU')
    if (found['container_pid']!=ready['container_pid'] or found['start_ticks']!=ready['start_ticks']
            or ready['process']!=process):
        raise ValueError('container and host process identities differ')
    return {'status':'verified','process':process,'host_pid':host_pid,'container_pid':ready['container_pid'],
            'start_ticks':ready['start_ticks'],'process_start_utc':found['process_start_utc'],
            'gpu_uuid':required_uuid,'captured_utc':datetime.now(timezone.utc).isoformat()}


def lookup_process(pid):
    root=Path('/proc')/str(pid);status=(root/'status').read_text();stat=(root/'stat').read_text()
    fields=stat[stat.rfind(')')+2:].split();ticks=int(fields[19]);nspids=[]
    for line in status.splitlines():
        if line.startswith('NSpid:'):nspids=[int(value) for value in line.split()[1:]]
    boot=next(int(line.split()[1]) for line in Path('/proc/stat').read_text().splitlines() if line.startswith('btime '))
    started=datetime.fromtimestamp(boot+ticks/os.sysconf('SC_CLK_TCK'),timezone.utc).isoformat()
    return {'namespace_pids':nspids,'start_ticks':ticks,'process_start_utc':started,
            'status_text':status,'stat_text':stat}


def command(args):return subprocess.check_output(args,text=True,timeout=30).strip()


def resource_state(uuid):
    card=command(['nvidia-smi','-i',uuid,'--query-gpu=index,uuid,memory.used,utilization.gpu','--format=csv,noheader,nounits'])
    processes=command(['nvidia-smi','-i',uuid,'--query-compute-apps=gpu_uuid,pid,process_name,used_memory','--format=csv,noheader,nounits'])
    ports=command(['ss','-ltnpH'])
    return {'card':card,'compute_processes':processes.splitlines() if processes else [],
            'carla_ports':[line for line in ports.splitlines() if re.search(r':(22600|22601|22602)(?:\s|$)',line)],
            'checked_utc':datetime.now(timezone.utc).isoformat()}


def require_idle(state,uuid):
    fields=[field.strip() for field in state['card'].split(',')]
    if (len(fields)!=4 or fields[:2]!=['4',uuid] or fields[2:]!=['0','0']
            or state['compute_processes'] or state['carla_ports']):
        raise RuntimeError('GPU4, compute processes or CARLA ports are not idle')


def require_worker_only(state,uuid,host_pid):
    fields=[field.strip() for field in state['card'].split(',')]
    records=[[field.strip() for field in line.split(',')] for line in state['compute_processes']]
    if (len(fields)!=4 or fields[:2]!=['4',uuid] or state['carla_ports'] or len(records)!=1
            or len(records[0])<2 or records[0][0]!=uuid or records[0][1]!=str(host_pid)):
        raise RuntimeError('GPU4 is not exclusively occupied by the verified worker')


def terminate_worker(container,worker_path,process,identity,signal_number=signal.SIGTERM):
    if identity is None:return
    code=("import os,sys\npid=int(sys.argv[1]); target=sys.argv[2].encode(); role=sys.argv[3].encode(); ticks=int(sys.argv[4]); sig=int(sys.argv[5])\n"
          "try:\n args=open('/proc/%d/cmdline'%pid,'rb').read().split(bytes([0])); stat=open('/proc/%d/stat'%pid).read()\n"
          "except FileNotFoundError: sys.exit(0)\n"
          "actual=int(stat[stat.rfind(')')+2:].split()[19])\n"
          "if target not in args or b'--process' not in args or args[args.index(b'--process')+1]!=role: sys.exit(2)\n"
          "if actual!=ticks: sys.exit(3)\n"
          "os.kill(pid,sig)\n")
    subprocess.run(['docker','exec',container,'python3','-c',code,str(identity['container_pid']),worker_path,
                    process,str(identity['start_ticks']),str(signal_number)],check=True,timeout=20)


def same_worker(left,right):
    return all(left[key]==right[key] for key in ('host_pid','container_pid','start_ticks'))


def cleanup_worker(container,worker_path,process,known,*,deadline_s=20):
    """Terminate only the exact observed worker, then verify the command disappeared."""
    deadline=time.monotonic()+deadline_s;sent=None;sent_at=None;checks=0
    while time.monotonic()<deadline:
        top=command(['docker','top',container,'-eo','pid,args'])
        found=find_worker(top,worker_path,process,lookup_process)
        if found is None:
            checks+=1
            if checks>=2:return {'status':'gone','identity':known,'signal':sent}
            time.sleep(.25);continue
        checks=0
        if known is not None and not same_worker(known,found):
            raise RuntimeError('worker identity changed; refusing to terminate reused PID')
        known=found
        if sent is None:
            terminate_worker(container,worker_path,process,found);sent='SIGTERM';sent_at=time.monotonic()
        elif sent=='SIGTERM' and time.monotonic()-sent_at>=5:
            terminate_worker(container,worker_path,process,found,signal.SIGKILL);sent='SIGKILL'
        time.sleep(.5)
    raise RuntimeError('worker did not exit after cleanup')


def wait_for_clear(cfg,run_dir,device,*,attempts=10):
    """Bounded cleanup audit; never terminate unrelated GPU or port users."""
    worker=str(run_dir/'source/batches/B098_action_memory_20261110/supplement_worker.py')
    known={}
    for process in ('A','B'):
        path=device/('worker_'+process+'_start.json')
        if path.is_file():
            item=json.loads(path.read_text(encoding='utf-8'));known[item['host_pid']]=item
    last=None
    for attempt in range(attempts):
        try:
            top=command(['docker','top',cfg['container'],'-eo','pid,args'])
            found=[item for process in ('A','B') if (item:=find_worker(top,worker,process,lookup_process)) is not None]
            state=resource_state(cfg['gpu']);own_gpu=[];external=[]
            for line in state['compute_processes']:
                fields=[field.strip() for field in line.split(',')]
                if len(fields)<2 or fields[0]!=cfg['gpu']:raise ValueError('unrecognized GPU process record')
                pid=int(fields[1])
                if pid in known:
                    current=lookup_process(pid)
                    if current['start_ticks']==known[pid]['start_ticks']:own_gpu.append(pid)
                    else:external.append(pid)
                else:external.append(pid)
            if found or own_gpu:
                last={'status':'own_worker_remaining','own_workers':found,'own_gpu_pids':own_gpu,'resource_state':state}
            else:
                try:require_idle(state,cfg['gpu']);status='clear'
                except RuntimeError:status='external_or_unattributed_occupancy'
                return {'status':status,'external_gpu_pids':external,'resource_state':state}
        except Exception as error:
            last={'status':'unverified','reason':str(error)}
        if attempt+1<attempts:time.sleep(1)
    return last


def supervise_worker(cfg,run_dir,process,device_dir):
    worker=str(run_dir/'source/batches/B098_action_memory_20261110/supplement_worker.py')
    cmd=['docker','exec','-e','B098_GPU_LOCK_HELD='+cfg['gpu'],'-e','PYTHONDONTWRITEBYTECODE=1',
         '-w',cfg['resources']+'/upstream/simlingo',cfg['container'],cfg['resources']+'/env/bin/python',
         worker,'--run-dir',str(run_dir),'--process',process,'--checkpoint',cfg['checkpoint'],'--slot-id',cfg['slot']]
    output=run_dir/('process_'+process);proof=None;ready=None;child=None;known=None;original_error=None
    with (device_dir/('worker_'+process+'.log')).open('xb') as log:
        try:
            child=subprocess.Popen(cmd,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT)
            deadline=time.monotonic()+240
            while proof is None:
                if child.poll() is not None:raise RuntimeError('worker exited before GPU attribution')
                if time.monotonic()>deadline:raise TimeoutError('worker GPU attribution timed out')
                top=command(['docker','top',cfg['container'],'-eo','pid,args'])
                found=find_worker(top,worker,process,lookup_process)
                if found is not None and known is None:
                    known=found
                    proc=lookup_process(found['host_pid'])
                    write_new(device_dir/('worker_'+process+'_start_docker_top.txt'),(top+'\n').encode())
                    write_new(device_dir/('worker_'+process+'_start_proc_status.txt'),proc['status_text'].encode())
                    write_new(device_dir/('worker_'+process+'_start_proc_stat.txt'),proc['stat_text'].encode())
                    write_json(device_dir/('worker_'+process+'_start.json'),dict(found,process=process))
                elif found is not None and not same_worker(found,known):
                    raise ValueError('worker identity changed before GPU verification')
                starting=None
                if (output/'starting.json').is_file() and known is not None:
                    starting=json.loads((output/'starting.json').read_text())
                    if (starting['container_pid']!=known['container_pid'] or starting['start_ticks']!=known['start_ticks']
                            or starting['process']!=process or starting['slot_id']!=cfg['slot']):
                        raise ValueError('initial worker identity differs')
                if (output/'ready.json').is_file() and known is not None and starting is not None:
                    ready=json.loads((output/'ready.json').read_text())
                    if ready!=starting:raise ValueError('ready and starting identity differ')
                    xml=command(['nvidia-smi','-i',cfg['gpu'],'-q','-x'])
                    proof=process_proof(top,xml,worker,process,ready,lookup_process,cfg['gpu'])
                    if proof:
                        proc=lookup_process(proof['host_pid'])
                        state=resource_state(cfg['gpu']);require_worker_only(state,cfg['gpu'],proof['host_pid'])
                        write_new(device_dir/('worker_'+process+'_docker_top.txt'),(top+'\n').encode())
                        write_new(device_dir/('worker_'+process+'_nvidia_smi.xml'),(xml+'\n').encode())
                        write_new(device_dir/('worker_'+process+'_proc_status.txt'),proc['status_text'].encode())
                        write_new(device_dir/('worker_'+process+'_proc_stat.txt'),proc['stat_text'].encode())
                        write_json(device_dir/('worker_'+process+'_attribution.json'),proof)
                        write_json(device_dir/('worker_'+process+'_resource_start.json'),state)
                        write_json(output/'gpu_verified.json',proof)
                if proof is None:time.sleep(.5)
            deadline=time.monotonic()+5400
            with (device_dir/('worker_'+process+'_monitor.jsonl')).open('x',encoding='utf-8',newline='\n') as monitor:
                while child.poll() is None:
                    if time.monotonic()>deadline:raise TimeoutError('worker exceeded 90 minutes')
                    state=resource_state(cfg['gpu'])
                    monitor.write(json.dumps(state,ensure_ascii=True)+'\n');monitor.flush()
                    if child.poll() is None:require_worker_only(state,cfg['gpu'],proof['host_pid'])
                    time.sleep(3)
            code=child.wait(timeout=20)
            if code:raise RuntimeError('worker failed; inspect its log and failure receipt')
        except BaseException as error:
            original_error=str(error)
            raise
        finally:
            try:
                if child is not None and child.poll() is None:
                    child.terminate()
                    try:child.wait(timeout=20)
                    except subprocess.TimeoutExpired:child.kill();child.wait(timeout=20)
                cleanup=cleanup_worker(cfg['container'],worker,process,known)
                cleanup['original_error']=original_error
                write_json(device_dir/('worker_'+process+'_cleanup.json'),cleanup)
            except Exception as cleanup_error:
                write_json(device_dir/('worker_'+process+'_cleanup.json'),
                           {'status':'failed','identity':known,'original_error':original_error,'error':str(cleanup_error)})
                raise RuntimeError(f'{original_error or "worker finished"}; cleanup failed: {cleanup_error}') from cleanup_error
    return proof


def run(cfg):
    run_dir=Path(cfg['run_dir']);device=run_dir/'device';device.mkdir(exist_ok=False)
    receipt={'status':'failed','run_id':cfg['run_id'],'slot_id':cfg['slot'],'gpu_uuid':cfg['gpu'],
             'container':cfg['container'],'bundle_sha256':cfg['bundle_sha256'],'training_performed':False}
    if fcntl is None:raise RuntimeError('Linux flock is required for remote supervision')
    acquired=False;handlers={}
    def interrupted(number,_frame):raise RuntimeError(f'supervisor interrupted by signal {number}')
    for number in (signal.SIGTERM,signal.SIGINT,signal.SIGHUP):
        handlers[number]=signal.signal(number,interrupted)
    try:
        bundle=(run_dir/'bundle.tar.gz').read_bytes()
        if sha(bundle)!=cfg['bundle_sha256']:raise ValueError('transferred bundle hash differs')
        manifest,files=verified_archive(bundle)
        if manifest['schema']!='b098.supplement_execution.v1':raise ValueError('wrong execution bundle')
        if sha(files['prepared/preprocessing_v1.json'])!=manifest['preprocessing_spec_sha256']:
            raise ValueError('preprocessing specification hash differs')
        nested=files['prepared/supplement_cpu_v1.tar.gz']
        if sha(nested)!=manifest['prepared_bundle_sha256']:raise ValueError('prepared bundle hash differs')
        inner,prepared=verified_archive(nested)
        if inner['schema']!='b098.supplement_bundle.v1':raise ValueError('wrong prepared bundle')
        for name,data in files.items():
            if name.startswith('source/'):
                path=run_dir/name;path.parent.mkdir(parents=True,exist_ok=True);write_new(path,data)
        for name,data in prepared.items():
            if name.startswith(('input/','preflight/')):
                path=run_dir/'role_input'/name;path.parent.mkdir(parents=True,exist_ok=True);write_new(path,data)
        for name in ('repeat_schedule_v2.json','repeat_summary_v2.json','preprocessing_v1.json'):
            write_new(run_dir/'role_input/preflight'/name,files['prepared/'+name])
        sys.path[:0]=[str(run_dir/'source/batches/B098_action_memory_20261110'),str(run_dir/'source/src')]
        from supplement_worker import load_inputs
        from supplement_trace import verify_worker_output
        from supplement import REPEATS
        _,samples,matrix,schedule=load_inputs(run_dir)
        if shutil.disk_usage(run_dir).free<5*1024**3:raise RuntimeError('less than 5 GiB free for evidence')
        with open(cfg['lock'],'rb') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            acquired=True
            inode=os.fstat(lock.fileno()).st_ino
            lock_lines=[line for line in Path('/proc/locks').read_text().splitlines() if f':{inode} ' in line]
            if not any('FLOCK' in line and str(os.getpid()) in line.split() for line in lock_lines):
                raise RuntimeError('operator lock cannot be verified')
            write_new(device/'lock_snapshot.txt',('\n'.join(lock_lines)+'\n').encode())
            before=resource_state(cfg['gpu']);write_json(device/'resource_before.json',before);require_idle(before,cfg['gpu'])
            devices=command(['docker','inspect','--format','{{json .HostConfig.DeviceRequests}}',cfg['container']])
            write_new(device/'container_devices.json',(devices+'\n').encode())
            requests=json.loads(devices)
            if [item for request in requests for item in (request.get('DeviceIDs') or [])]!=[cfg['gpu']]:
                raise RuntimeError('container device binding differs')
            if command(['docker','inspect','--format','{{.State.Status}}',cfg['container']])!='running':
                raise RuntimeError('inference container not running')
            visible=command(['docker','exec',cfg['container'],'nvidia-smi','--query-gpu=uuid','--format=csv,noheader']).splitlines()
            if [item.strip() for item in visible]!=[cfg['gpu']]:raise RuntimeError('container sees another device')
            proofs=[];summaries=[]
            try:
                for process in ('A','B'):
                    proof=supervise_worker(cfg,run_dir,process,device);proofs.append(proof)
                    output=run_dir/('process_'+process)
                    identity=json.loads((output/'ready.json').read_text())
                    worker_receipt=json.loads((output/'receipt.json').read_text())
                    if (worker_receipt['status']!='passed' or worker_receipt['identity']!=identity
                            or worker_receipt['results_sha256']!=file_sha(output/'results.jsonl')
                            or worker_receipt['first_logits_sha256']!=file_sha(output/'first_logits.bin')
                            or worker_receipt['environment_sha256']!=file_sha(output/'environment.json')
                            or worker_receipt['hook_equivalence_sha256']!=file_sha(output/'hook_equivalence.json')):
                        raise ValueError('worker receipt and evidence differ')
                    summaries.append(verify_worker_output(output,identity,schedule,matrix,REPEATS))
                    if process=='A' and (worker_receipt['matrix_queries']!=0 or worker_receipt['matrix_hook_mode'] is not None):
                        raise ValueError('process A unexpectedly ran the matrix')
                    if process=='B':
                        mode=json.loads((output/'matrix_mode.json').read_text())
                        expected_evidence={key:mode['evidence_sha256'][key] for key in ('repeat_A','repeat_B')}
                        if (worker_receipt['matrix_queries']!=4080 or worker_receipt['matrix_hook_mode']!=mode['decision']['hook_mode']
                                or worker_receipt['matrix_mode_sha256']!=file_sha(output/'matrix_mode.json')
                                or worker_receipt['matrix_repeat_evidence_sha256']!=expected_evidence
                                or worker_receipt['matrix_mode_reasons']!=mode['decision']['reasons']):
                            raise ValueError('worker matrix receipt differs from frozen decision')
                    state=wait_for_clear(cfg,run_dir,device)
                    write_json(device/('resource_after_'+process+'.json'),state)
                    if state['status']!='clear':raise RuntimeError('worker cleanup '+state['status'])
                if (proofs[0]['host_pid']==proofs[1]['host_pid']
                        or proofs[0]['container_pid']==proofs[1]['container_pid']):
                    raise ValueError('two workers did not have distinct process identities')
                write_json(run_dir/'cross_process.json',{'comparisons':mode['decision']['cross_process'],
                           'matrix_hook_mode':mode['decision']['hook_mode'],'reasons':mode['decision']['reasons']})
                receipt.update(status='passed',source_commit=manifest['source_commit'],workers=proofs,checks=summaries)
            finally:
                try:
                    cleanup=wait_for_clear(cfg,run_dir,device)
                except Exception as error:
                    cleanup={'status':'unverified','reason':str(error)}
                write_json(device/'cleanup_status.json',cleanup)
                if cleanup['status']!='clear':raise RuntimeError('post-run cleanup '+cleanup['status'])
    except Exception as error:
        receipt.update(status='failed',error=str(error),traceback=traceback.format_exc())
    finally:
        for number,handler in handlers.items():signal.signal(number,handler)
        if acquired:
            try:
                with open(cfg['lock'],'rb') as probe:
                    fcntl.flock(probe,fcntl.LOCK_EX|fcntl.LOCK_NB);fcntl.flock(probe,fcntl.LOCK_UN)
                write_json(device/'lock_after.json',{'status':'released_and_reacquired_for_check'})
            except Exception as error:
                receipt.update(status='failed',lock_release_error=str(error))
                write_json(device/'lock_after.json',{'status':'unverified','reason':str(error)})
    paths=[path for directory in (device,run_dir/'process_A',run_dir/'process_B') if directory.exists()
           for path in directory.rglob('*') if path.is_file()]
    if (run_dir/'cross_process.json').is_file():paths.append(run_dir/'cross_process.json')
    receipt['files_sha256']={path.relative_to(run_dir).as_posix():file_sha(path) for path in sorted(paths)}
    write_json(run_dir/'receipt.json',receipt)
    print(json.dumps(receipt,ensure_ascii=True),flush=True)


if __name__=='__main__':run(json.loads(CONFIG))
