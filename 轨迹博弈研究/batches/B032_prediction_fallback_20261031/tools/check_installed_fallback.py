"""Recompute the fallback with actual frozen CPU models in the installed runtime."""
from dataclasses import asdict
import argparse
import hashlib
import json
from pathlib import Path
import sys

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def normalized(value):return json.loads(json.dumps(value,allow_nan=False))


def main():
    parser=argparse.ArgumentParser()
    for name in ['root','fixtures','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();sys.path[:0]=[str(args.root),str(args.root/'tools')]
    import os
    import torch
    from hybrid_planning import Scene,choose
    from method_loop import validate
    from response_learning.model import FrozenModels
    from verify_numbers import assert_payload as equal
    cfg=read(args.root/'configs/server169.json');validate(read(args.root/'configs/mechanism8.json'),.05)
    assert os.environ['CUDA_VISIBLE_DEVICES']=='' and torch.cuda.device_count()==0
    torch.set_num_threads(cfg['cpu_threads']);rng=torch.random.get_rng_state().clone()
    models=FrozenModels(cfg['learned_models'],cfg['response_projection']);assert torch.equal(rng,torch.random.get_rng_state())
    fixtures=read(args.fixtures);active=0;checks=[]
    for item in fixtures:
        record=item['record'];scene=Scene(**record['scene']);public=record['planner_metadata']['public_response_history']
        old,options=choose(scene,'mlp_conditional',item['planning'],record['model_proposal_speed_mps'],public,models)
        assert old['candidate'].name==record['selected'];equal(old['metadata'],record['planner_metadata'])
        for a,b in zip(options,record['options']):
            equal(normalized(asdict(a['candidate'])),b['candidate'])
            equal(normalized([asdict(f) for f in a['forecasts']]),b['forecasts'],absolute=3e-5)
            equal(a['cost'],b['cost'],absolute=3e-5)
            equal(a['learned_prediction'],b['learned_prediction'],absolute=3e-5)
        selected,_=choose(scene,'mlp_conditional_cv_fallback',item['planning'],record['model_proposal_speed_mps'],public,models)
        assert selected['candidate'].name==item['expected']['selected']
        gate=selected['metadata']['fallback'];assert gate['active']==item['expected']['active'] and gate['reason']==item['expected']['reason']
        active+=gate['active'];checks.append({'episode_id':item['episode_id'],'step':record['step'],'fallback_active':gate['active'],'selected':selected['candidate'].name})
    proof={'status':'passed','execution':'CPU frozen model recomputation; CUDA_VISIBLE_DEVICES empty.',
           'actual_model_queries':2*len(fixtures),'baseline_queries':len(fixtures),'hybrid_queries':len(fixtures),
           'fallback_active_queries':active,'checks':checks,'fixtures_sha256':sha(args.fixtures),
           'frozen_verification':models.verify(),'CPU_rng_unchanged_by_model_load':True,'models':normalized(models.receipt),
           'analysis_script_sha256':sha(Path(__file__))}
    args.out.write_text(json.dumps(proof,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({k:proof[k] for k in ['status','actual_model_queries','baseline_queries','hybrid_queries','fallback_active_queries']}))


if __name__=='__main__':main()
