"""Collect and verify a single static CARLA road-probe result."""
import argparse
import base64
import hashlib
import json
import math
from pathlib import Path
import subprocess

import road_probe_dispatch as dispatch


def strict_json(data):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('duplicate JSON key')
            result[key] = value
        return result

    def constant(value):
        raise ValueError('nonfinite JSON number: ' + value)

    def real(value):
        parsed = float(value)
        if not math.isfinite(parsed):
            raise ValueError('nonfinite JSON number: ' + value)
        return parsed

    return json.loads(data, object_pairs_hook=pairs, parse_constant=constant, parse_float=real)


def finite(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def vector3(value):
    if not isinstance(value, list) or len(value) != 3 or not all(finite(item) for item in value):
        raise ValueError('expected finite 3D vector')
    return value


def close(actual, expected):
    return finite(actual) and finite(expected) and math.isclose(actual, expected, rel_tol=0., abs_tol=1e-6)


def verify_geometry(result, protocol):
    origin = vector3(result['route_origin_xyz_m'])
    yaw = result['route_yaw_deg']
    if not finite(yaw) or type(result['route_waypoints']) is not int or result['route_waypoints'] <= 0:
        raise ValueError('invalid route heading or length')
    expected_origin = protocol['map']['expected_route_origin_xy_m']
    origin_error = math.dist(origin[:2], expected_origin)
    yaw_error = abs((yaw - protocol['map']['expected_route_yaw_deg'] + 180.) % 360. - 180.)
    if (origin_error > protocol['map']['route_origin_tolerance_m']
            or yaw_error > protocol['map']['route_yaw_tolerance_deg']
            or not close(result['route_origin_error_m'], origin_error)
            or not close(result['route_yaw_error_deg'], yaw_error)):
        raise ValueError('route signature mismatch')
    angle = math.radians(yaw)
    cosine, sine = math.cos(angle), math.sin(angle)
    grid = protocol['regular_samples_m']
    expected_regular = list(range(grid['first'], grid['last'] + 1, grid['step']))
    expected_candidates = [protocol['candidate_center_s_m'] + offset for offset in protocol['candidate_offsets_m']]
    for name, expected in (('regular', expected_regular), ('candidates', expected_candidates)):
        samples = result['samples'][name]
        if not isinstance(samples, list) or len(samples) != len(expected):
            raise ValueError('sample count mismatch: ' + name)
        for sample, position in zip(samples, expected):
            lateral = protocol['query_l_m']
            if (not close(sample['requested_s_m'], position)
                    or not close(sample['requested_l_m'], lateral)
                    or sample['status'] not in ('available', 'unavailable')):
                raise ValueError('sample position or status mismatch: ' + name)
            query = vector3(sample['query_world_xyz_m'])
            expected_query = [origin[0] + position * cosine - lateral * sine,
                              origin[1] + position * sine + lateral * cosine, origin[2]]
            if not all(close(actual, target) for actual, target in zip(query, expected_query)):
                raise ValueError('sample world coordinate mismatch: ' + name)
            if sample['status'] == 'unavailable':
                continue
            required = {'center_world_xyz_m', 'center_s_m', 'center_l_m', 'longitudinal_error_m',
                        'lateral_error_m', 'vertical_error_m', 'lane_width_m', 'heading_difference_deg',
                        'pitch_deg', 'roll_deg', 'road_id', 'section_id', 'lane_id', 'is_junction'}
            if not required.issubset(sample):
                raise ValueError('available lane geometry is incomplete: ' + name)
            center = vector3(sample['center_world_xyz_m'])
            dx, dy = center[0] - origin[0], center[1] - origin[1]
            along, across = dx * cosine + dy * sine, -dx * sine + dy * cosine
            comparisons = {'center_s_m': along, 'center_l_m': across,
                           'longitudinal_error_m': along - position,
                           'lateral_error_m': across - lateral, 'vertical_error_m': center[2] - origin[2]}
            if not all(close(sample[key], value) for key, value in comparisons.items()):
                raise ValueError('lane projection geometry mismatch: ' + name)
            if (not finite(sample['lane_width_m']) or sample['lane_width_m'] <= 0
                    or not finite(sample['heading_difference_deg']) or abs(sample['heading_difference_deg']) > 180.
                    or not finite(sample['pitch_deg']) or not finite(sample['roll_deg'])
                    or any(type(sample[key]) is not int for key in ('road_id', 'section_id', 'lane_id'))
                    or type(sample['is_junction']) is not bool):
                raise ValueError('invalid lane metadata: ' + name)
    walkers = result['walker_blueprint_count']
    first = result['first_walker_blueprint']
    vehicle = result['vehicle_blueprint_found']
    if (type(walkers) is not int or walkers < 0
            or ((first is None) != (walkers == 0))
            or (first is not None and (not isinstance(first, str) or not first.startswith('walker.pedestrian.')))
            or (vehicle is not None and vehicle != protocol['vehicle_blueprint'])):
        raise ValueError('invalid blueprint metadata')


REMOTE = r'''
import base64,json
from pathlib import Path
root=Path(ROOT);run=root/'runs'/RUN
paths={'receipt':root/'receipt.json','job_status':root/'job_status.json',
       'deployed_manifest':root/'source_sha256.json',
       'result':run/'pilot_summary.json','renderer':run/'renderer_gpu_attribution.json',
       'run_status':run/'status.json','run_manifest':run/'source_sha256.json',
       'run_config':run/'config.json','launcher_log':root/'launcher.log',
       'launcher_error':run/'launcher_error.txt','client_log':run/'client.log',
       'cleanup_log':run/'cleanup.log'}
data={name:base64.b64encode(path.read_bytes()).decode('ascii') for name,path in paths.items() if path.is_file()}
print(json.dumps(data))
'''


def retrieve(run_id):
    root = dispatch.REMOTE_BASE + '/jobs/' + dispatch.checked_run_id(run_id)
    script = f'ROOT={root!r}\nRUN={run_id!r}\n' + REMOTE
    proc = subprocess.run(dispatch.ssh_command(), input=script.encode('utf-8'), capture_output=True,
                          env=dispatch.ssh_environment(), timeout=45)
    if proc.returncode:
        raise RuntimeError('Could not read the remote job: ' + proc.stderr.decode('utf-8', errors='replace')[-3000:])
    return {name: base64.b64decode(value, validate=True) for name, value in strict_json(proc.stdout).items()}


def verify(run_id, artifacts):
    receipt = strict_json(artifacts['receipt'])
    if receipt['run_id'] != run_id or receipt['remote_root'] != dispatch.REMOTE_BASE + '/jobs/' + run_id:
        raise ValueError('receipt belongs to another run')
    cfg, frozen, _ = dispatch.frozen_files(receipt['source_commit'], run_id)
    if receipt['deployed_sha256'] != frozen['deployed_sha256']:
        raise ValueError('remote deployed manifest differs from committed source')
    if receipt['status'] != 'passed':
        return {'status': 'failed', 'receipt': receipt, 'frozen_manifest': frozen,
                'logs': {name: artifacts[name].decode('utf-8', errors='replace')[-12000:]
                         for name in ('launcher_log', 'launcher_error', 'client_log', 'cleanup_log') if name in artifacts}}
    expected_outputs = {'result': 'pilot_summary.json', 'renderer': 'renderer_gpu_attribution.json',
                        'run_status': 'status.json', 'run_manifest': 'source_sha256.json',
                        'run_config': 'config.json'}
    for key, name in expected_outputs.items():
        if hashlib.sha256(artifacts[key]).hexdigest() != receipt['output_sha256'][name]:
            raise ValueError('output digest mismatch: ' + name)
    if (strict_json(artifacts['deployed_manifest']) != frozen['deployed_sha256']
            or strict_json(artifacts['run_manifest']) != frozen['deployed_sha256']):
        raise ValueError('deployed or launcher source manifest differs')
    if (strict_json(artifacts['job_status'])['stage'] != 'passed'
            or strict_json(artifacts['run_status'])['stage'] != 'passed'
            or receipt['launcher_exit_code'] != 0):
        raise ValueError('launcher did not pass')
    renderer = strict_json(artifacts['renderer'])
    if not renderer or any(item['gpu_uuid'] != dispatch.GPU or type(item['pid']) is not int or item['pid'] <= 0
                           for item in renderer):
        raise ValueError('renderer GPU attribution failed')
    run_config = strict_json(artifacts['run_config'])
    for key in ('server', 'remote_root', 'gpu_index', 'gpu_uuid', 'client_container', 'gpu_lock',
                'rpc_port', 'streaming_port', 'quality', 'simulation_dt_s', 'capture_inference_gpu'):
        if run_config[key] != cfg[key]:
            raise ValueError('launcher config mismatch: ' + key)
    protocol = strict_json(dispatch.committed_file(frozen['source_commit'], dispatch.BATCH_PATH + dispatch.PROTOCOL))
    if run_config['baseline_protocol'] != protocol:
        raise ValueError('launcher protocol mismatch')
    result = strict_json(artifacts['result'])
    if (result['status'] != 'completed' or result['schema_version'] != 'b100.road_probe_result.v1'
            or result['client_version'] != protocol['carla_version']
            or result['server_version'] != protocol['carla_version']
            or result['quality'] != protocol['carla_quality']
            or result['physics_step_ns'] != protocol['physics_step_ns']
            or result['map_name'].split('/')[-1] != protocol['map']['name']
            or any(result[name] != 0 for name in ('actor_spawns', 'physical_episodes', 'model_inference', 'training_runs'))):
        raise ValueError('probe result differs from the declared scope')
    verify_geometry(result, protocol)
    return {'status': 'passed', 'receipt': receipt, 'frozen_manifest': frozen,
            'renderer_attribution': renderer, 'probe': result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    dispatch.checked_run_id(args.run_id)
    collected = verify(args.run_id, retrieve(args.run_id))
    category = 'results' if collected['status'] == 'passed' else 'records'
    target = dispatch.BATCH / category / f'road_probe_{args.run_id}.json'
    target.parent.mkdir(exist_ok=True)
    with target.open('x', encoding='utf-8', newline='\n') as out:
        json.dump(collected, out, indent=2, ensure_ascii=False, allow_nan=False); out.write('\n')
    print(json.dumps({'status': collected['status'], 'path': str(target)}))
    if collected['status'] != 'passed':
        raise RuntimeError('Road probe failed; receipt and logs preserved in ' + str(target))


if __name__ == '__main__':
    main()
