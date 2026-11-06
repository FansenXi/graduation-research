"""Score a frozen two-bank timing ablation over the complete released natural cohort."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save
from score_behavior_motion import trajectory_errors
from forecast_events import motion_events_for_modes,event_probabilities
from timed_transition_bank import transition_bank

METHODS=('immediate_transition_6','delayed_transition_6')
WORKER={}


def initialize(output,arrays,policy,rules,parent_methods):
    WORKER.update(output=Path(output),data={key:np.load(ref['path'],mmap_mode='r',allow_pickle=False) for key,ref in arrays.items()},policy=policy,rules=rules,cv=parent_methods.index('history_fit_cv_1s'))


def score_chunk(entry):
    started=time.time();path=Path(entry['path'])
    if digest(path)!=entry['sha256']:raise ValueError('Frozen collected input bytes changed')
    with np.load(path,allow_pickle=False) as z:raw={key:z[key] for key in ['index','clip_code','track_id','timestamp_us','target_history','gt']}
    ix=raw['index'];data=WORKER['data'];n=len(ix)
    for key in ['index','clip_code','track_id','timestamp_us']:
        if not np.array_equal(raw[key],data[key][ix]):raise ValueError('Frozen source identity differs')
    eligible=data['trajectory_eligible'][ix];context=data['event_context_coverage'][ix]
    metrics=np.full((n,2,3,4),np.nan,np.float32);probability=np.full_like(metrics,np.nan);ambiguity=np.full_like(metrics,np.nan)
    coverage=np.zeros(metrics.shape,bool);top_onset=np.full((n,2,3,4,3),np.nan,np.float32);onset_mean=np.full_like(metrics,np.nan);bits=np.zeros((n,2,3,6),np.uint8)
    weights=np.broadcast_to(np.asarray(WORKER['policy']['probabilities']),(n,6));counts=Counter(inputs=n,top1_CV_vectors_verified=0)
    for m,name in enumerate(METHODS):
        trajectories=transition_bank(raw['target_history'],80,WORKER['policy'],delayed=bool(m))
        metrics[:,m]=trajectory_errors(trajectories,weights,raw['gt'],eligible)
        if not np.allclose(metrics[:,m,:,:2],data['trajectory_metrics'][ix,WORKER['cv'],:,:2],atol=1e-6,rtol=1e-6,equal_nan=True):raise ValueError('Unchanged mode zero no longer matches CV')
        counts['top1_CV_vectors_verified']+=int(eligible.sum())
        for h,horizon in enumerate([1.,3.,6.]):
            rows=np.flatnonzero(context[:,h])
            if not len(rows):continue
            result=motion_events_for_modes(raw['target_history'][rows],trajectories[rows],horizon,WORKER['rules'])
            mass=event_probabilities(result,weights[rows]);probability[rows,m,h]=mass['probability'];ambiguity[rows,m,h]=mass['boundary_or_unresolved_mass'];coverage[rows,m,h]=result['present'].any(axis=1)
            top_onset[rows,m,h]=result['onset'][:,0]
            numerator=(np.where(result['present'],result['onset'][:,:,:,0],0)*weights[rows,:,None]).sum(axis=1)
            onset_mean[rows,m,h]=np.divide(numerator,mass['probability'],out=np.full_like(numerator,np.nan),where=mass['probability']>0)
            bits[rows,m,h]=(result['present']*(1<<np.arange(4))[None,None]).sum(axis=2).astype(np.uint8)
    saved={key:data[key][ix] for key in ['index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid','trajectory_eligible','event_context_coverage','reference_event_labels','observed_adapter_labels']}
    saved.update(trajectory_metrics=metrics,event_probability=probability,event_ambiguity_mass=ambiguity,event_mode_coverage=coverage,top1_event_onset_interval_s=top_onset,conditional_mean_event_onset_s=onset_mean,mode_event_bits=bits,mode_probabilities=np.broadcast_to(weights[:,None],(n,2,6)).astype(np.float32))
    out=WORKER['output']/'sidecars'/(path.parent.parent.name+'_'+path.stem+'.npz');np.savez_compressed(out,**saved)
    return dict(input_chunk=str(path),input_chunk_sha256=entry['sha256'],output_path=str(out),output_sha256=digest(out),counts=dict(counts),elapsed_s=time.time()-started)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['merged','collection','benchmark','bank-policy','rules','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--workers',type=int,default=4);args=parser.parse_args();started=time.time()
    manifest=json.loads((args.merged/'array_manifest.json').read_text());summary=json.loads((args.merged/'summary.json').read_text());benchmark=json.loads(args.benchmark.read_text());policy=json.loads(args.bank_policy.read_text());rules=json.loads(args.rules.read_text())
    if summary['status']!='COMPLETE' or digest(args.merged/'array_manifest.json')!=summary['array_manifest_sha256']:raise ValueError('Parent array release incomplete')
    for ref in manifest['arrays'].values():
        if digest(Path(ref['path']))!=ref['sha256']:raise ValueError('Parent score bytes changed')
    if digest(args.benchmark)!=manifest['source_protocol']['benchmark_sha256'] or digest(args.rules)!=benchmark['components']['motion_rules']['sha256']:raise ValueError('Frozen benchmark/rules changed')
    source=policy['start_speed_source']
    if digest(Path(source['path']))!=source['sha256']:raise ValueError('Calibration summary changed')
    calibration=json.loads(Path(source['path']).read_text())
    if calibration['held_out_contexts_opened'] or calibration['moving_absolute_quantiles']['speed'][2]!=policy['start_speed_mps']:raise ValueError('Start speed lacks calibration-only binding')
    entries=[json.loads(line) for path in sorted(args.collection.glob('rank_*/chunks.jsonl')) for line in path.open()]
    if len(entries)!=summary['chunks']:raise ValueError('Collected chunk ledger incomplete')
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'sidecars').mkdir()
    protocol=dict(status='FROZEN_BEFORE_SCORING',benchmark_path=str(args.benchmark),benchmark_sha256=digest(args.benchmark),methods=METHODS,method_config=policy,method_config_sha256=digest(args.bank_policy),rule_sha256=digest(args.rules),
                  parent_motion_manifest=str(args.merged/'array_manifest.json'),parent_motion_manifest_sha256=digest(args.merged/'array_manifest.json'),
                  trajectory_metrics=['top1_ADE_m','top1_FDE_m','min6_ADE_m','min6_FDE_m'],event_types=['start','stop','turn','reverse'],horizon_s=[1,3,6],future_context_s=2,native_event_horizons={},input_count=manifest['inputs'],source_roles=manifest['source_protocol']['source_roles'],
                  experiment_role=policy['experiment_role'],comparison=policy['comparison'],optimizer_steps=0,training_enabled=False,physical_gpus=[])
    save(args.output/'protocol.json',protocol);counts=Counter()
    with (args.output/'chunks.jsonl').open('x') as out,ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(str(args.output),manifest['arrays'],policy,rules,manifest['methods'])) as pool:
        for n,row in enumerate(pool.map(score_chunk,entries),1):
            counts.update(row['counts']);out.write(json.dumps(row)+'\n')
            if n%8==0 or n==len(entries):out.flush();save(args.output/'status.json',dict(status='RUNNING',completed_chunks=n,expected_chunks=len(entries),counts=dict(counts),elapsed_s=time.time()-started))
    if counts['inputs']!=manifest['inputs']:raise ValueError('Full natural cohort not scored')
    result=dict(status='COMPLETE',counts=dict(counts),chunks=len(entries),methods=METHODS,protocol_sha256=digest(args.output/'protocol.json'),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[])
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
