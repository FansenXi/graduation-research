"""Run matched crossing actions against three private behavior styles."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path,value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    temporary.replace(path)


def make_case(protocol, scene, style, arm, backend, resources):
    template = BATCH/'configs/scenes'/f"{scene['kind']}.json"
    raw = template.read_bytes()
    if sha256(raw).hexdigest() != scene['template_sha256']:
        raise ValueError('crossing template differs from registered bytes')
    config = json.loads(raw)
    name = f"{scene['kind']}_{style}_{arm}"
    ego,npc = config['scene']['actors']
    npc['behavior']['crossing_variation'] = dict(protocol['variation'],
        style_weights={key:float(key==style) for key in protocol['styles']})
    if backend == 'point':
        npc['motion'].pop('walker_acceleration_gain',None)
    start,end = protocol['branch_frame'],protocol['recovery_frame']
    duration = config['scene']['timeout_frames']+config['scene']['tail_frames']
    ego['ego_segments'] = [dict(from_frame=a,until_frame=b,target_speed_mps=v) for a,b,v in
                           ((0,start,protocol['approach_speed_mps']),
                            (start,end,protocol['actions'][arm]),
                            (end,duration,protocol['actions']['hold']))]
    config['episodes'] = [dict(episode_id=name,seed=scene['seed'])]
    config['resources'] = dict(resources,backend=backend)
    if backend == 'carla' and scene['kind'] == 'pedestrian' and style == 'self_timed':
        config['recording']['driver_view'] = True
    config['source_manifest'] = dict(config['source_manifest'],batch='B073_crossing_variation_20261104',
                                    case=dict(name=name,kind=scene['kind'],style=style,arm=arm))
    return name,config


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config',type=Path)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    resources = {}
    if args.config:
        launch = read(args.config)
        if launch['baseline_protocol'] != protocol or launch['simulation_dt_s'] != protocol['clock']['physics_step_ns']/1e9:
            raise ValueError('launcher differs from registered protocol')
        sys.path.insert(0,launch['carla_python'])
        backend = 'carla'
        resources = {k:launch[k] for k in ('server','gpu_index','gpu_uuid','rpc_port','sensor_timeout_s')}
    else:
        backend = 'point'
        args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'cases').mkdir()
    summary = {'status':'running','backend':backend,'cases':[]}
    for scene in protocol['scenes']:
        for style in protocol['styles']:
            for arm in protocol['actions']:
                name,config = make_case(protocol,scene,style,arm,backend,resources)
                path = args.out/f'{name}.json'
                write(path,config)
                out = args.out/'cases'/name
                code = run_core(['--config',str(path),'--out',str(out)])
                result = read(out/'pilot_summary.json')
                summary['cases'].append(dict(config['source_manifest']['case'],result=result['episodes'][0]
                                             if result['episodes'] else None,fault=result['fault']))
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
