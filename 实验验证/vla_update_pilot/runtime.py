"""Runtime helpers loaded only on the future OFT machine."""
import json
import os
from pathlib import Path
import subprocess
import sys
from importlib import metadata
from pilot_core import file_hash, digest

ROOT=Path(__file__).resolve().parent

def runtime_versions():
    result={'python':sys.version}
    for name in ['numpy','torch','transformers','peft','mujoco','robosuite','tensorflow','tensorflow-datasets']:
        try:result[name]=metadata.version(name)
        except metadata.PackageNotFoundError:result[name]=None
    return result

def check_repo(repo):
    repo=Path(repo).resolve()
    lock=json.loads((ROOT/'source_lock.json').read_text())
    head=subprocess.check_output(['git','-C',str(repo),'rev-parse','HEAD'],text=True).strip()
    if head!=lock['repositories']['oft']['commit']:
        raise ValueError('OFT commit differs from source_lock.json')
    for item in lock['files']:
        if item['repo']=='oft' and file_hash(repo/item['path'])!=item['sha256']:
            raise ValueError(f"OFT source changed: {item['path']}")
    return repo

def checkpoint_identity(path):
    path=Path(path).resolve()
    if not path.is_dir():raise ValueError('A local model snapshot is required')
    files=sorted(p for p in path.iterdir() if p.is_file() and
        (p.suffix in ['.safetensors','.pt','.json','.model'] and not p.name.endswith('.bak')))
    if not any(p.suffix=='.safetensors' for p in files):raise ValueError('No merged model weights')
    # Auto-map/code synchronization may edit config.json; retain it in run receipts,
    # but bind the initialization gate to tensors, normalization and processor/tokenizer.
    hashes={p.name:file_hash(p) for p in files if p.name not in ['config.json','generation_config.json']}
    return {'sha256':digest(hashes),'files':hashes}

def load_runtime(repo, checkpoint):
    repo=check_repo(repo)
    os.environ['WANDB_MODE']='disabled'
    sys.path.insert(0,str(repo));os.chdir(repo)
    import torch
    if not torch.cuda.is_available():raise RuntimeError('CUDA runtime required; no implicit CPU fallback')
    from experiments.robot.libero import run_libero_eval as upstream
    pilot=json.loads((ROOT/'pilot.json').read_text())
    cfg=upstream.GenerateConfig(**pilot['official_smoke_eval'],pretrained_checkpoint=str(Path(checkpoint).resolve()))
    upstream.validate_config(cfg)
    components=upstream.initialize_model(cfg)
    for model in components[:4]:
        if model is not None:model.eval()
    return upstream,cfg,components

def predictor(upstream,cfg,components,language):
    model,head,proprio,noisy,processor=components
    def infer(obs):
        return upstream.get_action(cfg,model,obs,language,processor=processor,
            action_head=head,proprio_projector=proprio,noisy_action_projector=noisy,use_film=cfg.use_film)
    return infer
