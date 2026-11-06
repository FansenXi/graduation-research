"""Aggregate the complete motion benchmark with frozen development warning thresholds."""
import argparse
from collections import Counter,defaultdict
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save
from event_metrics import binary_scores,reliability,event_macro_weights,sustained_warning
from temporal_thresholds import false_episode_curve,sustained_strength,choose_episode_threshold,temporal_stability

KINDS=('start','stop','turn','reverse');ROLES=('development','reserved_test');SCOPES=('all_automatic','multi_frame_supported')


def weighted_mean(values,weights):
    values,weights=np.asarray(values,float),np.asarray(weights,float)
    if not len(values) or not weights.sum():return None
    return (values*weights.reshape((-1,)+(1,)*(values.ndim-1))).sum(axis=0)/weights.sum()


def event_series(event,data,series_by_track,clip_codes,h,m,scope,k):
    code=clip_codes.get(event['clip']);indexes=series_by_track.get((code,event['track_id']),np.empty(0,np.int64))
    lower=max(event['event_time_lower_us']-3000000,event['event_time_upper_us']-round(h*1e6));upper=event['event_time_lower_us']
    t=data['timestamp_us'][indexes];indexes=indexes[(t>=lower)&(t<upper)]
    if not len(indexes):return np.empty(0,np.int64),np.empty(0,float)
    horizon=[1,3,6].index(h);p=data['event_probability'][indexes,m,horizon,k]
    known=(data['reference_event_labels'][indexes,scope,horizon,k]==1)&np.isfinite(p)
    return np.asarray(data['timestamp_us'][indexes[known]]),np.asarray(p[known],float)


def warning_outcome(events,data,series_by_track,clip_codes,h,m,scope,k,decision,policy):
    detected=[];covered=observable=0;event_records=[]
    for event in events:
        t,p=event_series(event,data,series_by_track,clip_codes,h,m,scope,k);covered+=bool(len(t))
        strength=sustained_strength(t,p,policy['sustain_s'],policy['max_gap_s']);observable+=strength is not None
        warning=sustained_warning(t,p,event['event_time_lower_us'],event['event_time_upper_us'],decision['threshold'],policy['sustain_s'],policy['max_gap_s']) if decision['enabled'] else dict(detected=False,run_start_us=None,confirmed_at_us=None,lead_lower_s=None,lead_upper_s=None)
        if warning['detected']:detected.append(warning)
        event_records.append(dict(event_id=event['event_id'],source_group=event['source_group'],covered_anchors=len(t),observable=strength is not None,**warning))
    return dict(events=len(events),covered_events=covered,observable_events=observable,detected_events=len(detected),
        observable_event_recall=len(detected)/observable if observable else None,
        all_reference_event_recall=len(detected)/len(events) if events else None,
        mean_confirmed_lead_lower_s=float(np.mean([d['lead_lower_s'] for d in detected])) if detected else None,
        mean_confirmed_lead_upper_s=float(np.mean([d['lead_upper_s'] for d in detected])) if detected else None,
        lead_lower_quantiles_s=np.quantile([d['lead_lower_s'] for d in detected],[0,.25,.5,.75,1]).tolist() if detected else None),event_records


