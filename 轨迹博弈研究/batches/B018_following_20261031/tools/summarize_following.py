"""Compare the two audited candidate libraries at matched physical handoffs."""
from pathlib import Path
import argparse
import hashlib
import itertools
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1]


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(v) for v in path.read_text('utf-8').splitlines()]


def fast_streaks(plans, dt):
    streaks=[];current=[]
    def finish():
        if not current:return
        first,last=current[0],current[-1]
        transitions=[]
        for plan in current:
            sequence=plan['candidates'][plan['selected']]
            index=next(i for i,v in enumerate(sequence) if abs(v-sequence[0])>1e-8)
            transitions.append(plan['time_s']+index*dt)
        streaks.append({'candidate':first['selected'],'plans':len(current),'first_time_s':first['time_s'],
                        'last_time_s':last['time_s'],'first_expected_follow_time_s':transitions[0],
                        'last_expected_follow_time_s':transitions[-1],
                        'expected_switch_postponement_s':transitions[-1]-transitions[0],
                        'last_plan_after_first_expected_switch':last['time_s']>=transitions[0]})
    for plan in plans:
        if not plan['selected'].startswith('fast'):
            finish();current=[];continue
        if current and (plan['selected']!=current[-1]['selected'] or abs(plan['time_s']-current[-1]['time_s']-dt)>1e-8):
            finish();current=[]
        current.append(plan)
    finish()
    return sorted(streaks,key=lambda s:s['expected_switch_postponement_s'],reverse=True)


