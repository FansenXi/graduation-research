from remote import host,BATCH,save
import json
script=r'''
from pathlib import Path
from collections import Counter
import json,itertools,importlib.util
root=Path('/desay2PB/ct/file_warehouse/lake/LDM3030/20251127/095343')
out={'exists':root.exists(),'root':str(root),'numpy':importlib.util.find_spec('numpy') is not None}
ar=Path('/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction/batches/B050_behavior_benchmark_design/runs/R0009_annotation_attribute_audit/results/clips.jsonl')
if ar.is_file():
 with ar.open() as f:
  for line in f:
   e=json.loads(line)
   if e.get('source_label_path'):
    out['attribute_example']=e;break
for s in ['/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction/batches/B050_behavior_benchmark_design/runs/R0009_annotation_attribute_audit/results',
          '/desay200T/ct/dev/uid06604/dev/grad/pedestrian_interaction/batches/B050_behavior_benchmark_design/runs/R0004_full_event_calibration/_sources',
          '/desay200T/ct/dev/uid06604/dev/repositories/peanut-pedestrian/wayformer']:
 p=Path(s);out[s]=[x.name for x in list(p.iterdir())[:35]] if p.is_dir() else 'MISSING'
q=Path('/desay2PB/ct/archive/wayformer_label_dataset/raw_v3')
for _ in range(3):
 q=next((x for x in q.iterdir() if x.is_dir()),None)
 if q is None:break
 out[str(q)]=[x.name for x in list(q.iterdir())[:10]]
print(json.dumps(out))
'''
d=json.loads(host(script));save(BATCH/'records/label_schema_probe.json',d);print(json.dumps(d))
