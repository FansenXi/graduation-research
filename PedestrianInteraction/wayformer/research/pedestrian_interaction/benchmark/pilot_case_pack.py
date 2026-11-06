"""Freeze a deliberately selected small regression cohort from existing forecasts."""
import argparse
from collections import OrderedDict
import hashlib
import json
from pathlib import Path
import time
import numpy as np

METHODS=['history_fit_cv_1s','bicycle_1s_epoch54','vehicle_v3_2s_6p5s']
INPUT_KEYS=['agent_history','agent_history_mask','agent_interactions','agent_interactions_mask','road_graph','road_graph_mask','traffic_light','traffic_light_mask']

def digest(p):
 h=hashlib.sha256()
 with Path(p).open('rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()

def save(p,obj):
 p=Path(p);p.parent.mkdir(parents=True,exist_ok=True)
 p.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf-8')

def finite(x):return float(x) if np.isfinite(x) else None

def causal_context(context,track_id,at_us,history_s=2.):
 """Select target/ego observations independently; both clocks stop at at_us."""
 t=context['timestamp_us'];mask=(context['track_id']==track_id)&(t<=at_us)&(t>=at_us-round(history_s*1e6))
 et=context['ego_timestamp_us'];em=(et<=at_us)&(et>=at_us-round(history_s*1e6))
 result={'target_timestamp_us':t[mask],'target_world_xy':context['world_xy'][mask],
         'ego_timestamp_us':et[em],'ego_world_xy':context['ego_xy'][em],'ego_yaw_rad':context['ego_yaw_rad'][em]}
 ix=np.flatnonzero((context['track_id']==track_id)&(t==at_us))
 if len(ix)!=1:raise ValueError('Expected one target at the exact query time')
 result['current_crosswalk_signed_distance_m']=context['crosswalk_signed_distance_m'][ix]
 result['current_target_world_yaw_rad']=context['target_world_yaw_rad'][ix]
 result['current_crosswalk_valid']=np.isfinite(result['current_crosswalk_signed_distance_m'])
 result['current_target_world_yaw_valid']=np.isfinite(result['current_target_world_yaw_rad'])
 return result

def evaluate_paths(paths,weights,gt,mask,steps=30):
 paths=np.asarray(paths,float);weights=np.asarray(weights,float);gt=np.asarray(gt,float);mask=np.asarray(mask,bool)
 if paths.ndim!=3 or paths.shape[-1]!=2 or len(weights)!=len(paths):raise ValueError('Expected paths[K,T,2], weights[K]')
 if paths.shape[1]<steps or len(gt)<steps or not mask[:steps].all():raise ValueError('Complete scoring horizon required')
 if not np.isfinite(paths[:,:steps]).all() or not np.isfinite(gt[:steps]).all() or not np.isfinite(weights).all() or np.any(weights<0) or not np.isclose(weights.sum(),1):raise ValueError('Invalid prediction values or probabilities')
 errors=np.linalg.norm(paths[:,:steps]-gt[None,:steps],axis=-1);ade=errors.mean(axis=1);fde=errors[:,-1]
 top=int(weights.argmax());best=int(ade.argmin());selected=paths[top,:steps]
 gt_length=np.linalg.norm(np.diff(np.r_[np.zeros((1,2)),gt[:steps]],axis=0),axis=1).sum()
 pred_length=np.linalg.norm(np.diff(np.r_[np.zeros((1,2)),selected],axis=0),axis=1).sum()
 endpoint=selected[-1]-gt[steps-1];distance=np.linalg.norm(gt[steps-1]);unit=gt[steps-1]/distance if distance>1e-6 else None
 return dict(top_mode=top,best_ade_mode=best,top1_ADE_m=float(ade[top]),top1_FDE_m=float(fde[top]),minK_ADE_m=float(ade[best]),minK_FDE_m=float(fde.min()),
  gt_endpoint_xy_m=gt[steps-1].tolist(),predicted_endpoint_xy_m=selected[-1].tolist(),gt_path_length_m=float(gt_length),predicted_path_length_m=float(pred_length),
  gt_net_displacement_m=float(distance),predicted_net_displacement_m=float(np.linalg.norm(selected[-1])),
  endpoint_along_gt_displacement_error_m=float(endpoint@unit) if unit is not None else None,
  endpoint_cross_gt_displacement_error_m=float(endpoint@np.array([-unit[1],unit[0]])) if unit is not None else None,
  best_mode_probability=float(weights[best]),mode_ADE_m=ade.tolist())

def source_motion(context,track_id,at_us,seconds=3.):
 t=context['timestamp_us'];sel=(context['track_id']==track_id)&(t>=at_us)&(t<=at_us+round(seconds*1e6))
 ts=t[sel];xy=context['world_xy'][sel];step=np.linalg.norm(np.diff(xy,axis=0),axis=1);total=step.sum()
 return dict(observations=len(ts),maximum_gap_s=finite(np.diff(ts).max()/1e6) if len(ts)>1 else None,
  maximum_position_step_m=finite(step.max()) if len(step) else None,
  largest_step_fraction_of_path=float(step.max()/total) if len(step) and total>1e-9 else None,
  point_flagged_observations=int((context['point_flags'][sel]!=0).sum()),edge_flagged_observations=int((context['edge_flags'][sel]!=0).sum()))

def main():
 from causal_baselines import simple_baselines
 from forecast_events import mode_probabilities
 ap=argparse.ArgumentParser(description=__doc__)
 for k in ['root','config','output']:ap.add_argument('--'+k,type=Path,required=True)
 a=ap.parse_args();root=a.root;cfg=json.loads(a.config.read_text());started=time.time()
 cases_path=root/cfg['cases'];cases=json.loads(cases_path.read_text())['cases'];cases=[c for c in cases if c['case_id'] in cfg['case_ids']]
 if [c['case_id'] for c in cases]!=cfg['case_ids']:raise ValueError('Selected cases differ from preregistered order')
 release=root/'batches/B052_benchmark_freeze/manifest_v1.json'
 if digest(release)!=cfg['release_sha256'] or digest(cases_path)!=cfg['cases_sha256']:raise ValueError('Frozen source changed')
 rel=json.loads(release.read_text());shards_ref=rel['files']['source_shards'];sp=Path(shards_ref['path'])
 if digest(sp)!=shards_ref['sha256']:raise ValueError('Source shard index changed')
 shards={x['clip']:x for x in json.loads(sp.read_text())['shards']}
 score_manifest=json.loads((root/'batches/B053_behavior_baselines/runs/R0008_consolidated_motion_scores/results/array_manifest.json').read_text())
 method_cfg=score_manifest['source_protocol']['method_config']
 collection=root/'batches/B053_behavior_baselines/runs/R0001_frozen_prediction_collection';entries=[]
 for p in sorted(collection.glob('rank_*/chunks.jsonl')):
  protocol=json.loads((p.parent/'protocol.json').read_text());entries.extend(dict(json.loads(line),rank=protocol['rank'],world_size=protocol['world_size']) for line in p.open())
 a.output.mkdir(parents=True,exist_ok=False);cache=OrderedDict();rows=[];case_records=[];verified=set()
 for case in cases:
  cid=case['case_id'];event=case['event'];s=shards[event['clip']]
  for name in ['receipt','geometry_context','motion_sidecar']:
   p=Path(s[name+'_path'])
   if digest(p)!=s[name+'_sha256']:raise ValueError('Source changed: '+str(p))
  receipt=json.loads(Path(s['receipt_path']).read_text());dataset=Path(s['receipt_path']).parent.parent
  with np.load(s['geometry_context_path'],allow_pickle=False) as z:context={k:z[k] for k in z.files}
  with np.load(s['motion_sidecar_path'],allow_pickle=False) as z:motion={k:z[k] for k in z.files}
  case_rows=[]
  for anchor in case['anchors']:
   index=anchor['index'];at=anchor['anchor_timestamp_us'];lead=anchor['requested_lead_s']
   matches=[e for e in entries if index%e['world_size']==e['rank'] and e['first_index']<=index<=e['last_index']]
   if len(matches)!=1:raise ValueError('Query not in exactly one prediction chunk')
   e=matches[0];p=Path(e['path'])
   if str(p) not in cache:
    if digest(p)!=e['sha256']:raise ValueError('Prediction bytes changed')
    verified.add(str(p))
    with np.load(p,allow_pickle=False) as z:cache[str(p)]={k:z[k] for k in ['index','receipt_row','track_id','timestamp_us','target_history','history_mask','gt','gt_mask',*[k for m in METHODS[1:] for k in ['trajectories_'+m,'logits_'+m]]]}
    while len(cache)>2:cache.popitem(last=False)
   cache.move_to_end(str(p));data=cache[str(p)];pos=np.flatnonzero(data['index']==index)
   if len(pos)!=1:raise ValueError('Query index repeated or missing')
   j=int(pos[0]);raw={k:v[j] for k,v in data.items()}
   if int(raw['track_id'])!=event['track_id'] or int(raw['timestamp_us'])!=at:raise ValueError('Frozen query identity differs')
   sr=receipt['samples'][int(raw['receipt_row'])]
   if sr['track_id']!=event['track_id'] or sr['timestamp_us']!=at:raise ValueError('Receipt row identity differs')
   original=dataset/sr['path']
   if digest(original)!=sr['sha256']:raise ValueError('Original model NPZ changed')
   with np.load(original,allow_pickle=False) as z:sample={k:z[k] for k in z.files}
   if not np.array_equal(sample['agent_history'][:,0],raw['target_history'],equal_nan=True) or not np.array_equal(sample['agent_future'],raw['gt'],equal_nan=True) or not np.array_equal(sample['agent_future_mask'],raw['gt_mask']):raise ValueError('Collected model tensors differ from original NPZ')
   ix=np.flatnonzero((motion['track_id']==event['track_id'])&(motion['timestamp_us']==at))
   if len(ix)!=1:raise ValueError('Motion label key not unique')
   qid=cid+'_lead_'+str(lead).replace('.','p');q=a.output/'cases'/qid;q.mkdir(parents=True)
   inp={k:sample[k] for k in INPUT_KEYS};np.savez_compressed(q/'input.npz',**inp)
   aux=causal_context(context,event['track_id'],at,cfg['history_s']);np.savez_compressed(q/'context_input.npz',**aux)
   span=(context['track_id']==event['track_id'])&(context['timestamp_us']>=at)&(context['timestamp_us']<=at+5000000)
   reference=dict(agent_future=sample['agent_future'],agent_future_mask=sample['agent_future_mask'],event_labels=motion['event_labels'][ix[0]],event_context_coverage=motion['event_context_coverage'][ix[0]],
    world_timestamp_us=context['timestamp_us'][span],world_xy=context['world_xy'][span],point_flags=context['point_flags'][span],edge_flags=context['edge_flags'][span],
    recorded_ego_route_clearance_m=context['recorded_ego_route_clearance_m'][span],closest_route_timestamp_us=context['closest_route_timestamp_us'][span])
   np.savez_compressed(q/'reference.npz',**reference)
   predictions=simple_baselines(raw['target_history'][None],80,method_cfg);metrics={};saved={}
   for m in METHODS:
    paths=predictions[m][0] if m==METHODS[0] else raw['trajectories_'+m]
    weights=np.ones(1) if m==METHODS[0] else mode_probabilities(raw['logits_'+m][None])[0]
    saved['paths_'+m]=paths;saved['probabilities_'+m]=weights
    metrics[m]=evaluate_paths(paths,weights,raw['gt'],raw['gt_mask'],30)
   np.savez_compressed(q/'baseline_predictions.npz',**saved)
   record=dict(query_id=qid,case_id=cid,event=event,requested_lead_s=lead,actual_event_lead_s=(event['event_time_us']-at)/1e6,anchor_timestamp_us=at,anchor_index=index,
    source_role='development_case_regression_from_previously_inspected_reserved_sources',source_npz=dict(path=str(original),sha256=sr['sha256']),source_chunk=dict(path=str(p),sha256=e['sha256']),source_receipt=dict(path=s['receipt_path'],sha256=s['receipt_sha256']),
    raw_clip=receipt['input'],feature_cutoff_us=at,original_history_valid_segments=int(sample['agent_history_mask'].sum()),
    current_crosswalk_distance_m=finite(aux['current_crosswalk_signed_distance_m'][0]),ego_history_age_s=finite((at-int(aux['ego_timestamp_us'][-1]))/1e6) if len(aux['ego_timestamp_us']) else None,
    metrics_3s=metrics,source_motion_next_3s=source_motion(context,event['track_id'],at),
    reference_review='source_sensor_review_pending' if cid in cfg['sensor_review_case_ids'] else 'automatic_motion_reference',
    files=[dict(path=str((q/f).relative_to(a.output)),sha256=digest(q/f)) for f in ['input.npz','context_input.npz','reference.npz','baseline_predictions.npz']])
   save(q/'case.json',record);rows.append(record);case_rows.append(qid)
  case_records.append(dict(case_id=cid,event=event,selected_anchor_timestamp_us=case['anchor_timestamp_us'],query_ids=case_rows,prior_selection_reason=case['reason'],source_geometry=dict(path=s['geometry_context_path'],sha256=s['geometry_context_sha256'])))
  save(a.output/'status.json',dict(status='RUNNING',completed_cases=len(case_records),queries=len(rows),planned_cases=len(cases)))
 with (a.output/'queries.jsonl').open('x',encoding='utf-8') as f:
  for row in rows:f.write(json.dumps(row,ensure_ascii=False,allow_nan=False)+'\n')
 save(a.output/'manifest.json',dict(status='COMPLETE',purpose=cfg['purpose'],selection='Purposive previously inspected event cases; fixed development regression cohort',case_count=len(case_records),query_count=len(rows),cases=case_records,methods=METHODS,input_keys=INPUT_KEYS,
  cases_sha256=digest(cases_path),release_sha256=digest(release),config=cfg,config_sha256=digest(a.config),query_manifest_sha256=digest(a.output/'queries.jsonl'),prediction_chunks_hash_verified=len(verified),training_enabled=False,physical_gpus=[],elapsed_s=time.time()-started))
 save(a.output/'status.json',dict(status='COMPLETE',completed_cases=len(case_records),queries=len(rows)))
 print(json.dumps(dict(status='COMPLETE',cases=len(case_records),queries=len(rows),chunks=len(verified))))

if __name__=='__main__':main()