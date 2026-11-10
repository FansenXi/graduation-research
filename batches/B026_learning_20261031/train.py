"""Fit matched CPU response models; freeze both checkpoints before evaluating test data."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import sys
import time
import traceback
import numpy as np
from features import build
from learning import create, state_digest, predict, predict_rollout, fit_normalization
from evaluation import baseline_rollouts, score, intervention_effects


def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def read(path):return json.loads(path.read_text())
def atomic(path,value):
    temporary=path.with_suffix('.tmp');temporary.write_text(json.dumps(value,indent=2,allow_nan=False));temporary.replace(path)


def configure_cpu(config):
    if os.environ.get('CUDA_VISIBLE_DEVICES')!='':raise RuntimeError('CPU experiment requires empty CUDA_VISIBLE_DEVICES')
    import torch
    torch.set_num_threads(config['num_threads']);torch.set_num_interop_threads(1);torch.use_deterministic_algorithms(True)
    if hasattr(os,'sched_getaffinity'):
        allowed=sorted(os.sched_getaffinity(0));os.sched_setaffinity(0,allowed[:config['num_threads']])
    assert not torch.cuda.is_available() and torch.cuda.device_count()==0
    return torch


def train_one(mode,config,arrays,manifest,out,mean,scale,started,torch):
    conditional=mode=='conditional';torch.manual_seed(config['seed']);model=create(config);initial_digest=state_digest(model)
    train=np.flatnonzero(arrays['split']==0);validation=np.flatnonzero(arrays['split']==1)
    families=np.argmax(arrays['history'][:,:3],axis=1);family_indices=[train[families[train]==code] for code in range(3)]
    assert all(len(values)>0 for values in family_indices)
    optimizer=torch.optim.Adam(model.parameters(),lr=config['learning_rate']);criterion=torch.nn.SmoothL1Loss()
    rng=np.random.default_rng(config['seed']+1);sampling=hashlib.sha256();best=float('inf');best_epoch=None;logs=[]
    checkpoint=out/(mode+'.pt')
    for epoch in range(1,config['epochs']+1):
        if time.monotonic()-started>config['maximum_wall_s']:raise TimeoutError('Pre-registered CPU fitting budget exceeded')
        selected_families=rng.integers(0,3,size=len(train));anchors=np.asarray([rng.choice(family_indices[int(code)]) for code in selected_families],np.int64)
        anchors=np.repeat(anchors,config['queries_per_anchor_per_epoch']);queries=rng.integers(0,30,size=len(anchors),dtype=np.int64)
        permutation=rng.permutation(len(anchors));anchors=anchors[permutation];queries=queries[permutation]
        sampling.update(anchors.tobytes());sampling.update(queries.tobytes());model.train();loss_total=0.;examples=0
        for start in range(0,len(anchors),config['batch_size']):
            ids=anchors[start:start+config['batch_size']];q=queries[start:start+config['batch_size']]
            inputs=build(arrays['history'][ids],arrays['ego_future'][ids],(q+1).astype(np.float32)*.2,conditional,mean,scale)
            labels=arrays['other_future'][ids,q]/config['target_scale_m'];optimizer.zero_grad(set_to_none=True)
            predicted=model(torch.from_numpy(inputs));loss=criterion(predicted,torch.from_numpy(labels));assert torch.isfinite(loss)
            loss.backward();optimizer.step();loss_total+=float(loss.detach())*len(ids);examples+=len(ids)
        entry={'model':mode,'epoch':epoch,'loss_scaled':loss_total/examples,'wall_elapsed_s':time.monotonic()-started}
        if epoch%config['validation_interval_epochs']==0 or epoch==config['epochs']:
            predicted=predict(model,arrays['history'][validation],arrays['ego_future'][validation],np.full(len(validation),3.,np.float32),conditional,mean,scale,config['target_scale_m'])
            error=np.linalg.norm(predicted-arrays['other_future'][validation,14],axis=1)
            value=float(np.mean([error[families[validation]==code].mean() for code in range(3)]));entry['validation_family_macro_FDE3_m']=value
            if value<best:
                best=value;best_epoch=epoch
                torch.save({'model':model.state_dict(),'mean':torch.from_numpy(mean),'scale':torch.from_numpy(scale),'mode':mode,'epoch':epoch,
                            'validation_score_m':value,'config':config,'dataset_sha256':manifest['dataset_sha256']},checkpoint)
        logs.append(entry)
        with (out/'epochs.jsonl').open('a') as file:file.write(json.dumps(entry,allow_nan=False)+'\n')
        atomic(out/'progress.json',{'stage':'training','model':mode,'epoch':epoch,'epochs':config['epochs'],'best_epoch':best_epoch,'best_validation_score_m':None if best_epoch is None else best,'wall_elapsed_s':time.monotonic()-started})
    payload=torch.load(checkpoint,map_location='cpu',weights_only=True);model.load_state_dict(payload['model']);model.eval()
    assert all(parameter.device.type=='cpu' for parameter in model.parameters())
    before=predict(model,arrays['history'][validation[:8]],arrays['ego_future'][validation[:8]],np.ones(8,np.float32),conditional,mean,scale,config['target_scale_m'])
    restored=create(config);restored.load_state_dict(payload['model']);restored.eval()
    after=predict(restored,arrays['history'][validation[:8]],arrays['ego_future'][validation[:8]],np.ones(8,np.float32),conditional,payload['mean'].numpy(),payload['scale'].numpy(),config['target_scale_m'])
    assert np.array_equal(before,after)
    causal=0;h=arrays['history'][validation[:1]];f=arrays['ego_future'][validation[:1]]
    for split in range(1,30):
        other=f.copy();other[:,split:,0]+=7.;other[:,split:,1]=.5
        a=predict(model,h,f,[split*.2],conditional,mean,scale,config['target_scale_m']);b=predict(model,h,other,[split*.2],conditional,mean,scale,config['target_scale_m'])
        assert np.array_equal(a,b);causal+=1
    return model,{'mode':mode,'selected_epoch':best_epoch,'validation_family_macro_FDE3_m':best,'checkpoint_sha256':sha(checkpoint),
                  'initial_parameter_sha256':initial_digest,'selected_parameter_sha256':state_digest(model),'sampling_sha256':sampling.hexdigest(),
                  'parameter_count':sum(parameter.numel() for parameter in model.parameters()),'trained_epochs':len(logs),'checkpoint_roundtrip_exact':True,'causal_prefix_checks':causal}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--manifest',type=Path,required=True)
    parser.add_argument('--dataset',type=Path,required=True);parser.add_argument('--pairs',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(exist_ok=True)
    if any((args.out/name).exists() for name in ['epochs.jsonl','conditional.pt','unconditioned.pt','models_frozen.json','training_summary.json','training_error.json']):
        raise FileExistsError('A fitting run needs fresh model and result files')
    config=read(args.config);manifest=read(args.manifest);pairs=read(args.pairs);started=time.monotonic()
    try:
        torch=configure_cpu(config);assert sha(args.dataset)==manifest['dataset_sha256']==pairs['dataset_sha256']
        assert sha(args.manifest)==pairs['dataset_manifest_sha256'];assert manifest['status']=='passed' and pairs['status']=='passed'
        with np.load(args.dataset,allow_pickle=False) as archive:arrays={key:archive[key] for key in archive.files}
        train=np.flatnonzero(arrays['split']==0);validation=np.flatnonzero(arrays['split']==1);test=np.flatnonzero(arrays['split']==2)
        assert [len(ids) for ids in [train,validation,test]]==[1776,581,536]
        policy=manifest['split_policy_groups'];assert not set(policy['train'])&(set(policy['validation'])|set(policy['test'])) and not set(policy['validation'])&set(policy['test'])
        mean,scale=fit_normalization(arrays['history'][train],arrays['ego_future'][train]);np.savez_compressed(args.out/'normalization.npz',mean=mean,scale=scale)
        atomic(args.out/'runtime.json',{'python':sys.version,'torch':torch.__version__,'numpy':np.__version__,'device':'cpu','cuda_visible_devices':os.environ['CUDA_VISIBLE_DEVICES'],
                                      'CUDA_device_count':torch.cuda.device_count(),'threads':torch.get_num_threads(),'CPU_affinity':sorted(os.sched_getaffinity(0)),
                                      'dataset_sha256':sha(args.dataset),'manifest_sha256':sha(args.manifest),'config_sha256':sha(args.config),'pairs_sha256':sha(args.pairs)})
        models={};receipts=[]
        for mode in config['models']:
            model,receipt=train_one(mode,config,arrays,manifest,args.out,mean,scale,started,torch);models[mode]=model;receipts.append(receipt)
        assert len({record['initial_parameter_sha256'] for record in receipts})==len({record['sampling_sha256'] for record in receipts})==1
        atomic(args.out/'models_frozen.json',{'status':'passed','frozen_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'models':receipts,'test_evaluation_started':False})
        predictions={name:predict_rollout(model,arrays['history'][test],arrays['ego_future'][test],name=='conditional',mean,scale,config['target_scale_m']) for name,model in models.items()}
        predictions.update(baseline_rollouts(arrays['history'][test],arrays['ego_future'][test]));target=arrays['other_future'][test]
        metrics={name:score(prediction,target,test,arrays,manifest) for name,prediction in predictions.items()}
        effects=intervention_effects(predictions,target,test,pairs)
        for receipt in receipts:assert sha(args.out/(receipt['mode']+'.pt'))==receipt['checkpoint_sha256']
        np.savez_compressed(args.out/'test_predictions.npz',test_indices=test,target=target,**predictions)
        atomic(args.out/'evaluation.json',{'status':'passed','dataset_sha256':manifest['dataset_sha256'],'test_windows':len(test),'test_episodes':27,
                                         'conditioning_source':'Executed ego future masked after the query time','metrics':metrics,'intervention_pairs':effects})
        summary={'status':'passed','models':receipts,'test_family_macro_metrics':{name:value['family_macro'] for name,value in metrics.items()},
                 'source_files':{path.name:sha(path) for path in Path(__file__).parent.glob('*.py')},'wall_duration_s':time.monotonic()-started,
                 'dataset_sha256':manifest['dataset_sha256'],'test_predictions_sha256':sha(args.out/'test_predictions.npz'),'normalization_sha256':sha(args.out/'normalization.npz')}
        atomic(args.out/'training_summary.json',summary);atomic(args.out/'progress.json',{'stage':'completed','wall_duration_s':summary['wall_duration_s']})
        print(json.dumps({'status':'passed','models':receipts,'metrics':summary['test_family_macro_metrics'],'wall_s':summary['wall_duration_s']}),flush=True)
    except Exception:
        atomic(args.out/'training_error.json',{'status':'failed','error':traceback.format_exc(),'wall_duration_s':time.monotonic()-started});raise


if __name__=='__main__':main()
