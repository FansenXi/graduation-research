"""Diagnose ranking, phase and speed gaps on the fixed small development cohort."""
import argparse,json,time
from pathlib import Path
import numpy as np
from pilot_case_pack import digest,save,evaluate_paths
from timed_transition_bank import transition_bank


def rephase(paths,rate,delay_s,steps=30,dt_s=.1):
 """Re-time an existing polyline, keeping its current position at the origin."""
 paths=np.asarray(paths,float);grid=np.arange(paths.shape[1]+1)*dt_s
 requested=np.maximum(rate*np.arange(1,steps+1)*dt_s-delay_s,0.);base=max(-delay_s,0.)
 if max(requested.max(),base)>grid[-1]+1e-8:raise ValueError('Requested prediction exceeds native forecast horizon')
 result=np.empty((len(paths),steps,2));full=np.concatenate([np.zeros((len(paths),1,2)),paths],axis=1)
 for k in range(len(paths)):
  for d in range(2):result[k,:,d]=np.interp(requested,grid,full[k,:,d])-np.interp(base,grid,full[k,:,d])
 return result


def best(paths,gt):
 paths=np.asarray(paths,dtype=np.float64);gt=np.asarray(gt,dtype=np.float64)
 ade=np.linalg.norm(paths[:,:30]-gt[None,:30],axis=-1).mean(axis=1);j=int(ade.argmin())
 return dict(ADE_m=float(ade[j]),mode=j,endpoint_xy_m=paths[j,29].tolist(),max_step_speed_mps=float(np.linalg.norm(np.diff(np.r_[np.zeros((1,2)),paths[j,:30]],axis=0),axis=1).max()/.1))


def best_grid(paths,gt,rates,delays):
 answer=None
 for rate in rates:
  for delay in delays:
   value=best(rephase(paths,rate,delay),gt);value.update(rate=float(rate),delay_s=float(delay))
   if answer is None or value['ADE_m']<answer['ADE_m']-1e-12:answer=value
 return answer


