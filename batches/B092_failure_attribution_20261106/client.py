"""Run the frozen shared-scene SimLingo baseline cases."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False)+'\n', encoding='utf-8', newline='\n')
    temporary.replace(path)


def make_case(scenario, launch):
    path = BATCH/'configs/scenes'/f"{scenario['name']}.json"
    data = path.read_bytes()
    if sha256(data).hexdigest() != scenario['template_sha256']:
        raise ValueError('scene template differs from the frozen protocol')
    config = json.loads(data)
    config['carla_quality'] = launch['quality']
    keys = ('server','gpu_index','gpu_uuid','rpc_port','sensor_timeout_s','carla_root','carla_python','carla_version','resources_root','export_model_rgb','model_input_audit','model_sensor_profile','degraded_visual_audit','calibrate_gps_frame','sync_filter_control')
    config['resources'] = dict({key:launch[key] for key in keys if key in launch}, backend='carla')
    if scenario.get('fixture')=='environment_contact':
        config['resources']['audit_external_obstacle']={'blueprint':'static.prop.streetbarrier','position_sl_m':[9.,0.],'height_m':.3}
    return config


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    launch = read(args.config)
    if (launch['baseline_protocol'] != protocol
            or launch['simulation_dt_s'] != protocol['clock']['physics_step_ns']/1e9):
        raise ValueError('launcher differs from the frozen protocol')
    sys.path.insert(0,launch['carla_python'])
    (args.out/'cases').mkdir()
    summary = {'status':'running','backend':'carla','cases':[]}
    for scenario in protocol['scenarios']:
        name = scenario['name']
        config = make_case(scenario,launch)
        config_path, out = args.out/f'{name}.json', args.out/'cases'/name
        write(config_path,config)
        code = run_core(['--config',str(config_path),'--out',str(out)])
        result = read(out/'pilot_summary.json')
        summary['cases'].append({'name':name,'result':next(iter(result['episodes']),None),'fault':result['fault']})
        if code:
            summary['status'] = 'failed'
        write(args.out/'pilot_summary.json',summary)
        if code:
            return code
    summary['status'] = 'passed'
    write(args.out/'pilot_summary.json',summary)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