def load_sources(collection,benchmark,data,family='motion'):
    release=json.loads((collection/'inputs/release.json').read_text())
    if digest(Path(release['registry_path']))!=release['registry_sha256']:raise ValueError('Frozen source registry changed')
    registry=json.loads(Path(release['registry_path']).read_text());shards=[dict(e,offset=release['role_offsets'][e['role']]+e['role_manifest_offset']) for e in registry['shards'] if e['role'] in release['role_offsets'] and e['samples']];shards.sort(key=lambda e:e['offset'])
    if sum(e['samples'] for e in shards)!=len(data['index']):raise ValueError('Registry/natural cohort differs')
    clip_codes={e['clip']:i for i,e in enumerate(shards)};compact_fields=['event_id','clip','track_id','source_role','source_group','quality_stratum','event_type','event_time_us','event_time_lower_us','event_time_upper_us']
    events={}
    event_file=family+'_events'
    for name in [event_file,'event_anchor_associations']:
        item=benchmark['files'][name]
        if digest(Path(item['path']))!=item['sha256']:raise ValueError('Frozen event/anchor manifest changed')
    for line in Path(benchmark['files'][event_file]['path']).open():
        e=json.loads(line)
        if e['source_role'] in ROLES:events[e['event_id']]={key:e[key] for key in compact_fields}
    records=[];coverage=Counter();natural={}
    for line in Path(benchmark['files']['event_anchor_associations']['path']).open():
        a=json.loads(line)
        if a['event_id'] not in events:continue
        e=events[a['event_id']];coverage[e['source_role']+'/'+a['status']]+=1
        if a['status']!='MATCHED':continue
        code=clip_codes.get(a['clip'])
        if code is None:coverage[e['source_role']+'/NOT_IN_NATURAL_COHORT']+=1;continue
        shard=shards[code]
        if code not in natural:
            if digest(Path(shard['sidecar_path']))!=shard['sidecar_sha256']:raise ValueError('Anchor source sidecar changed')
            with np.load(shard['sidecar_path'],allow_pickle=False) as z:natural[code]=z['natural_receipt_rows']
        at=int(np.searchsorted(natural[code],a['receipt_row']))
        if at>=len(natural[code]) or natural[code][at]!=a['receipt_row']:coverage[e['source_role']+'/NOT_IN_NATURAL_COHORT']+=1;continue
        index=shard['offset']+at
        if data['clip_code'][index]!=code or data['track_id'][index]!=a['track_id'] or data['timestamp_us'][index]!=a['anchor_timestamp_us'] or data['receipt_row'][index]!=a['receipt_row']:raise ValueError('Fixed-lead score identity differs')
        records.append(dict(a,event=e,index=index,kind=KINDS.index(e['event_type'])))
        coverage[e['source_role']+'/NATURAL_MATCHED']+=1
    return shards,clip_codes,events,records,dict(coverage)


def natural_summaries(data,methods,metric_policy):
    trajectories=[];behavior=[];probabilities=[]
    for role,role_name in enumerate(ROLES):
        role_mask=data['role_code']==role
        for h,horizon in enumerate([1,3,6]):
            rows=np.flatnonzero(role_mask&data['trajectory_eligible'][:,h])
            for m,name in enumerate(methods):
                trajectories.append(dict(source_role=role_name,horizon_s=horizon,method=name,windows=len(rows),metrics=np.mean(data['trajectory_metrics'][rows,m,h],axis=0,dtype=np.float64).tolist() if len(rows) else None))
            for s,scope in enumerate(SCOPES):
                for k,kind in enumerate(KINDS):
                    positive=np.flatnonzero(role_mask&data['trajectory_eligible'][:,h]&(data['reference_event_labels'][:,s,h,k]==1))
                    for m,name in enumerate(methods):
                        behavior.append(dict(source_role=role_name,horizon_s=horizon,quality_scope=scope,event_type=kind,method=name,positive_windows=len(positive),metrics=np.mean(data['trajectory_metrics'][positive,m,h],axis=0,dtype=np.float64).tolist() if len(positive) else None))
                        base=role_mask&np.isfinite(data['event_probability'][:,m,h,k]);indexes=np.flatnonzero(base)
                        record=dict(source_role=role_name,horizon_s=horizon,quality_scope=scope,event_type=kind,method=name,available=bool(len(indexes)))
                        if len(indexes):
                            p=np.asarray(data['event_probability'][indexes,m,h,k],float);y=data['reference_event_labels'][indexes,s,h,k]
                            record.update(binary_scores(p,y,metric_policy['probability_clip_epsilon']))
                            record['positive']=int((y==1).sum());record['negative']=int((y==0).sum());record['reliability']=reliability(p,y,metric_policy['reliability_bins'])
                            known=np.isin(y,[0,1]);record['mean_boundary_or_unresolved_mass']=float(data['event_ambiguity_mass'][indexes[known],m,h,k].mean(dtype=np.float64)) if known.any() else None
                            consistent=known&(data['observed_adapter_labels'][indexes,h,k]==y)
                            record['adapter_consistent_subset']=binary_scores(p[consistent],y[consistent],metric_policy['probability_clip_epsilon'])
                        probabilities.append(record)
    return trajectories,behavior,probabilities


