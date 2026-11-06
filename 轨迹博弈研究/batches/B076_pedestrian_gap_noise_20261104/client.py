"""Run matched speed interventions with different pedestrian observations."""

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


def write(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False)+'\n', encoding='utf-8', newline='\n')
    temporary.replace(path)


def load_template(protocol):
    raw = (BATCH/'configs/scene.json').read_bytes()
    if sha256(raw).hexdigest() != protocol['scene_sha256']:
        raise ValueError('scenario differs from the frozen protocol')
    return json.loads(raw)


def make_case(template, protocol, profile, seed, action, backend, resources):
    config = deepcopy(template)
    ego, walker = config['scene']['actors']
    ego['ego_segments'][1]['target_speed_mps'] = protocol['actions'][action]
    settings = protocol['profiles'][profile]
    walker['behavior']['rule_time_margin_s'] = settings['time_margin_s']
    walker['observation']['noise'] = settings['noise']
    if backend == 'point':
        walker['motion'].pop('walker_acceleration_gain', None)
    name = f'{profile}_{seed}_{action}'
    config['episodes'] = [{'episode_id': name, 'seed': seed}]
    config['resources'] = dict(resources, backend=backend)
    config['source_manifest'] = {'protocol': protocol['protocol_id'], 'profile': profile, 'seed': seed, 'action': action}
    return name, config


def cases(protocol):
    for profile, settings in protocol['profiles'].items():
        for seed in settings['seeds']:
            for action in protocol['actions']:
                yield profile, seed, action


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    template = load_template(protocol)
    backend, resources = 'point', {}
    if args.config:
        launch = read(args.config)
        if launch['baseline_protocol'] != protocol or launch['simulation_dt_s'] != protocol['clock']['physics_step_ns']/1e9:
            raise ValueError('launcher differs from the frozen protocol')
        sys.path.insert(0, launch['carla_python'])
        backend = 'carla'
        resources = {k: launch[k] for k in ('server','gpu_index','gpu_uuid','rpc_port','sensor_timeout_s')}
    else:
        args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'cases').mkdir()
    summary = {'status': 'running', 'backend': backend, 'cases': []}
    for profile, seed, action in cases(protocol):
        name, config = make_case(template, protocol, profile, seed, action, backend, resources)
        path, folder = args.out/f'{name}.json', args.out/'cases'/name
        write(path, config)
        code = run_core(['--config', str(path), '--out', str(folder)])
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
