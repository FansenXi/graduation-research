"""Audit goal execution, the complete safety tail and matched checkpoint policies."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m
    spec.loader.exec_module(m);return m


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[3];batch=Path(__file__).resolve().parents[1]
    common_source=batch/'tools/common_method_audit.py';common=module('checkpoint_common_audit',common_source);common.main()
    sys.path[:0]=[str(root/'tools'),str(args.run/'source')];from verify_numbers import assert_payload
    from audit_safety_records import audit_run
    safety=audit_run(args.run,args.out)
    audit_source=root/'batches/B004_latency_20261030/tools/analyze_latency.py'
    audit=module('checkpoint_history_audit',audit_source)
    history=module('checkpoint_frozen_history',args.run/'source/history.py')
    rules=module('checkpoint_frozen_rules',args.run/'source/trajectory_game/response_rules.py')
    planner=module('checkpoint_frozen_planning',args.run/'source/planning.py')
    goals=module('checkpoint_frozen_goals',args.run/'source/goals.py')
    metrics={e['episode_id']:e for e in read(args.out/'method_summary.json')['episodes']}
    run_protocol=read(args.run/'config.json')['baseline_protocol']
    factor=run_protocol.get('paired_factor_field','ego_goal_mode')
    levels=run_protocol.get('paired_factor_values',['legacy_checkpoint_brake','pass_through'])
    assert factor in ['ego_goal_mode','npc_exit_s_m'] and len(levels)==len(set(levels))==2
    cases=[];groups={}
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');protocol=initial['protocol']
        history_audit=audit.audit_episode(folder,summary,history,rules,planner,assert_payload)
        goal=goals.Checkpoint(goals.GoalSpec(protocol['ego_goal_mode'],protocol['ego_goal_s_m'],protocol['ego_exit_s_m'],protocol['post_completion_sim_s']))
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()];other_time=None
        for row in rows:
            other_done=(row['other_progress_m']>=protocol['other_goal_s_m'] and (summary['condition']=='low_conflict' or abs(row['other_lateral_m'])<.5)) if summary['family']=='vehicle_merge' else row['other_lateral_m']<=-initial['npc_parameters']['crossing_half_width_m']
            if other_time is None and other_done:other_time=row['time_s']
            goal.update(row['time_s'],row['ego_progress_m'],other_time)
            assert row['ego_goal_mode']==goal.spec.mode
            assert row['goal_brake_reason']==goal.brake_reason()
            assert_payload(row['both_goals_time_s'],goal.both_goals_time_s)
            assert_payload(row['ego_exit_time_s'],goal.exit_reached_time_s)
            assert_payload(row['post_completion_observed_s'],goal.safety_observation_s())
        assert_payload(summary['ego_goal_time_s'],goal.ego_goal_time_s)
        assert_payload(summary['other_goal_time_s'],other_time)
        assert_payload(summary['both_goals_time_s'],goal.both_goals_time_s)
        assert_payload(summary['ego_exit_time_s'],goal.exit_reached_time_s)
        assert_payload(summary['post_completion_required_s'],goal.spec.safety_tail_s)
        assert_payload(summary['post_completion_observed_s'],goal.safety_observation_s())
        if summary['status']=='completed':assert goal.ready() and not summary['collision']
        entry={**metrics[summary['episode_id']],**history_audit,'ego_goal_mode':goal.spec.mode,
            'both_goals_time_s':goal.both_goals_time_s,'post_completion_observed_s':goal.safety_observation_s(),
            'collision_after_both_goals':any(any(r['collisions'].values()) and r['both_goals_time_s'] is not None for r in rows)}
        cases.append(entry);key=(summary['family'],summary['seed'],summary['condition'],summary['method'])
        level=protocol[factor];assert level in levels and level not in groups.setdefault(key,{})
        groups[key][level]=(entry,initial)
    pairs=[]
    for key,modes in sorted(groups.items()):
        assert set(modes)==set(levels)
        old,old_initial=modes[levels[0]];new,new_initial=modes[levels[1]]
        assert old_initial['npc_parameters']==new_initial['npc_parameters']
        assert old_initial['route_start']==new_initial['route_start']
        assert {k:v for k,v in old_initial['protocol'].items() if k!=factor}=={k:v for k,v in new_initial['protocol'].items() if k!=factor}
        for role in ['ego','other']:
            assert math.dist(old_initial[role]['position_m'],new_initial[role]['position_m'])<.01
            assert math.dist(old_initial[role]['velocity_mps'],new_initial[role]['velocity_mps'])<.01
            assert max(abs((a-b+180)%360-180) for a,b in zip(old_initial[role]['rotation_deg'],new_initial[role]['rotation_deg']))<.1
        pairs.append({'family':key[0],'seed':key[1],'condition':key[2],'method':key[3],
            'first':old,'second':new,'second_minus_first':{'safe_completion':int(new['status']=='completed')-int(old['status']=='completed'),
                'collisions':int(new['collision'])-int(old['collision']),
                'both_goal_time_when_both_completed_s':new['both_goal_time_s']-old['both_goal_time_s'] if new['both_goal_time_s'] is not None and old['both_goal_time_s'] is not None else None}})
    assert len(pairs)==run_protocol['paired_groups']
    result={'run_id':args.run.name,'paired_factor':{'field':factor,'first':levels[0],'second':levels[1]},
        'checks':{'status':'passed','episodes':len(cases),'paired_groups':len(pairs),
        'decisions_recomputed':sum(c['decisions_recomputed'] for c in cases),'checkpoint_and_exit_latches':'passed',
        'NPC_goal_reconstruction':'passed','safety_tail_checked':'passed','actual_control_and_history_audit':'passed'},
        'cases':cases,'pairs':pairs,'analysis_script_sha256':sha(Path(__file__)),
        'shared_history_auditor_sha256':sha(audit_source),'common_method_auditor_sha256':sha(common_source),
        'numeric_verification_sha256':sha(root/'tools/verify_numbers.py')}
    result['safety_record_audit_sha256']=sha(args.out/'safety_record_audit.json')
    (args.out/'contract_pairs.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks']))


if __name__=='__main__':main()