def checked(run,audit_path):
    proof=read(audit_path);assert proof['run_id']==run.name and proof['checks']['status']=='passed'
    assert read(run/'status.json')['stage']=='passed'
    manifest_path=BATCH/'records/receipts'/run.name/'raw_manifest.json';manifest=read(manifest_path)
    for item in manifest:assert sha(run/item['path'])==item['sha256']
    return proof,{'raw_files':len(manifest),'raw_manifest_sha256':sha(manifest_path),'audit_sha256':sha(audit_path)}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--base-run',type=Path,required=True);parser.add_argument('--base-audit',type=Path,required=True)
    parser.add_argument('--following-run',type=Path,required=True);parser.add_argument('--following-audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    old,old_proof=checked(args.base_run,args.base_audit);new,new_proof=checked(args.following_run,args.following_audit)
    a=read(args.base_run/'config.json')['baseline_protocol'];b=read(args.following_run/'config.json')['baseline_protocol'];normalized=json.loads(json.dumps(b));normalized['planning']['following_candidates']['enabled']=False;assert normalized==a
    assert not a['planning']['following_candidates']['enabled'] and b['planning']['following_candidates']['enabled']
    source=read(args.base_run/'source_sha256.json');assert source==read(args.following_run/'source_sha256.json')
    for name,digest in source.items():assert sha(args.base_run/'source'/name)==sha(args.following_run/'source'/name)==digest
    sys.path.insert(0,str(args.following_run/'source'))
    from joint_prediction import Actor,Scene
    from motion_phase import Phase,PhaseDecision
    from following_candidates import FollowingSettings,candidates
    from planning_bridge import settings_from_config
    from phase_prediction import choose
    settings=settings_from_config(a['planning']);base_candidates={k:(v,)*settings.horizon_steps for k,v in a['planning']['candidate_speeds_mps'].items()}
    index=lambda proof:{(e['crossing_kind'],e['seed'],e['method']):e for e in proof['episodes']}
    left,right=index(old),index(new);assert set(left)==set(right) and len(left)==6
    pairs=[]
    for key in sorted(left):
        first,second=left[key],right[key];fa=args.base_run/first['episode_id'];fb=args.following_run/second['episode_id'];ia,ib=read(fa/'initial_state.json'),read(fb/'initial_state.json')
        for metric,folder in [(first,fa),(second,fb)]:
            summary=read(folder/'summary.json')
            for field in ['min_footprint_clearance_m','peak_footprint_intersection_area_m2']:
                metric[field]=summary[field]
        assert ia['private_NPC_settings']==ib['private_NPC_settings'] and ia['route_start']==ib['route_start'] and ia['road_yaw_deg']==ib['road_yaw_deg']
        ra,rb=lines(fa/'steps.jsonl'),lines(fb/'steps.jsonl');prefix=round(a['prefix_duration_s']/.05);matching={'position_m':0.,'velocity_mps':0.,'yaw_deg':0.}
        for x,y in zip(ra[:prefix+1],rb[:prefix+1]):
            assert x['step']==y['step']
            if x['step']<prefix:
                assert x['ego_target_speed_mps']==y['ego_target_speed_mps']==a['prefix_target_speed_mps']
                for role in ['ego','merger','crosser']:
                    for field in x['controls'][role]:
                        u,v=x['controls'][role][field],y['controls'][role][field]
                        assert (math.dist(u,v) if isinstance(u,list) else abs(u-v))<1e-5
            for role in ['ego','merger','crosser']:
                u,v=x['actors'][role],y['actors'][role]
                matching['position_m']=max(matching['position_m'],math.dist(u['position_m'],v['position_m']))
                matching['velocity_mps']=max(matching['velocity_mps'],math.dist(u['velocity_mps'],v['velocity_mps']))
                matching['yaw_deg']=max(matching['yaw_deg'],abs((u['rotation_deg'][2]-v['rotation_deg'][2]+180)%360-180))
        assert matching['position_m']<=a['matching']['position_tolerance_m'] and matching['velocity_mps']<=a['matching']['velocity_tolerance_mps'] and matching['yaw_deg']<=a['matching']['yaw_tolerance_deg']
        witness=None
        with (fa/'plans.jsonl').open(encoding='utf-8') as pa,(fb/'plans.jsonl').open(encoding='utf-8') as pb:
            for line_a,line_b in zip(pa,pb):
                p,q=json.loads(line_a),json.loads(line_b);assert p['step']==q['step']
                if abs(p['target_speed_mps']-q['target_speed_mps'])<1e-8:continue
                scene=Scene(**{**q['scene'],'actors':tuple(Actor(**v) for v in q['scene']['actors'])});saved=q['motion_phase']
                phase=PhaseDecision(saved['frame'],saved['time_s'],tuple(Actor(**v) for v in saved['actors']),tuple(Phase(**v) for v in saved['phases']))
                crossings=[]
                for label,protocol in [('base',a),('following',b)]:
                    options,generation=candidates(scene,base_candidates,settings,FollowingSettings.from_config(protocol['planning']['following_candidates']))
                    selected,_=choose(scene,options,key[2],settings,phase)
                    if label=='following':assert selected['candidate']==q['selected'] and abs(selected['cost']-q['selected_cost'])<1e-7
                    crossings.append({'library':label,'selected':selected['candidate'],'target_mps':options[selected['candidate']][0],'cost':selected['cost'],'generation':generation})
                step=p['step'];witness={'step':step,'time_s':q['time_s'],'actual_position_differences_m':{r:math.dist(ra[step]['actors'][r]['position_m'],rb[step]['actors'][r]['position_m']) for r in ['ego','merger','crosser']},'same_state_choices':crossings,'scene':q['scene']};break
        counts={'eligible_plans':0,'selected_following_plans':0,'selected_fast_then_follow_plans':0,'selected_constant_follow_plans':0}
        following_plans=lines(fb/'plans.jsonl')
        for p in following_plans:
            g=p['following_candidate_generation'];counts['eligible_plans']+=g['eligible'];counts['selected_following_plans']+=p['selected'] in g['added_names'];counts['selected_fast_then_follow_plans']+=p['selected'].startswith('fast');counts['selected_constant_follow_plans']+=p['selected']=='follow_observed'
        delta=lambda x,y:None if x is None or y is None else x-y
        pairs.append({'kind':key[0],'seed':key[1],'method':key[2],'baseline':first,'following':second,'prefix_matching':matching,
                      'all_goal_time_change_s':delta(second['all_goals_time_s'],first['all_goals_time_s']),
                      'ego_goal_time_change_s':delta(second['goal_times_s']['ego'],first['goal_times_s']['ego']),
                      'waiting_changes_s':{r:second['pre_risk_waiting_s'][r]-first['pre_risk_waiting_s'][r] for r in ['ego','merger','crosser']},
                      'following_counts':counts,'first_target_difference':witness,
                      'fast_then_follow_streaks':fast_streaks(following_plans,settings.dt_s),
                      'minimum_clearance_change_m':second['min_footprint_clearance_m']-first['min_footprint_clearance_m']})
    result={'checks':{'status':'passed','physical_episodes':12,'paired_libraries':len(pairs),'source_files_identical':len(source),'full_raw_integrity':'passed','shared_prefix_and_handoff':'passed'},
            'baseline_proof':old_proof,'following_proof':new_proof,'pairs':pairs,
            'configuration_factor':'planning.following_candidates.enabled','analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'following_comparison.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
