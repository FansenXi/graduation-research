"""Run the same-candidate comparison and the separate crossing probes."""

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
    temporary.write_text(json.dumps(data, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    temporary.replace(path)


def load_scene(scenario):
    path = BATCH/'configs/scenes'/f"{scenario['name']}.json"
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != scenario['template_sha256']:
        raise ValueError(f'{path.name}: template hash differs')
    return json.loads(raw)


def make_case(template, scenario, protocol, arm, backend, resources):
    config = deepcopy(template)
    ego = next(actor for actor in config['scene']['actors'] if actor['role'] == 'ego')
    start, recovery = scenario['planning_start_frame'], scenario['recovery_frame']
    if not {start, recovery} <= {s['from_frame'] for s in ego['ego_segments']}:
        raise ValueError(f"{scenario['name']}: phase frames differ from source")
    if scenario.get('screen'):
        next(segment for segment in ego['ego_segments'] if segment['from_frame'] == start)[
            'target_speed_mps'] = protocol['screen_actions'][arm]
    else:
        ego['behavior'] = dict(protocol['ego_planning'], kind='predictive_ego', method=protocol['methods'][arm],
            follow_recovery=dict(protocol['follow_recovery'], enabled=True, merger_id=scenario['merger_id'],
                                 crosser_id=scenario['crosser_id']),
            planning_start_frame=start, recovery_frame=recovery,
            target_speeds_mps=protocol['target_speeds_mps'][scenario['family']])
        ego['observation'] = protocol['ego_observation']
    if backend == 'point':
        for actor in config['scene']['actors']:
            actor['motion'].pop('walker_acceleration_gain', None)
    name = f"{scenario['name']}_{arm}"
    config['episodes'][0]['episode_id'] = name
    config['resources'] = dict(resources, backend=backend)
    config['source_manifest'] = dict(config['source_manifest'], batch=protocol['protocol_id'],
                                    case={'name': name, 'scenario': scenario['name'], 'arm': arm})
    return name, config


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    resources = {}
    backend = 'point'
    if args.config:
        launch = read(args.config)
        if launch['baseline_protocol'] != protocol or launch['simulation_dt_s'] != protocol['clock']['physics_step_ns']/1e9:
            raise ValueError('launcher differs from registered protocol')
        sys.path.insert(0, launch['carla_python'])
        backend = 'carla'
        resources = {key: launch[key] for key in ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')}
    else:
        args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'cases').mkdir()
    summary = {'status': 'running', 'backend': backend, 'cases': []}
    for scenario in protocol['scenarios']:
        template = load_scene(scenario)
        arms = protocol['screen_actions'] if scenario.get('screen') else protocol['methods']
        for arm in arms:
            name, config = make_case(template, scenario, protocol, arm, backend, resources)
            config_path = args.out/f'{name}.json'
            write(config_path, config)
            out = args.out/'cases'/name
            code = run_core(['--config', str(config_path), '--out', str(out)])
            result = read(out/'pilot_summary.json')
            summary['cases'].append(dict(config['source_manifest']['case'],
                                         result=next(iter(result['episodes']), None), fault=result['fault']))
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