def fixed_lead_summaries(data,methods,events,records,metric_policy):
    by_track=defaultdict(list)
    for e in events.values():by_track[(e['clip'],e['track_id'],e['event_type'])].append(e)
    output=[]
    for role in ROLES:
        for s,scope in enumerate(SCOPES):
            candidates=[r for r in records if r['source_role']==role and (not s or r['quality_stratum']=='multi_frame_supported')]
            for h,horizon in enumerate([1,3,6]):
                eligible=[r for r in candidates if r['event_inside_query'][h] and r['trajectory_eligible'][h]]
                for kind in [*KINDS,'all_classes']:
                    for lead in [2.,1.,.5,'all_leads']:
                        rows=[r for r in eligible if (kind=='all_classes' or r['event_type']==kind) and (lead=='all_leads' or r['requested_lead_s']==lead)]
                        if not rows:continue
                        ids=[r['event_id'] for r in rows];classes=[r['event_type'] for r in rows];weights=event_macro_weights(ids,classes);indexes=np.array([r['index'] for r in rows])
                        for m,name in enumerate(methods):
                            record=dict(source_role=role,quality_scope=scope,horizon_s=horizon,event_type=kind,lead_s=lead,method=name,associations=len(rows),events=len(set(ids)),trajectory_metrics=weighted_mean(data['trajectory_metrics'][indexes,m,h],weights).tolist())
                            chosen=[i for i,r in enumerate(rows) if r['event_context_coverage'][h] and np.isfinite(data['event_probability'][r['index'],m,h,r['kind']])]
                            if chosen:
                                chosen_rows=[rows[i] for i in chosen];g=np.array([r['index'] for r in chosen_rows]);k=np.array([r['kind'] for r in chosen_rows]);w=event_macro_weights([r['event_id'] for r in chosen_rows],[r['event_type'] for r in chosen_rows])
                                if not np.all(data['reference_event_labels'][g,s,h,k]==1):raise ValueError('Fixed canonical event is not a known positive reference query')
                                p=data['event_probability'][g,m,h,k];record['probability']=binary_scores(p,np.ones(len(p)),metric_policy['probability_clip_epsilon'],w)
                                record['candidate_event_coverage']=float(weighted_mean(data['event_mode_coverage'][g,m,h,k],w))
                                singleton=[]
                                for i,r in enumerate(chosen_rows):
                                    anchor=int(data['timestamp_us'][r['index']]);others=by_track[(r['clip'],r['track_id'],r['event_type'])]
                                    count=sum(anchor<e['event_time_lower_us'] and e['event_time_upper_us']<=anchor+round(horizon*1e6) and (not s or e['quality_stratum']=='multi_frame_supported') for e in others)
                                    if count==1:singleton.append(i)
                                detected=[i for i in singleton if np.isfinite(data['top1_event_onset_interval_s'][g[i],m,h,k[i],0])]
                                record['singleton_onset_associations']=len(singleton);record['top1_onset_predictions']=len(detected)
                                if detected:
                                    errors=[abs(float(data['top1_event_onset_interval_s'][g[i],m,h,k[i],0])-(chosen_rows[i]['event']['event_time_us']-int(data['timestamp_us'][g[i]]))/1e6) for i in detected]
                                    record['top1_conditional_onset_MAE_s']=float(weighted_mean(errors,w[detected]))
                                else:record['top1_conditional_onset_MAE_s']=None
                            output.append(record)
    return output


