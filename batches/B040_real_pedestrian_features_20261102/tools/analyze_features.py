"""Summarize recorded motion with physical time, source roles and deduplication."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
import csv
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
SOURCE = ROOT.parent/'PedestrianInteraction'
OUT = BATCH/'results/features_v1'
CONFIG = json.loads((BATCH/'configs/features.json').read_text('utf-8'))
READS = {}

def read_json(p):
    p = Path(p); raw = p.read_bytes()
    READS[str(p)] = {'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()}
    return json.loads(raw)

def save(name, value):
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')

def quant(values):
    a=np.asarray([x for x in values if x is not None],dtype=float)
    a=a[np.isfinite(a)]
    return {'n':len(a),'q10_q25_q50_q75_q90':np.quantile(a,CONFIG['quantiles']).tolist()} if len(a) else {'n':0}

def moving_sides(kind):
    return ['future'] if kind=='start' else ['past'] if kind=='stop' else ['past','future']

def extra_clean(e):
    return e['quality_stratum']=='multi_frame_supported' and all(
        e['motion_support'][s]['largest_step_fraction'] < CONFIG['extra_clean_moving_flank_largest_step_fraction_upper'] and
        e['motion_support'][s]['adjacent_median_speed_mps'] >= CONFIG['extra_clean_moving_flank_adjacent_median_speed_lower_mps']
        for s in moving_sides(e['event_type']))

def summary(rows):
    out={}
    for kind in ['start','stop','turn','reverse']:
        group=[x for x in rows if x['event_type']==kind]
        fields={'boundary_width_s':[(x['event_time_upper_us']-x['event_time_lower_us'])/1e6 for x in group]}
        for side in ['past','future']:
            for f in ['robust_speed_mps','endpoint_speed_mps','adjacent_median_speed_mps','largest_step_fraction','path_efficiency']:
                fields[side+'/'+f]=[x['motion_support'][side].get(f) for x in group]
        # Direction is meaningful for the two moving sides of turn/reverse.
        if kind in ['turn','reverse']:
            fields['robust_direction_angle_deg']=[x['motion_support'].get('robust_direction_angle_deg') for x in group]
        out[kind]={'events':len(group),'source_groups':len({x['source_group'] for x in group}),
                   'metrics':{k:quant(v) for k,v in fields.items()}}
    return out

def segments(t, xy, span=.5):
    """Chord speeds at window centers, preserving timestamp gaps."""
    ts=[]; vv=[]; vectors=[]
    for i in range(len(t)):
        j=int(np.searchsorted(t,t[i]+span-.006))
        if j>=len(t) or abs(t[j]-t[i]-span)>.006: continue
        if np.diff(t[i:j+1]).max()>CONFIG['maximum_gap_s']: continue
        vec=(xy[j]-xy[i])/(t[j]-t[i])
        ts.append((t[j]+t[i])/2);vv.append(float(np.linalg.norm(vec)));vectors.append(vec.tolist())
    return np.asarray(ts),np.asarray(vv),np.asarray(vectors)

def episodes(t, mask):
    """Observed consecutive speed-state spans; endpoints remain censored."""
    result=[]; start=None; left_censored=False
    for i,v in enumerate(mask):
        continuous=i==0 or t[i]-t[i-1]<=CONFIG['maximum_gap_s']
        if start is not None and (not v or not continuous):
            end=i-1
            result.append({'lower_s':float(t[start]-.05),'upper_s':float(t[end]+.05),
                'observed_duration_s':float(t[end]-t[start]+.1),
                'left_censored':left_censored,'right_censored':not continuous})
            start=None
        if v and start is None:
            start=i;left_censored=i==0 or not continuous
    if start is not None:
        result.append({'lower_s':float(t[start]-.05),'upper_s':float(t[-1]+.05),
            'observed_duration_s':float(t[-1]-t[start]+.1),
            'left_censored':left_censored,'right_censored':True})
    return result

def angle(a,b):
    n=np.linalg.norm(a)*np.linalg.norm(b)
    return float(np.degrees(np.arccos(np.clip(a@b/n,-1,1)))) if n>1e-10 else None

def case_features(c):
    dt=.1; h=np.asarray(c['history']); f=np.asarray(c['future']); event=c['event_time_s']
    xy=np.concatenate([h[:-1],f]); t=np.arange(-len(h)+1,len(f))*dt
    st, speed, vectors=segments(t,xy)
    initial=np.mean(np.diff(h[-11:],axis=0),axis=0)
    direction=initial/max(1e-10,np.linalg.norm(initial))
    projected=f@direction
    model=c['models']['bicycle_1s_epoch54']
    paths=np.asarray(model['paths']); top=paths[model['top']]; best=paths[model['best']]
    return {'case_id':c['id'],'label':c['event_label'],'event_time_s':event,
        'quality_note':c['quality_note'],'source':c['source'],
        'fit_usage':False,'one_second_chord_speeds_mps':[float(np.linalg.norm(f[i+10]-f[i])) for i in [0,10,20,30,40]],
        'one_second_observed_arc_lengths_m':[float(np.linalg.norm(np.diff(f[i:i+11],axis=0),axis=1).sum()) for i in [0,10,20,30,40]],
        'displacement_3s_m':float(np.linalg.norm(f[30])),
        'min_progress_in_initial_direction_m':float(projected.min()),
        'max_progress_in_initial_direction_m':float(projected.max()),
        'maximum_progress_time_s':int(projected.argmax())*.1,
        'direction_change_first_last_second_deg':angle(f[10]-f[0],f[-1]-f[-11])
            if min(np.linalg.norm(f[10]-f[0]),np.linalg.norm(f[-1]-f[-11]))>=.5 else None,
        'speed_windows':{'center_time_s':st.tolist(),'chord_speed_mps':speed.tolist()},
        'observed_low_speed_spans':episodes(st,speed<CONFIG['low_speed_mps']),
        'top_mode':model['top'],'oracle_best_mode':model['best'],
        'top_probability':model['probabilities'][model['top']],
        'oracle_best_probability':model['probabilities'][model['best']],
        'actual_3s_xy_m':f[30].tolist(),'top_3s_xy_m':top[30].tolist(),'oracle_best_3s_xy_m':best[30].tolist()}

def main():
    OUT.mkdir(parents=True,exist_ok=True)
    raw=BATCH/'records/raw/source_extract_v1/calibration_events.jsonl'
    payload=raw.read_bytes();READS[str(raw)]={'bytes':len(payload),'sha256':hashlib.sha256(payload).hexdigest()}
    rows=[json.loads(x) for x in payload.splitlines()]
    assert len({x['event_id'] for x in rows})==len(rows)
    assert {x['source_role'] for x in rows}=={'calibration'}
    unique={};duplicates=[]
    for e in sorted(rows,key=lambda x:(x['quality_stratum']!='multi_frame_supported',x['event_id'])):
        key=tuple(e[k] for k in CONFIG['duplicate_key'])
        if key in unique:duplicates.append({'kept':unique[key]['event_id'],'duplicate':e['event_id'],'key':key})
        else:unique[key]=e
    dedup=list(unique.values())
    strong=[e for e in dedup if e['quality_stratum']=='multi_frame_supported']
    clean=[e for e in dedup if extra_clean(e)]
    event_result={'source_records':len(rows),'exact_observation_units':len(dedup),
        'duplicate_extra_records':len(duplicates),'source_groups':len({e['source_group'] for e in dedup}),
        'multi_frame_supported_units':len(strong),'extra_clean_units':len(clean),
        'unit':'canonical geometric event after exact source_group/track/kind/time deduplication',
        'all_calibration':summary(dedup),'multi_frame_supported':summary(strong),'extra_clean':summary(clean),
        'fit_role':'calibration','population_event_rates_estimated':False}
    save('event_distributions.json',event_result);save('exact_duplicates.json',duplicates)
    targets={'status':'proposal_for_next_NPC_version','fit_role':'calibration',
        'source_units':len(strong),'source_event_file_sha256':read_json(BATCH/'records/source_extract_v1/source_manifest.json')['source_sha256'],
        'sampling_unit':'event; action-conditioned one-second flank statistics',
        'empirical_targets':{k:{'events':v['events'],
            'past_speed_mps':v['metrics']['past/robust_speed_mps'],
            'future_speed_mps':v['metrics']['future/robust_speed_mps'],
            'direction_angle_deg':v['metrics'].get('robust_direction_angle_deg')}
            for k,v in event_result['multi_frame_supported'].items()},
        'generator_requirements':['persistent_action_and_elapsed_duration','smooth_speed_changes',
            'two_dimensional_heading_and_goal_candidates','stop_resume_and_reverse_sequences',
            'separate_stationary_observation_noise'],
        'next_measurements':['complete_dwell_duration_with_censoring','context_conditioned_start_stop',
            'ego_deceleration_to_pedestrian_response_timing','continuous_motion_acceleration'],
        'B039_policy_updated':False,'cyclist_parameters_fitted':False,
        'gallery_cases_used_for_fitting':False}
    (BATCH/'configs/calibration_targets.json').write_text(json.dumps(targets,ensure_ascii=False,indent=2)+'\n','utf-8')
    with (OUT/'event_quantiles.csv').open('w',newline='',encoding='utf-8-sig') as f:
        w=csv.writer(f);w.writerow(['stratum','kind','metric','n','q10','q25','q50','q75','q90'])
        for stratum in ['all_calibration','multi_frame_supported','extra_clean']:
            for kind,g in event_result[stratum].items():
                for metric,q in g['metrics'].items():w.writerow([stratum,kind,metric,q['n'],*q.get('q10_q25_q50_q75_q90',[])])
    calib=read_json(SOURCE/'batches/B050_behavior_benchmark_design/runs/R0004_full_event_calibration/results/summary.json')
    hist_cfg=read_json(SOURCE/'batches/B050_behavior_benchmark_design/runs/R0004_full_event_calibration/_sources/calibration_config.json')
    edges=np.asarray(hist_cfg['histogram_edges']['speed_mps']);stats={}
    for key in ['past_speed_1s','future_speed_1s']:
        h=calib['metrics'][key];bins=np.asarray(h['histogram']);n=h['count']
        assert bins.sum()==n
        stats[key]={'count':n,'mean_mps':h['sum']/n,'below_0p2_count':int(bins[edges[1:]<=.2].sum()),
            'at_least_0p5_count':int(bins[edges[:-1]>=.5].sum()),'histogram':bins.tolist(),'edges_mps':edges.tolist(),
            'unit':'eligible overlapping physical-time windows, not unique persons'}
    joint=np.asarray(calib['joints']['direction_by_min_speed_1s']['histogram'])
    angles=np.asarray(hist_cfg['histogram_edges']['angle_deg'])
    for name,mask in [('min_side_below_0p2',edges[1:]<=.2),('both_sides_at_least_0p5',edges[:-1]>=.5)]:
        n=int(joint[mask].sum());hits=int(joint[mask][:,angles[:-1]>=45].sum())
        stats[name]={'windows':n,'angle_ge_45deg':hits,'fraction':hits/n}
    save('natural_window_statistics.json',stats)
    demo=read_json(SOURCE/'batches/B057_evaluation_demo/runs/R0001_case_export/results/demo_data.json')
    failures=read_json(SOURCE/'batches/B055_direction_selection/failure_cases.json')
    provenance={x['case_id']:x for x in failures['cases']}
    cases=[]
    for c in demo['real']:
        z=case_features(c);z['source_role']=provenance[c['id']]['event']['source_role'];z['original_review_note']=provenance[c['id']]['review_note'];cases.append(z)
    save('gallery_case_features.json',cases)
    tracks=read_json(BATCH/'records/raw/source_extract_v1/track_sample.json')
    excerpts=[]
    for tr in tracks:
        t=(np.asarray(tr['timestamp_us'],dtype=np.int64)-tr['event_time_us'])/1e6
        xy=np.asarray(tr['xy_world_m']); st,sp,vec=segments(t,xy)
        assert tr['source_role']=='calibration'
        r={k:tr[k] for k in ['event_id','source_role','clip','track_id','source_group','event_type','cache_sha256']}
        r.update(relative_time_coverage_s=[float(t.min()),float(t.max())],largest_gap_s=float(np.diff(t).max()),
            speed_window_s=.5,speed_center_time_s=st.tolist(),chord_speeds_mps=sp.tolist(),
            speed_quantiles=quant(sp),low_speed_spans=episodes(st,sp<.2),
            diagnostic_only=True,sampling='8 events per kind, source-group-diverse hash order')
        excerpts.append(r)
    save('calibration_excerpt_features.json',excerpts)
    # Every included source file gets a concrete version; source-project files are read only.
    for rel in ['batches/B050_behavior_benchmark_design/protocol_v1_2.json',
                'batches/B050_behavior_benchmark_design/provenance_review_v2.txt',
                'batches/B055_direction_selection/findings_v3.json',
                'batches/B057_evaluation_demo/演示说明.txt']:
        read_json(SOURCE/rel) if rel.endswith('.json') else READS.update({str(SOURCE/rel):{
            'bytes':(SOURCE/rel).stat().st_size,'sha256':hashlib.sha256((SOURCE/rel).read_bytes()).hexdigest()}})
    read_json(BATCH/'records/source_extract_v1/source_manifest.json')
    save('input_manifest.json',{'created_at':datetime.now(timezone.utc).isoformat(),'files':READS,
        'config_sha256':hashlib.sha256((BATCH/'configs/features.json').read_bytes()).hexdigest(),
        'code_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'numpy_version':np.__version__,'python_version':sys.version,'gpu_used':False})
    print(json.dumps({'records':len(rows),'dedup':len(dedup),'strong':len(strong),'extra_clean':len(clean),
        'natural':{k:{x:v for x,v in d.items() if x not in ['histogram','edges_mps']} for k,d in stats.items()},
        'strong_by_kind':{k:{'n':v['events'],'past':v['metrics']['past/robust_speed_mps'],
        'future':v['metrics']['future/robust_speed_mps'],'angle':v['metrics'].get('robust_direction_angle_deg')}
        for k,v in event_result['multi_frame_supported'].items()}},ensure_ascii=False))

if __name__=='__main__':main()
