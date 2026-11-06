"""Analyze full-cohort source effects, repeated keys and event-level forecast cases."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
import summarize_motion_scores as score_summary

ROLES = ('development', 'reserved_test')
SCOPES = ('all_automatic', 'multi_frame_supported')
METRICS = ('top1_ADE_m', 'top1_FDE_m', 'minK_ADE_m', 'minK_FDE_m')


def reciprocal_key_weights(keys, groups=None):
    """Give each exact key unit total weight, retaining all of its observations."""
    _, inverse, counts = np.unique(keys, return_inverse=True, return_counts=True)
    if groups is not None:
        groups = np.asarray(groups)
        order = np.argsort(inverse, kind='stable')
        same = inverse[order][1:] == inverse[order][:-1]
        if np.any(same & (groups[order][1:] != groups[order][:-1])):
            raise ValueError('Repeated observation spans source groups')
    return 1. / counts[inverse], dict(observations=len(keys), unique_keys=len(counts),
                                    repeated_key_groups=int((counts > 1).sum()),
                                    extra_observations=int((counts - 1).sum()))


def paired_cluster_effect(values, group_index, weights, group_count, baseline, draws, seed,
                          quantiles, classes=None):
    """Paired cluster percentile intervals with weights recomputed in each class draw."""
    values = np.asarray(values, np.float64)
    group_index, weights = np.asarray(group_index), np.asarray(weights, np.float64)
    if values.ndim != 3 or len(values) != len(group_index) or len(values) != len(weights):
        raise ValueError('Unaligned cluster effects')
    if not np.isfinite(values).all() or (weights <= 0).any():
        raise ValueError('Effects require finite scores and positive weights')
    labels = np.zeros(len(values), np.int32) if classes is None else np.unique(classes, return_inverse=True)[1]
    c = int(labels.max()) + 1 if len(labels) else 1
    sums = np.zeros((group_count, c, *values.shape[1:]), np.float64)
    mass = np.zeros((group_count, c), np.float64)
    np.add.at(sums, (group_index, labels), values * weights[:, None, None])
    np.add.at(mass, (group_index, labels), weights)
    totals = mass.sum(axis=0)
    if not np.all(totals > 0):raise ValueError('Empty effect class')
    pooled = np.mean(sums.sum(axis=0) / totals[:, None, None], axis=0)
    source_means = np.divide(sums, mass[:, :, None, None], out=np.zeros_like(sums),
                             where=mass[:, :, None, None] > 0)
    groups_per_class = (mass > 0).sum(axis=0)
    source_macro = (source_means.sum(axis=0) / groups_per_class[:, None, None]).mean(axis=0)
    rng = np.random.default_rng(seed)
    counts = rng.multinomial(group_count, np.full(group_count, 1. / group_count), size=draws)
    sampled_mass = counts @ mass
    sampled_sums = np.einsum('rg,gcmf->rcmf', counts, sums)
    valid = (sampled_mass > 0).all(axis=1)
    sampled = (sampled_sums[valid] / sampled_mass[valid, :, None, None]).mean(axis=1)
    delta = sampled - sampled[:, baseline:baseline+1]
    ci = np.quantile(delta, quantiles, axis=0).transpose(1, 2, 0) if len(delta) else None
    return dict(mean=pooled, paired_delta=pooled-pooled[baseline],
                source_group_macro=source_macro, source_macro_delta=source_macro-source_macro[baseline],
                paired_cluster_percentile_interval=ci,
                valid_draws=int(valid.sum()), dropped_draws=int((~valid).sum()),
                source_groups=group_count, represented_source_groups=int((mass.sum(axis=1)>0).sum()),
                per_group_sums=sums, per_group_mass=mass)


def records_for_effect(result, methods, label, baseline):
    records = []
    for m, name in enumerate(methods):
        records.append(dict(label, method=name, baseline=methods[baseline], metrics=METRICS,
                            means=result['mean'][m].tolist(),
                            paired_delta_method_minus_baseline=result['paired_delta'][m].tolist(),
                            source_group_macro=result['source_group_macro'][m].tolist(),
                            source_macro_delta=result['source_macro_delta'][m].tolist(),
                            paired_cluster_95pct_interval=result['paired_cluster_percentile_interval'][m].tolist()
                            if result['paired_cluster_percentile_interval'] is not None else None,
                            source_groups=result['source_groups'],
                            represented_source_groups=result['represented_source_groups'],
                            valid_bootstrap_draws=result['valid_draws'], dropped_bootstrap_draws=result['dropped_draws']))
    return records


def per_event_values(data, associations, h):
    grouped = defaultdict(list)
    for row in associations:
        if row['event_inside_query'][h] and row['trajectory_eligible'][h]:grouped[row['event_id']].append(row)
    events, values, rows = [], [], []
    for event_id, anchors in sorted(grouped.items()):
        indexes = [r['index'] for r in anchors]
        values.append(np.asarray(data['trajectory_metrics'][indexes, :, h], float).mean(axis=0))
        events.append(anchors[0]['event']);rows.append(anchors)
    return events, np.asarray(values), rows


def select_cases(events, values, anchors, methods, policy):
    """Select extreme paired gains/losses with source/track caps and complete event context."""
    cfg = policy['case_selection'];base = methods.index(policy['baseline']);model = methods.index(cfg['comparison_method'])
    selected, seen = [], set();source_counts = Counter();tracks = set()
    def add(index, reason):
        event = events[index];track = (event['clip'], event['track_id'])
        if event['event_id'] in seen or track in tracks or source_counts[event['source_group']] >= cfg['maximum_cases_per_source_group']:return False
        possible = [r for r in anchors[index] if r['event_context_coverage'][1]]
        if not possible:return False
        main = min(possible, key=lambda r:(abs(r['requested_lead_s']-cfg['primary_anchor_requested_lead_s']),r['index']))
        selected.append(dict(case_id=f'C{len(selected)+1:03d}',reason=reason,event=event,
                             anchor_index=int(main['index']),anchor_timestamp_us=int(main['anchor_timestamp_us']),
                             requested_lead_s=main['requested_lead_s'],event_mean_trajectory_metrics=values[index].tolist(),
                             anchors=[{key:r[key] for key in ['index','requested_lead_s','anchor_timestamp_us','event_context_coverage']} for r in anchors[index]]))
        seen.add(event['event_id']);tracks.add(track);source_counts[event['source_group']]+=1
        return True
    for kind in sorted({e['event_type'] for e in events}):
        candidates = [i for i,e in enumerate(events) if e['event_type']==kind and e['source_role']==cfg['role'] and e['quality_stratum']==cfg['quality_scope']]
        delta = values[:, model, 0]-values[:, base, 0]
        for sign,reason in [(1,'bicycle_gain_over_cv'),(-1,'bicycle_loss_to_cv')]:
            n=0
            for i in sorted(candidates,key=lambda i:(sign*delta[i],events[i]['event_id'])):
                if sign*delta[i] >= 0:continue
                n+=add(i,reason)
                if n>=cfg['gain_and_loss_per_class']:break
    candidates=[i for i,e in enumerate(events) if e['source_role']==cfg['role'] and e['quality_stratum']==cfg['quality_scope']]
    gap=values[:,model,0]-values[:,model,2];n=0
    for i in sorted(candidates,key=lambda i:(-gap[i],events[i]['event_id'])):
        n+=add(i,'bicycle_top1_to_oracle_gap')
        if n>=cfg['ranking_gap_cases']:break
    return selected


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ['merged','collection','benchmark','metrics','analysis-policy','output']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();started=time.time()
    manifest=json.loads((args.merged/'array_manifest.json').read_text());policy=json.loads(args.analysis_policy.read_text())
    benchmark=json.loads(args.benchmark.read_text())
    if digest(args.benchmark)!=manifest['source_protocol']['benchmark_sha256']:raise ValueError('Frozen benchmark changed')
    summary=json.loads((args.merged/'summary.json').read_text())
    if summary['status']!='COMPLETE' or digest(args.merged/'array_manifest.json')!=summary['array_manifest_sha256']:raise ValueError('Consolidated release incomplete')
    data={}
    for key,ref in manifest['arrays'].items():
        if digest(Path(ref['path']))!=ref['sha256']:raise ValueError('Consolidated array changed: '+key)
        data[key]=np.load(ref['path'],mmap_mode='r',allow_pickle=False)
    methods=manifest['methods'];base=methods.index(policy['baseline'])
    shards,clip_codes,events,associations,coverage=score_summary.load_sources(args.collection,benchmark,data)
    groups_by_clip=np.asarray([s['source_group'] for s in shards]);vehicles_by_clip=np.asarray([s['clip'].split('/')[0] for s in shards])
    groups=groups_by_clip[data['clip_code']]
    keys=np.rec.fromarrays([vehicles_by_clip[data['clip_code']],data['track_id'],data['timestamp_us']],names='vehicle,id,time')
    raw_tables=json.loads((args.metrics/'natural_trajectory_metrics.json').read_text())
    macro_tables=json.loads((args.metrics/'fixed_lead_macro_metrics.json').read_text())
    args.output.mkdir(parents=True,exist_ok=False)
    save(args.output/'protocol.json',dict(policy=policy,policy_sha256=digest(args.analysis_policy),
         merged_manifest_sha256=digest(args.merged/'array_manifest.json'),benchmark_sha256=digest(args.benchmark),
         interpretation='Descriptive E0 source-cluster uncertainty; original frozen metric tables remain primary',training_enabled=False,physical_gpus=[]))
    natural=[];event_effects=[];duplicate_counts=[];sources=[];verified=0
    for role,role_name in enumerate(ROLES):
        group_names=np.unique(groups[data['role_code']==role]);gmap={name:i for i,name in enumerate(group_names)}
        for h,horizon in enumerate([1,3,6]):
            indexes=np.flatnonzero((data['role_code']==role)&data['trajectory_eligible'][:,h])
            gi=np.array([gmap[g] for g in groups[indexes]],np.int32);values=np.asarray(data['trajectory_metrics'][indexes,:,h],float)
            dedup,counts=reciprocal_key_weights(keys[indexes],gi);duplicate_counts.append(dict(source_role=role_name,horizon_s=horizon,**counts))
            for name,weight in [('window_weighted',np.ones(len(indexes))),('observation_key_weighted',dedup)]:
                result=paired_cluster_effect(values,gi,weight,len(group_names),base,policy['bootstrap_draws'],policy['bootstrap_seed'],policy['confidence_interval_quantiles'])
                label=dict(source_role=role_name,horizon_s=horizon,estimand=name,windows=len(indexes),effective_key_mass=float(weight.sum()))
                natural.extend(records_for_effect(result,methods,label,base))
                for g,group in enumerate(group_names):sources.append(dict(label,source_group=group,mass=result['per_group_mass'][g].tolist(),weighted_sums=result['per_group_sums'][g].tolist()))
                if name=='window_weighted':
                    for m,method in enumerate(methods):
                        expected=next(r['metrics'] for r in raw_tables if r['source_role']==role_name and r['horizon_s']==horizon and r['method']==method)
                        if not np.allclose(result['mean'][m],expected,atol=1e-7,rtol=1e-7):raise ValueError('Natural summary reconstruction differs')
                        verified+=1
    all_events=[];all_values=[];all_anchors=[]
    for h,horizon in enumerate([1,3,6]):
        es,values,anchors=per_event_values(data,associations,h)
        if h==1:all_events,all_values,all_anchors=es,values,anchors
        for role,role_name in enumerate(ROLES):
            group_names=np.unique(groups[data['role_code']==role]);gmap={name:i for i,name in enumerate(group_names)}
            for scope,scope_name in enumerate(SCOPES):
                ix=np.array([i for i,e in enumerate(es) if e['source_role']==role_name and (not scope or e['quality_stratum']==scope_name)],int)
                if not len(ix):continue
                chosen=[es[i] for i in ix];classes=np.asarray([e['event_type'] for e in chosen]);gi=np.array([gmap[e['source_group']] for e in chosen],int)
                event_keys=np.rec.fromarrays([[e['clip'].split('/')[0] for e in chosen],[e['track_id'] for e in chosen],classes,[e['event_time_us'] for e in chosen]],names='vehicle,id,kind,time')
                dedup,counts=reciprocal_key_weights(event_keys,gi)
                duplicate_counts.append(dict(source_role=role_name,horizon_s=horizon,quality_scope=scope_name,unit='exact_event_time',**counts))
                for name,weight in [('canonical_event_macro',np.ones(len(ix))),('exact_event_key_macro',dedup)]:
                    result=paired_cluster_effect(values[ix],gi,weight,len(group_names),base,policy['bootstrap_draws'],policy['bootstrap_seed'],policy['confidence_interval_quantiles'],classes)
                    label=dict(source_role=role_name,horizon_s=horizon,quality_scope=scope_name,estimand=name,events=len(ix),effective_event_mass=float(weight.sum()))
                    event_effects.extend(records_for_effect(result,methods,label,base))
                    if name=='canonical_event_macro':
                        for m,method in enumerate(methods):
                            expected=next(r['trajectory_metrics'] for r in macro_tables if r['source_role']==role_name and r['horizon_s']==horizon and r['quality_scope']==scope_name and r['event_type']=='all_classes' and r['lead_s']=='all_leads' and r['method']==method)
                            if not np.allclose(result['mean'][m],expected,atol=1e-7,rtol=1e-7):raise ValueError('Event macro reconstruction differs')
                            verified+=1
    cases=select_cases(all_events,all_values,all_anchors,methods,policy)
    for case in cases:
        i=case['anchor_index'];kind=score_summary.KINDS.index(case['event']['event_type'])
        case['anchor_diagnostics']={name:dict(probability=float(data['event_probability'][i,m,1,kind]),ambiguity_mass=float(data['event_ambiguity_mass'][i,m,1,kind]),any_complete_event_mode=bool(data['event_mode_coverage'][i,m,1,kind])) for m,name in enumerate(methods)}
    for name,obj in [('natural_effects',natural),('event_effects',event_effects),('duplicate_counts',duplicate_counts),('source_sufficient_statistics',sources),('failure_cases',dict(status='SELECTED_PENDING_VISUAL_REVIEW',methods=methods,cases=cases))]:save(args.output/(name+'.json'),obj)
    result=dict(status='COMPLETE',inputs=len(data['index']),natural_effect_rows=len(natural),event_effect_rows=len(event_effects),published_metric_cells_reconstructed=verified,cases=len(cases),elapsed_s=time.time()-started,policy_sha256=digest(args.analysis_policy),training_enabled=False,physical_gpus=[])
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
