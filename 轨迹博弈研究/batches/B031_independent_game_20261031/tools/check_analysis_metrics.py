"""Check response and outcome metrics on existing audited physical cases."""
import hashlib
import json
from pathlib import Path
import math
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH/'tools'),str(ROOT/'tools')]
from game_metrics import response_effect,prefix_difference,outcome,risk,comfort_metrics
from summarize_independent_game import summarize
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    old=ROOT/'batches/B001_response_20261030';run=old/'records/raw/response_paired36_v1'
    pairs_path=old/'results/paired36/response_summary.json';pairs=read(pairs_path)
    manifest=read(old/'records/receipts/response_paired36_v1/raw_manifest.json');hashes={x['path']:x['sha256'] for x in manifest}
    checked=[];used={}
    for pair in pairs['pairs']:
        prefix=f"{pair['family']}_s{pair['seed']}_{pair['condition']}_"
        paths=[run/(prefix+action)/'steps.jsonl' for action in ['hold','yield']]
        for path in paths:
            digest=sha(path);assert digest==hashes[path.relative_to(run).as_posix()];used[path.relative_to(ROOT).as_posix()]=digest
        rows=[lines(path) for path in paths];value=response_effect(*rows,start_step=0)
        assert value['common_pre_risk_samples']==pair['precontact_common_steps']
        for field,previous in [('NPC_position_RMSE_m','other_xy_rmse_m'),('maximum_NPC_position_difference_m','maximum_other_xy_difference_m'),('maximum_NPC_control_difference','maximum_other_control_difference')]:
            assert math.isclose(value[field],pair[previous],abs_tol=1e-9,rel_tol=1e-10)
        checked.append({'family':pair['family'],'seed':pair['seed'],'condition':pair['condition'],**value})
    source=ROOT/'batches/B028_learned_game_20261031';snapshot=source/'records/snapshots/early_small4_v1'
    audit_path=source/'results/early_small4_audit_v1/finished_cases_audit.json';audit=read(audit_path);assert audit['status']=='passed'
    groups={};outcomes=[]
    for e in audit['episodes']:
        folder=snapshot/e['episode_id'];assert sha(folder/'steps.jsonl')==e['steps_sha256']
        used[(folder/'steps.jsonl').relative_to(ROOT).as_posix()]=e['steps_sha256']
        summary=read(folder/'summary.json');rows=lines(folder/'steps.jsonl');value=outcome(summary,rows,7.,.05)
        assert value['completed']==(e['status']=='completed') and value['collision']==e['collision']
        assert value['ego_goal_time_s']==e['ego_goal_time_s'] and value['NPC_start_time_s']==e['other_start_time_s']
        assert value['both_goals_time_s']==e['both_goals_time_s'] and value['minimum_clearance_m']==e['minimum_clearance_m']
        outcomes.append({'episode_id':e['episode_id'],**value});groups.setdefault(e['post_handoff_controller'],{})[e['method']]=rows
    prefixes=[]
    for mode,group in groups.items():
        prefix=prefix_difference(group['cv'],group['mlp_conditional'],140)
        assert prefix['maximum_actor_position_difference_m']==prefix['maximum_actor_velocity_difference_mps']==prefix['maximum_prefix_control_difference']==0.
        effect=response_effect(group['cv'],group['mlp_conditional'],140)
        assert effect['interval_end_reason']=='first_contact_overlap_or_missing_actor'
        assert effect['interval_end_s']<9.4
        prefixes.append({'controller':mode,'prefix':prefix,'pre_contact_comparison':effect})
    assert risk({'collisions':{'ego':[],'other':[]},'actors':{'ego':None,'other':None}})
    methods=ROOT/'batches/B002_methods_20261030';method_summary_path=methods/'results/comparison27/method_summary.json';method_summary=read(method_summary_path)
    method_run=methods/'records/raw/method_comparison27_v1';method_hashes={x['path']:x['sha256'] for x in read(methods/'records/receipts/method_comparison27_v1/raw_manifest.json')}
    comfort_checks=[]
    for e in method_summary['episodes']:
        path=method_run/e['episode_id']/'steps.jsonl';digest=sha(path);assert digest==method_hashes[path.relative_to(method_run).as_posix()]
        used[path.relative_to(ROOT).as_posix()]=digest;value=comfort_metrics(lines(path),0.,e['ego_goal_time_s'],.05)
        assert math.isclose(value['pre_risk_ego_acceleration_RMS_mps2'],e['pre_contact_acceleration_rms_mps2'],abs_tol=1e-9)
        assert value['comfort_interval_end_s']==e['comfort_interval_end_s']
        comfort_checks.append({'episode_id':e['episode_id'],**value})
    result={'status':'passed','execution':'Analysis helper regression on existing physical records; B031 independent-NPC results remain pending.',
            'response_pairs_checked':len(checked),'response_pairs':checked,'outcomes_checked':len(outcomes),'outcomes':outcomes,
            'matched_prefix_groups':prefixes,'missing_actor_boundary_checked':True,
            'comfort_cases_checked':len(comfort_checks),'comfort_cases':comfort_checks,'comfort_reference_sha256':sha(method_summary_path),
            'reference_summary_sha256':sha(pairs_path),'reference_contact_audit_sha256':sha(audit_path),'input_steps_sha256':used,
            'evaluation_sha256':sha(BATCH/'configs/evaluation_v1.json'),
            'analysis_sources_sha256':{name:sha(path) for name,path in [('tools/game_metrics.py',ROOT/'tools/game_metrics.py'),('summarize_independent_game.py',BATCH/'tools/summarize_independent_game.py')]},
            'check_source_sha256':sha(Path(__file__))}
    (BATCH/'records/analysis_metrics_checks.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','response_pairs':len(checked),'outcomes':len(outcomes),'prefix_groups':len(prefixes),'comfort_cases':len(comfort_checks)}))


if __name__=='__main__':main()
