"""Connect phase forecasts to physical outcomes and probe measured-speed following."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(v) for v in path.read_text('utf-8').splitlines()]


def brief(option):
    return {'selected': option['candidate'], 'cost': option['cost'], 'expected_cost': option['expected_cost'],
            'expected_collision_exposure_s': sum(h['weight'] * h['collision_duration_sum_s'] for h in option['hypothesis_costs']),
            'minimum_predicted_clearance_m': min(r['clearance_m'] for b in option['forecasts'] for t in b['trajectory'] for r in t['pair_risks'].values())}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);args=parser.parse_args()
    audit=read(args.audit);assert audit['run_id']==args.run.name and audit['checks']['status']=='passed'
    parent=ROOT/'batches/B009_joint_20261031/records/raw/joint_planning_comparison12_v1'
    parent_audit_path=ROOT/'batches/B009_joint_20261031/results/planning_comparison12/closed_loop_audit.json';parent_audit=read(parent_audit_path);assert parent_audit['checks']['status']=='passed'
    manifest_path=BATCH/'records/receipts'/args.run.name/'raw_manifest.json';manifest=read(manifest_path)
    for item in manifest:assert sha(args.run/item['path'])==item['sha256']
    lineage=read(BATCH/'records/physical_source_lineage.json');sources={**lineage['unchanged_runtime_files'],**lineage['unchanged_shared_modules']}
    for name,digest in sources.items():assert sha(args.run/'source'/name)==sha(parent/'source'/name)==digest
    sys.path[:0]=[str(args.run/'source')]
    from joint_prediction import Actor,Scene,Settings
    from motion_phase import Phase,PhaseDecision
    from phase_prediction import choose
    from planning_bridge import settings_from_config
    protocol=read(args.run/'config.json')['baseline_protocol'];settings=settings_from_config(protocol['planning'])
    groups={};traces={};plans={};initials={}
    for episode in audit['episodes']:
        key=(episode['crossing_kind'],episode['method']);folder=args.run/episode['episode_id']
        assert sha(folder/'steps.jsonl')==episode['steps_sha256'] and sha(folder/'plans.jsonl')==episode['plans_sha256']
        groups[key]=episode;traces[key]=lines(folder/'steps.jsonl');plans[key]=lines(folder/'plans.jsonl');initials[key]=read(folder/'initial_state.json')
    repeats=[]
    for kind in ['pedestrian','bicycle']:
        for method,parent_method in [('goal_cv','cv'),('joint','joint')]:
            current=groups[(kind,method)];original=next(e for e in parent_audit['episodes'] if e['crossing_kind']==kind and e['seed']==101 and e['method']==parent_method)
            folder=parent/original['episode_id'];assert sha(folder/'steps.jsonl')==original['steps_sha256']
            old=lines(folder/'steps.jsonl');new=traces[(kind,method)]
            assert len(old)==len(new) and all(a['time_s']==b['time_s'] for a,b in zip(old,new))
            errors={r:math.sqrt(sum(math.dist(a['actors'][r]['position_m'],b['actors'][r]['position_m'])**2 for a,b in zip(old,new))/len(new)) for r in ['ego','merger','crosser']}
            repeats.append({'kind':kind,'current_method':method,'parent_method':parent_method,'all_goal_time_difference_s':current['all_goals_time_s']-original['all_goals_time_s'],'actor_position_RMSE_m':errors})
    pairs=[];coverage=[];design_path=BATCH/'configs/following_probe.json';design=read(design_path)
    for kind in ['pedestrian','bicycle']:
        joint,phase=groups[(kind,'joint')],groups[(kind,'phase_joint')];left,right=traces[(kind,'joint')],traces[(kind,'phase_joint')]
        prefix=min(len(left),len(right));errors={r:math.sqrt(sum(math.dist(a['actors'][r]['position_m'],b['actors'][r]['position_m'])**2 for a,b in zip(left,right))/prefix) for r in ['ego','merger','crosser']}
        witness=None
        for a,b in zip(plans[(kind,'joint')],plans[(kind,'phase_joint')]):
            assert a['step']==b['step']
            if abs(a['target_speed_mps']-b['target_speed_mps'])<1e-8:continue
            step=a['step'];state_errors={r:math.dist(left[step]['actors'][r]['position_m'],right[step]['actors'][r]['position_m']) for r in ['ego','merger','crosser']}
            scene=Scene(**{**b['scene'],'actors':tuple(Actor(**v) for v in b['scene']['actors'])})
            saved=b['motion_phase'];phase_state=PhaseDecision(saved['frame'],saved['time_s'],tuple(Actor(**v) for v in saved['actors']),tuple(Phase(**v) for v in saved['phases']))
            candidates={k:tuple(v) for k,v in b['candidates'].items()};counterfactual={}
            for mode in ['joint','phase_joint']:
                selected,options=choose(scene,candidates,mode,settings,phase_state)
                counterfactual[mode]={'best':brief(selected),'options':[brief(o) for o in options]}
            witness={'step':step,'time_s':b['time_s'],'actual_position_differences_m':state_errors,'scene':b['scene'],'phases':saved['phases'],'same_state_choices':counterfactual}
            lead=scene.actor('merger');ego=scene.actor('ego');assert abs(lead.lateral_m)<.5 and lead.s_m>ego.s_m and lead.v_s_mps>.2
            follow=max(0.,min(settings.maximum_speed_mps,lead.v_s_mps));augmented=dict(candidates);augmented['follow_observed']=(follow,)*settings.horizon_steps
            for switch in design['switch_times_s']:
                index=round(switch/settings.dt_s);assert abs(index*settings.dt_s-switch)<1e-8
                augmented[f'fast{switch:g}_then_follow']=tuple(design['before_target_mps'] if i<index else follow for i in range(settings.horizon_steps))
            for mode in ['goal_cv','joint','phase_joint']:
                baseline,_=choose(scene,candidates,mode,settings,phase_state);best,options=choose(scene,augmented,mode,settings,phase_state)
                coverage.append({'kind':kind,'time_s':b['time_s'],'mode':mode,'observed_follow_target_mps':follow,'shared_candidate_count':len(augmented),'baseline':brief(baseline),'augmented':brief(best),'options':[brief(o) for o in options]})
            break
        pairs.append({'kind':kind,'all_goal_time_change_s':phase['all_goals_time_s']-joint['all_goals_time_s'],
                      'ego_goal_time_change_s':phase['goal_times_s']['ego']-joint['goal_times_s']['ego'],'actor_position_RMSE_m':errors,'first_target_difference':witness})
    result={'run_id':args.run.name,'checks':{'status':'passed','episodes':len(groups),'raw_files_verified':len(manifest),'unchanged_physical_sources':len(sources),'parent_repetitions':len(repeats),'phase_pairs':len(pairs),'following_coverage_cases':len(coverage)},
            'episodes':list(groups.values()),'parent_repetitions':repeats,'phase_comparisons':pairs,'same_state_following_probe':coverage,
            'scope':'Physical pilot outcomes plus an offline shared-candidate coverage probe.',
            'physical_audit_sha256':sha(args.audit),'parent_audit_sha256':sha(parent_audit_path),'raw_manifest_sha256':sha(manifest_path),'following_design_sha256':sha(design_path),'analysis_script_sha256':sha(Path(__file__))}
    (args.audit.parent/'phase_pilot_comparison.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))
    print(json.dumps({'phase_pairs':[{k:v for k,v in p.items() if k not in ['first_target_difference']} for p in pairs], 'following':[{'mode':r['mode'],'baseline':r['baseline']['selected'],'augmented':r['augmented']['selected']} for r in coverage]}))


if __name__=='__main__':main()
