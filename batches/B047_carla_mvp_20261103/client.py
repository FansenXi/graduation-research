"""Run the frozen physical cases through the shared core."""
import argparse
import json
from pathlib import Path
import sys

from trajectory_game.cli import main as run_core


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    launch = json.loads(args.config.read_text(encoding='utf-8'))
    sys.path.insert(0, launch['carla_python'])
    suite = launch['baseline_protocol']
    inputs = args.out / 'core_inputs'
    inputs.mkdir()
    cases = []
    summary = args.out / 'pilot_summary.json'
    for name in suite['cases']:
        path = args.out / 'source/configs/cases' / f'{name}.json'
        config = json.loads(path.read_text(encoding='utf-8'))
        config['resources'].update({key: launch[key] for key in
                                    ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')})
        if config['clock']['physics_step_ns'] / 1e9 != launch['simulation_dt_s']:
            raise ValueError('Launcher and core step sizes disagree')
        source = inputs / path.name
        source.write_text(json.dumps(config, indent=2) + '\n', encoding='utf-8')
        out = args.out / 'core' / name
        code = run_core(['--config', str(source), '--out', str(out)])
        result = json.loads((out / 'pilot_summary.json').read_text(encoding='utf-8'))
        cases.append({'name': name, 'out': f'core/{name}', 'result': result})
        summary.write_text(json.dumps({'suite': suite['suite'], 'expected': len(suite['cases']),
                                       'cases': cases}, indent=2) + '\n', encoding='utf-8')
        if code:
            return code
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
