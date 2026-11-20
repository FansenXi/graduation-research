"""Check every numeric output path using the actual frozen role tokenizer on CPU."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--source',type=Path,required=True);parser.add_argument('--episode',type=Path,required=True);args=parser.parse_args()
    sys.path.insert(0,str(args.source))
    from trajectory_game.role_model_adapter import _choice_constraint
    from trajectory_game.role_decision import parse_role_choice
    from probe import restore_request
    from transformers import AutoTokenizer
    import torch
    spec=json.loads((args.episode/'resolved_run_spec.json').read_bytes());record_path=args.episode/'model_inputs/ped_01/000355.json'
    request=restore_request(json.loads(record_path.read_bytes())['request'])
    model_path=Path(spec['resources']['resources_root'])/'assets/hf-cache/models--OpenGVLab--InternVL2-1B/snapshots/0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
    tokenizer=AutoTokenizer.from_pretrained(str(model_path),trust_remote_code=True,use_fast=False,local_files_only=True)
    results=[]
    for index in range(len(request.candidates)):
        text=json.dumps({'choice':index},separators=(',',':'));tokens=tokenizer.encode(text,add_special_tokens=False)
        allowed=_choice_constraint(tokenizer,len(request.candidates),{'eos_token_id':tokenizer.eos_token_id})
        for i,token in enumerate(tokens):assert token in allowed(0,torch.tensor(tokens[:i],dtype=torch.long)),(index,i)
        assert tokenizer.eos_token_id in allowed(0,torch.tensor(tokens,dtype=torch.long))
        parsed=parse_role_choice(text,request);assert parsed==request.candidates[index].candidate_id
        results.append({'index':index,'tokens':tokens,'candidate_id':parsed,'all_prefixes_legal':True})
    manifest=json.loads((args.source.parent/'source_sha256.json').read_bytes())
    hashes={name:sha256((args.source/name).read_bytes()).hexdigest() for name in ['trajectory_game/role_model_adapter.py','trajectory_game/role_decision.py','probe.py']}
    assert all(value==manifest[name] for name,value in hashes.items())
    assert not torch.cuda.is_initialized(),'CPU grammar check initialized CUDA'
    print(json.dumps({'status':'passed','all_numeric_paths_reachable':True,'cuda_initialized':False,'paths':results,'source_hashes':hashes,
        'record_sha256':sha256(record_path.read_bytes()).hexdigest()}))


if __name__=='__main__':main()
