"""Recheck the original goal's core evidence without changing completion status."""
from dataclasses import asdict
from datetime import datetime, timezone
import argparse
import hashlib
import importlib.util
import itertools
import json
from pathlib import Path
import sys
import tarfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from verify_numbers import assert_payload as equal

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def normalized(value):return json.loads(json.dumps(value,allow_nan=False))


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    assert not args.out.exists();evidence={};checks=[]
    def load(rel):
        path=ROOT/rel;evidence[rel]=sha(path);return read(path)
    archive=load('archives/20261030_接管前材料/manifest.json');archive_root=ROOT/'archives/20261030_接管前材料'
    count=size=0
    for source in archive['sources']:
        folder=archive_root/source['archive_relative'];assert Path(source['source']).samefile(folder)
        assert source['file_count']==len(source['files'])
        for item in source['files']:
            path=(folder/item['path']).resolve();assert path.is_relative_to(folder.resolve())
            assert path.stat().st_size==item['bytes'] and sha(path)==item['sha256']
            count+=1;size+=item['bytes']
    assert count==595
    checks.append({'requirement':'independent_workspace_and_archive','status':'verified','files':count,'bytes':size,'compatibility_paths':len(archive['sources'])})
    def run_check(batch,run_id,expected,inspect_episodes=True):
        batch=ROOT/'batches'/batch;run=batch/'records/raw'/run_id
        rel=(batch/'records/receipts'/run_id/'raw_manifest.json').relative_to(ROOT).as_posix();manifest=load(rel)
        for item in manifest:
            path=(run/item['path']).resolve();assert path.is_relative_to(run.resolve())
            assert path.stat().st_size==item['bytes'] and sha(path)==item['sha256']
        assert read(run/'status.json')['stage']=='passed'
        cfg=read(run/'config.json');pilot=read(run/'pilot_summary.json');assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4
        assert cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
        assert pilot['completed']==pilot['expected']==len(pilot['episodes'])==expected
        for name,digest in read(run/'source_sha256.json').items():assert sha(run/'source'/name)==digest
        for name in ['renderer_gpu_attribution.json','inference_gpu_attribution.json']:
            if name=='inference_gpu_attribution.json' and not (run/name).exists():continue
            proof=read(run/name);entries=proof['records'] if isinstance(proof,dict) else proof
            assert entries and all(x['gpu_uuid']==cfg['gpu_uuid'] for x in entries)
        if inspect_episodes:
            for episode in pilot['episodes']:
                folder=run/episode['episode_id'];equal(episode,read(folder/'summary.json'))
                assert (folder/'front.mp4').stat().st_size>1000
        return run,cfg,pilot,{'raw_files':len(manifest),'episodes':expected,'steps':sum(x.get('steps',0) for x in pilot['episodes']),
                              'source_files':len(read(run/'source_sha256.json')),'manifest_sha256':evidence[rel]}
    baseline,cfg,pilot,proof=run_check('B000_baseline_20261030','baseline12_v1',12)
    protocol=cfg['baseline_protocol'];families={'free_drive','vehicle_follow','pedestrian_cross','bicycle_cross'}
    interactive={'vehicle_merge','pedestrian_cross','bicycle_cross'}
    assert set(protocol['families'])==families and len(protocol['initial_variants'])==3
    actual={(e['family'],e['seed'],e['initial_variant']['id']) for e in pilot['episodes']}
    assert actual==set(itertools.product(families,protocol['seeds'],[v['id'] for v in protocol['initial_variants']]))
    summary=load('batches/B000_baseline_20261030/results/expanded/expanded_baseline_summary.json')
    assert summary['total_steps']==proof['steps']==3067 and summary['total_episodes']==12
    checks.append({'requirement':'four_families_three_initial_states','status':'verified',**proof,
                   'task_outcomes':{'ego_completed':summary['ego_completed'],'timeouts':summary['timeout_episodes'],'contacts':summary['collision_episodes']}})
    response,cfg,pilot,proof=run_check('B001_response_20261030','response_paired36_v1',36)
    protocol=cfg['baseline_protocol'];assert set(protocol['families'])==interactive and protocol['conditions']==['responsive','fixed','low_conflict']
    assert len(protocol['seeds'])>=2 and protocol['actions']==['hold','yield']
    actual={(x['family'],x['seed'],x['condition'],x['action']) for x in pilot['episodes']}
    assert actual==set(itertools.product(protocol['families'],protocol['seeds'],protocol['conditions'],protocol['actions']))
    summary=load('batches/B001_response_20261030/results/paired36/response_summary.json');assert len(summary['pairs'])==18
    for pair in summary['pairs']:
        for value in pair['initial_state_difference'].values():assert max(value.values())<1e-4
        if pair['condition']=='responsive':assert abs(pair['yield_minus_hold_entry_time_s'])>=3.
        else:assert pair['maximum_other_control_difference']==pair['maximum_other_xy_difference_m']==0.
    checks.append({'requirement':'three_actor_types_action_interventions_and_controls','status':'verified',**proof,'paired_groups':18,
                   'responsive_groups':sum(x['condition']=='responsive' for x in summary['pairs'])})
    methods,cfg,pilot,proof=run_check('B002_methods_20261030','method_comparison27_v1',27)
    protocol=cfg['baseline_protocol'];assert protocol['methods']==['simlingo','cv','response']
    assert set(protocol['families'])==interactive and len(protocol['initial_variants'])==3
    expected=set(itertools.product(protocol['families'],[v['id'] for v in protocol['initial_variants']],protocol['methods']))
    assert {(e['family'],e['initial_variant'],e['method']) for e in pilot['episodes']}==expected
    source=methods/'source/planning.py';spec=importlib.util.spec_from_file_location('goal_core_frozen_planning',source)
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    plans_checked=0;candidate_profiles=0
    for episode in pilot['episodes']:
        folder=methods/episode['episode_id'];plans=[json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]
        assert len(plans)==episode['plan_count']
        for plan in plans:
            scene=module.Scene(**plan['scene']);assert not {'npc_parameters','condition','seed','commit_time'}&set(plan['scene'])
            selected,options=module.choose(scene,episode['method'],protocol['planning'],plan['model_proposal_speed_mps'])
            assert selected['candidate'].name==plan['selected']
            equal([{'candidate':asdict(x['candidate']),'forecasts':[asdict(f) for f in x['forecasts']],'cost':x['cost']} for x in options],plan['options'])
            _,opposite=module.choose(scene,'response' if episode['method']=='cv' else 'cv',protocol['planning'],plan['model_proposal_speed_mps'])
            assert [x['candidate'] for x in options]==[x['candidate'] for x in opposite]
            plans_checked+=1;candidate_profiles+=len(options)
    summary=load('batches/B002_methods_20261030/results/comparison27/method_summary.json')
    assert summary['checks']['status']=='passed' and sum(x['steps'] for x in pilot['episodes'])==7171
    required_metrics={'ego_waiting_s_before_goal','other_waiting_s_before_goal','pre_contact_acceleration_rms_mps2','planning_mean_ms','both_goal_time_s','collision'}
    assert all(required_metrics<=set(x) for x in summary['episodes'])
    checks.append({'requirement':'27_matched_methods_with_full_metrics','status':'verified',**proof,'plans_recomputed':plans_checked,
                   'candidate_profiles_recomputed':candidate_profiles,'CV_response_candidate_equivalence_checks':plans_checked,
                   'input_groups':summary['input_groups']})
    ablation=load('batches/B003_mechanisms_20261030/results/action24/ablation_pairs.json')
    repeated=load('batches/B003_mechanisms_20261030/results/repeats/conditioning_repeat_pairs.json')
    terminal=load('batches/B003_mechanisms_20261030/results/terminal12/terminal_pairs.json')
    assert ablation['checks']['status']=='passed' and len(ablation['pairs'])>=6 and ablation['checks']['same_state_counterpart_checks']==1706
    assert repeated['checks']['status']=='passed' and repeated['checks']['runtime_sources_byte_identical'] and repeated['checks']['initial_states_and_parameters_matched']
    assert terminal['checks']['status']=='passed' and len(terminal['pairs'])==6
    collision=load('batches/B004_latency_20261030/results/reaction12/pilot_collision_repeat.json')
    assert collision['status']=='passed' and collision['same_status'] and collision['runtime_model_protocol_initial_match']=='passed'
    geometry=load('batches/B000_baseline_20261030/results/geometry_audit/geometry_audit_summary.json')
    assert geometry['both_collision_channels_verified'] and geometry['frame_and_running_minimum_checks']=='passed'
    extra_runs=[]
    for batch,run_id,expected_episodes in [('B000_baseline_20261030','geometry_audit_v1',2),('B000_baseline_20261030','contact_checks_v1',0),
            ('B003_mechanisms_20261030','action_condition24_v1',24),('B003_mechanisms_20261030','action_repeat8_v1',8),
            ('B003_mechanisms_20261030','terminal_candidates12_v1',12),('B004_latency_20261030','latency_pilot4_v1',4),
            ('B004_latency_20261030','reaction12_v1',12),('B004_latency_20261030','observation24_v1',24),
            ('B004_latency_20261030','velocity3_v1',3),('B004_latency_20261030','identity_repeat6_v2',6),
            ('B005_scenario_contract_20261030','motion_exit4_v2',4)]:
        _,_,_,proof=run_check(batch,run_id,expected_episodes,inspect_episodes=False)
        extra_runs.append({'batch':batch,'run_id':run_id,**proof})
    checks.append({'requirement':'paired_ablations_repeats_and_failure_measurement','status':'verified',
                   'action_pairs':len(ablation['pairs']),'terminal_pairs':len(terminal['pairs']),'repeated_episode_matches':repeated['checks']['matched_episode_repetitions'],
                   'both_contact_channels_verified':True,'collision_repeat_match':True,'additional_raw_runs_verified':extra_runs})
    packs=[]
    for package_rel,preflight_rel in [('progress/复现包核验.json','progress/复现包CPU预检.json'),
             ('progress/reproductions/B009_joint12_package.json','progress/reproductions/B009_joint12_preflight.json'),
             ('progress/reproductions/B010_visibility3_package.json','progress/reproductions/B010_visibility3_preflight.json'),
             ('progress/reproductions/B037_blind30_package.json','progress/reproductions/B037_blind30_preflight.json'),
             ('progress/reproductions/B038_action24_package.json','progress/reproductions/B038_action24_preflight.json')]:
        package=load(package_rel);preflight=load(preflight_rel);archive_path=Path(package['archive'])
        assert sha(archive_path)==package['archive_sha256']==preflight['archive_sha256'] and preflight['status']=='passed'
        original=Path(package['origin_local_path']);assert sha(original/'config.json')==package['origin_config_sha256']
        frozen=read(original/'source_sha256.json');assert sha(original/'source_sha256.json')==package['origin_source_manifest_sha256']
        with tarfile.open(archive_path) as tar:
            assert set(tar.getnames())==set(package['files'])
            blobs={m.name:tar.extractfile(m).read() for m in tar.getmembers()}
        for name,blob in blobs.items():
            item=package['files'][name];assert hashlib.sha256(blob).hexdigest()==item['sha256'] and len(blob)==item['bytes']
        for name,digest in frozen.items():assert hashlib.sha256(blobs[name]).hexdigest()==digest
        cfg=json.loads(blobs[package.get('config_relative','configs/server169.json')]);prior=read(original/'config.json')
        assert {k for k in set(cfg)|set(prior) if cfg.get(k)!=prior.get(k)}==set(package['changed_config_fields'])=={'remote_root','baseline_protocol_path'}
        equal(json.loads(blobs[package.get('protocol_relative','configs/protocol.json')]),prior['baseline_protocol'])
        packs.append({'run':package['origin_run'],'files':len(blobs),'frozen_source_files':len(frozen),'archive_sha256':package['archive_sha256']})
    checks.append({'requirement':'reproduction_packages_preserve_source_and_protocol','status':'verified','packages':packs})
    tasks=load('progress/tasks.json');unfinished=[{'id':x['id'],'title':x['title'],'required':x['required'],'status':x['status']} for x in tasks['tasks'] if x['status']!='done']
    result={'status':'core_evidence_verified','goal_completion':'pending_final_decision_and_running_studies',
            'checked_at':datetime.now(timezone.utc).isoformat(),'goal_sha256':sha(ROOT/'GOAL.md'),'checks':checks,
            'unfinished_tasks':unfinished,'evidence_sha256':evidence,'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=False);(args.out/'core_delivery_audit.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':result['status'],'checks':len(checks),'original_runs_episodes':75,
                      'additional_run_episodes':sum(x['episodes'] for x in extra_runs),'raw_runs_verified':3+len(extra_runs),
                      'plans_recomputed':plans_checked,'archive_files':count,'reproduction_packages':len(packs),
                      'unfinished_tasks':[x['id'] for x in unfinished]}))


if __name__=='__main__':main()
