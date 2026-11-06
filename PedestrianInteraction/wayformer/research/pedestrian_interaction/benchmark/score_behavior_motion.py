"""Score all frozen inputs with causal baselines and unchanged native model modes."""
import argparse
from collections import Counter,OrderedDict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save
from causal_baselines import simple_baselines,damped_state_prediction
from forecast_events import motion_events_for_modes,mode_probabilities,event_probabilities

WORKER={}
NATIVE=('vehicle_v3_2s_6p5s','bicycle_1s_epoch54','vehicle_1s_epoch162')
METHODS=('stationary','history_fit_cv_1s','recorded_velocity_cv','multimodal_cv_6','damped_causal_state',*NATIVE)


def initialize(output,shards,methods,calibration,rules):
    WORKER.update(output=Path(output),shards=shards,methods=methods,calibration=calibration,rules=rules,cache=OrderedDict())


def motion_source(code):
    cache=WORKER['cache']
    if code not in cache:
        entry=WORKER['shards'][code]
        if digest(Path(entry['sidecar_path']))!=entry['sidecar_sha256']:raise ValueError('Source behavior labels changed')
        with np.load(entry['sidecar_path'],allow_pickle=False) as z:
            cache[code]={k:z[k] for k in ['track_id','timestamp_us','trajectory_eligible','event_context_coverage','event_labels']}
        while len(cache)>8:cache.popitem(last=False)
    cache.move_to_end(code);return cache[code]


def trajectory_errors(trajectories,probabilities,gt,eligible):
    trajectories=np.asarray(trajectories,np.float64);gt=np.asarray(gt,np.float64);n=len(gt)
    error=np.linalg.norm(trajectories[:,:,:60]-gt[:,None,:60],axis=-1);top=np.argmax(probabilities,axis=1);rows=np.arange(n)
    result=np.full((n,3,4),np.nan,np.float32)
    for h,steps in enumerate([10,30,60]):
        ade=error[:,:,:steps].mean(axis=2);fde=error[:,:,steps-1]
        values=np.stack([ade[rows,top],fde[rows,top],ade.min(axis=1),fde.min(axis=1)],axis=1)
        if not np.isfinite(values[eligible[:,h]]).all():raise ValueError('Nonfinite eligible trajectory metric')
        result[eligible[:,h],h]=values[eligible[:,h]]
    return result


