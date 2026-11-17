"""Conservative container-process cleanup and locked final resource checks."""
from __future__ import annotations

import os
from pathlib import Path
import re
import select
import signal
import socket
import subprocess
import xml.etree.ElementTree as ET
from datetime import datetime, timezone


def _now():
    return datetime.now(timezone.utc).isoformat()


def _ticks(text):
    fields = text.rpartition(')')[2].split()
    if len(fields) <= 19:
        raise ValueError('process start time unavailable')
    return int(fields[19])


class LinuxProcessOps:
    """Host-side observations; injected substitutes are used by CPU tests."""

    def list_pids(self, container):
        top = subprocess.check_output(['docker', 'top', container, '-eo', 'pid'], text=True, timeout=10)
        lines = top.splitlines()
        if not lines or lines[0].strip().upper() != 'PID':
            raise ValueError('container PID inventory is unavailable')
        pids = []
        for line in lines[1:]:
            if not re.fullmatch(r'\s*[1-9][0-9]*\s*', line):
                raise ValueError('invalid container PID inventory')
            pids.append(int(line.strip()))
        if not pids or len(pids) != len(set(pids)):
            raise ValueError('empty or duplicate container PID inventory')
        return sorted(pids)

    def identity(self, pid):
        if type(pid) is not int or pid <= 0:
            raise ValueError('invalid process PID')
        proc = Path('/proc') / str(pid)
        before = _ticks((proc / 'stat').read_text())
        exe = (proc / 'exe').stat()
        path = os.readlink(proc / 'exe')
        after = _ticks((proc / 'stat').read_text())
        exe_after = (proc / 'exe').stat()
        path_after = os.readlink(proc / 'exe')
        if (before != after or path != path_after
                or (exe.st_dev, exe.st_ino) != (exe_after.st_dev, exe_after.st_ino)):
            raise ValueError('process identity changed during observation')
        return {'pid': pid, 'start_ticks': before, 'executable_device': exe.st_dev,
                'executable_inode': exe.st_ino, 'executable_path': path}

    def observe(self, pid, token):
        before = self.identity(pid)
        try:
            entries = (Path('/proc') / str(pid) / 'environ').read_bytes().split(b'\0')
        except OSError as error:
            if self.identity(pid) != before:
                raise ValueError('process identity changed while reading marker') from error
            return {'identity': before, 'marker': 'unreadable', 'error': f'{type(error).__name__}: {error}'}
        after = self.identity(pid)
        if before != after:
            raise ValueError('process identity changed while reading marker')
        tokens = [value.split(b'=', 1)[1] for value in entries if value.startswith(b'TRAJECTORY_LAUNCH_TOKEN=')]
        roles = [value.split(b'=', 1)[1] for value in entries if value.startswith(b'TRAJECTORY_PROCESS_ROLE=')]
        if len(tokens) > 1 or len(roles) > 1:
            marker = 'ambiguous'
        elif tokens == [token.encode('ascii')]:
            marker = 'client' if roles == [b'client'] else 'run_nonclient'
        elif len(tokens) == 1 and tokens[0]:
            marker = 'external_marked'
        else:
            marker = 'unmarked'
        return {'identity': before, 'marker': marker}

    def open_pidfd(self, pid):
        return os.pidfd_open(pid, 0)

    def exited(self, fd, timeout_ms):
        poller = select.poll()
        poller.register(fd, select.POLLIN)
        events = poller.poll(timeout_ms)
        invalid = getattr(select, 'POLLNVAL', 32) | getattr(select, 'POLLERR', 8)
        finished = select.POLLIN | getattr(select, 'POLLHUP', 16)
        if any(event_fd != fd or mask & invalid for event_fd, mask in events):
            raise OSError('pidfd returned an invalid or unexpected event')
        return any(mask & finished for _, mask in events)

    def send(self, fd, sig):
        signal.pidfd_send_signal(fd, sig)

    def close(self, fd):
        os.close(fd)

    def gpu(self, gpu_uuid):
        row = subprocess.check_output(['nvidia-smi', '-i', gpu_uuid,
            '--query-gpu=uuid,memory.used,utilization.gpu', '--format=csv,noheader,nounits'],
            text=True, timeout=20).strip()
        values = [part.strip() for part in row.split(',')]
        if len(values) != 3 or values[0] != gpu_uuid:
            raise ValueError('GPU inventory does not match the allocated UUID')
        memory, utilization = int(values[1]), int(values[2])
        raw = subprocess.check_output(['nvidia-smi', '-i', gpu_uuid, '-q', '-x'], text=True, timeout=20)
        gpus = ET.fromstring(raw).findall('gpu')
        if len(gpus) != 1 or gpus[0].findtext('uuid') != gpu_uuid:
            raise ValueError('GPU process inventory does not match the allocated UUID')
        processes = gpus[0].find('processes')
        if processes is None or (processes.text or '').strip():
            raise ValueError('GPU process inventory is incomplete')
        pids = []
        for process in processes:
            if process.tag != 'process_info':
                raise ValueError('unknown GPU process entry')
            pid = int(process.findtext('pid', ''))
            if pid <= 0:
                raise ValueError('invalid GPU process PID')
            pids.append(pid)
        return {'gpu_uuid': gpu_uuid, 'memory_used_mib': memory,
                'utilization_percent': utilization, 'pids': sorted(set(pids))}

    def check_port(self, port):
        with socket.socket() as sock:
            sock.bind(('0.0.0.0', port))


