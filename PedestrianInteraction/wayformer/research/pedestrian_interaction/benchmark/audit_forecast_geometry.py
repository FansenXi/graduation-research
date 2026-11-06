"""Verify optimized static-region entry states against every frozen source observation."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import traceback
import numpy as np
from calibrate_event_features import digest,save
from forecast_regions import prepare_recorded_route,static_signed_distance

WORKER={}


def states(values,band):return np.where(~np.isfinite(values),-2,np.where(values < -band,0,np.where(values > band,1,-1))).astype(np.int8)


def inspect_clip(entry):
    try:
        path=Path(entry['context_path'])
        if digest(path)!=entry['context_sha256']:raise ValueError('Frozen source geometry context changed')
        with np.load(path,allow_pickle=False) as z:
            data={k:z[k] for k in ['world_xy','track_id','timestamp_us','target_radius_m','ego_xy','ego_yaw_rad','crosswalk_signed_distance_m','road_area_signed_distance_m','recorded_ego_route_clearance_m']}
        cfg=WORKER['config'];route=prepare_recorded_route(data['ego_xy'],data['ego_yaw_rad'],cfg['ego_length_m'],cfg['ego_width_m']);counts=Counter(observations=len(data['world_xy']));examples=[]
        for family,field in [('crosswalk','crosswalk_signed_distance_m'),('road_area','road_area_signed_distance_m'),('ego_route_corridor','recorded_ego_route_clearance_m')]:
            before=data[field] if family!='ego_route_corridor' else cfg['default_clearance_margin_m']-data[field]
            after=static_signed_distance(data['world_xy'],family,entry['regions'],route,data['target_radius_m'],cfg)
            state_diff=states(before,cfg['default_boundary_band_m'])!=states(after,cfg['default_boundary_band_m'])
            zero_diff=(before>=0)!=(after>=0);finite_diff=np.isfinite(before)!=np.isfinite(after)
            counts[family+'/state_mismatches']=int(state_diff.sum());counts[family+'/zero_crossing_mismatches']=int(zero_diff.sum());counts[family+'/finite_mismatches']=int(finite_diff.sum())
            for i in np.flatnonzero(state_diff|zero_diff|finite_diff)[:8]:
                examples.append(dict(region_family=family,track_id=int(data['track_id'][i]),timestamp_us=int(data['timestamp_us'][i]),
                    source_value=float(before[i]) if np.isfinite(before[i]) else None,optimized_value=float(after[i]) if np.isfinite(after[i]) else None))
        return dict(clip=entry['clip'],source_role=entry['role'],status='COMPLETE',counts=dict(counts),examples=examples,union_vertices=len(route['vertices']))
    except Exception:return dict(clip=entry['clip'],status='FAILED',error=traceback.format_exc())


def initialize(config):WORKER['config']=config


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['geometry','config','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--workers',type=int,default=4);args=parser.parse_args();started=time.time();cfg=json.loads(args.config.read_text());parent=json.loads((args.geometry/'summary.json').read_text())
    if parent['status']!='COMPLETE' or parent['source_scope']!='all':raise ValueError('Complete full-source geometry required')
    protocol=json.loads((args.geometry/'protocol.json').read_text())
    if digest(args.config)!=protocol['config_sha256']:raise ValueError('Frozen geometry configuration changed')
    entries=[row for line in (args.geometry/'clips.jsonl').open() if (row:=json.loads(line))['status']=='COMPLETE']
    args.output.mkdir(parents=True,exist_ok=False);counts=Counter();statuses=Counter();examples=[]
    with (args.output/'clips.jsonl').open('x') as out,ProcessPoolExecutor(max_workers=args.workers,initializer=initialize,initargs=(cfg,)) as pool:
        for n,row in enumerate(pool.map(inspect_clip,entries,chunksize=1),1):
            statuses[row['status']]+=1;counts.update(row.get('counts',{}));examples.extend(dict(e,clip=row['clip']) for e in row.get('examples',[]))
            out.write(json.dumps(row,allow_nan=False)+'\n')
            if n%50==0 or n==len(entries):out.flush();save(args.output/'status.json',dict(status='RUNNING',completed_clips=n,expected_clips=len(entries),statuses=dict(statuses),counts=dict(counts),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[]))
    matched=counts['observations']==parent['counts']['observations'];mismatches=sum(v for k,v in counts.items() if k.endswith('mismatches'))
    complete=not statuses['FAILED'] and matched and not mismatches
    save(args.output/'disagreements.json',examples)
    result=dict(status='COMPLETE' if complete else 'FAILED',counts=dict(counts),statuses=dict(statuses),source_scope='all',accounting_matches=matched,
        source_equivalent_entry_states=not mismatches,geometry_summary_sha256=digest(args.geometry/'summary.json'),config_sha256=digest(args.config),
        route_implementation='Exact footprint polygon union; clip deep raw-union interior distance to zero, preserving buffered entry states and zero crossings when margin+radius exceeds boundary band',
        elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[])
    save(args.output/'summary.json',result);save(args.output/'status.json',result)
    if not complete:raise RuntimeError('Optimized/source static-region geometry differs')
    print(json.dumps(result))


if __name__=='__main__':main()