def score_chunk(entry):
    started=time.time();path=Path(entry['path'])
    if digest(path)!=entry['sha256']:raise ValueError('Collected model outputs changed')
    keys=['index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid','target_history','gt','gt_mask']
    keys += ['trajectories_'+name for name in NATIVE]+['logits_'+name for name in NATIVE]
    with np.load(path,allow_pickle=False) as z:data={key:z[key] for key in keys}
    n=len(data['index']);eligible=np.zeros((n,3),bool);event_coverage=np.zeros((n,3),bool);reference=np.full((n,2,3,4),-1,np.int8)
    for code in np.unique(data['clip_code']):
        selected=np.flatnonzero(data['clip_code']==code);rows=data['receipt_row'][selected];source=motion_source(int(code))
        if not np.array_equal(source['track_id'][rows],data['track_id'][selected]) or not np.array_equal(source['timestamp_us'][rows],data['timestamp_us'][selected]):raise ValueError('Scoring input/source identity differs')
        eligible[selected]=source['trajectory_eligible'][rows];event_coverage[selected]=source['event_context_coverage'][rows];reference[selected]=source['event_labels'][rows]
    eligible &= data['input_valid'][:,None];event_coverage &= data['input_valid'][:,None]
    if digest(Path(entry['adapter_path']))!=entry['adapter_sha256']:raise ValueError('Observed-adapter audit output changed')
    with np.load(entry['adapter_path'],allow_pickle=False) as z:
        if not np.array_equal(z['index'],data['index']):raise ValueError('Observed-adapter input alignment differs')
        observed_adapter=z['adapter_labels']
    predictions=simple_baselines(data['target_history'],80,WORKER['methods'])
    predictions['damped_causal_state']=damped_state_prediction(data['target_history'],80,WORKER['methods'],WORKER['calibration'])
    predictions.update({name:data['trajectories_'+name] for name in NATIVE})
    metrics=np.full((n,len(METHODS),3,4),np.nan,np.float32);probability=np.full_like(metrics,np.nan);ambiguity=np.full_like(metrics,np.nan)
    coverage=np.zeros((n,len(METHODS),3,4),bool);top_onset=np.full((n,len(METHODS),3,4,3),np.nan,np.float32)
    onset_mean=np.full((n,len(METHODS),3,4),np.nan,np.float32);mode_bits=np.zeros((n,len(METHODS),3,6),np.uint8)
    weights_saved=np.zeros((n,len(METHODS),6),np.float32);counts=Counter(inputs=n,invalid_inputs=int((~data['input_valid']).sum()));timings={}
    for h in range(3):counts['trajectory_'+str([1,3,6][h])+'s']=int(eligible[:,h].sum())
    for m,name in enumerate(METHODS):
        method_start=time.time();trajectories=predictions[name];k=trajectories.shape[1]
        if name in NATIVE:weights=mode_probabilities(data['logits_'+name])
        elif name=='multimodal_cv_6':weights=np.broadcast_to(np.asarray(WORKER['methods']['multimodal_cv']['probabilities']),(n,k))
        else:weights=np.ones((n,k))
        if k>6 or not np.isfinite(trajectories).all() or not np.isfinite(weights).all() or not np.allclose(weights.sum(axis=1),1.):raise ValueError('Invalid common-budget method output')
        weights_saved[:,m,:k]=weights;metrics[:,m]=trajectory_errors(trajectories,weights,data['gt'],eligible)
        for h,horizon in enumerate([1.,3.,6.]):
            if trajectories.shape[2]<round((horizon+2)*10):continue
            rows=np.flatnonzero(event_coverage[:,h])
            if not len(rows):continue
            result=motion_events_for_modes(data['target_history'][rows],trajectories[rows],horizon,WORKER['rules'])
            p=event_probabilities(result,weights[rows]);probability[rows,m,h]=p['probability'];ambiguity[rows,m,h]=p['boundary_or_unresolved_mass']
            coverage[rows,m,h]=result['present'].any(axis=1);top=np.argmax(weights[rows],axis=1)
            top_onset[rows,m,h]=result['onset'][np.arange(len(rows)),top]
            numerator=(np.where(result['present'],result['onset'][:,:,:,0],0.)*weights[rows,:,None]).sum(axis=1)
            onset_mean[rows,m,h]=np.divide(numerator,p['probability'],out=np.full_like(numerator,np.nan),where=p['probability']>0)
            mode_bits[rows,m,h,:k]=(result['present']*(1<<np.arange(4))[None,None]).sum(axis=2).astype(np.uint8)
            counts[name+'/event_'+str(int(horizon))+'s']=len(rows)
        timings[name]=time.time()-method_start
    tag=path.parent.parent.name+'_'+path.stem;output=WORKER['output']/'sidecars'/(tag+'.npz')
    saved={key:data[key] for key in ['index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid']}
    saved.update(trajectory_eligible=eligible,event_context_coverage=event_coverage,reference_event_labels=reference,observed_adapter_labels=observed_adapter,
        trajectory_metrics=metrics,event_probability=probability,event_ambiguity_mass=ambiguity,event_mode_coverage=coverage,
        top1_event_onset_interval_s=top_onset,conditional_mean_event_onset_s=onset_mean,mode_event_bits=mode_bits,mode_probabilities=weights_saved)
    np.savez_compressed(output,**saved)
    return dict(status='COMPLETE',input_chunk=str(path),input_chunk_sha256=entry['sha256'],output_path=str(output),output_sha256=digest(output),
                counts=dict(counts),method_elapsed_s=timings,elapsed_s=time.time()-started)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['collection','prediction-audit','benchmark','adapter-audit','adapter-diagnosis','methods','calibration','rules','output']:
        parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--workers',type=int,default=4);args=parser.parse_args();started=time.time()
    release=json.loads((args.collection/'inputs/release.json').read_text());benchmark=json.loads(args.benchmark.read_text())
    pred_audit=json.loads((args.prediction_audit/'summary.json').read_text());adapter=json.loads((args.adapter_audit/'summary.json').read_text());diagnosis=json.loads((args.adapter_diagnosis/'summary.json').read_text())
    methods,calibration,rules=(json.loads(p.read_text()) for p in [args.methods,args.calibration,args.rules])
    if any(d['status']!='COMPLETE' for d in [pred_audit,adapter,diagnosis]) or not pred_audit['weights_unchanged'] or not adapter['kernel_source_parity_passed']:raise ValueError('Complete frozen prediction and adapter validation required')
    if diagnosis['comparisons']['full_source_matches_reference']!=diagnosis['counts']['disagreement_class_queries']:raise ValueError('Unexplained reference reconstruction mismatch')
    if digest(args.methods)!=calibration['config_sha256'] or calibration['held_out_contexts_opened'] or calibration['status']!='FROZEN_FOR_BENCHMARK':raise ValueError('Rule calibration/source configuration differs')
    if digest(args.rules)!=benchmark['components']['motion_rules']['sha256'] or benchmark['status']!='FROZEN_FOR_BENCHMARK':raise ValueError('Motion benchmark changed')
    if digest(Path(release['registry_path']))!=release['registry_sha256'] or digest(args.collection/'inputs/release.json')!=pred_audit['release_sha256']:raise ValueError('Collected input release changed')
    registry=json.loads(Path(release['registry_path']).read_text());shards=[dict(e,offset=release['role_offsets'][e['role']]+e['role_manifest_offset']) for e in registry['shards'] if e['role'] in release['role_offsets'] and e['samples']];shards.sort(key=lambda e:e['offset'])
    audited={json.loads(line)['input_chunk']:json.loads(line) for line in (args.adapter_audit/'chunks.jsonl').open()};entries=[]
    for rank in range(4):
        for line in (args.collection/('rank_'+str(rank))/'chunks.jsonl').open():
            e=json.loads(line);a=audited[e['path']];entries.append(dict(e,adapter_path=a['output_path'],adapter_sha256=a['output_sha256']))
    if len(entries)!=pred_audit['chunks']:raise ValueError('Incomplete collected prediction chunk ledger')
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'sidecars').mkdir()
    protocol=dict(status='FROZEN_BEFORE_SCORING',benchmark_path=str(args.benchmark),benchmark_sha256=digest(args.benchmark),methods=METHODS,
        method_config=methods,method_config_sha256=digest(args.methods),calibration=calibration,calibration_sha256=digest(args.calibration),
        rule_sha256=digest(args.rules),adapter_audit_sha256=digest(args.adapter_audit/'summary.json'),adapter_diagnosis_sha256=digest(args.adapter_diagnosis/'summary.json'),
        primary_reference='Complete frozen physical-time labels for both quality scopes',
        diagnostic_stratum='Additional observed-adapter-consistent stratum; preserve primary full-cohort results',
        trajectory_metrics=['top1_ADE_m','top1_FDE_m','min6_ADE_m','min6_FDE_m'],event_types=['start','stop','turn','reverse'],horizon_s=[1,3,6],
        mode_bits='Bit 0/1/2/3 = complete start/stop/turn/reverse event in mode',future_context_s=2,
        onset='Top1 complete-event representative/lower/upper; conditional mean time averages complete-event modes only',
        native_event_horizons=dict(vehicle_v3_2s_6p5s=[1,3],bicycle_1s_epoch54=[1,3,6],vehicle_1s_epoch162=[1,3,6]),
        input_count=pred_audit['counts']['total'],source_roles=pred_audit['role_counts'],optimizer_steps=0,training_enabled=False,physical_gpus=[])
    save(args.output/'protocol.json',protocol);counts=Counter();times=Counter()
    with (args.output/'chunks.jsonl').open('x') as out,ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(str(args.output),shards,methods,calibration,rules)) as pool:
        for n,row in enumerate(pool.map(score_chunk,entries,chunksize=1),1):
            counts.update(row['counts']);times.update(row['method_elapsed_s']);out.write(json.dumps(row)+'\n')
            if n%4==0 or n==len(entries):out.flush();save(args.output/'status.json',dict(status='RUNNING',completed_chunks=n,expected_chunks=len(entries),counts=dict(counts),method_elapsed_s=dict(times),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[]))
    complete=counts['inputs']==pred_audit['counts']['total'];result=dict(status='COMPLETE' if complete else 'FAILED',counts=dict(counts),chunks=len(entries),methods=METHODS,
        method_elapsed_s=dict(times),protocol_sha256=digest(args.output/'protocol.json'),elapsed_s=time.time()-started,optimizer_steps=0,training_enabled=False,physical_gpus=[])
    save(args.output/'summary.json',result);save(args.output/'status.json',result)
    if not complete:raise RuntimeError('Incomplete full-cohort behavior scoring')
    print(json.dumps(result))


if __name__=='__main__':main()
