"""Compare an offline CARLA map with frozen server samples, then inspect its axis."""
import argparse
import ast
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import traceback


PROTOCOL_SHA = 'aa32aa91b9c3bcc6d092d04238aee0a7fb22638179bfdfe60760c1b6f2f712d1'
BATCH_PATH = 'batches/B100_game_scenarios_20261110/'
PYTHON = '/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_baseline_20261030/env/bin/python'
SSH = ['ssh', '-T', '-o', 'ConnectTimeout=24', '-o', 'StrictHostKeyChecking=yes',
       '-o', 'UpdateHostKeys=no', '-o', 'NumberOfPasswordPrompts=1',
       '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6',
       '-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no',
       'desay@10.128.131.169', 'python3', '-B', '-']


def digest(data):
    return hashlib.sha256(data).hexdigest()


def compare_samples(expected, actual, rules):
    """Compare all fields, preserving every mismatch for an inspected point."""
    differences = []
    if set(expected) != set(actual):
        differences.append({'field': '<keys>', 'expected': sorted(expected), 'actual': sorted(actual)})
    position = {'requested_s_m', 'requested_l_m', 'query_world_xyz_m', 'center_s_m',
                'center_l_m', 'center_world_xyz_m', 'longitudinal_error_m',
                'lateral_error_m', 'vertical_error_m'}
    angles = {'heading_difference_deg', 'pitch_deg', 'roll_deg'}
    discrete = set(rules['discrete_fields'])
    for key in sorted(set(expected) & set(actual)):
        left, right = expected[key], actual[key]
        if key in discrete:
            equal = type(left) is type(right) and left == right
        elif key in position or key in angles or key == 'lane_width_m':
            ls = left if isinstance(left, list) else [left]
            rs = right if isinstance(right, list) else [right]
            equal = (isinstance(left, list) == isinstance(right, list) and len(ls) == len(rs)
                     and all(type(x) in (int, float) and type(y) in (int, float)
                             and math.isfinite(x) and math.isfinite(y) for x, y in zip(ls, rs)))
            if equal:
                tolerance = (rules['angle_tolerance_deg'] if key in angles else
                             rules['lane_width_tolerance_m'] if key == 'lane_width_m' else
                             rules['position_tolerance_m'])
                delta = lambda x, y: abs((x - y + 180.) % 360. - 180.) if key in angles else abs(x - y)
                equal = all(delta(x, y) <= tolerance for x, y in zip(ls, rs))
        else:
            equal = False  # A new field requires an explicitly registered comparison rule.
        if not equal:
            differences.append({'field': key, 'expected': left, 'actual': right})
    return differences


def query_checked(sample, road, carla, protocol, reference):
    """Never request extended positions until every common point has matched."""
    rules, sampling, frame = protocol['reference_comparison'], protocol['sampling'], protocol['road_frame']
    first, last = rules['regular_first_s_m'], rules['regular_last_s_m']
    indices = list(range(first, last + 1))
    if len(indices) != rules['count'] or len(reference) != rules['count']:
        raise ValueError('reference count differs from frozen protocol')
    origin, yaw, lateral = frame['origin_xyz_m'], math.radians(frame['yaw_deg']), sampling['query_l_m']
    actual, mismatches = [], []
    for s, previous in zip(indices, reference):
        if previous.get('requested_s_m') != float(s) or previous.get('requested_l_m') != lateral:
            raise ValueError('reference grid differs from frozen protocol')
        current = sample(road, carla, origin, yaw, float(s), lateral)
        actual.append(current)
        differences = compare_samples(previous, current, rules)
        if differences:
            mismatches.append({'requested_s_m': s, 'differences': differences})
    result = {'reference_count': len(actual), 'reference_samples': actual,
              'reference_mismatches': mismatches, 'extended_samples': None, 'critical_samples': None}
    if mismatches:
        result['status'] = 'reference_mismatch'
        return result
    grid = list(range(sampling['first_s_m'], sampling['last_s_m'] + 1, sampling['step_s_m']))
    if len(grid) != sampling['regular_count']:
        raise ValueError('extended grid differs from frozen protocol')
    result['extended_samples'] = [sample(road, carla, origin, yaw, float(s), lateral) for s in grid]
    result['critical_samples'] = [sample(road, carla, origin, yaw, float(s), lateral)
                                  for s in sampling['critical_s_m']]
    result['status'] = 'extended_sampled'
    return result


