"""Prepare independent source copies and synthetic protocols for this batch."""
from remote import BATCH,ROOT,BASE,save
from pathlib import Path
import json,shutil,hashlib
old=ROOT/'batches/B039_stochastic_vru_20261102'
for name in ['control_delivery.py','speed_control.py','measurements.py','launch.py']:shutil.copy2(old/name,BATCH/name)
shutil.copy2(old/'npc_policy.py',BATCH/'response_policy.py')
(BATCH/'configs').mkdir(exist_ok=True)
shutil.copy2(old/'configs/learned_policy_v2.json',BATCH/'configs/response_actor.json')
cfg=json.loads((old/'configs/server169.json').read_text('utf-8'));cfg.update(remote_root=BASE,client_script='run_vru.py',
 source_files=['run_vru.py','npc_policy.py','response_policy.py','speed_control.py','control_delivery.py','measurements.py','launch.py',
 'configs/server169.json','configs/motion_features.json','configs/motion_prior.json','configs/response_actor.json'],run_stage='running_feature_calibrated_NPC')
save(BATCH/'configs/server169.json',cfg)
p=json.loads((old/'configs/response24.json').read_text());p.update(protocol_id='feature_NPC_comparison36_v1',
 versions=['baseline','empirical','learned'],initial_variants=[{'id':'synthetic','conflict_s_m':17.5}],
 seeds=[1841,2963,4079],expected_episodes=36,initial_other_lateral_m=4.6,other_goal_lateral_m=-5.6,
 timeout_sim_s=32.,policy_path=None,training_domain='response actor plus aggregate-feature motion prior; synthetic states and goals',
 policy_inputs='own motion and goal, action duration, partial noisy ego observation; aggregate priors only',
 two_wheeler_blueprint='vehicle.diamondback.century',NPC_heading_rate_deg_s={'pedestrian_cross':90,'bicycle_cross':45},
 goal_radius_m=1.2,max_other_longitudinal_deviation_m=6.)
p.pop('policy_selection_sha256',None);p['paired_groups']=18
save(BATCH/'configs/comparison36.json',p)
if 'active_track_min_continuous_moving_s' in json.loads((BATCH/'configs/feature_scope.json').read_text()):
 p['protocol_id']='feature_NPC_comparison36_v2'
 p['motion_features_sha256']=hashlib.sha256((BATCH/'configs/motion_features.json').read_bytes()).hexdigest()
 p['motion_prior_sha256']=hashlib.sha256((BATCH/'configs/motion_prior.json').read_bytes()).hexdigest()
 save(BATCH/'configs/comparison36_v2.json',p)
 pilot=dict(p,protocol_id='feature_NPC_pilot8_v2',seeds=[1841],versions=['empirical','learned'],expected_episodes=8,paired_groups=4)
 save(BATCH/'configs/pilot8_v2.json',pilot)
p.update(protocol_id='feature_NPC_pilot12_v1',seeds=[1841],expected_episodes=12,paired_groups=6);save(BATCH/'configs/pilot12.json',p)
save(BATCH/'records/source_reuse.json',{'source_batch':str(old),'response_actor_sha256':hashlib.sha256((BATCH/'configs/response_actor.json').read_bytes()).hexdigest(),
 'inherited_response_training':'synthetic PPO; motion prior trained separately from aggregate counts',
 'recorded_initial_states_or_trajectories_reused':False})
print('Prepared common runtime and 12/36-episode protocols')
