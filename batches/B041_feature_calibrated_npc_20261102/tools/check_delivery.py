"""Verify the feature-only interface, completed evidence and frozen source bundles."""
from remote import BATCH,ROOT,save
from pathlib import Path
import hashlib,json,ast,xml.etree.ElementTree as ET
from datetime import datetime,timezone
def j(p):return json.loads(Path(p).read_text('utf-8'))
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
data=j(BATCH/'configs/motion_features.json');assert data['source_states_exported'] is False
for key in ['source_states_used','source_states_exported']:
 if key in j(BATCH/'configs/motion_prior.json'):assert j(BATCH/'configs/motion_prior.json')[key] is False
forbidden={'xy','xy_world_m','position_m','timestamp_us','agent_history','agent_future','track_id','recorded_trajectory'}
def inspect(x):
 if isinstance(x,dict):
  assert not set(x)&forbidden,set(x)&forbidden
  for v in x.values():inspect(v)
 elif isinstance(x,list):
  for v in x:inspect(v)
inspect(data)
groups=j(BATCH/'records/source_feature_files.json');fit={x['group'] for x in groups if x['split']=='fit'};dev={x['group'] for x in groups if x['split']=='development'};assert not fit&dev
assert len(groups)==234 and len(fit|dev)==128
assert data['config']['active_track_min_continuous_moving_s']==2
for p in BATCH.glob('*.py'):ast.parse(p.read_text('utf-8'))
for p in (BATCH/'tools').glob('*.py'):ast.parse(p.read_text('utf-8'))
for name,n in [('pilot12_audit_v3',12),('comparison36_audit_v1',36),('repeat4_audit_v1',4)]:
 d=j(BATCH/('results/'+name+'/audit.json'));assert d['passed'] and d['episodes']==n
repeat=j(BATCH/'results/physical_repeats_v2/physical_repeats.json');assert repeat['comparison_complete'] and len(repeat['cases'])==4
assert j(BATCH/'results/CPU_checks_v2/check.json')['passed']
for p in (BATCH/'results/figures_v2').glob('*.svg'):ET.parse(p)
assert j(BATCH/'results/figures_v2/visual_review.json')['passed']
assert sha(ROOT/'GOAL.md')=='3c5ad860ab7403b64eec5ee25e5446343ebbcfb65b3c33e840b46c9184980ffc'
assert sha(ROOT/'batches/B039_stochastic_vru_20261102/configs/learned_policy_v2.json')=='ca79c04f09dbe64f59ab9f86cab01dd89d5270c645104d5f3964c796d122d695'
runtime=j(BATCH/'records/final_runtime.json');assert runtime['main_stage']==runtime['repeat_stage']=='passed' and not runtime['main_live'] and not runtime['repeat_queue_live']
assert runtime['gpu4']['uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
repro=j(BATCH/'records/reproduction_package.json');assert repro['runtime_source_bytes_preserved']
save(BATCH/'results/delivery_v1/check.json',{'passed':True,'checked_at':datetime.now(timezone.utc).isoformat(),'scope_clips':234,'source_groups':128,
 'fit_groups':len(fit),'development_groups':len(dev),'source_group_overlap':0,'recorded_states_in_runtime_features':False,
 'physical_episodes_audited':52,'primary_comparison_episodes':36,'physical_repeat_cases':4,
 'runtime_source_files':repeat['frozen_runtime_source_files'],'GPU_index':4,'original_goal_and_B039_weights_unchanged':True,
 'checks':['feature-only runtime contract','source group separation','all 52 physical episodes audited','decision and control replay','physical repeat measurement','SVG syntax and visual QA','frozen source reproduction','terminal jobs and GPU4 attribution']})
print('Delivery checks passed')