def _valid_token(token):
    return isinstance(token, str) and re.fullmatch(r'[0-9a-f]{32}', token) is not None


def capture_baseline(container, token, *, ops=None):
    if not _valid_token(token):
        raise ValueError('invalid baseline launch marker')
    ops = ops or LinuxProcessOps()
    identities = {}
    for pid in ops.list_pids(container):
        observed = ops.observe(pid, token)
        if observed.get('marker') != 'unmarked':
            raise ValueError('baseline process marker is conflicting or unreadable: ' + str(pid))
        identities[pid] = observed['identity']
    return {'captured_at': _now(), 'processes': identities}


def _baseline_matches(identity, baseline):
    return baseline.get('processes', {}).get(identity['pid']) == identity


def _stop_client(ops, observation, token, min_start_ticks):
    identity = observation['identity']
    pid = identity['pid']
    outcome = {'pid': pid, 'status': 'unconfirmed', 'forced': False}
    fd = None
    try:
        try:
            fd = ops.open_pidfd(pid)
        except ProcessLookupError:
            outcome['status'] = 'already_exited'
            return outcome
        if ops.exited(fd, 0):
            outcome['status'] = 'already_exited'
            return outcome
        current = ops.observe(pid, token)
        if (current.get('identity') != identity or current.get('marker') != 'client'
                or identity['start_ticks'] < min_start_ticks):
            raise ValueError('client identity or marker changed before TERM')
        ops.send(fd, signal.SIGTERM)
        if not ops.exited(fd, 5000):
            current = ops.observe(pid, token)
            if current.get('identity') != identity or current.get('marker') != 'client':
                raise ValueError('client identity or marker changed before KILL')
            outcome['forced'] = True
            ops.send(fd, getattr(signal, 'SIGKILL', 9))
            if not ops.exited(fd, 4000):
                raise TimeoutError('client did not exit after KILL')
        outcome['status'] = 'exited'
    except ProcessLookupError:
        try:
            exited = fd is not None and ops.exited(fd, 0)
        except OSError:
            exited = False
        if exited:
            outcome['status'] = 'already_exited'
        else:
            outcome['error'] = 'process exit could not be confirmed'
    except (OSError, ValueError, TimeoutError, AttributeError) as error:
        outcome['error'] = f'{type(error).__name__}: {error}'
    finally:
        if fd is not None:
            ops.close(fd)
    return outcome


