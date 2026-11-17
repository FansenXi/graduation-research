"""Match an exact client script to host NVML records for physical-device evidence."""
from datetime import datetime,timezone
from hashlib import sha256
import os
from pathlib import Path
import posixpath
import re
import select
import signal
import subprocess
import xml.etree.ElementTree as ET


def parse_attribution(top,xml,client_script,required_uuid):
    pids={int(line.split()[0]) for line in top.splitlines()[1:] if client_script in line}
    records=[]
    for gpu in ET.fromstring(xml).findall('gpu'):
        for process in gpu.findall('./processes/process_info'):
            pid=int(process.findtext('pid','-1'))
            if pid in pids:
                records.append({'pid':pid,'gpu_uuid':gpu.findtext('uuid'),'process_type':process.findtext('type')})
    if records and any(r['gpu_uuid']!=required_uuid for r in records):
        raise RuntimeError('Inference process uses a physical GPU outside the required GPU4')
    return records


def capture_attribution(container,client_script,required_uuid):
    top=subprocess.check_output(['docker','top',container,'-eo','pid,args'],text=True,timeout=20)
    xml=subprocess.check_output(['nvidia-smi','-q','-x'],text=True,timeout=20)
    records=parse_attribution(top,xml,client_script,required_uuid)
    if not records:return None
    return {'captured_at':datetime.now(timezone.utc).isoformat(),'records':records,'client_script':client_script}


def parse_renderer_candidates(top, rpc_port, expected_executable):
    """Select container processes by exact executable and unique RPC argument."""
    if type(rpc_port) is not int or not 0 < rpc_port < 65536:
        raise ValueError('invalid renderer RPC port')
    expected_port = '-carla-rpc-port=' + str(rpc_port)
    candidates = {}
    for line in top.splitlines()[1:]:
        fields = line.split(None, 2)
        if len(fields) != 3:
            raise ValueError('invalid container process inventory')
        pid, ppid = int(fields[0]), int(fields[1])
        args = fields[2].split()
        if pid <= 0 or ppid < 0 or not args:
            raise ValueError('invalid container process identity')
        executable = posixpath.basename(args[0])
        ports = [argument for argument in args[1:] if argument.startswith('-carla-rpc-port=')]
        if args[0] == expected_executable and ports == [expected_port]:
            if pid in candidates:
                raise ValueError('duplicate renderer process identity')
            candidates[pid] = {'pid': pid, 'ppid': ppid, 'executable': executable, 'command': fields[2]}
    return list(candidates.values())


def parse_renderer_process(top, xml, rpc_port, required_uuid, expected_executable):
    """Match the configured CARLA executable and RPC port to NVML processes."""
    candidates = {item['pid']: item for item in parse_renderer_candidates(top, rpc_port, expected_executable)}
    records = []
    for gpu in ET.fromstring(xml).findall('gpu'):
        for process in gpu.findall('./processes/process_info'):
            pid = int(process.findtext('pid', '-1'))
            if pid in candidates:
                records.append(dict(candidates[pid], gpu_uuid=gpu.findtext('uuid'),
                                    process_type=process.findtext('type')))
    if any(record['gpu_uuid'] != required_uuid for record in records):
        raise RuntimeError('CARLA renderer uses a physical GPU outside the required GPU4')
    return records


def _start_ticks(stat_text):
    # The process name in /proc/<pid>/stat may itself contain spaces or parentheses.
    suffix = stat_text.rpartition(')')[2].split()
    if len(suffix) <= 19:
        raise ValueError('process start time unavailable')
    return int(suffix[19])


def _listener_inodes(table, port):
    result = set()
    for line in table.splitlines()[1:]:
        fields = line.split()
        if len(fields) < 10:
            raise ValueError('invalid TCP socket table')
        if fields[3] == '0A' and int(fields[1].rsplit(':', 1)[1], 16) == port:
            result.add(fields[9])
    return result


