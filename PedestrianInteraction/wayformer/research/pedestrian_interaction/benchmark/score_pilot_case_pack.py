"""Evaluate all queries in a fixed case pack, retaining per-case regression scores."""
import argparse,json,time
from collections import defaultdict
from pathlib import Path
import numpy as np
from pilot_case_pack import digest,save,evaluate_paths,METHODS

def main():
 ap=argparse.ArgumentParser(description=__doc__)
 ap.add_argument('--pack',type=Path,required=True);ap.add_argument('--output',type=Path,required=True)
 group=ap.add_mutually_exclusive_group(required=True);group.add_argument('--baseline',choices=METHODS);group.add_argument('--predictions-dir',type=Path)
 a=ap.parse_args();manifest=json.loads((a.pack/'manifest.json').read_text());p=a.pack/'queries.jsonl'
 if digest(p)!=manifest['query_manifest_sha256']:raise ValueError('Query manifest changed')
 rows=[json.loads(line) for line in p.open()];results=[];started=time.time()
 for row in rows:
  q=a.pack/'cases'/row['query_id']
  for ref in row['files']:
   if digest(a.pack/ref['path'])!=ref['sha256']:raise ValueError('Case file changed: '+ref['path'])
  with np.load(q/'reference.npz',allow_pickle=False) as z:gt=z['agent_future'];mask=z['agent_future_mask']
  prediction=q/'baseline_predictions.npz' if a.baseline else a.predictions_dir/(row['query_id']+'.npz')
  with np.load(prediction,allow_pickle=False) as z:
   if a.baseline:paths=z['paths_'+a.baseline];weights=z['probabilities_'+a.baseline]
   else:
    if int(z['timestamp_us'])!=row['anchor_timestamp_us'] or int(z['track_id'])!=row['event']['track_id'] or str(z['clip'])!=row['event']['clip']:raise ValueError('Prediction identity mismatch')
    paths=z['paths'];weights=z['probabilities']
   metrics=evaluate_paths(paths,weights,gt,mask,30)
  if a.baseline:
   expected=row['metrics_3s'][a.baseline]
   for key in ['top1_ADE_m','top1_FDE_m','minK_ADE_m','minK_FDE_m']:
    if not np.isclose(metrics[key],expected[key],rtol=1e-9,atol=1e-9):raise ValueError('Baseline regression changed')
  results.append(dict(query_id=row['query_id'],case_id=row['case_id'],event_type=row['event']['event_type'],requested_lead_s=row['requested_lead_s'],prediction_sha256=digest(prediction),metrics=metrics))
 if len(results)!=manifest['query_count']:raise ValueError('Incomplete query coverage')
 groups=defaultdict(list)
 for row in results:groups[row['event_type']].append(row)
 a.output.mkdir(parents=True,exist_ok=False)
 with (a.output/'scores.jsonl').open('x',encoding='utf-8') as f:
  for row in results:f.write(json.dumps(row,allow_nan=False)+'\n')
 save(a.output/'summary.json',dict(status='COMPLETE',purpose='Selected development-case regression; inspect each case and lead',cases=manifest['case_count'],queries=len(results),baseline=a.baseline,groups={k:dict(queries=len(v),mean_top1_ADE_m=float(np.mean([x['metrics']['top1_ADE_m'] for x in v]))) for k,v in groups.items()},query_manifest_sha256=digest(p),scores_sha256=digest(a.output/'scores.jsonl'),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[]))
 print(json.dumps(dict(status='COMPLETE',queries=len(results),baseline=a.baseline)))
if __name__=='__main__':main()