def warning_summaries(data,methods,events,clip_codes,policy,output):
    order=np.lexsort((data['timestamp_us'],data['track_id'],data['clip_code']));codes=data['clip_code'][order];ids=data['track_id'][order];times=data['timestamp_us'][order]
    same=(codes[1:]==codes[:-1])&(ids[1:]==ids[:-1]);units=np.cumsum(np.r_[True,~same])-1;starts=np.r_[0,np.flatnonzero(~same)+1]
    series={(int(codes[a]),int(ids[a])):order[a:b] for a,b in zip(starts,np.r_[starts[1:],len(order)])};grid=np.asarray(policy['threshold_grid']);role_orders=[np.flatnonzero(data['role_code'][order]==role) for role in [0,1]]
    grouped=defaultdict(list)
    for e in events.values():
        k=KINDS.index(e['event_type'])
        for s in range(2):
            if not s or e['quality_stratum']=='multi_frame_supported':grouped[(e['source_role'],s,k)].append(e)
    selections=[];dev_curves={}
    for m,name in enumerate(methods):
        for hi,h in enumerate([1,3,6]):
            for s,scope in enumerate(SCOPES):
                for k,kind in enumerate(KINDS):
                    ix=role_orders[0];source=order[ix];p=data['event_probability'][source,m,hi,k]
                    if not np.isfinite(p).any():continue
                    y=data['reference_event_labels'][source,s,hi,k];curve=false_episode_curve(units[ix],times[ix],p,y,grid,policy['exposure_per_known_anchor_s'],policy['max_gap_s'])
                    strengths=[]
                    for e in grouped[('development',s,k)]:
                        t,ep=event_series(e,data,series,clip_codes,h,m,s,k);strength=sustained_strength(t,ep,policy['sustain_s'],policy['max_gap_s'])
                        if strength is not None:strengths.append(strength)
                    key=(m,hi,s,k);dev_curves[key]=curve
                    for budget in policy['budgets_per_person_minute']:
                        decision=choose_episode_threshold(grid,curve,strengths,budget)
                        selections.append(dict(method=name,method_index=m,horizon_s=h,horizon_index=hi,quality_scope=scope,scope_index=s,event_type=kind,kind_index=k,decision=decision))
    save(output/'development_thresholds.json',dict(status='FROZEN',selection_role='development',policy=policy,selections=selections))
    threshold_hash=digest(output/'development_thresholds.json');records=[];curves={}
    with (output/'event_warnings.jsonl').open('x') as warnings:
        for j,selection in enumerate(selections,1):
            m,hi,s,k=(selection[x] for x in ['method_index','horizon_index','scope_index','kind_index']);h=selection['horizon_s'];decision=selection['decision']
            for role,role_name in enumerate(ROLES):
                key=(role,m,hi,s,k)
                if key not in curves:
                    ix=role_orders[role];source=order[ix];p=data['event_probability'][source,m,hi,k];y=data['reference_event_labels'][source,s,hi,k]
                    curves[key]=dev_curves[(m,hi,s,k)] if role==0 else false_episode_curve(units[ix],times[ix],p,y,grid,policy['exposure_per_known_anchor_s'],policy['max_gap_s'])
                curve=curves[key];threshold_index=int(np.searchsorted(grid,decision['threshold']));rate=float(curve['rates'][threshold_index]) if decision['enabled'] else 0.;episodes=int(curve['episodes'][threshold_index]) if decision['enabled'] else 0
                result,event_records=warning_outcome(grouped[(role_name,s,k)],data,series,clip_codes,h,m,s,k,decision,policy)
                ix=role_orders[role];source=order[ix];stability=temporal_stability(units[ix],times[ix],data['event_probability'][source,m,hi,k],data['reference_event_labels'][source,s,hi,k],decision['threshold'],decision['enabled'],policy['max_gap_s'])
                label={key:selection[key] for key in ['method','horizon_s','quality_scope','event_type']}
                record=dict(label,source_role=role_name,budget=decision['budget'],decision=decision,**result,false_alarm_episodes=episodes,false_alarm_rate_per_person_minute=rate,known_person_seconds=curve['person_seconds'],temporal=stability)
                records.append(record)
                for e in event_records:warnings.write(json.dumps(dict(label,source_role=role_name,budget=decision['budget'],**e))+'\n')
            if j%16==0:save(output/'status.json',dict(status='RUNNING',phase='reserved_threshold_evaluation',completed_selections=j,expected_selections=len(selections)))
    with (output/'threshold_curves.jsonl').open('x') as out:
        for (role,m,hi,s,k),curve in curves.items():out.write(json.dumps(dict(source_role=ROLES[role],method=methods[m],horizon_s=[1,3,6][hi],quality_scope=SCOPES[s],event_type=KINDS[k],thresholds=grid.tolist(),episodes=curve['episodes'].tolist(),rates=curve['rates'].tolist(),person_seconds=curve['person_seconds']))+'\n')
    if digest(output/'development_thresholds.json')!=threshold_hash:raise ValueError('Development thresholds changed during reserved evaluation')
    return records,threshold_hash


