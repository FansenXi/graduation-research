"""Export audited, named case trajectories for a standalone evaluation replay."""
import argparse,json,time
from collections import OrderedDict
from pathlib import Path
import numpy as np
from calibrate_event_features import digest,save
from causal_baselines import simple_baselines,history_positions
from forecast_events import mode_probabilities
from render_forecast_cases import load_prediction
from score_behavior_motion import trajectory_errors

NAMES={'history_fit_cv_1s':'恒速预测','bicycle_1s_epoch54':'两轮车模型','vehicle_v3_2s_6p5s':'车辆模型'}
EVENTS={'start':'起步','stop':'停步','turn':'转向','reverse':'折返'}


def rounded(a):
    return np.round(np.asarray(a,dtype=float),4).tolist()


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root',type=Path,required=True);ap.add_argument('--output',type=Path,required=True)
    args=ap.parse_args();root=args.root;started=time.time()
    cases_path=root/'batches/B055_direction_selection/failure_cases.json'
    merged=root/'batches/B053_behavior_baselines/runs/R0008_consolidated_motion_scores/results'
    collection=root/'batches/B053_behavior_baselines/runs/R0001_frozen_prediction_collection'
    manifest=json.loads((merged/'array_manifest.json').read_text());methods=manifest['methods'];config=manifest['source_protocol']['method_config']
    scores={}
    for name in ['clip_code','track_id','timestamp_us','trajectory_eligible','trajectory_metrics']:
        ref=manifest['arrays'][name]
        if digest(Path(ref['path']))!=ref['sha256']:raise ValueError('Score array changed: '+name)
        scores[name]=np.load(ref['path'],mmap_mode='r',allow_pickle=False)
    entries=[]
    for path in sorted(collection.glob('rank_*/chunks.jsonl')):
        protocol=json.loads((path.parent/'protocol.json').read_text())
        entries.extend(dict(json.loads(line),rank=protocol['rank'],world_size=protocol['world_size']) for line in path.open())
    cache=OrderedDict();real=[];verified=0;rounding=0.
    for case in json.loads(cases_path.read_text())['cases']:
        index=case['anchor_index'];event=case['event'];raw,chunk=load_prediction(index,entries,cache)
        if int(raw['clip_code'][0])!=int(scores['clip_code'][index]) or int(raw['track_id'][0])!=event['track_id'] or int(raw['timestamp_us'][0])!=case['anchor_timestamp_us']:raise ValueError('Case identity differs')
        if not np.all(raw['gt_mask'][0,:50]):raise ValueError('Missing displayed future')
        predictions=simple_baselines(raw['target_history'],80,config);predictions.update({m:raw['trajectories_'+m] for m in NAMES if m!='history_fit_cv_1s'})
        weights={m:(np.ones((1,1)) if m=='history_fit_cv_1s' else mode_probabilities(raw['logits_'+m])) for m in NAMES}
        history=history_positions(raw['target_history'])[0];future=np.r_[np.zeros((1,2)),raw['gt'][0,:50]]
        result={}
        for m,label in NAMES.items():
            values=trajectory_errors(predictions[m],weights[m],raw['gt'],scores['trajectory_eligible'][index:index+1])[0,1]
            if not np.allclose(values,scores['trajectory_metrics'][index,methods.index(m),1],atol=1e-6,rtol=1e-6):raise ValueError('Published metric mismatch')
            verified+=1;xy=predictions[m][0,:,:50];path=np.concatenate([np.zeros((len(xy),1,2)),xy],axis=1)
            best=int(np.linalg.norm(xy[:,:30]-raw['gt'][0,None,:30],axis=-1).mean(axis=-1).argmin())
            result[m]=dict(label=label,paths=rounded(path),probabilities=rounded(weights[m][0]),top=int(weights[m][0].argmax()),best=best,metrics_3s=rounded(values))
            rounding=max(rounding,float(np.max(np.abs(path-np.round(path,4)))))
        why={'bicycle_gain_over_cv':'两轮车模型误差更小','bicycle_loss_to_cv':'恒速预测误差更小','bicycle_top1_to_oracle_gap':'有更好的备选，首选偏慢'}[case['reason']]
        real.append(dict(id=case['case_id'],kind='recorded',title=EVENTS[event['event_type']]+' · '+why,event_label=EVENTS[event['event_type']],history=rounded(history),future=rounded(future),models=result,event_time_s=round((event['event_time_us']-case['anchor_timestamp_us'])/1e6,4),event_interval_s=rounded([(event['event_time_lower_us']-case['anchor_timestamp_us'])/1e6,(event['event_time_upper_us']-case['anchor_timestamp_us'])/1e6]),quality_note='原始观测待复核' if case['case_id'] in ['C003','C014','C016'] else '自动轨迹标注',source=dict(clip=event['clip'],track_id=event['track_id'],anchor_index=index,anchor_timestamp_us=case['anchor_timestamp_us'],chunk_sha256=chunk['sha256'])))
    source=root/'batches/B054_interaction_probe/runs/R0009_full_mechanism_probe_v1_1/results'
    audit=root/'batches/B054_interaction_probe/runs/R0010_full_probe_audit_v1_1/results/summary.json'
    summary=json.loads((source/'summary.json').read_text());audit_data=json.loads(audit.read_text())
    if not audit_data['passed'] or digest(source/'summary.json')!=audit_data['source_summary_sha256'] or digest(source/'trajectories.npz')!=summary['trajectories_sha256']:raise ValueError('Mechanism audit differs')
    scenes=json.loads((source/'scenarios.json').read_text());lookup={s['scenario_id']:i for i,s in enumerate(scenes)}
    selected=json.loads((root/'batches/B054_interaction_probe/runs/R0013_interaction_findings_figures_v2/figures/cases.json').read_text())['cases']
    mechanism=[]
    titles={'S0026':'让行后继续等待，固定回放会误判碰撞','S0025':'制动线索触发行人起步，固定让行仍可能冲突','S0037':'已经过街，车辆需要避让','S0019':'路线不重叠，行人保持运动','S0032':'等待后的起步风险，恒速预测漏判'}
    with np.load(source/'trajectories.npz',allow_pickle=False) as z:
        for item in selected:
            sid=item['scenario']['scenario_id'];i=lookup[sid];plans=[]
            for a,action in enumerate(['maintain','yield','proceed']):
                response=z['initial_responses'][i,:,a]
                plans.append(dict(id=action,label=['保持车速','减速让行','加速通过'][a],ego=rounded(z['paired_ego'][i,a,:,:3]),pedestrian=rounded(z['paired_pedestrian'][i,a,:,:2]),replay=rounded(z['paired_pedestrian'][i,0,:,:2]),predictions=rounded(response),metrics=next(r['metrics'] for r in item['paired'] if r['action']==action),prediction_metrics=[r for r in item['prediction'] if r['action']==action]))
            mechanism.append(dict(id=sid,kind='mechanism',title=titles[sid],plans=plans,geometry=dict(ego_length=4.9,ego_width=2.,pedestrian_radius=.35),source=dict(case_id=item['case_id'],protocol_sha256=summary['protocol_sha256'])))
    payload=dict(schema='evaluation_demo_v1',dt=.1,real=real,mechanism=mechanism,defaults=dict(case_id='C006',model='bicycle_1s_epoch54'),source=dict(cases_sha256=digest(cases_path),score_manifest_sha256=digest(merged/'array_manifest.json'),mechanism_summary_sha256=digest(source/'summary.json'),mechanism_audit_sha256=digest(audit)))
    args.output.mkdir(parents=True,exist_ok=False)
    (args.output/'demo_data.json').write_text(json.dumps(payload,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n',encoding='utf-8')
    save(args.output/'summary.json',dict(status='EXPORTED_AND_METRICS_RECONSTRUCTED',recorded_cases=len(real),mechanism_cases=len(mechanism),verified_metric_vectors=verified,maximum_display_rounding_error_m=rounding,data_sha256=digest(args.output/'demo_data.json'),source=payload['source'],elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[]))
    print(json.dumps(dict(status='COMPLETE',recorded=len(real),mechanism=len(mechanism),verified_metric_vectors=verified)))


if __name__=='__main__':main()
