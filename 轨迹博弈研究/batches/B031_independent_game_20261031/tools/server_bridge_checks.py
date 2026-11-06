"""CPU-only five-method checks in the installed simulation/model runtime."""
from dataclasses import asdict
import argparse
import hashlib
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(BATCH), str(BATCH/'checks')]
from game_planning import Scene, choose, option_trace, METHODS
from learned_planning import choose as direct_learned
from response_learning.model import FrozenModels
from method_loop import validate
from verify_numbers import assert_payload as equal


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def normalized(value): return json.loads(json.dumps(value,allow_nan=False))


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    import os
    import torch
    import numpy as np
    cfg=read(BATCH/'configs/server169.draft.json');sys.path.insert(0,cfg['carla_python']);import carla
    assert os.environ['CUDA_VISIBLE_DEVICES']=='' and torch.cuda.device_count()==0
    torch.set_num_threads(4); before=torch.random.get_rng_state().clone()
    models=FrozenModels(cfg['learned_models'],cfg['response_projection'])
    assert torch.equal(before,torch.random.get_rng_state())
    for name in ['response6.draft.json','blind30.draft.json']: validate(read(BATCH/'configs'/name),.05,True)
    assert hasattr(carla.command,'ApplyVehicleControl') and hasattr(carla.Vehicle,'get_physics_control')
    fixture_path=BATCH/'checks/bridge_fixtures.json';fixtures=read(fixture_path);checks=[];counts={m:0 for m in METHODS}
    for item in fixtures:
        scene=Scene(**item['scene'])
        for method in METHODS:
            selected,options=choose(scene,method,item['planning'],item['proposal'],item['public'],models)
            trace={'selected':selected['candidate'].name,'options':[option_trace(x) for x in options]}
            if method in item['local_reference']: equal(trace,item['local_reference'][method])
            if method.startswith('mlp_'):
                direct,reference=direct_learned(scene,method,item['planning'],item['proposal'],item['public'],models)
                equal(normalized(selected['metadata']),normalized(direct['metadata']))
                equal(trace,{'selected':direct['candidate'].name,'options':[option_trace(x) for x in reference]})
            assert selected['candidate'].target_speed_mps in [x['candidate'].target_speed_mps for x in options]
            checks.append({'source_step':item['step'],'method':method,'selected':trace['selected'],'option_count':len(options),
                           'trace_sha256':hashlib.sha256(json.dumps(trace,sort_keys=True,allow_nan=False).encode()).hexdigest()})
            counts[method]+=1
    verify=models.verify()
    proof={'status':'passed','execution':'CPU-only installed runtime; no world connection or GPU allocation.',
           'fixtures':len(fixtures),'method_queries':counts,'total_queries':sum(counts.values()),'checks':checks,
           'fixtures_sha256':sha(fixture_path),'models':normalized(models.receipt),'frozen_verification':verify,
           'CPU_rng_unchanged_by_model_load':True,'torch':str(torch.__version__),'numpy':np.__version__,
           'source_sha256':sha(Path(__file__))}
    args.out.write_text(json.dumps(proof,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','fixtures':len(fixtures),'method_queries':counts,'frozen_models':verify}))


if __name__=='__main__':main()
