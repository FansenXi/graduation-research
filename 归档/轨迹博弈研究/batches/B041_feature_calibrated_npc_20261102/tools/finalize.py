from remote import BATCH,ROOT,save
from datetime import datetime,timezone
import json,hashlib,importlib.util,re

def j(p):return json.loads(Path(p).read_text('utf-8'))
from pathlib import Path
now=datetime.now(timezone.utc).isoformat();check=j(BATCH/'results/delivery_v1/check.json');assert check['passed']
evidence=[['configs/feature_scope.json','records/feature_export_v2.json','records/source_feature_files.json'],
 ['npc_policy.py','run_vru.py','configs/comparison36_v2.json','records/implementation_notes.json'],
 ['results/prior_fit_v2/training.json','results/prior_fit_v2/evaluation.json','results/CPU_checks_v2/check.json'],
 ['results/pilot12_audit_v3/audit.json','results/comparison36_audit_v1/audit.json','results/repeat4_audit_v1/audit.json','results/physical_repeats_v2/physical_repeats.json'],
 ['report.md','results/delivery_v1/check.json','records/reproduction_preflight.json','results/physical_features_v2/physical_features.json','results/figures_v2/visual_review.json']]
data=j(BATCH/'records/tasks.json')
for t,files in zip(data['tasks'],evidence):
 assert all((BATCH/p).is_file() for p in files)
 t.update(status='done',evidence=files,completed_at=now)
data['updated_at']=now
spec=importlib.util.spec_from_file_location('progress_tool',ROOT/'tools/progress.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
m.validate({'tasks':[dict(t,evidence=[str((BATCH/p).relative_to(ROOT)) for p in t['evidence']]) for t in data['tasks']]})
save(BATCH/'records/tasks.json',data)
batch=j(BATCH/'batch.json');batch.update(status='complete',completed_at=now,physical_runs=3,physical_episodes=52,primary_episodes=36,
 research_finding='Aggregate feature integration works; direct probability mixing and artificial goal switches need redesign for motion fidelity')
save(BATCH/'batch.json',batch)
state=j(ROOT/'progress/current_work.json');state.update(status='complete',updated_at=now,finished_at=now,active_run=None,supervisor_pid=None,
 last_run='feature_NPC_repeat4_v2',last_physical_run='feature_NPC_repeat4_v2',resources='All B041 jobs ended; GPU4 released',
 next_action='Align causal velocity windows; condition motion priors on tactical actions and coordinate stop/turn/retreat before retraining response',
 report=(BATCH/'report.md').relative_to(ROOT).as_posix(),completion_evidence=(BATCH/'results/delivery_v1/check.json').relative_to(ROOT).as_posix())
save(ROOT/'progress/current_work.json',state)
paths=[BATCH/'report.md',ROOT/'plans/行人与非机动车的不确定行为方案.md',ROOT/'references/可援引材料.md'];count=0
for p in paths:
 for target in re.findall(r'!?\[[^\]]+\]\(([^)]+)\)',p.read_text('utf-8')):
  if '://' in target or target.startswith('#'):continue
  assert (p.parent/target.split('#')[0]).resolve().is_file(),(p,target)
  count+=1
save(BATCH/'results/delivery_v1/links.json',{'passed':True,'documents':len(paths),'local_file_links':count})
files=[p for p in BATCH.rglob('*') if p.is_file() and not {'raw','work','__pycache__'}&set(p.relative_to(BATCH).parts) and p.name!='delivery_manifest.json']
save(BATCH/'results/delivery_v1/delivery_manifest.json',{'created_at':now,'files':[{'path':p.relative_to(BATCH).as_posix(),'bytes':p.stat().st_size,
 'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(files)]})
print(json.dumps({'tasks_done':len(data['tasks']),'links_verified':count,'delivery_files':len(files)}))
