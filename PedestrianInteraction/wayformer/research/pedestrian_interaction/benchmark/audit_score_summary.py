"""Independently recompute all published cohort, event-macro and warning metrics."""
import argparse
from collections import Counter,defaultdict
import json
from pathlib import Path
import time
import numpy as np
from numba import njit
from calibrate_event_features import digest,save
import summarize_motion_scores as summary_tools


@njit
def direct_episodes(units,times,p,y,threshold,enabled,dt=.1,max_gap=150000):
    episodes=0;known=0;previous=False
    for i in range(len(times)):
        valid=y[i]==0 or y[i]==1
        if valid:
            if not np.isfinite(p[i]) or p[i]<0 or p[i]>1:raise ValueError('Invalid known event probability')
            known+=1
        active=enabled and valid and y[i]==0 and p[i]>=threshold
        contiguous=i>0 and units[i]==units[i-1] and 0<times[i]-times[i-1]<=max_gap
        if active and not (previous and contiguous):episodes+=1
        previous=active
    return episodes,known*dt


@njit
def direct_confirmation(times,p,threshold,sustain=200000,max_gap=150000):
    start=-1;previous=-1
    for i in range(len(times)):
        if p[i]<threshold:start=-1;previous=-1;continue
        if previous<0 or times[i]-times[previous]>max_gap:start=i
        previous=i
        if times[i]-times[start]>=sustain:return start,i
    return -1,-1


