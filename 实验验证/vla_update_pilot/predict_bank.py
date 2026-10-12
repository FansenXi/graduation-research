"""Run a checkpoint on fixed parent observations or held-out expert windows."""
import argparse,json
from copy import deepcopy
from pathlib import Path
from time import perf_counter
import numpy as np
from pilot_core import file_hash,digest,load_manifest,validate_episode
from runtime import ROOT,load_runtime,predictor,checkpoint_identity,runtime_versions

def samples(bank=None,manifest=None,max_per_trace=2):
    def indices(n):
        return np.arange(n) if max_per_trace==0 else np.unique(np.linspace(0,n-1,min(n,max_per_trace),dtype=int))
    if bank:
        path=Path(bank).resolve();meta=json.loads(path.read_text())
        if meta['partition']!='history':raise ValueError('Only history banks may supply prediction features')
        for trace in meta['banks']:
            if trace['source_status']=='error':continue
            p=path.parent/trace['path']
            if file_hash(p)!=trace['sha256']:raise ValueError('History bank changed')
            with np.load(p,allow_pickle=False) as archive:
                data={key:archive[key] for key in ['query_step','full_image','wrist_image','state']}
                for i in indices(len(data['query_step'])):
                    obs={k:data[k][i].copy() for k in ['full_image','wrist_image','state']}
                    yield digest([trace['sha256'],int(i)]),trace['task'],trace['language'],obs,None
    else:
        path=Path(manifest).resolve();meta=load_manifest(path)
        for e in meta['episodes']:
            if e['split']!='validation':continue
            with np.load(path.parent/e['path'],allow_pickle=False) as archive:
                data={key:archive[key] for key in ['image','wrist_image','state','action']}
                validate_episode(data)
                for i in indices(len(data['action'])-7):
                    obs={'full_image':data['image'][i].copy(),'wrist_image':data['wrist_image'][i].copy(),'state':data['state'][i].copy()}
                    target=data['action'][i:i+8].copy();target[:,-1]=1-np.clip(target[:,-1],0,1)
                    yield digest([e['sha256'],int(i)]),e['task'],e['language'],obs,target

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--repo',required=True);p.add_argument('--checkpoint',required=True)
    group=p.add_mutually_exclusive_group(required=True);group.add_argument('--bank');group.add_argument('--manifest')
    p.add_argument('--max-per-trace',type=int,default=2);p.add_argument('--output',required=True);a=p.parse_args()
    if a.max_per_trace<0:p.error('max-per-trace must be nonnegative')
    output=Path(a.output).resolve();output.parent.mkdir(exist_ok=True,parents=True)
    checkpoint=Path(a.checkpoint).resolve();source=Path(a.bank or a.manifest).resolve()
    if output.exists() or output.with_suffix('.json').exists():raise FileExistsError(output)
    identity=checkpoint_identity(checkpoint)
    t=perf_counter();u,cfg,components=load_runtime(a.repo,checkpoint);load_seconds=perf_counter()-t
    import torch
    ids=[];tasks=[];predictions=[];commands=[];targets=[];elapsed=0.
    for sid,task,language,obs,target in samples(str(source) if a.bank else None,str(source) if a.manifest else None,a.max_per_trace):
        torch.cuda.synchronize();t=perf_counter()
        actions=np.asarray(predictor(u,cfg,components,language)(deepcopy(obs)))
        torch.cuda.synchronize();elapsed+=perf_counter()-t
        if actions.shape!=(8,7) or not np.isfinite(actions).all():raise ValueError('Invalid prediction')
        ids.append(sid);tasks.append(task);predictions.append(actions)
        commands.append(np.stack([u.process_action(x.copy(),cfg.model_family) for x in actions]))
        if target is not None:targets.append(target)
    if not ids:raise ValueError('No valid fixed input samples')
    with output.open('xb') as f:np.savez_compressed(f,ids=np.asarray(ids),tasks=np.asarray(tasks),
         predictions=np.asarray(predictions),commands=np.asarray(commands),expert=np.asarray(targets))
    sidecar={'checkpoint':str(checkpoint),'checkpoint_sha256':identity['sha256'],
       'source_sha256':file_hash(source),'input_kind':'history' if a.bank else 'expert_validation',
       'prediction_sha256':file_hash(output),'max_per_trace':a.max_per_trace,
       'execution_config':json.loads((ROOT/'pilot.json').read_text())['official_smoke_eval'],
       'source_policy_sha256':json.loads(source.read_text()).get('policy_sha256'),
       'inference_seconds':elapsed,'model_load_seconds':load_seconds,
       'predictor_source_sha256':file_hash(__file__),'runtime_sha256':file_hash(ROOT/'runtime.py')}
    sidecar['packages']=runtime_versions()
    receipt=checkpoint/'pilot_receipt.json'
    if receipt.exists():sidecar['training_receipt']=json.loads(receipt.read_text())
    output.with_suffix('.json').write_text(json.dumps(sidecar,indent=2),encoding='utf-8')
    print(output)

if __name__=='__main__':main()
