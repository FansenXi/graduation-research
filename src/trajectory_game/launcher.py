"""Launch a frozen batch in the verified physical-GPU4 container."""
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
from datetime import datetime, timezone
from pathlib import Path
from trajectory_game.gpu_evidence import (capture_attribution, parse_renderer_candidates, parse_renderer_process,
    capture_renderer_start_identity, capture_renderer_os_identity, remember_renderer_identity, stop_renderer_processes)


def free_port(port):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', port))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--protocol', type=Path, required=True)
    args = parser.parse_args()
    def requested_stop(signum, frame):
        raise KeyboardInterrupt(f'Stop requested by signal {signum}')
    signal.signal(signal.SIGTERM, requested_stop)
    signal.signal(signal.SIGINT, requested_stop)
    cfg = json.loads(args.config.read_text())
    if type(cfg.get('require_renderer_process_identity', False)) is not bool:
        raise ValueError('require_renderer_process_identity must be boolean')
    if cfg['gpu_index'] != 4 or cfg['gpu_uuid'] != 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487':
        raise RuntimeError('User requires server169 physical GPU4 for every experiment')
    root = Path(cfg['remote_root'])
    resources = Path(cfg['resources_root'])
    cfg['baseline_protocol'] = json.loads(args.protocol.read_text())
    cfg['baseline_protocol_path'] = str(args.protocol.resolve())
    cfg['quality'] = cfg['baseline_protocol']['carla_quality']
    out = root / 'runs' / args.run_id
    out.mkdir(parents=True, exist_ok=False)
    server = None
    lock = None
    client_script = None
    known_renderers = {}
    min_start_ticks = None
    expected_executable = None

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
        # Preserve the physical-device and co-located-process inventory before acquiring the lock.
        lock = open(cfg['gpu_lock'], 'rb')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for port in [cfg['rpc_port'], cfg['streaming_port'], cfg['rpc_port']+2]:
            free_port(port)
        (out / 'config.json').write_text(json.dumps(cfg, indent=2))
        sources = out / 'source'
        sources.mkdir()
        manifest = {}
        source_files=cfg['source_files']+[str(p.relative_to(root)) for p in (root/'trajectory_game').rglob('*.py')]
        for name in source_files:
            (sources/name).parent.mkdir(parents=True,exist_ok=True)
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
        expected_executable = str(carla / 'CarlaUE4/Binaries/Linux/CarlaUE4-Linux-Shipping')
        command = ['docker','exec','-w',str(carla),'-e','DISPLAY=','-e','WAYLAND_DISPLAY=']
        for key in ['HOME','XDG_CACHE_HOME','VK_ICD_FILENAMES','LD_LIBRARY_PATH','OMP_NUM_THREADS']:
            command += ['-e',key+'='+env[key]]
        command += ['-e','CUDA_VISIBLE_DEVICES='+cfg['gpu_uuid'], cfg['client_container'],
            'bash', str(carla / 'CarlaUE4.sh'), '-RenderOffScreen', '-nosound',
            '-carla-rpc-port='+str(cfg['rpc_port']),
            '-carla-streaming-port='+str(cfg['streaming_port']),
            '-graphicsadapter='+str(cfg['graphics_adapter_index']), '-quality-level='+cfg['quality']]
        status('starting_carla', command=command)
        min_start_ticks = (int(time.clock_gettime(time.CLOCK_BOOTTIME) * os.sysconf('SC_CLK_TCK'))
                           if cfg.get('require_renderer_process_identity', False) else None)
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
        status(cfg.get('run_stage','running_cases'))
        # Match container processes and NVML, then optionally bind CARLA's executable and RPC listener.
        require_identity = cfg.get('require_renderer_process_identity', False)
        deadline = time.monotonic() + (15. if require_identity else 0.)
        last_identity_error = None
        while True:
            columns = 'pid,ppid,args' if require_identity else 'pid,comm'
            top = subprocess.check_output(['docker','top',cfg['client_container'],'-eo',columns],text=True,timeout=5)
            process_ids = {int(line.split()[0]) for line in top.splitlines()[1:] if line.split()}
            before_gpu = {}
            if require_identity:
                for item in parse_renderer_candidates(top, cfg['rpc_port'], expected_executable):
                    try:
                        identity = capture_renderer_os_identity(item['pid'], expected_executable,
                                                                cfg['rpc_port'], min_start_ticks)
                    except (OSError, ValueError) as error:
                        last_identity_error = f'{type(error).__name__}: {error}'
                    else:
                        if not remember_renderer_identity(known_renderers, item['pid'], identity):
                            last_identity_error = 'renderer PID was reused during this launch'
                            continue
                        before_gpu[item['pid']] = identity
            gpu_xml = subprocess.check_output(['nvidia-smi','-q','-x'],text=True,timeout=5)
            xml = ET.fromstring(gpu_xml)
            attribution=[]
            for gpu in xml.findall('gpu'):
                for proc in gpu.findall('./processes/process_info'):
                    if int(proc.findtext('pid','-1')) in process_ids:
                        attribution.append({'pid':int(proc.findtext('pid')), 'gpu_uuid':gpu.findtext('uuid'),
                            'process_type':proc.findtext('type')})
            (out/'renderer_gpu_attribution.json').write_text(json.dumps(attribution,indent=2))
            if any(item['gpu_uuid'] != cfg['gpu_uuid'] for item in attribution):
                raise RuntimeError('Container GPU attribution did not match required GPU4')
            if not require_identity:
                if not attribution:raise RuntimeError('No container process appeared on required GPU4')
                break
            renderers = parse_renderer_process(top, gpu_xml, cfg['rpc_port'], cfg['gpu_uuid'], expected_executable)
            verified = []
            for item in renderers:
                if item['pid'] not in before_gpu:
                    continue
                try:
                    identity = capture_renderer_os_identity(item['pid'], expected_executable,
                                                            cfg['rpc_port'], min_start_ticks)
                except (OSError, ValueError) as error:
                    last_identity_error = f'{type(error).__name__}: {error}'
                else:
                    if identity != before_gpu[item['pid']]:
                        last_identity_error = 'renderer identity changed across GPU observation'
                        continue
                    verified.append(dict(item, os_identity=identity))
            if verified:
                if server.poll() is not None:
                    raise RuntimeError('CARLA exited before its renderer GPU identity was recorded')
                (out / 'renderer_process_identity.json').write_text(json.dumps({
                    'captured_at': datetime.now(timezone.utc).isoformat(),
                    'rpc_port': cfg['rpc_port'], 'required_gpu_uuid': cfg['gpu_uuid'],
                    'records': verified}, indent=2))
                break
            if server.poll() is not None:
                raise RuntimeError('CARLA exited before its renderer GPU identity was recorded')
            if time.monotonic() > deadline:
                raise RuntimeError('CARLA renderer GPU identity unavailable: ' + str(last_identity_error))
            time.sleep(1.)
        interpreter = str(resources/'env/bin/python')
        script = cfg['client_script']
        client_script = str(sources/script)
        cuda = cfg['gpu_uuid']
        client = ['docker', 'exec', '-w', str(resources/'upstream/simlingo'),
            '-e', 'PYTHONDONTWRITEBYTECODE=1',
            '-e', 'CUDA_VISIBLE_DEVICES='+cuda, '-e', 'OMP_NUM_THREADS='+str(cfg['cpu_threads']),
            cfg['client_container'], interpreter,
            str(sources / script), '--config', str(out / 'config.json'), '--out', str(out)]
        with (out / 'client.log').open('wb') as log:
            process = subprocess.Popen(client, stdout=log, stderr=subprocess.STDOUT)
            deadline=time.monotonic()+14400
            capture=cfg.get('capture_inference_gpu',False);proof=None;capture_errors=0
            while True:
                try:
                    exit_code=process.wait(timeout=3)
                    break
                except subprocess.TimeoutExpired:
                    if time.monotonic()>deadline:raise TimeoutError('Client exceeded four hours')
                    if capture and proof is None:
                        try:
                            proof=capture_attribution(cfg['client_container'],client_script,cfg['gpu_uuid'])
                        except (subprocess.SubprocessError,OSError,ET.ParseError) as error:
                            capture_errors+=1
                            if capture_errors<=3:
                                with (out/'inference_gpu_observation_errors.jsonl').open('a') as errors:
                                    errors.write(json.dumps({'observed_unix':time.time(),'error':repr(error)})+'\n')
                            continue
                        if proof is not None:
                            temp=out/'inference_gpu_attribution.tmp'
                            temp.write_text(json.dumps(proof,indent=2))
                            temp.replace(out/'inference_gpu_attribution.json')
        if exit_code:
            raise RuntimeError(f'Client exited {exit_code}; see client.log')
        if capture and proof is None:
            raise RuntimeError('Client completed without actual inference GPU attribution')
        result_file = 'pilot_summary.json'
        if not (out / result_file).is_file():
            raise RuntimeError('Client completed without its expected result file: '+result_file)
    except BaseException:
        (out / 'launcher_error.txt').write_text(traceback.format_exc())
        status('failed', error=traceback.format_exc())
        raise
    finally:
        try:
            if server is not None:
                strict_cleanup = cfg.get('require_renderer_process_identity', False)
                cleanup_errors = []
                # The client path is unique to this run. Legacy runs retain their original CARLA cleanup.
                stop_code = '''import json,os,signal,time
from pathlib import Path
client={client!r}; port={port!r}; strict={strict!r}
targets=[]
for proc in Path('/proc').iterdir():
 if not proc.name.isdigit() or int(proc.name)==os.getpid():continue
 try:args=(proc/'cmdline').read_bytes().split(b'\\0')
 except OSError:continue
 is_client=client is not None and client.encode() in args
 is_server=not strict and port.encode() in args and any(b'CarlaUE4' in arg for arg in args)
 if is_client or is_server:
  targets.append((proc,args))
def live():
 result=[]
 for proc,args in targets:
  try:
   if (proc/'cmdline').read_bytes().split(b'\\0')==args:result.append(int(proc.name))
  except OSError:pass
 return result
def send(pids,sig):
 for pid in pids:
  try:os.kill(pid,sig)
  except ProcessLookupError:pass
def wait(seconds):
 deadline=time.monotonic()+seconds
 while live() and time.monotonic()<deadline:time.sleep(.1)
 return live()
initial=live()
send(initial,signal.SIGTERM)
forced=wait(5.)
send(forced,signal.SIGKILL)
remaining=wait(4.)
print(json.dumps(dict(signaled=initial,forced=forced,remaining=remaining)),flush=True)
raise SystemExit(bool(remaining))
'''.format(client=client_script,port='-carla-rpc-port='+str(cfg['rpc_port']),strict=strict_cleanup)
                try:
                    cleanup = subprocess.run(['docker','exec',cfg['client_container'],'python3','-c',stop_code],
                        capture_output=True,text=True,timeout=15)
                    (out/'cleanup.log').write_text(cleanup.stdout+cleanup.stderr)
                    cleanup.check_returncode()
                except Exception:
                    cleanup_errors.append('client_cleanup: '+traceback.format_exc())
                if strict_cleanup:
                    try:
                        top = subprocess.check_output(['docker','top',cfg['client_container'],'-eo','pid,ppid,args'],
                                                      text=True,timeout=5)
                        for item in parse_renderer_candidates(top, cfg['rpc_port'], expected_executable):
                            pid = item['pid']
                            identity = capture_renderer_start_identity(pid, expected_executable,
                                                                       cfg['rpc_port'], min_start_ticks)
                            if pid in known_renderers:
                                keys = ('process_start_ticks', 'executable_device', 'executable_inode', 'executable_path')
                                if any(identity[key] != known_renderers[pid][key] for key in keys):
                                    raise ValueError('renderer identity changed before cleanup')
                            else:
                                known_renderers[pid] = identity
                    except Exception:
                        cleanup_errors.append('renderer_discovery: '+traceback.format_exc())
                    try:
                        renderer_cleanup = stop_renderer_processes(known_renderers, expected_executable,
                                                                   cfg['rpc_port'], min_start_ticks)
                        if not known_renderers:
                            renderer_cleanup['success'] = False
                            renderer_cleanup['error'] = 'no renderer process identity was confirmed'
                        (out/'renderer_cleanup.json').write_text(json.dumps(renderer_cleanup,indent=2))
                        if not renderer_cleanup['success']:
                            cleanup_errors.append('renderer cleanup could not confirm exit')
                    except Exception:
                        cleanup_errors.append('renderer_cleanup: '+traceback.format_exc())
                try:
                    try:
                        server.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        if server.poll() is None:
                            os.killpg(server.pid,signal.SIGTERM)
                            server.wait(timeout=5)
                except Exception:
                    cleanup_errors.append('server_launcher_cleanup: '+traceback.format_exc())
                if cleanup_errors:
                    raise RuntimeError('\n'.join(cleanup_errors))
        except Exception:
            status('failed', cleanup_error=traceback.format_exc())
            raise
        finally:
            if lock is not None:
                lock.close()
    status('passed', result=str(out / result_file))


if __name__ == '__main__':
    main()