def has_launch_token(pid, launch_token):
    """Verify a process still has this run's launch marker."""
    if type(pid) is not int or pid <= 0 or not isinstance(launch_token, str) or not re.fullmatch(r'[0-9a-f]{32}', launch_token):
        raise ValueError('invalid process launch marker')
    proc = Path('/proc') / str(pid)
    before = _start_ticks((proc / 'stat').read_text())
    entries = (proc / 'environ').read_bytes().split(b'\0')
    values = [item for item in entries if item.startswith(b'TRAJECTORY_LAUNCH_TOKEN=')]
    if _start_ticks((proc / 'stat').read_text()) != before:
        raise ValueError('process identity changed during marker observation')
    return values == [('TRAJECTORY_LAUNCH_TOKEN=' + launch_token).encode('ascii')]


def capture_renderer_start_identity(pid, expected_executable, rpc_port, min_start_ticks, expected_launch_token=None):
    """Check the live CARLA executable and birth time against this launch."""
    if (type(pid) is not int or pid <= 0 or type(rpc_port) is not int or not 0 < rpc_port < 65536
            or type(min_start_ticks) is not int or min_start_ticks < 0):
        raise ValueError('invalid renderer process identity request')
    proc = Path('/proc') / str(pid)
    before = _start_ticks((proc / 'stat').read_text())
    if before < min_start_ticks:
        raise ValueError('renderer process predates this launch')
    if expected_launch_token is not None and not has_launch_token(pid, expected_launch_token):
        raise ValueError('renderer lacks this run launch marker')
    expected = Path(expected_executable).stat()
    actual = (proc / 'exe').stat()
    if (actual.st_dev, actual.st_ino) != (expected.st_dev, expected.st_ino):
        raise ValueError('renderer executable identity differs from configured CARLA binary')
    command = [os.fsdecode(value) for value in (proc / 'cmdline').read_bytes().split(b'\0') if value]
    ports = [argument for argument in command[1:] if argument.startswith('-carla-rpc-port=')]
    if not command or command[0] != expected_executable or ports != ['-carla-rpc-port=' + str(rpc_port)]:
        raise ValueError('renderer live command or RPC argument differs')
    executable_path = os.readlink(proc / 'exe')
    if _start_ticks((proc / 'stat').read_text()) != before:
        raise ValueError('renderer process identity changed during observation')
    after = (proc / 'exe').stat()
    if (after.st_dev, after.st_ino) != (actual.st_dev, actual.st_ino):
        raise ValueError('renderer executable changed during observation')
    result = {'process_start_ticks': before, 'minimum_start_ticks': min_start_ticks,
              'executable_path': executable_path,
              'executable_device': actual.st_dev, 'executable_inode': actual.st_ino}
    if expected_launch_token is not None:
        if not has_launch_token(pid, expected_launch_token):
            raise ValueError('renderer launch marker changed during observation')
        result['launch_token_sha256'] = sha256(expected_launch_token.encode('ascii')).hexdigest()
    return result


def capture_renderer_os_identity(pid, expected_executable, rpc_port, min_start_ticks, expected_launch_token=None):
    """Check the live CARLA executable, birth time and its listening RPC socket."""
    marker = {} if expected_launch_token is None else {'expected_launch_token': expected_launch_token}
    before = capture_renderer_start_identity(pid, expected_executable, rpc_port, min_start_ticks, **marker)
    proc = Path('/proc') / str(pid)
    listening = set()
    for name in ('tcp', 'tcp6'):
        path = proc / 'net' / name
        try:
            listening.update(_listener_inodes(path.read_text(), rpc_port))
        except FileNotFoundError:
            continue
    owned = set()
    for fd in (proc / 'fd').iterdir():
        try:
            target = os.readlink(fd)
        except FileNotFoundError:
            continue
        match = re.fullmatch(r'socket:\[(\d+)\]', target)
        if match:
            owned.add(match.group(1))
    matched = sorted(listening & owned)
    if not matched:
        raise ValueError('renderer does not own a listening socket on the configured RPC port')
    after = capture_renderer_start_identity(pid, expected_executable, rpc_port, min_start_ticks, **marker)
    if after != before:
        raise ValueError('renderer process identity changed during observation')
    return dict(before, rpc_listening_socket_inodes=matched)


