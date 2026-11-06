"""Decompose full event-anchored candidate mass and forecast-onset time variation."""
import argparse
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
from event_metrics import event_macro_weights
import summarize_motion_scores as summary


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['merged','collection','benchmark','metrics','output']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--family',choices=['motion','environment'],default='motion')
    args=parser.parse_args();started=time.time()
    if args.family=='environment':summary.KINDS=('crosswalk_entry','road_area_entry','ego_route_corridor_entry','geometric_conflict_candidate')
    manifest=json.loads((args.merged/'array_manifest.json').read_text());release=json.loads((args.merged/'summary.json').read_text())
    if release['status']!='COMPLETE' or release['array_manifest_sha256']!=digest(args.merged/'array_manifest.json'):raise ValueError('Incomplete consolidated release')
    data={}
    for key,ref in manifest['arrays'].items():
        if digest(Path(ref['path']))!=ref['sha256']:raise ValueError('Frozen score bytes changed')
        data[key]=np.load(ref['path'],mmap_mode='r',allow_pickle=False)
    benchmark=json.loads(args.benchmark.read_text())
    if digest(args.benchmark)!=manifest['source_protocol']['benchmark_sha256']:raise ValueError('Benchmark changed')
    shards,codes,events,associations,coverage=summary.load_sources(args.collection,benchmark,data,args.family)
    published=json.loads((args.metrics/'fixed_lead_macro_metrics.json').read_text());methods=manifest['methods']
    args.output.mkdir(parents=True,exist_ok=False);mass_records=[];matched=0
    for role in summary.ROLES:
        for s,scope in enumerate(summary.SCOPES):
            candidates=[r for r in associations if r['source_role']==role and (not s or r['quality_stratum']==scope)]
            for h,horizon in enumerate([1,3,6]):
                for kind in [*summary.KINDS,'all_classes']:
                    for lead in [2.,1.,.5,'all_leads']:
                        rows=[r for r in candidates if r['event_inside_query'][h] and r['trajectory_eligible'][h] and r['event_context_coverage'][h] and (kind=='all_classes' or r['event_type']==kind) and (lead=='all_leads' or r['requested_lead_s']==lead)]
                        if not rows:continue
                        ix=np.array([r['index'] for r in rows]);k=np.array([r['kind'] for r in rows]);w=event_macro_weights([r['event_id'] for r in rows],[r['event_type'] for r in rows])
                        if not (data['reference_event_labels'][ix,s,h,k]==1).all():raise ValueError('Canonical positive cohort changed')
                        for m,name in enumerate(methods):
                            p=data['event_probability'][ix,m,h,k]
                            if not np.isfinite(p).all():continue
                            a=data['event_ambiguity_mass'][ix,m,h,k];other=1.-p-a
                            if (other < -1e-6).any():raise ValueError('Candidate state masses exceed one')
                            cover=data['event_mode_coverage'][ix,m,h,k]
                            top=data['mode_probabilities'][ix,m].argmax(axis=1)
                            top_present=(data['mode_event_bits'][ix,m,h,top]&(1<<k))!=0
                            finite=np.isfinite(data['top1_event_onset_interval_s'][ix,m,h,k,0])
                            if not np.array_equal(top_present,finite):raise ValueError('Mode presence and onset availability differ')
                            onset=data['top1_event_onset_interval_s'][ix,m,h,k,0]
                            ref=np.array([(r['event']['event_time_us']-int(data['timestamp_us'][r['index']]))/1e6 for r in rows])
                            r=dict(source_role=role,quality_scope=scope,horizon_s=horizon,event_type=kind,lead_s=lead,method=name,
                                   associations=len(rows),events=len({r['event_id'] for r in rows}),
                                   complete_event_mass=float(w@p),boundary_or_unresolved_mass=float(w@a),no_complete_or_ambiguous_event_mass=float(w@np.maximum(other,0)),
                                   any_mode_event_coverage=float(w@cover),top1_complete_event_coverage=float(w@top_present),
                                   conditional_top1_onset_MAE_s=float(np.average(np.abs(onset[finite]-ref[finite]),weights=w[finite])) if finite.any() else None,
                                   observed_adapter_consistent_weight=float(w@(data['observed_adapter_labels'][ix,h,k]==1)))
                            expected=next(x for x in published if all(x[key]==r[key] for key in ['source_role','quality_scope','horizon_s','event_type','lead_s','method']))
                            if not np.isclose(r['any_mode_event_coverage'],expected['candidate_event_coverage'],atol=1e-7):raise ValueError('Published event coverage differs')
                            matched+=1;mass_records.append(r)
    # Dense adjacent queries use the complete, unchanged natural cohort and actual anchor times.
    order=np.lexsort((data['timestamp_us'],data['track_id'],data['clip_code']))
    left,right=order[:-1],order[1:];gap=(data['timestamp_us'][right]-data['timestamp_us'][left])/1e6
    adjacent=(data['clip_code'][left]==data['clip_code'][right])&(data['track_id'][left]==data['track_id'][right])&(gap>0)&(gap<=.15)
    drift=[]
    for role,role_name in enumerate(summary.ROLES):
        for s,scope in enumerate(summary.SCOPES):
            for h,horizon in enumerate([1,3,6]):
                for k,kind in enumerate(summary.KINDS):
                    pair=adjacent&(data['role_code'][left]==role)&(data['reference_event_labels'][left,s,h,k]==1)&(data['reference_event_labels'][right,s,h,k]==1)
                    a,b=left[pair],right[pair]
                    for m,name in enumerate(methods):
                        ta=data['top1_event_onset_interval_s'][a,m,h,k,0];tb=data['top1_event_onset_interval_s'][b,m,h,k,0]
                        valid=np.isfinite(ta)&np.isfinite(tb);change=np.abs(gap[pair][valid]+tb[valid]-ta[valid])
                        drift.append(dict(source_role=role_name,quality_scope=scope,horizon_s=horizon,event_type=kind,method=name,
                                          positive_adjacent_pairs=len(a),finite_top1_onset_pairs=int(valid.sum()),
                                          mean_absolute_predicted_event_time_change_s=float(change.mean()) if len(change) else None,
                                          absolute_event_time_change_quantiles_s=np.quantile(change,[0,.5,.9,.95,1]).tolist() if len(change) else None))
    save(args.output/'candidate_mass.json',mass_records);save(args.output/'onset_time_variation.json',drift)
    save(args.output/'protocol.json',dict(event_family=args.family,benchmark_sha256=digest(args.benchmark),merged_manifest_sha256=digest(args.merged/'array_manifest.json'),
         candidate_mass='Equal class/event/fixed-lead weights on complete known-positive reference queries',
         onset_variation='Absolute change in top1 first-complete-future-event time for adjacent known-positive queries; query/event identity can change',
         training_enabled=False,physical_gpus=[]))
    result=dict(status='COMPLETE',inputs=len(data['index']),candidate_mass_rows=len(mass_records),published_coverage_cells_reconstructed=matched,onset_variation_rows=len(drift),elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);print(json.dumps(result))


if __name__=='__main__':main()
