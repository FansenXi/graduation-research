from remote import BATCH,ROOT,save
from datetime import datetime,timezone
import json
now=datetime.now(timezone.utc).isoformat();data=json.loads((BATCH/'records/tasks.json').read_text())
files=[['configs/feature_scope.json','records/feature_export_v2.json','records/source_feature_files.json'],
 ['npc_policy.py','run_vru.py','configs/comparison36_v2.json'],
 ['results/prior_fit_v2/training.json','results/CPU_checks_v2/check.json']]
for t,e in zip(data['tasks'],files):t.update(status='done',evidence=e,completed_at=now)
data['tasks'][3].update(status='running',evidence=['records/jobs/dispatch_feature_NPC_comparison36_v2.json','results/pilot12_audit_v3/audit.json'])
data['updated_at']=now;save(BATCH/'records/tasks.json',data)
state=json.loads((ROOT/'progress/current_work.json').read_text());job=json.loads((BATCH/'records/jobs/dispatch_feature_NPC_comparison36_v2.json').read_text())
state.update(updated_at=now,active_run=job['run_id'],supervisor_pid=job['supervisor_pid'],resources='CARLA rendering on GPU4; NPC inference on CPU',
 next_action='Collect and audit the frozen thirty-six-case comparison; repeat four learned-policy physical cases')
save(ROOT/'progress/current_work.json',state)
