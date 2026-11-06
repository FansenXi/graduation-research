"""Audit observed region recognition and score all unchanged model/baseline forecasts."""
import argparse
from collections import Counter,OrderedDict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save
from causal_baselines import history_positions,simple_baselines,damped_state_prediction
from forecast_events import mode_probabilities,event_probabilities
from forecast_regions import KINDS,prepare_recorded_route,world_region_signals,region_events_for_signals
from region_events import region_transition_candidates
from score_behavior_motion import METHODS,NATIVE

WORKER={}


def legacy_region_query(values,horizon,config):
    times=np.arange(-20,len(values)-20,dtype=np.int64)*100000;bad=~np.isfinite(values)
    rule=dict(boundary_band_m=config['default_boundary_band_m'],minimum_state_support_s=config['default_state_duration_s'],dt_s=.1,time_tolerance_s=config['time_tolerance_s'],max_source_gap_s=config['max_source_gap_s'],maximum_transition_interval_s=config['maximum_transition_interval_s'])
    events,_=region_transition_candidates(times,values,bad,np.zeros(len(times),bool),rule)
    present=False;ambiguous=bool(bad.any());onset=np.full(3,np.nan)
    for event in events:
        lo,hi=event['event_time_lower_us'],event['event_time_upper_us']
        if hi>0 and lo<=round(horizon*1e6):ambiguous=True
        if event['reference_status']=='RULE_SUPPORTED' and lo>0 and hi<=round(horizon*1e6):
            candidate=np.array([event['event_time_us'],lo,hi])/1e6
            if not present or candidate[0]<onset[0]:onset=candidate
            present=True
    if present:ambiguous=False
    return present,ambiguous,onset


def initialize(output,shards,sources,metadata,config,methods,calibration):
    WORKER.update(output=Path(output),shards=shards,sources=sources,metadata=metadata,config=config,methods=methods,calibration=calibration,cache=OrderedDict())


def source_context(code):
    cache=WORKER['cache']
    if code not in cache:
        shard=WORKER['shards'][code];source=WORKER['sources'][shard['clip']];meta=WORKER['metadata'][shard['clip']]
        for path,sha in [(source['region_sidecar_path'],source['region_sidecar_sha256']),(source['geometry_context_path'],source['geometry_context_sha256'])]:
            if digest(Path(path))!=sha:raise ValueError('Frozen region source bytes changed')
        with np.load(source['region_sidecar_path'],allow_pickle=False) as z:labels={k:z[k] for k in ['track_id','timestamp_us','region_event_labels','region_context_coverage']}
        with np.load(source['geometry_context_path'],allow_pickle=False) as z:context={k:z[k] for k in z.files}
        ids=context['track_id'];starts=np.r_[0,np.flatnonzero(ids[1:]!=ids[:-1])+1] if len(ids) else np.empty(0,np.int64)
        spans={int(ids[a]):(a,b) for a,b in zip(starts,np.r_[starts[1:],len(ids)])};cfg=WORKER['config']
        route=prepare_recorded_route(context['ego_xy'],context['ego_yaw_rad'],cfg['ego_length_m'],cfg['ego_width_m'])
        cache[code]=dict(labels=labels,context=context,regions=meta['regions'],route=route,spans=spans)
        while len(cache)>4:cache.popitem(last=False)
    cache.move_to_end(code);return cache[code]


def source_rows(source,track_ids,timestamps):
    at=np.empty(len(track_ids),np.int64);context=source['context']
    for tid in np.unique(track_ids):
        first,last=source['spans'][int(tid)];rows=np.flatnonzero(track_ids==tid);stamp=timestamps[rows]
        selected=np.searchsorted(context['timestamp_us'][first:last],stamp)+first
        if (selected>=last).any() or not np.array_equal(context['timestamp_us'][selected],stamp):raise ValueError('Forecast origin missing from physical source context')
        at[rows]=selected
    return at


def grouped_signals(source,local,at,anchor_us):
    context=source['context'];cfg=WORKER['config'];current=np.column_stack([context['crosswalk_signed_distance_m'][at],context['road_area_signed_distance_m'][at],
        cfg['default_clearance_margin_m']-context['recorded_ego_route_clearance_m'][at],cfg['default_clearance_margin_m']-context['instantaneous_ego_clearance_m'][at]])
    return world_region_signals(local,context['world_xy'][at],context['target_world_yaw_rad'][at],context['target_radius_m'][at],anchor_us,current,context,source['regions'],source['route'],cfg)


