from pathlib import Path
import datetime,hashlib,json
r=Path.cwd();b=r/'batches/B028_learned_game_20261031';old=b/'results/factorial24_consistency_v1/forecast_consistency_detail.jsonl';new=b/'results/factorial24_followup_v3/planning_followup_detail.jsonl'
old_index={}
for line in old.read_text(encoding='utf8').splitlines():
 x=json.loads(line)
 if x['kind']=='executed_followup':old_index[x['episode_id'],x['step'],x['horizon_s']]=x
count=0;maximum_NPC=maximum_ego=0.
for line in new.read_text(encoding='utf8').splitlines():
 x=json.loads(line);y=old_index[x['episode_id'],x['step'],x['horizon_s']]
 maximum_NPC=max(maximum_NPC,abs(x['weighted_NPC_position_error_m']-y['NPC_position_error_m']))
 maximum_ego=max(maximum_ego,abs(x['weighted_ego_progress_error_m']-abs(y['nominal_ego_minus_actual_progress_m'])))
 count+=1
assert count==9241 and max(maximum_NPC,maximum_ego)<1e-12
branches=0
p=r/'batches/B029_contingency_20261031/results/pilot6_followup_v4';j=json.loads((p/'planning_followup.json').read_text(encoding='utf8'));cutoffs={c['episode_id']:c['forecast_label_cutoff_s'] for c in j['cases']}
for line in (p/'planning_followup_detail.jsonl').read_text(encoding='utf8').splitlines():
 x=json.loads(line);assert x['time_s']+x['horizon_s']<cutoffs[x['episode_id']]-1e-8
 if x['policy_tree'] and x['horizon_s']<=.8:
  assert len(x['hypotheses'])==3
  for key in ['ego_progress_error_m','ego_speed_error_mps']:
   assert max(v[key] for v in x['hypotheses'])-min(v[key] for v in x['hypotheses'])<1e-12
  branches+=1
proof={'status':'passed','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'full_learned_followup_scores_crosschecked_against_previous_independent_diagnostic':count,'maximum_NPC_error_difference_m':maximum_NPC,'maximum_ego_progress_error_difference_m':maximum_ego,'three_leaf_shared_prefix_horizon_records_verified':branches,'method':'All new single-forecast errors joined to the prior frozen-forecast diagnosis; tree records checked through their shared prefix and before label cutoffs.','analysis_source_sha256':hashlib.sha256((r/'tools/analyze_planning_followup.py').read_bytes()).hexdigest(),'evidence_sha256':{str(p.relative_to(r)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [old,new,r/'batches/B029_contingency_20261031/results/pilot6_followup_v4/planning_followup_detail.jsonl']}}
proof['check_source_sha256']=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
(r/'progress/followup_analysis_checks_20261031.json').write_text(json.dumps(proof,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(proof,ensure_ascii=False))