def _valid_renderer_identity(identity, expected_launch_token=None):
    if not isinstance(identity, dict):
        return False
    for key in ('process_start_ticks', 'executable_device', 'executable_inode'):
        if type(identity.get(key)) is not int or identity[key] < 0:
            return False
    path = identity.get('executable_path')
    if not isinstance(path, str) or not path or not posixpath.isabs(path):
        return False
    if 'launch_token_sha256' in identity:
        digest = identity['launch_token_sha256']
        if not isinstance(digest, str) or re.fullmatch(r'[0-9a-f]{64}', digest) is None:
            return False
    if expected_launch_token is not None:
        if (not isinstance(expected_launch_token, str)
                or re.fullmatch(r'[0-9a-f]{32}', expected_launch_token) is None):
            return False
        digest = sha256(expected_launch_token.encode('ascii')).hexdigest()
        if identity.get('launch_token_sha256') != digest:
            return False
    return True


def _same_renderer_identity(prior, current, expected_launch_token=None):
    if (not _valid_renderer_identity(prior, expected_launch_token)
            or not _valid_renderer_identity(current, expected_launch_token)):
        return False
    keys = ('process_start_ticks', 'executable_device', 'executable_inode',
            'executable_path', 'launch_token_sha256')
    return all(prior.get(key) == current.get(key) for key in keys)


def remember_renderer_identity(known, pid, identity):
    if (not isinstance(known, dict) or type(pid) is not int or pid <= 0
            or not _valid_renderer_identity(identity)):
        return False
    if pid in known:
        return _same_renderer_identity(known[pid], identity)
    known[pid] = dict(identity)
    return True


def stop_renderer_processes(targets, expected_executable, rpc_port, min_start_ticks, expected_launch_token=None):
    """Stop only observed CARLA processes, retaining stable pidfds until exit."""
    def exited(poller, fd, timeout):
        events = poller.poll(timeout)
        invalid = getattr(select, 'POLLNVAL', 32) | getattr(select, 'POLLERR', 8)
        finished = select.POLLIN | getattr(select, 'POLLHUP', 16)
        if any(event_fd != fd or mask & invalid for event_fd, mask in events):
            raise OSError('pidfd returned an invalid or unexpected event')
        return any(mask & finished for _, mask in events)

    items = list(targets.items())
    if any(type(pid) is not int or pid <= 0 for pid, _ in items):
        return {'targets': [{'pid': pid, 'status': 'unconfirmed', 'forced': False,
                             'error': 'invalid renderer target set'} for pid, _ in items], 'success': False}
    results = []
    for pid, prior in sorted(items):
        fd = None
        poller = None
        outcome = {'pid': pid, 'status': 'unconfirmed', 'forced': False}
        if not _valid_renderer_identity(prior, expected_launch_token):
            outcome['error'] = 'invalid renderer identity'
            results.append(outcome)
            continue
        try:
            try:
                fd = os.pidfd_open(pid, 0)
            except ProcessLookupError:
                outcome['status'] = 'already_exited'
                results.append(outcome)
                continue
            poller = select.poll()
            poller.register(fd, select.POLLIN)
            if exited(poller, fd, 0):
                outcome['status'] = 'already_exited'
            else:
                marker = {} if expected_launch_token is None else {'expected_launch_token': expected_launch_token}
                current = capture_renderer_start_identity(pid, expected_executable, rpc_port, min_start_ticks, **marker)
                if not _same_renderer_identity(prior, current, expected_launch_token):
                    raise ValueError('renderer identity changed before cleanup')
                signal.pidfd_send_signal(fd, signal.SIGTERM)
                if not exited(poller, fd, 5000):
                    outcome['forced'] = True
                    signal.pidfd_send_signal(fd, signal.SIGKILL)
                    if not exited(poller, fd, 4000):
                        raise TimeoutError('renderer did not exit after cleanup')
                outcome['status'] = 'exited'
        except ProcessLookupError:
            try:
                confirmed = fd is not None and poller is not None and exited(poller, fd, 0)
            except OSError:
                confirmed = False
            if confirmed:
                outcome['status'] = 'already_exited'
            else:
                outcome['error'] = 'process identity unavailable during cleanup'
        except (OSError, ValueError, TimeoutError) as error:
            outcome['error'] = f'{type(error).__name__}: {error}'
        finally:
            if fd is not None:
                os.close(fd)
        results.append(outcome)
    return {'targets': results, 'success': all(item['status'] in ('exited', 'already_exited') for item in results)}