def main():
    global KINDS
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['merged','collection','benchmark','warning-policy','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--family',choices=['motion','environment'],default='motion')
    args=parser.parse_args();started=time.time();summary=json.loads((args.merged/'summary.json').read_text());manifest=json.loads((args.merged/'array_manifest.json').read_text())
    if args.family=='environment':KINDS=('crosswalk_entry','road_area_entry','ego_route_corridor_entry','geometric_conflict_candidate')
    if summary['status']!='COMPLETE' or digest(args.merged/'array_manifest.json')!=summary['array_manifest_sha256']:raise ValueError('Complete consolidated scores required')
    data={}
    for key,item in manifest['arrays'].items():
        if digest(Path(item['path']))!=item['sha256']:raise ValueError('Consolidated array bytes changed: '+key)
        data[key]=np.load(item['path'],mmap_mode='r',allow_pickle=False)
    benchmark=json.loads(args.benchmark.read_text());policy=json.loads(args.warning_policy.read_text());methods=manifest['methods']
    if digest(args.benchmark)!=manifest['source_protocol']['benchmark_sha256'] or policy['selection_role']!='development' or policy['status']!='FROZEN_BEFORE_METRIC_AGGREGATION':raise ValueError('Benchmark or threshold policy changed')
    metric_ref=benchmark['components']['metric_policy'];metric_path=Path(metric_ref['path'])
    if digest(metric_path)!=metric_ref['sha256']:raise ValueError('Frozen metric policy changed')
    metric_policy=json.loads(metric_path.read_text());shards,clip_codes,events,associations,coverage=load_sources(args.collection,benchmark,data,args.family)
    args.output.mkdir(parents=True,exist_ok=False)
    save(args.output/'protocol.json',dict(event_family=args.family,event_types=KINDS,merged_manifest_sha256=digest(args.merged/'array_manifest.json'),benchmark_sha256=digest(args.benchmark),warning_policy_sha256=digest(args.warning_policy),methods=methods,
        primary_counting='Natural windows and independent canonical event macro both reported',threshold_selection_role='development',reserved_thresholds='Apply unchanged',training_enabled=False,physical_gpus=[]))
    warnings,threshold_hash=warning_summaries(data,methods,events,clip_codes,policy,args.output)
    save(args.output/'warning_metrics.json',warnings)
    trajectory,behavior,probability=natural_summaries(data,methods,metric_policy)
    save(args.output/'natural_trajectory_metrics.json',trajectory);save(args.output/'behavior_trajectory_metrics.json',behavior);save(args.output/'natural_probability_metrics.json',probability)
    macro=fixed_lead_summaries(data,methods,events,associations,metric_policy);save(args.output/'fixed_lead_macro_metrics.json',macro);save(args.output/'fixed_lead_coverage.json',coverage)
    result=dict(status='COMPLETE',inputs=manifest['inputs'],methods=methods,natural_trajectory_rows=len(trajectory),behavior_trajectory_rows=len(behavior),probability_rows=len(probability),event_macro_rows=len(macro),warning_rows=len(warnings),
        canonical_events=len(events),fixed_lead_available_associations=len(associations),fixed_lead_coverage=coverage,development_thresholds_sha256=threshold_hash,elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
