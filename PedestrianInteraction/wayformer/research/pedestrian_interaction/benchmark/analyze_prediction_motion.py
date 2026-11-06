"""Measure complete frozen-forecast motion, top1 selection and oracle movement."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
from causal_baselines import simple_baselines, damped_state_prediction, history_positions, position_history_statistics
from forecast_events import mode_probabilities
from score_behavior_motion import NATIVE, trajectory_errors
from event_metrics import event_macro_weights
import summarize_motion_scores as summary

WORKER={}


def motion_features(trajectories, probabilities, gt):
    """Path length and endpoint distance for selected and ADE-oracle modes at 1/3/6s."""
    trajectories,gt=np.asarray(trajectories,float),np.asarray(gt,float)
    top=np.asarray(probabilities).argmax(axis=1);n=len(gt);out=np.empty((n,3,4));truth=np.empty((n,3,2))
    path=np.cumsum(np.linalg.norm(np.diff(np.concatenate([np.zeros((*trajectories.shape[:2],1,2)),trajectories],axis=2),axis=2),axis=-1),axis=2)
    gt_path=np.cumsum(np.linalg.norm(np.diff(np.concatenate([np.zeros((n,1,2)),gt],axis=1),axis=1),axis=-1),axis=1)
    error=np.linalg.norm(trajectories[:,:,:60]-gt[:,None,:60],axis=-1)
    rows=np.arange(n)
    for h,steps in enumerate([10,30,60]):
        oracle=error[:,:,:steps].mean(axis=2).argmin(axis=1)
        out[:,h]=np.column_stack([path[rows,top,steps-1],np.linalg.norm(trajectories[rows,top,steps-1],axis=-1),
                                 path[rows,oracle,steps-1],np.linalg.norm(trajectories[rows,oracle,steps-1],axis=-1)])
        truth[:,h]=np.column_stack([gt_path[:,steps-1],np.linalg.norm(gt[:,steps-1],axis=-1)])
    return out,truth


def initialize(protocol, arrays):
    WORKER.update(protocol=protocol,data={key:np.load(ref['path'],mmap_mode='r',allow_pickle=False) for key,ref in arrays.items()})


def inspect_chunk(entry):
    if digest(Path(entry['path']))!=entry['sha256']:raise ValueError('Collected prediction bytes changed')
    keys=['index','clip_code','track_id','timestamp_us','target_history','gt','gt_mask',*['trajectories_'+m for m in NATIVE],*['logits_'+m for m in NATIVE]]
    with np.load(entry['path'],allow_pickle=False) as z:raw={key:z[key] for key in keys}
    ix=raw['index'];data=WORKER['data'];p=WORKER['protocol'];config=p['method_config']
    for key in ['index','clip_code','track_id','timestamp_us']:
        if not np.array_equal(raw[key],data[key][ix]):raise ValueError('Forecast identity differs')
    predictions=simple_baselines(raw['target_history'],80,config)
    predictions['damped_causal_state']=damped_state_prediction(raw['target_history'],80,config,p['calibration'])
    predictions.update({m:raw['trajectories_'+m] for m in NATIVE})
    eligible=np.asarray(data['trajectory_eligible'][ix]);features=np.full((len(ix),len(p['methods']),3,4),np.nan,np.float32)
    for m,name in enumerate(p['methods']):
        weights=mode_probabilities(raw['logits_'+name]) if name in NATIVE else np.broadcast_to(config['multimodal_cv']['probabilities'],(len(ix),6)) if name=='multimodal_cv_6' else np.ones((len(ix),1))
        computed=trajectory_errors(predictions[name],weights,raw['gt'],eligible)
        if not np.allclose(computed,data['trajectory_metrics'][ix,m],atol=1e-6,rtol=1e-6,equal_nan=True):raise ValueError('Forecast score reconstruction differs')
        values,truth=motion_features(predictions[name],weights,raw['gt']);values[~eligible]=np.nan;features[:,m]=values
    truth[~eligible]=np.nan
    history_speed=position_history_statistics(history_positions(raw['target_history']))['speed']
    return ix,features,truth.astype(np.float32),history_speed.astype(np.float32),entry['path']


def describe(values,truth,errors,baseline_errors,weights,horizon,low,moving):
    weights=np.asarray(weights,float);weights/=weights.sum()
    pred_low=values[:,0]/horizon<low;gt_moving=truth[:,1]/horizon>=moving
    oracle_moving=values[:,2]/horizon>=moving;subset=pred_low&gt_moving
    def conditional(x,mask):return float(np.average(x[mask],weights=weights[mask])) if mask.any() else None
    return dict(mean_top1_path_speed_mps=float(weights@(values[:,0]/horizon)),
                mean_top1_endpoint_speed_mps=float(weights@(values[:,1]/horizon)),
                mean_observed_path_speed_mps=float(weights@(truth[:,0]/horizon)),
                mean_observed_endpoint_speed_mps=float(weights@(truth[:,1]/horizon)),
                top1_low_path_speed_fraction=float(weights@pred_low),observed_moving_endpoint_fraction=float(weights@gt_moving),
                top1_low_and_observed_moving_fraction=float(weights@subset),
                top1_low_fraction_given_observed_moving=conditional(pred_low,gt_moving),
                oracle_moving_fraction_given_selected_low_and_observed_moving=conditional(oracle_moving,subset),
                mean_top1_ADE_m=float(weights@errors),
                low_selection_subset_ADE_delta_to_CV_m=conditional(errors-baseline_errors,subset))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['merged','collection','benchmark','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--workers',type=int,default=4);args=parser.parse_args();started=time.time()
    manifest=json.loads((args.merged/'array_manifest.json').read_text());released=json.loads((args.merged/'summary.json').read_text())
    if released['status']!='COMPLETE' or digest(args.merged/'array_manifest.json')!=released['array_manifest_sha256']:raise ValueError('Frozen array release changed')
    data={}
    for key,ref in manifest['arrays'].items():
        if digest(Path(ref['path']))!=ref['sha256']:raise ValueError('Frozen scores changed: '+key)
        data[key]=np.load(ref['path'],mmap_mode='r',allow_pickle=False)
    benchmark=json.loads(args.benchmark.read_text())
    if digest(args.benchmark)!=manifest['source_protocol']['benchmark_sha256']:raise ValueError('Benchmark changed')
    shards,codes,events,associations,coverage=summary.load_sources(args.collection,benchmark,data)
    entries=[json.loads(line) for path in sorted(args.collection.glob('rank_*/chunks.jsonl')) for line in path.open()]
    n=len(data['index']);methods=manifest['methods'];base=methods.index('history_fit_cv_1s');args.output.mkdir(parents=True,exist_ok=False);(args.output/'arrays').mkdir()
    features=np.lib.format.open_memmap(args.output/'arrays/forecast_motion.npy',mode='w+',dtype=np.float32,shape=(n,len(methods),3,4))
    truth=np.lib.format.open_memmap(args.output/'arrays/observed_motion.npy',mode='w+',dtype=np.float32,shape=(n,3,2))
    history_speed=np.lib.format.open_memmap(args.output/'arrays/history_speed.npy',mode='w+',dtype=np.float32,shape=(n,));seen=np.zeros(n,bool)
    save(args.output/'protocol.json',dict(benchmark_sha256=digest(args.benchmark),merged_manifest_sha256=digest(args.merged/'array_manifest.json'),
         feature_names=['top1_path_m','top1_endpoint_m','ADE_oracle_path_m','ADE_oracle_endpoint_m'],observed_feature_names=['path_m','endpoint_m'],
         selected_low_motion='Predicted path length / horizon < formal low-speed threshold',observed_moving='Recorded endpoint distance / horizon >= formal moving threshold',
         optimizer_steps=0,training_enabled=False,physical_gpus=[]))
    with (args.output/'chunks.jsonl').open('x') as log,ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(manifest['source_protocol'],manifest['arrays'])) as pool:
        for j,(ix,v,t,h,path) in enumerate(pool.map(inspect_chunk,entries),1):
            if seen[ix].any() or len(np.unique(ix))!=len(ix):raise ValueError('Repeated prediction index')
            seen[ix]=True;features[ix]=v;truth[ix]=t;history_speed[ix]=h
            log.write(json.dumps(dict(path=path,inputs=len(ix),score_vectors_verified=int(data['trajectory_eligible'][ix].sum())*len(methods)))+'\n')
            if j%8==0 or j==len(entries):
                log.flush();save(args.output/'status.json',dict(status='RUNNING',completed_chunks=j,expected_chunks=len(entries),inputs=int(seen.sum()),elapsed_s=time.time()-started))
    if not seen.all():raise ValueError('Full natural cohort not covered')
    for a in [features,truth,history_speed]:a.flush()
    config=manifest['source_protocol']['method_config'];low=config['state_rule']['low_motion_speed_upper_mps'];moving=config['state_rule']['direction_min_speed_mps']
    natural=[];event_rows=[]
    for role,role_name in enumerate(summary.ROLES):
        for h,horizon in enumerate([1,3,6]):
            ix=np.flatnonzero((data['role_code']==role)&data['trajectory_eligible'][:,h])
            for m,name in enumerate(methods):natural.append(dict(source_role=role_name,horizon_s=horizon,method=name,windows=len(ix),**describe(features[ix,m,h],truth[ix,h],data['trajectory_metrics'][ix,m,h,0],data['trajectory_metrics'][ix,base,h,0],np.ones(len(ix)),horizon,low,moving)))
    for role_name in summary.ROLES:
        for s,scope in enumerate(summary.SCOPES):
            for h,horizon in enumerate([1,3,6]):
                eligible=[r for r in associations if r['source_role']==role_name and (not s or r['quality_stratum']==scope) and r['event_inside_query'][h] and r['trajectory_eligible'][h]]
                for kind in [*summary.KINDS,'all_classes']:
                    rows=[r for r in eligible if kind=='all_classes' or r['event_type']==kind]
                    if not rows:continue
                    ix=np.array([r['index'] for r in rows]);w=event_macro_weights([r['event_id'] for r in rows],[r['event_type'] for r in rows])
                    for m,name in enumerate(methods):event_rows.append(dict(source_role=role_name,quality_scope=scope,horizon_s=horizon,event_type=kind,method=name,associations=len(rows),events=len({r['event_id'] for r in rows}),**describe(features[ix,m,h],truth[ix,h],data['trajectory_metrics'][ix,m,h,0],data['trajectory_metrics'][ix,base,h,0],w,horizon,low,moving)))
    save(args.output/'natural_motion.json',natural);save(args.output/'event_motion.json',event_rows)
    save(args.output/'array_manifest.json',{name:dict(path=str(args.output/'arrays'/name),sha256=digest(args.output/'arrays'/name)) for name in ['forecast_motion.npy','observed_motion.npy','history_speed.npy']})
    result=dict(status='COMPLETE',inputs=n,chunks=len(entries),score_vectors_reconstructed=int(data['trajectory_eligible'].sum())*len(methods),natural_rows=len(natural),event_rows=len(event_rows),elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