def cleanup_clients(container, baseline, token, min_start_ticks, *, ops=None):
    if not _valid_token(token) or type(min_start_ticks) is not int or min_start_ticks < 0:
        raise ValueError('invalid client cleanup identity')
    ops = ops or LinuxProcessOps()
    result = {'captured_at': _now(), 'targets': [], 'unknown': [], 'success': False}
    try:
        pids = ops.list_pids(container)
        for pid in pids:
            try:
                observed = ops.observe(pid, token)
                identity = observed['identity']
                if _baseline_matches(identity, baseline):
                    if observed.get('marker') != 'unmarked':
                        result['unknown'].append({'pid': pid, 'reason': 'baseline_marker_conflict',
                                                  'marker': observed.get('marker')})
                    continue
                marker = observed.get('marker')
                if marker == 'client':
                    if identity['start_ticks'] < min_start_ticks:
                        result['unknown'].append({'pid': pid, 'reason': 'client_predates_launch'})
                    else:
                        result['targets'].append(_stop_client(ops, observed, token, min_start_ticks))
                elif marker in ('unreadable', 'ambiguous', 'unmarked'):
                    result['unknown'].append({'pid': pid, 'reason': marker})
            except (OSError, ValueError, KeyError) as error:
                result['unknown'].append({'pid': pid, 'reason': f'{type(error).__name__}: {error}'})
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        result['error'] = f'{type(error).__name__}: {error}'
        return result
    result['success'] = not result['unknown'] and all(
        item['status'] in ('exited', 'already_exited') for item in result['targets'])
    return result


def final_resource_check(container, baseline, gpu_uuid, ports, token, *, ops=None):
    if not _valid_token(token) or not isinstance(baseline, dict):
        raise ValueError('invalid final resource identity')
    ops = ops or LinuxProcessOps()
    result = {'captured_at': _now(), 'baseline': [], 'run_marked': [], 'external': [],
              'unknown': [], 'gpu': None, 'ports': [], 'errors': [], 'success': False}
    observed = {}
    try:
        for pid in ops.list_pids(container):
            try:
                item = ops.observe(pid, token)
                identity = item['identity']
                if _baseline_matches(identity, baseline):
                    category = 'baseline' if item.get('marker') == 'unmarked' else 'unknown'
                elif item.get('marker') in ('client', 'run_nonclient'):
                    category = 'run_marked'
                elif item.get('marker') == 'external_marked':
                    category = 'external'
                else:
                    category = 'unknown'
                entry = {'pid': pid, 'identity': identity, 'marker': item.get('marker')}
                if _baseline_matches(identity, baseline) and category == 'unknown':
                    entry['reason'] = 'baseline_marker_conflict'
                if item.get('error'):
                    entry['error'] = item['error']
                result[category].append(entry)
                observed[pid] = category
            except (OSError, ValueError, KeyError) as error:
                result['unknown'].append({'pid': pid, 'error': f'{type(error).__name__}: {error}'})
                observed[pid] = 'unknown'
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        result['errors'].append('container_processes: ' + f'{type(error).__name__}: {error}')
    try:
        gpu = ops.gpu(gpu_uuid)
        gpu['pid_classification'] = [{'pid': pid, 'category': observed.get(pid, 'outside_container_snapshot')}
                                     for pid in gpu['pids']]
        result['gpu'] = gpu
    except (OSError, ValueError, KeyError, ET.ParseError, subprocess.SubprocessError) as error:
        result['errors'].append('gpu: ' + f'{type(error).__name__}: {error}')
    for port in ports:
        entry = {'port': port, 'available': False}
        try:
            ops.check_port(port)
            entry['available'] = True
        except (OSError, ValueError) as error:
            entry['error'] = f'{type(error).__name__}: {error}'
        result['ports'].append(entry)
    gpu = result['gpu']
    result['success'] = (not result['errors'] and not result['run_marked'] and not result['external']
        and not result['unknown'] and gpu is not None and gpu['memory_used_mib'] == 0
        and gpu['utilization_percent'] == 0 and not gpu['pids']
        and len(result['ports']) == 3 and all(item['available'] for item in result['ports']))
    return result
