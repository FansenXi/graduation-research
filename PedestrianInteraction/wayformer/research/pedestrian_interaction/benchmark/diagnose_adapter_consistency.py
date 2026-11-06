"""Trace every known-primary observed-adapter disagreement to source time and context."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
from motion_events import extract_motion_events, match_queries
from forecast_events import KINDS, legacy_motion_query


def query_source(times, state, point, edge, anchor, horizon, rules):
    unknown=[];events,_=extract_motion_events(times,state,point,edge,rules,unknown)
    result=np.zeros(4,np.int8);end=anchor+round(horizon*1e6)
    for e in unknown:
        if e['event_time_upper_us']>anchor and e['event_time_lower_us']<=end:
            for kind in e['uncertain_event_types']:result[KINDS.index(kind)]=-1
    for k,kind in enumerate(KINDS):
        rows=sorted([e for e in events if e['event_type']==kind],key=lambda e:e['event_time_us']);groups=[];positive=False
        for e in rows:
            if not groups or e['event_time_us']-groups[-1][0]['event_time_us']>(300000 if k<2 else 0):groups.append([e])
            else:groups[-1].append(e)
        for group in groups:
            lower=min(e['event_time_lower_us'] for e in group);upper=max(e['event_time_upper_us'] for e in group)
            if upper>anchor and lower<=end:result[k]=-1
            positive |= lower>anchor and upper<=end
        if positive:result[k]=1
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['adapter-audit','collection','geometry','profile-index','rules','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();started=time.time();rules=json.loads(args.rules.read_text())
    if json.loads((args.adapter_audit/'summary.json').read_text())['status']!='COMPLETE':raise ValueError('Complete adapter audit required')
    release=json.loads((args.collection/'inputs/release.json').read_text());registry=json.loads(Path(release['registry_path']).read_text())
    shards=[dict(e,offset=release['role_offsets'][e['role']]+e['role_manifest_offset']) for e in registry['shards'] if e['role'] in release['role_offsets'] and e['samples']];shards.sort(key=lambda e:e['offset'])
    geometry={row['clip']:row for line in (args.geometry/'clips.jsonl').open() if (row:=json.loads(line))['status']=='COMPLETE'}
    profile={row['clip']:row for line in args.profile_index.open() if (row:=json.loads(line))['status']=='MATCHED'}
    cases=defaultdict(list);inputs=0
    for line in (args.adapter_audit/'chunks.jsonl').open():
        entry=json.loads(line);path=Path(entry['output_path'])
        if digest(path)!=entry['output_sha256']:raise ValueError('Observed-adapter sidecar changed')
        with np.load(path,allow_pickle=False) as z:
            ref=z['reference_labels'][:,1];adapt=z['adapter_labels'];eligible=z['eligible'];inputs+=len(ref)
            rows,horizons,kinds=np.nonzero((ref>=0)&(ref!=adapt)&eligible[:,:,None])
            for row,h,k in zip(rows,horizons,kinds):
                cases[int(z['clip_code'][row])].append(dict(index=int(z['index'][row]),receipt_row=int(z['receipt_row'][row]),
                    track_id=int(z['track_id'][row]),timestamp_us=int(z['timestamp_us'][row]),horizon_index=int(h),event_type=KINDS[k],
                    reference=int(ref[row,h,k]),adapter=int(adapt[row,h,k])))
    args.output.mkdir(parents=True,exist_ok=False);counts=Counter(inputs_scanned=inputs,disagreement_class_queries=sum(len(v) for v in cases.values()));comparisons=Counter();records=[]
    for n,(code,items) in enumerate(sorted(cases.items()),1):
        clip=shards[code]['clip'];p=profile[clip];g=geometry[clip]
        for path,sha in [(p['cache_path'],p['cache_sha256']),(g['context_path'],g['context_sha256'])]:
            if digest(Path(path))!=sha:raise ValueError('Source context changed')
        with np.load(p['cache_path'],allow_pickle=False) as z:ids,t,state=z['track_id'],z['timestamp_us'],z['state']
        with np.load(g['context_path'],allow_pickle=False) as z:point,edge,yaw=z['point_flags'],z['edge_flags'],z['target_world_yaw_rad']
        starts=np.r_[0,np.flatnonzero(ids[1:]!=ids[:-1])+1];spans={int(ids[a]):(a,b) for a,b in zip(starts,np.r_[starts[1:],len(ids)])}
        cache={}
        for item in items:
            key=(item['track_id'],item['timestamp_us'],item['horizon_index'])
            if key not in cache:
                first,last=spans[item['track_id']];ts=t[first:last];s=state[first:last];h=[1,3,6][item['horizon_index']];anchor=item['timestamp_us']
                nominal=np.arange(-20,round((h+2)*10)+1,dtype=np.int64)*100000
                at,valid=match_queries(ts,anchor+nominal,5000)
                if not valid.all():raise ValueError('Disagreement lacks source observations')
                subset=s[at].copy();subset[:,-1]=1;zero=np.zeros(len(at),np.uint16)
                world_nominal=query_source(nominal,subset,zero,zero,0,h,rules)
                world_actual=query_source(ts[at],subset,zero,zero,anchor,h,rules)
                center=at[20];theta=np.pi/2-yaw[first+center];c,sine=np.cos(theta),np.sin(theta)
                xy=(subset[:,:2]-subset[20,:2])@np.array([[c,sine],[-sine,c]])
                local=subset.copy();local[:,:2]=xy
                local64=query_source(nominal,local,zero,zero,0,h,rules)
                local[:,:2]=xy.astype(np.float32).astype(np.float64)
                local32=query_source(nominal,local,zero,zero,0,h,rules)
                full=query_source(ts,s,point[first:last],edge[first:last],anchor,h,rules)
                cache[key]=dict(full_source_world=full,cropped_actual_world=world_actual,cropped_nominal_world=world_nominal,
                    cropped_nominal_local64=local64,cropped_nominal_local32=local32)
            variants=cache[key];k=KINDS.index(item['event_type']);values={name:int(result[k]) for name,result in variants.items()}
            record=dict(item,clip=clip,source_role=shards[code]['role'],horizon_s=[1,3,6][item['horizon_index']],variants=values)
            comparisons['full_source_matches_reference']+=values['full_source_world']==item['reference']
            comparisons['crop_changes_class']+=values['cropped_actual_world']!=values['full_source_world']
            comparisons['nominal_clock_changes_class']+=values['cropped_nominal_world']!=values['cropped_actual_world']
            comparisons['coordinate_rotation_changes_class']+=values['cropped_nominal_local64']!=values['cropped_nominal_world']
            comparisons['float32_changes_class']+=values['cropped_nominal_local32']!=values['cropped_nominal_local64']
            comparisons['rebuilt_local_matches_saved_adapter']+=values['cropped_nominal_local32']==item['adapter']
            records.append(record)
        save(args.output/'status.json',dict(status='RUNNING',completed_disagreement_clips=n,expected_clips=len(cases),comparisons=dict(comparisons)))
    with (args.output/'diagnostics.jsonl').open('x') as out:
        for record in records:out.write(json.dumps(record)+'\n')
    result=dict(status='COMPLETE',counts=dict(counts),disagreement_clips=len(cases),comparisons=dict(comparisons),
        diagnostic_counting='Class-query disagreements; causes may overlap. Every known-primary disagreement in the full released input cohort is included.',
        adapter_audit_summary_sha256=digest(args.adapter_audit/'summary.json'),elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
