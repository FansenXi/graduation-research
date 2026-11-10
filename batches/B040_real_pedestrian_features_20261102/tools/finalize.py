"""Close this CPU extraction batch without changing the completed original goal."""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import re

BATCH=Path(__file__).resolve().parents[1]
ROOT=BATCH.parents[1]
def j(p):return json.loads(Path(p).read_text('utf-8'))
def save(p,v):Path(p).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n','utf-8')
check=j(BATCH/'results/delivery_v1/check.json');assert check['passed']
now=datetime.now(timezone.utc).isoformat()
evidence=[['records/source_extract_v1/source_manifest.json','results/features_v1/input_manifest.json'],
          ['results/features_v1/event_distributions.json','results/features_v1/calibration_excerpt_features.json','configs/calibration_targets.json'],
          ['report.md','results/figures_v1/visual_review.json','results/delivery_v1/check.json']]
spec=importlib.util.spec_from_file_location('project_progress',ROOT/'tools/progress.py')
progress=importlib.util.module_from_spec(spec);spec.loader.exec_module(progress)
data=j(BATCH/'records/tasks.json')
for t,files in zip(data['tasks'],evidence):
    assert all((BATCH/p).is_file() for p in files)
    t.update(status='done',evidence=files,completed_at=now)
# Apply the established task validator while keeping this batch independent of the old goal ledger.
progress.validate({'tasks':[dict(t,evidence=[str((BATCH/p).relative_to(ROOT)) for p in t['evidence']]) for t in data['tasks']]})
data['updated_at']=now;save(BATCH/'records/tasks.json',data)
b=j(BATCH/'batch.json');b.update(status='complete',completed_at=now);save(BATCH/'batch.json',b)
state=j(ROOT/'progress/current_work.json')
state.update(status='complete',updated_at=now,finished_at=now,active_run=None,supervisor_pid=None,
    last_run='real_pedestrian_features_v1',last_physical_run='stochastic_VRU_response24_v1',
    resources='CPU only',next_action='Use measured motion priors to extend persistent two-dimensional NPC actions; link synchronized vehicle context',
    report=str((BATCH/'report.md').relative_to(ROOT)).replace('\\','/'),
    completion_evidence=str((BATCH/'results/delivery_v1/check.json').relative_to(ROOT)).replace('\\','/'))
save(ROOT/'progress/current_work.json',state)
paths=[BATCH/'report.md',ROOT/'plans/行人与非机动车的不确定行为方案.md',ROOT/'references/可援引材料.md']
checked=0
for p in paths:
    for target in re.findall(r'(?<!!)\[[^\]]+\]\(([^)]+)\)',p.read_text('utf-8')):
        if '://' in target or target.startswith('#'):continue
        assert (p.parent/target.split('#')[0]).resolve().is_file(),(p,target)
        checked+=1
save(BATCH/'results/delivery_v1/links.json',{'passed':True,'documents':len(paths),'local_file_links':checked})
files=[p for p in BATCH.rglob('*') if p.is_file() and 'raw' not in p.relative_to(BATCH).parts and p.name!='delivery_manifest.json']
save(BATCH/'results/delivery_v1/delivery_manifest.json',{'created_at':now,'files':[{
    'path':str(p.relative_to(BATCH)).replace('\\','/'),'bytes':p.stat().st_size,
    'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(files)]})
print(json.dumps({'tasks_done':len(data['tasks']),'local_links_checked':checked,'batch_files':len(files)}))
