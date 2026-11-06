"""Run fixed-action and rolling-planner arms from a common approach."""

import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, data):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, indent=2, allow_nan=False)+'\n', encoding='utf-8', newline='\n')
    temporary.replace(path)


def load_template(protocol):
    raw = (BATCH/'configs/scene.json').read_bytes()
    if sha256(raw).hexdigest() != protocol['scene_sha256']:
        raise ValueError('scene template differs from the frozen protocol')
    return json.loads(raw)


def make_case(template, protocol, name, backend, resources):
    config = deepcopy(template)
    ego, walker = config['scene']['actors']
    arm = protocol['arms'][name]
    if 'fixed_target_mps' in arm:
        ego['ego_segments'][1]['target_speed_mps'] = arm['fixed_target_mps']
    else:
        ego['behavior'] = dict(protocol['ego_planning'], kind='predictive_ego', method=arm['forecast'],
                               planning_start_frame=protocol['branch_frame'], recovery_frame=protocol['recovery_frame'],
                               target_speeds_mps=protocol['target_speeds_mps'])
    if backend == 'point':
        walker['motion'].pop('walker_acceleration_gain', None)
    if backend == 'carla' and arm.get('driver_view'):
        config['recording']['driver_view'] = True
    config['resources'] = dict(resources, backend=backend)
    config['episodes'][0]['episode_id'] = name
    config['source_manifest'] = {'batch': BATCH.name, 'protocol': protocol['protocol_id'], 'arm': name}
    return config


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    template = load_template(protocol)
    backend = 'point'
    resources = {}
    if args.config:
        launch = read(args.config)
        if launch['baseline_protocol'] != protocol or launch['simulation_dt_s'] != protocol['clock']['physics_step_ns']/1e9:
            raise ValueError('launcher differs from the frozen protocol')
        sys.path.insert(0, launch['carla_python'])
        backend = 'carla'
        resources = {key: launch[key] for key in ('server','gpu_index','gpu_uuid','rpc_port','sensor_timeout_s')}
    else:
        args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'cases').mkdir()
    summary = {'status': 'running', 'backend': backend, 'cases': []}
    for name in protocol['arms']:
        config = make_case(template, protocol, name, backend, resources)
        config_path = args.out/f'{name}.json'
        write(config_path, config)
        folder = args.out/'cases'/name
        code = run_core(['--config', str(config_path), '--out', str(folder)])
        receipt = read(folder/'pilot_summary.json')
        summary['cases'].append({'name': name, 'result': next(iter(receipt['episodes']), None), 'fault': receipt['fault']})
        if code:
            summary['status'] = 'failed'
        write(args.out/'pilot_summary.json', summary)
        if code:
            return code
    summary['status'] = 'passed'
    write(args.out/'pilot_summary.json', summary)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
