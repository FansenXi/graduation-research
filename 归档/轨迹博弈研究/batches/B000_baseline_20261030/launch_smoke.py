"""Launch a private CARLA instance, check RGB, and close only that instance."""
from __future__ import annotations
import argparse
import fcntl
import json
import hashlib
import os
import resource
import signal
import shutil
import socket
import subprocess
import time
import traceback
import xml.etree.ElementTree as ET
from pathlib import Path


def free_port(port):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', port))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--task', choices=['smoke','baseline'], default='smoke')
    parser.add_argument('--protocol', type=Path)
    args = parser.parse_args()
    def requested_stop(signum, frame):
        raise KeyboardInterrupt(f'Stop requested by signal {signum}')
    signal.signal(signal.SIGTERM, requested_stop)
    signal.signal(signal.SIGINT, requested_stop)
    cfg = json.loads(args.config.read_text())
    if cfg['gpu_index'] != 4 or cfg['gpu_uuid'] != 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487':
        raise RuntimeError('User requires server169 physical GPU4 for every experiment')
    root = Path(cfg['remote_root'])
    if args.task == 'baseline':
        protocol_path = args.protocol or root/'configs/pilot.json'
        cfg['baseline_protocol'] = json.loads(protocol_path.read_text())
        cfg['baseline_protocol_path'] = str(protocol_path.resolve())
        cfg['quality'] = cfg['baseline_protocol']['carla_quality']
    out = root / 'runs' / args.run_id
    out.mkdir(parents=True, exist_ok=False)
    server = None
    lock = None
    client_script = None

    def status(stage, **values):
        value = {'stage': stage, 'updated_unix': time.time(), **values}
        temp = out / 'status.tmp'
        temp.write_text(json.dumps(value, indent=2))
        temp.replace(out / 'status.json')
        print(json.dumps(value), flush=True)

    try:
        status('preflight')
        inv = subprocess.check_output(['nvidia-smi',
            '--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu',
            '--format=csv,noheader'], text=True)
        (out / 'gpu_inventory.csv').write_text(inv)
        if not any(line.startswith(str(cfg['gpu_index'])+', '+cfg['gpu_uuid'])
                   for line in inv.splitlines()):
            raise RuntimeError('GPU index/UUID mapping differs from frozen configuration')
        apps = subprocess.check_output(['nvidia-smi',
            '--query-compute-apps=pid,gpu_uuid,process_name,used_gpu_memory',
            '--format=csv'], text=True)
        (out / 'other_compute_processes.csv').write_text(apps)
        # This is a functional RGB check; shared load is recorded and no latency claim is made.
        lock = open(cfg['gpu_lock'], 'rb')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for port in [cfg['rpc_port'], cfg['streaming_port'], cfg['rpc_port']+2]:
            free_port(port)
        (out / 'config.json').write_text(json.dumps(cfg, indent=2))
        sources = out / 'source'
        sources.mkdir()
        manifest = {}
        for name in ['launch_smoke.py', 'camera_smoke.py', 'baseline_loop.py']:
            shutil.copy2(root / name, sources / name)
            manifest[name] = hashlib.sha256((sources / name).read_bytes()).hexdigest()
        (out / 'source_sha256.json').write_text(json.dumps(manifest, indent=2))
        home = out / 'home'
        home.mkdir()
        icd = out / 'nvidia_icd.json'
        icd.write_text(json.dumps({'file_format_version': '1.0.0',
            'ICD': {'library_path': cfg['vulkan_icd_library'], 'api_version': '1.3.204'}}))
        env = dict(os.environ)
        for name in ['DISPLAY', 'WAYLAND_DISPLAY', 'VK_LAYER_PATH']:
            env.pop(name, None)
        env.update(HOME=str(home), XDG_CACHE_HOME=str(home / '.cache'),
            VK_ICD_FILENAMES=str(icd), LD_LIBRARY_PATH=cfg['host_runtime_libs']+':'+env.get('LD_LIBRARY_PATH',''),
            OMP_NUM_THREADS=str(cfg['cpu_threads']))

        def limits():
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            cores = sorted(os.sched_getaffinity(0))
            os.sched_setaffinity(0, cores[-cfg['cpu_threads']:])
            os.nice(10)

        carla = Path(cfg['carla_root'])
        command = ['docker','exec','-w',str(carla),'-e','DISPLAY=','-e','WAYLAND_DISPLAY=']
        for key in ['HOME','XDG_CACHE_HOME','VK_ICD_FILENAMES','LD_LIBRARY_PATH','OMP_NUM_THREADS']:
            command += ['-e',key+'='+env[key]]
        command += ['-e','CUDA_VISIBLE_DEVICES='+cfg['gpu_uuid'], cfg['client_container'],
            'bash', str(carla / 'CarlaUE4.sh'), '-RenderOffScreen', '-nosound',
            '-carla-rpc-port='+str(cfg['rpc_port']),
            '-carla-streaming-port='+str(cfg['streaming_port']),
            '-graphicsadapter='+str(cfg['graphics_adapter_index']), '-quality-level='+cfg['quality']]
        status('starting_carla', command=command)
        with (out / 'carla.log').open('ab') as log:
            server = subprocess.Popen(command, cwd=carla, env=env,
                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                start_new_session=True, preexec_fn=limits)
        (out / 'server_pid.txt').write_text(str(server.pid))
        deadline = time.monotonic() + cfg['server_ready_timeout_s']
        while True:
            if server.poll() is not None:
                raise RuntimeError(f'CARLA exited {server.returncode}')
            with socket.socket() as sock:
                sock.settimeout(.3)
                if sock.connect_ex(('127.0.0.1', cfg['rpc_port'])) == 0:
                    break
            if time.monotonic() > deadline:
                raise TimeoutError('CARLA RPC readiness timed out')
            time.sleep(1)
        status('checking_rgb' if args.task=='smoke' else 'running_baseline')
        # Match the renderer process group against NVML's physical GPU records.
        top = subprocess.check_output(['docker','top',cfg['client_container'],'-eo','pid,comm'],text=True)
        process_ids = {int(line.split()[0]) for line in top.splitlines()[1:] if line.split()}
        xml = ET.fromstring(subprocess.check_output(['nvidia-smi','-q','-x'],text=True))
        attribution=[]
        for gpu in xml.findall('gpu'):
            for proc in gpu.findall('./processes/process_info'):
                if int(proc.findtext('pid','-1')) in process_ids:
                    attribution.append({'pid':int(proc.findtext('pid')), 'gpu_uuid':gpu.findtext('uuid'),
                        'process_type':proc.findtext('type')})
        (out/'renderer_gpu_attribution.json').write_text(json.dumps(attribution,indent=2))
        if not attribution or any(item['gpu_uuid'] != cfg['gpu_uuid'] for item in attribution):
            raise RuntimeError('Renderer physical GPU attribution did not match required GPU4')
        interpreter = 'python3' if args.task=='smoke' else str(root/'env/bin/python')
        script = 'camera_smoke.py' if args.task=='smoke' else 'baseline_loop.py'
        client_script = str(sources/script)
        cuda = '' if args.task=='smoke' else cfg['gpu_uuid']
        client = ['docker', 'exec', '-w', str(root/'upstream/simlingo'),
            '-e', 'PYTHONDONTWRITEBYTECODE=1',
            '-e', 'CUDA_VISIBLE_DEVICES='+cuda, '-e', 'OMP_NUM_THREADS='+str(cfg['cpu_threads']),
            cfg['client_container'], interpreter,
            str(sources / script), '--config', str(out / 'config.json'), '--out', str(out)]
        with (out / 'client.log').open('wb') as log:
            result = subprocess.run(client, stdout=log, stderr=subprocess.STDOUT,
                timeout=180 if args.task=='smoke' else 14400)
        if result.returncode:
            raise RuntimeError(f'Client exited {result.returncode}; see client.log')
        result_file = 'result.json' if args.task == 'smoke' else 'pilot_summary.json'
        if not (out / result_file).is_file():
            raise RuntimeError('Client completed without its expected result file: '+result_file)
        status('passed', result=str(out / result_file))
    except BaseException:
        (out / 'launcher_error.txt').write_text(traceback.format_exc())
        status('failed', error=traceback.format_exc())
        raise
    finally:
        if server is not None:
            # Only exact run script / CARLA RPC arguments created by this launcher match.
            stop_code = '''import os,signal
from pathlib import Path
client={client!r}; port={port!r}
for proc in Path('/proc').iterdir():
 if not proc.name.isdigit() or int(proc.name)==os.getpid():continue
 try:args=(proc/'cmdline').read_bytes().split(b'\\0')
 except OSError:continue
 is_client=client is not None and client.encode() in args
 is_server=port.encode() in args and any(b'CarlaUE4' in arg for arg in args)
 if is_client or is_server:
  try:os.kill(int(proc.name),signal.SIGTERM)
  except ProcessLookupError:pass
'''.format(client=client_script,port='-carla-rpc-port='+str(cfg['rpc_port']))
            cleanup = subprocess.run(['docker','exec',cfg['client_container'],'python3','-c',stop_code],
                capture_output=True,text=True,timeout=15)
            (out/'cleanup.log').write_text(cleanup.stdout+cleanup.stderr)
            try:
                server.wait(timeout=15)
            except subprocess.TimeoutExpired:
                if server.poll() is None:
                    os.killpg(server.pid,signal.SIGTERM)
                    server.wait(timeout=5)
        if lock is not None:
            lock.close()


if __name__ == '__main__':
    main()
