"""Run matched state-planning cases with the shared CPU or CARLA core."""

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')
    tmp.replace(path)


def load_scene(scenario):
    path = BATCH/'configs/scenes'/f'{scenario["name"]}.json'
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != scenario['template_sha256']:
        raise ValueError(f'{scenario["name"]}: scene template hash mismatch')
    return json.loads(raw)


def make_case(template, scenario, protocol, method, backend, resources):
    config = deepcopy(template)
    name = f'{scenario["name"]}_{method["id"]}'
    scene = config['scene']
    if scene.get('family', 'pedestrian_cross') != scenario['family']:
        raise ValueError(f'{name}: family differs from the template')
    start, recovery = scenario['planning_start_frame'], scenario['recovery_frame']
    ego = next(actor for actor in scene['actors'] if actor['role'] == 'ego')
    starts = {segment['from_frame'] for segment in ego['ego_segments']}
    if not 0 < start < recovery < scene['timeout_frames'] or not {start, recovery} <= starts:
        raise ValueError(f'{name}: phase frames differ from the fixed-action source')
    ego['behavior'] = dict(protocol['ego_planning'], kind='predictive_ego', method=method['prediction'],
                           follow_recovery=dict(protocol['follow_recovery'], enabled=method['follow'],
                                                merger_id=scenario['merger_id'], crosser_id=scenario['crosser_id']),
                           planning_start_frame=start, recovery_frame=recovery,
                           target_speeds_mps=protocol['target_speeds_mps'][scenario['family']])
    if method['id'] == 'separation':
        ego['behavior']['close_separation'] = protocol['close_separation']
    ego['observation'] = protocol['ego_observation']
    if backend == 'point':
        for actor in scene['actors']:
            actor['motion'].pop('walker_acceleration_gain', None)
    if config['episodes'][0]['seed'] != scenario['seed']:
        raise ValueError(f'{name}: seed differs from the template')
    config['episodes'] = [{'episode_id': name, 'seed': scenario['seed']}]
    config['resources'] = dict(resources, backend=backend)
    config['source_manifest'] = {'batch': 'B071_close_separation_20261104',
                                 'protocol_id': protocol['protocol_id'],
                                 'source_template': config['source_manifest'],
                                 'case': {'name': name, 'scenario': scenario['name'],
                                          'family': scenario['family'], 'method': method}}
    return name, config


def execute(protocol, out, backend, resources, simulation_dt_s=None):
    (out/'cases').mkdir()
    completed = []
    for scenario in protocol['scenarios']:
        template = load_scene(scenario)
        if simulation_dt_s is not None and template['clock']['physics_step_ns']/1e9 != simulation_dt_s:
            raise ValueError('launcher and runner step sizes differ')
        for method in protocol['methods']:
            name, config = make_case(template, scenario, protocol, method, backend, resources)
            config_path = out/f'{name}.json'
            write(config_path, config)
            result_path = out/'cases'/name
            code = run_core(['--config', str(config_path), '--out', str(result_path)])
            summary = read(result_path/'pilot_summary.json')
            case = dict(config['source_manifest']['case'],
                        result=summary['episodes'][0] if summary['episodes'] else None)
            if code:
                case['fault'] = summary['fault']
            completed.append(case)
            write(out/'pilot_summary.json', {'status': 'failed' if code else 'running',
                                             'backend': backend, 'cases': completed})
            if code:
                return code
    write(out/'pilot_summary.json', {'status': 'passed', 'backend': backend, 'cases': completed})
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    if args.config:
        launch = read(args.config)
        if launch['baseline_protocol'] != protocol:
            raise ValueError('launcher protocol differs from the frozen protocol')
        sys.path.insert(0, launch['carla_python'])
        resources = {key: launch[key] for key in ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')}
        return execute(protocol, args.out, 'carla', resources, launch['simulation_dt_s'])
    args.out.mkdir(parents=True, exist_ok=False)
    return execute(protocol, args.out, 'point', {})


if __name__ == '__main__':
    raise SystemExit(main())
