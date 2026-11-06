"""Audit every frozen pilot input and test the new-prediction scoring interface."""
import argparse,json,subprocess,sys,time
from pathlib import Path
import numpy as np
from pilot_case_pack import digest,save,INPUT_KEYS

def main():
 ap=argparse.ArgumentParser(description=__doc__)
 for k in ['pack','output']:ap.add_argument('--'+k,type=Path,required=True)
 a=ap.parse_args();started=time.time();manifest=json.loads((a.pack/'manifest.json').read_text());rows=[json.loads(s) for s in (a.pack/'queries.jsonl').read_text().splitlines()];a.output.mkdir(parents=True,exist_ok=False);pred=a.output/'interface_predictions';pred.mkdir();checked=0
 if digest(a.pack/'queries.jsonl')!=manifest['query_manifest_sha256']:raise ValueError('Query manifest changed')
 for row in rows:
  q=a.pack/'cases'/row['query_id']
  if digest(row['source_npz']['path'])!=row['source_npz']['sha256']:raise ValueError('Source sample changed')
  for ref in row['files']:
   if digest(a.pack/ref['path'])!=ref['sha256']:raise ValueError('Frozen case file changed')
  with np.load(q/'input.npz',allow_pickle=False) as inp,np.load(row['source_npz']['path'],allow_pickle=False) as original,np.load(q/'reference.npz',allow_pickle=False) as ref:
   if set(inp.files)!=set(INPUT_KEYS):raise ValueError('Input keys differ')
   for key in INPUT_KEYS:
    if not np.array_equal(inp[key],original[key],equal_nan=True):raise ValueError('Input bytes/values differ')
   if not np.array_equal(ref['agent_future'],original['agent_future'],equal_nan=True):raise ValueError('Reference differs')
  with np.load(q/'context_input.npz',allow_pickle=False) as z:
   for key in ['target_timestamp_us','ego_timestamp_us']:
    if np.any(z[key]>row['anchor_timestamp_us']):raise ValueError('Future context leaked')
   if 'recorded_ego_route_clearance_m' in z.files or 'closest_route_timestamp_us' in z.files:raise ValueError('Future route field leaked')
  with np.load(q/'baseline_predictions.npz',allow_pickle=False) as z:
   values=dict(paths=z['paths_bicycle_1s_epoch54'],probabilities=z['probabilities_bicycle_1s_epoch54'],clip=np.asarray(row['event']['clip']),track_id=np.asarray(row['event']['track_id']),timestamp_us=np.asarray(row['anchor_timestamp_us']))
  np.savez_compressed(pred/(row['query_id']+'.npz'),**values);checked+=1
 cmd=[sys.executable,str(Path(__file__).with_name('score_pilot_case_pack.py')),'--pack',str(a.pack),'--predictions-dir',str(pred),'--output',str(a.output/'interface_scores')]
 result=subprocess.run(cmd,capture_output=True,text=True);save(a.output/'interface_command.json',dict(command=cmd,exit_code=result.returncode,stdout=result.stdout,stderr=result.stderr))
 if result.returncode!=0:raise RuntimeError(result.stderr)
 scores=[json.loads(s) for s in (a.output/'interface_scores/scores.jsonl').read_text().splitlines()]
 for old,new in zip(rows,scores):
  if old['query_id']!=new['query_id']:raise ValueError('Score order differs')
  for key in ['top1_ADE_m','top1_FDE_m','minK_ADE_m','minK_FDE_m']:
   if abs(old['metrics_3s']['bicycle_1s_epoch54'][key]-new['metrics'][key])>1e-9:raise ValueError('Scoring round-trip differs')
 bad=a.output/'wrong_identity_prediction';bad.mkdir();first=rows[0]
 with np.load(pred/(first['query_id']+'.npz'),allow_pickle=False) as z:values={k:z[k] for k in z.files}
 values['timestamp_us']=values['timestamp_us']+1;np.savez_compressed(bad/(first['query_id']+'.npz'),**values)
 badcmd=[sys.executable,str(Path(__file__).with_name('score_pilot_case_pack.py')),'--pack',str(a.pack),'--predictions-dir',str(bad),'--output',str(a.output/'should_not_be_created')]
 failure=subprocess.run(badcmd,capture_output=True,text=True)
 save(a.output/'expected_identity_rejection.json',dict(command=badcmd,exit_code=failure.returncode,stdout=failure.stdout,stderr=failure.stderr,expected_error='Prediction identity mismatch'))
 if failure.returncode==0 or 'Prediction identity mismatch' not in failure.stderr:raise ValueError('Bad identity was not rejected for the expected reason')
 summary=dict(status='PASSED',cases=manifest['case_count'],queries_checked=checked,source_inputs_equal=True,past_only_context=True,future_fields_separated=True,prediction_interface_roundtrip=True,wrong_timestamp_rejected=True,elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[])
 save(a.output/'summary.json',summary);print(json.dumps(summary))
if __name__=='__main__':main()