def file_identity(path):
    path = Path(path).resolve(strict=True)
    before = path.stat()
    raw = path.read_bytes()
    after = path.stat()
    fields = ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns')
    if any(getattr(before, key) != getattr(after, key) for key in fields):
        raise ValueError('file changed during reading: ' + str(path))
    return {'path': str(path), 'bytes': len(raw), 'sha256': digest(raw),
            'device': before.st_dev, 'inode': before.st_ino, 'mtime_ns': before.st_mtime_ns}


def worker():
    result = {'schema_version': 'b100.offline_extended_road_probe_result.v1', 'status': 'failed',
              'stage': 'parse_input'}
    try:
        envelope = json.load(sys.stdin)
        protocol_raw = base64.b64decode(envelope['protocol'], validate=True)
        reference_raw = base64.b64decode(envelope['reference'], validate=True)
        sampler_raw = base64.b64decode(envelope['sampler'], validate=True)
        worker_raw = base64.b64decode(envelope['source'], validate=True)
        if digest(protocol_raw) != PROTOCOL_SHA or digest(worker_raw) != envelope['source_sha256']:
            raise ValueError('protocol or worker source identity mismatch')
        protocol = json.loads(protocol_raw)
        ref = protocol['reference']
        if digest(reference_raw) != ref['road_probe_result_sha256'] or digest(sampler_raw) != ref['road_probe_client_sha256']:
            raise ValueError('reference or original sampler identity mismatch')
        result['input_sha256'] = {'protocol': digest(protocol_raw), 'reference': digest(reference_raw),
                                  'sampler': digest(sampler_raw), 'worker': digest(worker_raw)}
        result['source_commit'] = envelope['source_commit']
        result['stage'] = 'verify_environment_before'
        execution, map_config = protocol['execution'], protocol['input_map']
        if os.environ.get('CUDA_VISIBLE_DEVICES') != '' or sys.version.split()[0] != execution['python_version']:
            raise ValueError('unexpected CUDA visibility or Python version')
        files = {'python': sys.executable, 'carla_init': execution['carla_init_path'],
                 'carla_native': execution['carla_native_path'], 'map': map_config['path']}
        expected = {'python': (execution['python_path'], execution['python_sha256']),
                    'carla_init': (execution['carla_init_path'], execution['carla_init_sha256']),
                    'carla_native': (execution['carla_native_path'], execution['carla_native_sha256']),
                    'map': (map_config['path'], map_config['sha256'])}
        before = {name: file_identity(path) for name, path in files.items()}
        result['files_before'] = before
        for name, (path, sha) in expected.items():
            if before[name]['path'] != path or before[name]['sha256'] != sha:
                raise ValueError(name + ' differs from frozen path or SHA-256')
        if before['map']['bytes'] != map_config['bytes']:
            raise ValueError('map length differs from frozen length')
        sys.path.insert(0, str(Path(execution['carla_init_path']).parent.parent))
        import carla
        if str(Path(carla.__file__).resolve()) != execution['carla_init_path']:
            raise ValueError('imported CARLA package differs from frozen path')
        native = sys.modules.get('carla.libcarla')
        if native is None or str(Path(native.__file__).resolve()) != execution['carla_native_path']:
            raise ValueError('imported CARLA native module differs from frozen path')
        if any(name == 'torch' or name.startswith('cupy') for name in sys.modules):
            raise ValueError('unexpected GPU framework import')
        tree = ast.parse(sampler_raw.decode('utf-8'), filename='frozen_road_probe_client.py')
        functions = [node for node in tree.body if isinstance(node, ast.FunctionDef)
                     and node.name in ('project_xy', '_sample')]
        if [node.name for node in functions] != ['project_xy', '_sample'] or any(node.decorator_list for node in functions):
            raise ValueError('frozen sampler functions missing or changed')
        scope = {'math': math}
        exec(compile(ast.Module(body=functions, type_ignores=[]), '<frozen-sampler>', 'exec'), scope)
        result['stage'] = 'construct_offline_map'
        map_raw = Path(map_config['path']).read_bytes()
        if digest(map_raw) != map_config['sha256']:
            raise ValueError('map bytes used to construct map differ')
        road = carla.Map(map_config['name'], map_raw.decode('utf-8'))
        result['offline_map_name'] = road.name
        result['offline_spawn_point_count'] = len(road.get_spawn_points())
        result['stage'] = 'reference_and_conditional_extended_queries'
        samples = json.loads(reference_raw)['probe']['samples']['regular']
        result.update(query_checked(scope['_sample'], road, carla, protocol, samples))
        result['stage'] = 'verify_environment_after'
        after = {name: file_identity(path) for name, path in files.items()}
        result['files_after'] = after
        if before != after:
            raise ValueError('input file identities changed during sampling')
        result['cuda_visible_devices'] = os.environ['CUDA_VISIBLE_DEVICES']
        result['resource_scope'] = protocol['resource_scope']
        result['stage'] = 'complete'
    except BaseException:
        result['status'] = 'failed'
        result['error'] = traceback.format_exc()
    json.dump(result, sys.stdout, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    sys.stdout.write('\n')
    return 0 if result['stage'] == 'complete' else 1


def remote_result(remote, env, commit, source_sha, input_sha):
    """Retain a local failure receipt even when SSH or the worker cannot finish."""
    try:
        process = subprocess.run(SSH, input=remote.encode(), env=env, capture_output=True, timeout=240)
        if process.returncode:
            raise RuntimeError('SSH failed: ' + process.stderr.decode('utf-8', errors='replace'))
        reply = json.loads(process.stdout)
        output = base64.b64decode(reply['stdout_b64'], validate=True)
        result = json.loads(output)
        result['worker_returncode'] = reply['returncode']
        result['worker_stderr'] = base64.b64decode(reply['stderr_b64'], validate=True).decode('utf-8', errors='replace')
        if reply['returncode'] != 0 and result.get('status') != 'failed':
            result['status'] = 'failed'
            result['stage'] = 'worker_exit_validation'
            result['error'] = 'worker returned a failure exit code with a successful status'
        return result
    except Exception:
        return {'status': 'failed', 'stage': 'transport', 'source_commit': commit,
                'source_sha256': source_sha, 'input_sha256': input_sha, 'error': traceback.format_exc()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol', type=Path, required=True)
    parser.add_argument('--reference', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parents[1]
    root = batch.parents[1]
    if args.out.exists():
        raise FileExistsError('result path already exists')
    protocol_raw, reference_raw, source = args.protocol.read_bytes(), args.reference.read_bytes(), Path(__file__).read_bytes()
    if digest(protocol_raw) != PROTOCOL_SHA:
        raise ValueError('protocol is not the frozen input')
    protocol = json.loads(protocol_raw)
    if digest(reference_raw) != protocol['reference']['road_probe_result_sha256']:
        raise ValueError('reference is not the frozen input')
    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root).decode().strip()
    source_path = BATCH_PATH + 'tests/replay_road_probe_offline.py'
    frozen = subprocess.check_output(['git', 'show', commit + ':' + source_path], cwd=root)
    if frozen != source:
        raise ValueError('executing script differs from committed script')
    sampler = subprocess.check_output(['git', 'show', protocol['reference']['road_probe_commit'] + ':'
                                       + BATCH_PATH + 'road_probe_client.py'], cwd=root)
    if digest(sampler) != protocol['reference']['road_probe_client_sha256']:
        raise ValueError('frozen original sampler hash mismatch')
    b64 = lambda data: base64.b64encode(data).decode('ascii')
    payload = json.dumps({'protocol': b64(protocol_raw), 'reference': b64(reference_raw), 'sampler': b64(sampler),
                          'source': b64(source), 'source_sha256': digest(source), 'source_commit': commit}).encode()
    remote = ("import base64,json,subprocess\n"
              "source=base64.b64decode(" + repr(b64(source)) + ")\n"
              "payload=base64.b64decode(" + repr(b64(payload)) + ")\n"
              "p=subprocess.run(['docker','exec','-i','-e','CUDA_VISIBLE_DEVICES='," +
              repr(protocol['execution']['container']) + "," + repr(PYTHON) +
              ",'-B','-c',source.decode('utf-8'),'--worker'],input=payload,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)\n"
              "print(json.dumps({'returncode':p.returncode,'stdout_b64':base64.b64encode(p.stdout).decode(),"
              "'stderr_b64':base64.b64encode(p.stderr).decode()}))\n")
    env = dict(os.environ, SSH_ASKPASS='C:/Users/UID06604/.ssh/desay-askpass.cmd',
               SSH_ASKPASS_REQUIRE='force', DISPLAY='none')
    input_sha = {'protocol': digest(protocol_raw), 'reference': digest(reference_raw), 'sampler': digest(sampler)}
    result = remote_result(remote, env, commit, digest(source), input_sha)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open('x', encoding='utf-8', newline='\n') as out:
        json.dump(result, out, ensure_ascii=False, indent=2, allow_nan=False)
        out.write('\n')
    print(json.dumps({'status': result['status'], 'stage': result['stage'],
                      'reference_count': result.get('reference_count'),
                      'mismatch_count': len(result.get('reference_mismatches', [])),
                      'out': str(args.out)}, ensure_ascii=False))
    return 0 if result['status'] in ('extended_sampled', 'reference_mismatch') else 1


if __name__ == '__main__':
    raise SystemExit(worker() if sys.argv[1:] == ['--worker'] else main())