def main():
 ap=argparse.ArgumentParser(description=__doc__)
 for name in ['pack','config','bank-config','output']:ap.add_argument('--'+name,type=Path,required=True)
 a=ap.parse_args();started=time.time();cfg=json.loads(a.config.read_text(encoding='utf-8'));manifest=json.loads((a.pack/'manifest.json').read_text(encoding='utf-8'))
 if digest(a.pack/'manifest.json')!=cfg['pack_manifest_sha256'] or digest(a.pack/'queries.jsonl')!=manifest['query_manifest_sha256'] or digest(a.bank_config)!=cfg['bank_config_sha256']:raise ValueError('Frozen diagnostic input changed')
 rows=[json.loads(x) for x in (a.pack/'queries.jsonl').read_text(encoding='utf-8').splitlines()];bank_cfg=json.loads(a.bank_config.read_text(encoding='utf-8'));a.output.mkdir(parents=True,exist_ok=False);results=[];max_identity_error=0.;trajectories={};oracle_checks=0
 for row in rows:
  q=a.pack/'cases'/row['query_id']
  for ref in row['files']:
   if digest(a.pack/ref['path'])!=ref['sha256']:raise ValueError('Case payload changed')
  with np.load(q/'input.npz',allow_pickle=False) as z:history=z['agent_history'][:,0][None]
  with np.load(q/'reference.npz',allow_pickle=False) as z:gt=z['agent_future'];mask=z['agent_future_mask']
  if not np.all(mask[:30]):raise ValueError('Scoring horizon incomplete')
  with np.load(q/'baseline_predictions.npz',allow_pickle=False) as z:paths=z['paths_bicycle_1s_epoch54'];prob=z['probabilities_bicycle_1s_epoch54']
  original=evaluate_paths(paths,prob,gt,mask);expected=row['metrics_3s']['bicycle_1s_epoch54']
  if abs(original['top1_ADE_m']-expected['top1_ADE_m'])>1e-9:raise ValueError('Baseline score differs')
  identity=rephase(paths,1.,0.);max_identity_error=max(max_identity_error,float(np.abs(identity-paths[:,:30]).max()))
  native=best(paths,gt);phase=best_grid(paths,gt,[1.],cfg['phase_delay_s']);speed=best_grid(paths,gt,cfg['speed_rates'],[0.]);both=best_grid(paths,gt,cfg['speed_rates'],cfg['phase_delay_s'])
  immediate=transition_bank(history,30,bank_cfg,delayed=False)[0];delayed=transition_bank(history,30,bank_cfg,delayed=True)[0]
  rule_now=best(immediate,gt);rule_later=best(delayed,gt)
  if native['ADE_m']>original['top1_ADE_m']+1e-9 or max(phase['ADE_m'],speed['ADE_m'])>native['ADE_m']+1e-9 or both['ADE_m']>min(phase['ADE_m'],speed['ADE_m'])+1e-9:raise ValueError('Nested diagnostic upper bounds inconsistent')
  oracle_checks+=1
  record=dict(query_id=row['query_id'],case_id=row['case_id'],event_type=row['event']['event_type'],requested_lead_s=row['requested_lead_s'],timestamp_us=row['anchor_timestamp_us'],original=original,native_best=native,phase_best=phase,speed_best=speed,phase_speed_best=both,rule_immediate_best=rule_now,rule_delayed_best=rule_later,
   ranking_headroom_m=original['top1_ADE_m']-native['ADE_m'],phase_extra_headroom_m=native['ADE_m']-phase['ADE_m'],speed_extra_headroom_m=native['ADE_m']-speed['ADE_m'],phase_speed_extra_headroom_m=native['ADE_m']-both['ADE_m'])
  results.append(record);top=int(prob.argmax());qid=row['query_id'];trajectories[qid+'_gt']=gt[:30];trajectories[qid+'_top']=paths[top,:30];trajectories[qid+'_native_best']=paths[native['mode'],:30];trajectories[qid+'_phase_speed_best']=rephase(paths,both['rate'],both['delay_s'])[both['mode']];trajectories[qid+'_rule_delayed_best']=delayed[rule_later['mode']]
 with (a.output/'diagnosis.jsonl').open('x',encoding='utf-8') as f:
  for row in results:f.write(json.dumps(row,allow_nan=False)+'\n')
 np.savez_compressed(a.output/'diagnostic_trajectories.npz',**trajectories)
 selected=[]
 for case in manifest['cases']:
  item=next(x for x in results if x['case_id']==case['case_id'] and x['timestamp_us']==case['selected_anchor_timestamp_us']);selected.append(item)
 save(a.output/'selected_cases.json',dict(cases=selected))
 save(a.output/'summary.json',dict(status='COMPLETE',purpose='Ground-truth-selected development diagnostics, to locate candidate/ranking/time-scale gaps',queries=len(results),cases=manifest['case_count'],config=cfg,bank_config_sha256=digest(a.bank_config),source_pack_manifest_sha256=digest(a.pack/'manifest.json'),candidate_budgets=dict(native=6,phase=6*len(cfg['phase_delay_s']),speed=6*len(cfg['speed_rates']),combined=6*len(cfg['phase_delay_s'])*len(cfg['speed_rates']),each_rule_bank=6),baseline_vectors_checked=len(results),identity_max_error_m=max_identity_error,nested_bound_checks=oracle_checks,diagnosis_sha256=digest(a.output/'diagnosis.jsonl'),trajectory_sha256=digest(a.output/'diagnostic_trajectories.npz'),elapsed_s=time.time()-started,optimizer_steps=0,training_enabled=False,physical_gpus=[]))
 print(json.dumps(dict(status='COMPLETE',cases=manifest['case_count'],queries=len(results),identity_max_error_m=max_identity_error)))
if __name__=='__main__':main()