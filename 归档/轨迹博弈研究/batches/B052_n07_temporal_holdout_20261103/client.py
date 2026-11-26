"""Compose frozen model assets with the shared CARLA core."""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys

from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def load_assets(entries, locate):
    assets = {}
    for kind, entry in entries.items():
        raw = locate(entry).read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry['sha256']:
            raise ValueError(f'{kind}: frozen artifact hash mismatch')
        assets[kind] = dict(entry, asset_json=raw.decode('utf-8'))
    return assets


def build_case(base, protocol, case, assets):
    config = deepcopy(base)
    actors = config['scene']['actors']
    ego = next(a for a in actors if a['role'] == 'ego')
    pedestrian = next(a for a in actors if a['role'] == 'npc')
    ego['ego_segments'] = protocol['ego_segments'][case['intervention']]
    if case['intervention'] == 'reactive':
        ego['behavior'] = protocol['reactive_ego']['behavior']
        ego['observation'] = protocol['reactive_ego']['observation']
        ego['feature_spec'] = protocol['reactive_ego']['feature_spec']
    kind = case['policy']
    pedestrian['behavior']['kind'] = 'belief' if kind in ('empirical', 'neural') else kind
    config['episodes'] = [{'episode_id': case['name'], 'seed': case['seed']}]
    config['source_manifest'] = {'batch': 'B052_n07_temporal_holdout_20261103',
                                 'scene_source': 'B049 WalkerControl calibration and crossing scene',
                                 'case': case, 'suite': protocol['suite']}
    if kind in assets:
        asset = assets[kind]
        model = {'kind': kind, 'asset_sha256': asset['sha256'], 'asset_json': asset['asset_json']}
        if kind in ('empirical', 'neural'):
            model['weight'] = protocol['prior_weight']
        pedestrian['behavior']['policy_model'] = model
        config['source_manifest']['policy_asset'] = {k: v for k, v in asset.items() if k != 'asset_json'}
    return config


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    launch = read(args.config)
    sys.path.insert(0, launch['carla_python'])
    protocol = launch['baseline_protocol']
    source = args.out / 'source'
    base = read(source / 'configs/base.json')
    assets = load_assets(read(source / 'configs/models.json'), lambda entry: source / entry['frozen_path'])
    inputs = args.out / 'core_inputs'
    inputs.mkdir()
    completed = []
    for case in protocol['cases']:
        config = build_case(base, protocol, case, assets)
        config['resources'].update({key: launch[key] for key in
                                    ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')})
        if config['clock']['physics_step_ns'] / 1e9 != launch['simulation_dt_s']:
            raise ValueError('Launcher and core step sizes disagree')
        path = inputs / f'{case["name"]}.json'
        path.write_text(json.dumps(config, indent=2) + '\n', encoding='utf-8')
        out = args.out / 'core' / case['name']
        code = run_core(['--config', str(path), '--out', str(out)])
        completed.append(dict(case, out=f'core/{case["name"]}', result=read(out / 'pilot_summary.json')))
        temp = args.out / 'pilot_summary.tmp'
        temp.write_text(json.dumps({'suite': protocol['suite'], 'expected': len(protocol['cases']),
                                    'cases': completed}, indent=2) + '\n', encoding='utf-8')
        temp.replace(args.out / 'pilot_summary.json')
        if code:
            return code
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