def score_chunk(entry):
    path=Path(entry['path']);started=time.time()
    if digest(path)!=entry['sha256']:raise ValueError('Native collected input changed')
    keys=['index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid','target_history','gt','gt_mask']+['trajectories_'+k for k in NATIVE]+['logits_'+k for k in NATIVE]
    with np.load(path,allow_pickle=False) as z:data={key:z[key] for key in keys}
    n=len(data['index']);references=np.full((n,2,3,4),-1,np.int8);coverage=np.zeros((n,3,4),bool);observed=np.full((n,3,4),-2,np.int8)
    p=np.full((n,len(METHODS),3,4),np.nan,np.float32);ambiguous=np.full_like(p,np.nan);mode_coverage=np.zeros_like(p,bool)
    top_onset=np.full((n,len(METHODS),3,4,3),np.nan,np.float32);onset_mean=np.full_like(p,np.nan);mode_bits=np.zeros((n,len(METHODS),3,6),np.uint8)
    predictions=simple_baselines(data['target_history'],80,WORKER['methods']);predictions['damped_causal_state']=damped_state_prediction(data['target_history'],80,WORKER['methods'],WORKER['calibration']);predictions.update({name:data['trajectories_'+name] for name in NATIVE})
    weights={name:mode_probabilities(data['logits_'+name]) if name in NATIVE else np.broadcast_to(np.asarray(WORKER['methods']['multimodal_cv']['probabilities']),(n,6)) if name=='multimodal_cv_6' else np.ones((n,1)) for name in METHODS}
    history=history_positions(data['target_history']);counts=Counter(inputs=n);confusion=np.zeros((2,3,2,4,3,3),np.int64);disagreements=[];skips=Counter()
    for code in np.unique(data['clip_code']):
        rows=np.flatnonzero(data['clip_code']==code);source=source_context(int(code));receipt_rows=data['receipt_row'][rows];labels=source['labels']
        if not np.array_equal(labels['track_id'][receipt_rows],data['track_id'][rows]) or not np.array_equal(labels['timestamp_us'][receipt_rows],data['timestamp_us'][rows]):raise ValueError('Region input and label identity differs')
        references[rows]=labels['region_event_labels'][receipt_rows];coverage[rows]=labels['region_context_coverage'][receipt_rows]&data['input_valid'][rows,None,None]
        at=source_rows(source,data['track_id'][rows],data['timestamp_us'][rows]);maximum=np.max(np.where(coverage[rows].any(axis=2),np.arange(3)[None],-1),axis=1)
        for maximum_h in range(3):
            local_rows=np.flatnonzero(maximum==maximum_h)
            if not len(local_rows):continue
            selected=rows[local_rows];steps=[30,50,80][maximum_h]
            if not (data['gt_mask'][selected,:steps]==1).all():raise ValueError('Observed region query lacks confirmation trajectory')
            joined=np.concatenate([history[selected],data['gt'][selected,:steps]],axis=1)[:,None]
            signals,skip=grouped_signals(source,joined,at[local_rows],data['timestamp_us'][selected]);skips.update({'observed/'+k:v for k,v in skip.items()})
            for h in range(maximum_h+1):
                result=region_events_for_signals(signals,[1,3,6][h],WORKER['config']);need=21+[30,50,80][h]
                for local,row in enumerate(selected):
                    for k in np.flatnonzero(coverage[row,h]):
                        values=signals[local,0,:need,k]
                        if not np.isfinite(values).all():raise ValueError('Known region query has unavailable physical geometry')
                        oracle=legacy_region_query(values,[1,3,6][h],WORKER['config']);counts['source_kernel_queries_checked']+=1
                        if result['present'][local,0,k]!=oracle[0] or result['ambiguous'][local,0,k]!=oracle[1] or not np.allclose(result['onset'][local,0,k],oracle[2],atol=1e-8,rtol=0.,equal_nan=True):counts['source_kernel_mismatches']+=1
                        value=1 if result['present'][local,0,k] else -1 if result['ambiguous'][local,0,k] else 0;observed[row,h,k]=value
                        for s in range(2):confusion[data['role_code'][row],h,s,k,references[row,s,h,k]+1,value+1]+=1
                        if references[row,1,h,k]>=0 and references[row,1,h,k]!=value and len(disagreements)<12:disagreements.append(dict(index=int(data['index'][row]),horizon_s=[1,3,6][h],event_type=KINDS[k],reference=int(references[row,1,h,k]),adapter=value))
        for m,name in enumerate(METHODS):
            future=predictions[name];max_native=1 if future.shape[2]<80 else 2
            usable=np.minimum(maximum,max_native)
            for max_h in range(max_native+1):
                local_rows=np.flatnonzero(usable==max_h)
                if not len(local_rows):continue
                selected=rows[local_rows];steps=[30,50,80][max_h];joined=np.concatenate([np.broadcast_to(history[selected,None],(len(selected),future.shape[1],21,2)),future[selected,:,:steps]],axis=2)
                signals,skip=grouped_signals(source,joined,at[local_rows],data['timestamp_us'][selected]);skips.update({name+'/'+k:v for k,v in skip.items()})
                for h in range(max_h+1):
                    result=region_events_for_signals(signals,[1,3,6][h],WORKER['config']);prob=event_probabilities(result,weights[name][selected]);top=np.argmax(weights[name][selected],axis=1)
                    for k in range(4):
                        valid=coverage[selected,h,k];target=selected[valid]
                        p[target,m,h,k]=prob['probability'][valid,k];ambiguous[target,m,h,k]=prob['boundary_or_unresolved_mass'][valid,k];mode_coverage[target,m,h,k]=result['present'][valid,:,k].any(axis=1)
                        top_onset[target,m,h,k]=result['onset'][np.flatnonzero(valid),top[valid],k]
                        numerator=(np.where(result['present'][:,:,k],result['onset'][:,:,k,0],0.)*weights[name][selected]).sum(axis=1)
                        onset_mean[target,m,h,k]=np.divide(numerator[valid],prob['probability'][valid,k],out=np.full(valid.sum(),np.nan),where=prob['probability'][valid,k]>0)
                    bits=(result['present']*(1<<np.arange(4))[None,None]).sum(axis=2).astype(np.uint8)
                    # Keep source-unavailable event kinds out of the mode indicator bitset.
                    allowed=(coverage[selected,h]*(1<<np.arange(4))[None]).sum(axis=1).astype(np.uint8)
                    mode_bits[selected,m,h,:future.shape[1]]=bits&allowed[:,None]
    for h in range(3):
        for k,kind in enumerate(KINDS):counts[f'context/{[1,3,6][h]}s/{kind}']=int(coverage[:,h,k].sum())
    output=WORKER['output']/'sidecars'/(path.parent.parent.name+'_'+path.stem+'.npz')
    saved={key:data[key] for key in ['index','clip_code','receipt_row','track_id','timestamp_us','role_code','input_valid']};saved.update(reference_event_labels=references,event_context_coverage=coverage,observed_adapter_labels=observed,
        event_probability=p,event_ambiguity_mass=ambiguous,event_mode_coverage=mode_coverage,top1_event_onset_interval_s=top_onset,conditional_mean_event_onset_s=onset_mean,mode_event_bits=mode_bits)
    np.savez_compressed(output,**saved)
    return dict(status='COMPLETE',input_chunk=str(path),input_chunk_sha256=entry['sha256'],output_path=str(output),output_sha256=digest(output),counts=dict(counts),confusion=confusion.tolist(),disagreements=disagreements,static_mode_skips=dict(skips),elapsed_s=time.time()-started)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['collection','benchmark','merged-motion','geometry','geometry-audit','config','methods','calibration','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--workers',type=int,default=4);args=parser.parse_args();started=time.time()
    benchmark=json.loads(args.benchmark.read_text());motion=json.loads((args.merged_motion/'array_manifest.json').read_text());release=json.loads((args.collection/'inputs/release.json').read_text())
    audit=json.loads((args.geometry_audit/'summary.json').read_text());cfg,methods,calibration=(json.loads(p.read_text()) for p in [args.config,args.methods,args.calibration])
    if audit['status']!='COMPLETE' or not audit['source_equivalent_entry_states'] or digest(args.config)!=audit['config_sha256']:raise ValueError('Source-equivalent frozen geometry required')
    if digest(args.benchmark)!=motion['source_protocol']['benchmark_sha256'] or digest(args.methods)!=motion['source_protocol']['method_config_sha256'] or digest(args.calibration)!=motion['source_protocol']['calibration_sha256']:raise ValueError('Motion and region scoring conditions differ')
    if digest(Path(release['registry_path']))!=release['registry_sha256']:raise ValueError('Frozen input registry changed')
    registry=json.loads(Path(release['registry_path']).read_text());shards=[dict(e,offset=release['role_offsets'][e['role']]+e['role_manifest_offset']) for e in registry['shards'] if e['role'] in release['role_offsets'] and e['samples']];shards.sort(key=lambda e:e['offset'])
    source_ref=benchmark['files']['source_shards']
    if digest(Path(source_ref['path']))!=source_ref['sha256']:raise ValueError('Frozen benchmark source index changed')
    sources={e['clip']:e for e in json.loads(Path(source_ref['path']).read_text())['shards']};metadata={};wanted_clips={s['clip'] for s in shards}
    for line in (args.geometry/'clips.jsonl').open():
        row=json.loads(line)
        if row['status']=='COMPLETE' and row['clip'] in wanted_clips:metadata[row['clip']]=row
    entries=[json.loads(line) for rank in range(4) for line in (args.collection/('rank_'+str(rank))/'chunks.jsonl').open()]
    args.output.mkdir(parents=True,exist_ok=False);(args.output/'sidecars').mkdir()
    save(args.output/'protocol.json',dict(event_family='environment',event_types=KINDS,methods=METHODS,input_count=motion['inputs'],linked_motion_arrays=str(args.merged_motion/'array_manifest.json'),linked_motion_arrays_sha256=digest(args.merged_motion/'array_manifest.json'),
        benchmark_sha256=digest(args.benchmark),geometry_config_sha256=digest(args.config),geometry_audit_sha256=digest(args.geometry_audit/'summary.json'),method_config_sha256=digest(args.methods),calibration_sha256=digest(args.calibration),native_event_horizons=motion['source_protocol']['native_event_horizons'],
        geometry=cfg,future_context_s=2,source_kernel_parity_scope='Every source-covered observed region query',training_enabled=False,physical_gpus=[]))
    counts=Counter();confusion=np.zeros((2,3,2,4,3,3),np.int64);skips=Counter();examples=[]
    with (args.output/'chunks.jsonl').open('x') as out,ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(str(args.output),shards,sources,metadata,cfg,methods,calibration)) as pool:
        for n,row in enumerate(pool.map(score_chunk,entries,chunksize=1),1):
            counts.update(row['counts']);confusion+=np.asarray(row['confusion']);skips.update(row['static_mode_skips']);examples.extend(row['disagreements'])
            out.write(json.dumps({k:v for k,v in row.items() if k not in ['confusion','disagreements']})+'\n')
            if n%4==0 or n==len(entries):out.flush();save(args.output/'status.json',dict(status='RUNNING',completed_chunks=n,expected_chunks=len(entries),counts=dict(counts),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[]))
    complete=counts['inputs']==motion['inputs'] and not counts['source_kernel_mismatches'];save(args.output/'observed_adapter_disagreements.json',examples)
    result=dict(status='COMPLETE' if complete else 'FAILED',counts=dict(counts),chunks=len(entries),event_types=KINDS,confusion=confusion.tolist(),
        confusion_axes=dict(source_role=['development','reserved_test'],horizon_s=[1,3,6],quality_scope=['all_automatic','multi_frame_supported'],event_type=KINDS,reference_label=[-1,0,1],adapter_label=[-1,0,1]),
        source_kernel_parity_passed=not counts['source_kernel_mismatches'],static_mode_skips=dict(skips),elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);save(args.output/'status.json',result)
    if not complete:raise RuntimeError('Region full-cohort scoring or source/kernel parity failed')
    print(json.dumps(dict(status=result['status'],counts=dict(counts),elapsed_s=result['elapsed_s'])))


if __name__=='__main__':main()
