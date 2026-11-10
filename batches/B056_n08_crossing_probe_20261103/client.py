"""Launch the same crossing interventions with the CARLA adapter."""

import argparse
from pathlib import Path
import sys

from probe import execute, read, write


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    config = read(args.config)
    sys.path.insert(0, config['carla_python'])
    base = args.out/'source/configs/base.json'
    if read(base)['clock']['physics_step_ns']/1e9 != config['simulation_dt_s']:
        raise ValueError('launcher and runner step sizes differ')
    resources = {k: config[k] for k in ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')}
    result = execute(base, config['baseline_protocol'], args.out, 'carla', resources)
    write(args.out/'pilot_summary.json', result)


if __name__ == '__main__':
    main()