def nested_event_mean(records,values):
    by_event=defaultdict(list);kind={}
    for r,value in zip(records,values):by_event[r['event_id']].append(value);kind[r['event_id']]=r['event_type']
    classes=defaultdict(list)
    for event,items in by_event.items():classes[kind[event]].append(np.asarray(items,float).mean(axis=0))
    return np.mean([np.mean(items,axis=0) for items in classes.values()],axis=0)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['merged','metrics','collection','benchmark','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();started=time.time();merge=json.loads((args.merged/'array_manifest.json').read_text());metric_summary=json.loads((args.metrics/'summary.json').read_text());metric_protocol=json.loads((args.metrics/'protocol.json').read_text())
    if metric_summary['status']!='COMPLETE' or digest(args.merged/'array_manifest.json')!=metric_protocol['merged_manifest_sha256']:raise ValueError('Complete matching metric summary required')
    methods=merge['methods'];family=metric_protocol.get('event_family','motion');kinds=tuple(metric_protocol.get('event_types',['start','stop','turn','reverse']));summary_tools.KINDS=kinds
    data={}
    for key,item in merge['arrays'].items():
        if digest(Path(item['path']))!=item['sha256']:raise ValueError('Score array changed')
        data[key]=np.load(item['path'],mmap_mode='r',allow_pickle=False)
    benchmark=json.loads(args.benchmark.read_text());shards,codes,events,associations,coverage=summary_tools.load_sources(args.collection,benchmark,data,family)
    thresholds=json.loads((args.metrics/'development_thresholds.json').read_text());policy=thresholds['policy'];counts=Counter()
    if digest(args.metrics/'development_thresholds.json')!=metric_summary['development_thresholds_sha256'] or thresholds['selection_role']!='development':raise ValueError('Frozen threshold registry differs')
    for row in json.loads((args.metrics/'natural_trajectory_metrics.json').read_text()):
        role=summary_tools.ROLES.index(row['source_role']);h=[1,3,6].index(row['horizon_s']);m=methods.index(row['method']);selected=(data['role_code']==role)&data['trajectory_eligible'][:,h];values=np.asarray(data['trajectory_metrics'][selected,m,h],np.float64)
        if len(values)!=row['windows'] or not np.allclose(values.sum(axis=0)/len(values),row['metrics'],atol=1e-10,rtol=0):raise ValueError('Natural trajectory table mismatch')
        counts['natural_trajectory_cells']+=1
    metric_ref=benchmark['components']['metric_policy']
    if digest(Path(metric_ref['path']))!=metric_ref['sha256']:raise ValueError('Metric policy bytes changed')
    metric_policy=json.loads(Path(metric_ref['path']).read_text());epsilon=metric_policy['probability_clip_epsilon']
    for row in json.loads((args.metrics/'natural_probability_metrics.json').read_text()):
        role=summary_tools.ROLES.index(row['source_role']);h=[1,3,6].index(row['horizon_s']);m=methods.index(row['method']);s=summary_tools.SCOPES.index(row['quality_scope']);k=kinds.index(row['event_type']);selected=(data['role_code']==role)&np.isfinite(data['event_probability'][:,m,h,k])
        if bool(selected.any())!=row['available']:raise ValueError('Native probability availability mismatch')
        if row['available']:
            y=np.asarray(data['reference_event_labels'][selected,s,h,k]);p=np.asarray(data['event_probability'][selected,m,h,k],float);known=y>=0
            if int(known.sum())!=row['known'] or int((~known).sum())!=row['unknown']:raise ValueError('Known probability cohort mismatch')
            if known.any():
                y=y[known];p=p[known];q=np.clip(p,epsilon,1-epsilon);brier=np.square(p-y).mean();log=-(y*np.log(q)+(1-y)*np.log(1-q)).mean()
                if not np.allclose([brier,log],[row['brier'],row['log_score']],atol=1e-9,rtol=0):raise ValueError('Probability mean mismatch')
        counts['probability_cells']+=1
    for row in json.loads((args.metrics/'fixed_lead_macro_metrics.json').read_text()):
        h=[1,3,6].index(row['horizon_s']);m=methods.index(row['method']);s=summary_tools.SCOPES.index(row['quality_scope'])
        selected=[a for a in associations if a['source_role']==row['source_role'] and (not s or a['quality_stratum']=='multi_frame_supported') and a['event_inside_query'][h] and a['trajectory_eligible'][h]
                  and (row['event_type']=='all_classes' or a['event_type']==row['event_type']) and (row['lead_s']=='all_leads' or a['requested_lead_s']==row['lead_s'])]
        if len(selected)!=row['associations'] or len({a['event_id'] for a in selected})!=row['events']:raise ValueError('Event-macro counting mismatch')
        values=[data['trajectory_metrics'][a['index'],m,h] for a in selected]
        if not np.allclose(nested_event_mean(selected,values),row['trajectory_metrics'],atol=1e-9,rtol=0):raise ValueError('Independent per-event/per-class averaging differs')
        eligible=[a for a in selected if a['event_context_coverage'][h] and np.isfinite(data['event_probability'][a['index'],m,h,a['kind']])]
        if eligible:
            p=np.array([data['event_probability'][a['index'],m,h,a['kind']] for a in eligible],float)
            expected=nested_event_mean(eligible,np.column_stack([np.square(1-p),-np.log(np.clip(p,epsilon,1-epsilon))]))
            if not np.allclose(expected,[row['probability']['brier'],row['probability']['log_score']],atol=1e-9,rtol=0):raise ValueError('Independent event probability macro differs')
        counts['event_macro_cells']+=1
    order=np.lexsort((data['timestamp_us'],data['track_id'],data['clip_code']));code=data['clip_code'][order];tid=data['track_id'][order];t=data['timestamp_us'][order]
    same=(code[1:]==code[:-1])&(tid[1:]==tid[:-1]);units=np.cumsum(np.r_[True,~same])-1;starts=np.r_[0,np.flatnonzero(~same)+1]
    series={(int(code[a]),int(tid[a])):order[a:b] for a,b in zip(starts,np.r_[starts[1:],len(order)])};roles=[np.flatnonzero(data['role_code'][order]==role) for role in [0,1]]
    decisions={}
    for row in json.loads((args.metrics/'warning_metrics.json').read_text()):
        role=summary_tools.ROLES.index(row['source_role']);h=[1,3,6].index(row['horizon_s']);m=methods.index(row['method']);s=summary_tools.SCOPES.index(row['quality_scope']);k=kinds.index(row['event_type']);decision=row['decision'];ix=roles[role];source=order[ix]
        episodes,exposure=direct_episodes(units[ix],t[ix],data['event_probability'][source,m,h,k],data['reference_event_labels'][source,s,h,k],decision['threshold'],decision['enabled'])
        rate=episodes*60/exposure if exposure else 0.
        if episodes!=row['false_alarm_episodes'] or not np.isclose(exposure,row['known_person_seconds'],atol=1e-8,rtol=0) or not np.isclose(rate,row['false_alarm_rate_per_person_minute'],atol=1e-12,rtol=0):raise ValueError('Direct false-episode scan differs')
        if role==0 and row['observable_event_recall']!=decision['development_recall']:raise ValueError('Development strength selection and actual warning recall differ')
        key=(row['source_role'],row['method'],row['horizon_s'],row['quality_scope'],row['event_type'],row['budget']);decisions[key]=decision
        counts['warning_summary_cells']+=1
    aggregates=defaultdict(Counter);lead_values=defaultdict(list);seen=set()
    for line in (args.metrics/'event_warnings.jsonl').open():
        row=json.loads(line);event=events[row['event_id']];h=row['horizon_s'];hi=[1,3,6].index(h);m=methods.index(row['method']);s=summary_tools.SCOPES.index(row['quality_scope']);k=kinds.index(row['event_type'])
        key=(row['source_role'],row['method'],h,row['quality_scope'],row['event_type'],row['budget']);identity=(key,row['event_id'])
        if identity in seen:raise ValueError('Repeated event warning unit')
        seen.add(identity);t,p=summary_tools.event_series(event,data,series,codes,h,m,s,k);observable=direct_confirmation(t,p,0.)[1]>=0
        if len(t)!=row['covered_anchors'] or bool(row['observable'])!=observable:raise ValueError('Source warning coverage differs')
        decision=decisions[key];start,confirmation=direct_confirmation(t,p,decision['threshold']) if decision['enabled'] else (-1,-1)
        if row['detected']!=(confirmation>=0):raise ValueError('Independent causal confirmation disagrees on event detection')
        if confirmation>=0 and (row['confirmed_at_us']!=int(t[confirmation]) or row['run_start_us']!=int(t[start])):raise ValueError('Earliest source confirmation time differs')
        aggregates[key].update(events=1,covered=bool(len(t)),observable=observable,detected=row['detected'])
        if row['detected']:
            if row['confirmed_at_us']>=event['event_time_lower_us'] or row['confirmed_at_us']-row['run_start_us']<200000:raise ValueError('Noncausal warning confirmation')
            expected=(np.asarray([event['event_time_lower_us'],event['event_time_upper_us']])-row['confirmed_at_us'])/1e6
            if not np.allclose(expected,[row['lead_lower_s'],row['lead_upper_s']],atol=1e-12):raise ValueError('Warning lead interval differs')
            lead_values[key].append(expected)
        counts['event_warning_units']+=1
    for row in json.loads((args.metrics/'warning_metrics.json').read_text()):
        key=(row['source_role'],row['method'],row['horizon_s'],row['quality_scope'],row['event_type'],row['budget']);a=aggregates[key]
        if [a['events'],a['covered'],a['observable'],a['detected']]!=[row['events'],row['covered_events'],row['observable_events'],row['detected_events']]:raise ValueError('Warning event-unit totals differ')
        if lead_values[key] and not np.allclose(np.asarray(lead_values[key]).mean(axis=0),[row['mean_confirmed_lead_lower_s'],row['mean_confirmed_lead_upper_s']],atol=1e-12):raise ValueError('Confirmed warning mean lead differs')
    args.output.mkdir(parents=True,exist_ok=False);result=dict(status='COMPLETE',passed=True,event_family=family,counts=dict(counts),input_count=merge['inputs'],
        metric_summary_sha256=digest(args.metrics/'summary.json'),development_thresholds_sha256=digest(args.metrics/'development_thresholds.json'),
        verification='All published natural/probability/event-macro/warning cells; direct false-episode scan and all warning-unit time/exposure invariants',elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);print(json.dumps(result))


if __name__=='__main__':main()
