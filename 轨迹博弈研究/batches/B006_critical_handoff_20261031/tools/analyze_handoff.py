"""Verify physical handoff matching, causal controls, goals and mechanism witnesses."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import json
import math
import statistics
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec)
    sys.modules[name]=m;spec.loader.exec_module(m);return m


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
    common=load('handoff_common_audit',batch/'tools/common_method_audit.py');common.main()
    sys.path[:0]=[str(root/'tools'),str(args.run/'source')]
    from verify_numbers import assert_payload
    from audit_safety_records import audit_run
    audit_run(args.run,args.out)
    history_auditor_path=root/'batches/B004_latency_20261030/tools/analyze_latency.py'
    audit=load('handoff_history_auditor',history_auditor_path)
    history=load('handoff_frozen_history',args.run/'source/history.py')
    rules=load('handoff_frozen_rules',args.run/'source/trajectory_game/response_rules.py')
    planner=load('handoff_frozen_planner',args.run/'source/planning.py')
    goals=load('handoff_frozen_goals',args.run/'source/goals.py')
    handoffs=load('handoff_frozen_handoff',args.run/'source/handoff.py')
    cfg=read(args.run/'config.json');protocol=cfg['baseline_protocol']
    metrics={e['episode_id']:e for e in read(args.out/'method_summary.json')['episodes']}
    cases=[];groups={}
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');effective=initial['protocol']
        checked=audit.audit_episode(folder,summary,history,rules,planner,assert_payload)
        handoff=handoffs.Handoff.from_protocol(effective,cfg['simulation_dt_s'])
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        plans=[json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]
        state=read(folder/'handoff_state.json');row=rows[handoff.frame]
        assert state['step']==handoff.frame==summary['planner_handoff_step']
        assert_payload(state['executed_snapshot'],row['executed_snapshot'])
        for role in ['ego','other']:assert_payload(state[role],row[role])
        assert not state['npc_committed_before_tick'],'Critical handoff occurred after NPC commitment'
        assert_payload(summary['ego_prefix_duration_s'],handoff.frame*cfg['simulation_dt_s'])
        assert_payload(summary['ego_prefix_target_speed_mps'],handoff.target_speed_mps)
        goal=goals.Checkpoint(goals.GoalSpec(effective['ego_goal_mode'],effective['ego_goal_s_m'],effective['ego_exit_s_m'],effective['post_completion_sim_s']))
        other_time=None;cue=None
        for r in rows:
            assert r['control_phase']==('common_prefix' if r['step']<handoff.frame else 'planner')
            if handoff.uses_prefix(r['step']):
                assert r['ego_target_speed_mps']==handoff.target_speed_mps and r['selected_candidate'] is None
            other_done=(r['other_progress_m']>=effective['other_goal_s_m'] and abs(r['other_lateral_m'])<.5) if summary['family']=='vehicle_merge' else r['other_lateral_m']<=-initial['npc_parameters']['crossing_half_width_m']
            if other_time is None and other_done:other_time=r['time_s']
            goal.update(r['time_s'],r['ego_progress_m'],other_time)
            assert r['goal_brake_reason']==goal.brake_reason()
            assert_payload(r['both_goals_time_s'],goal.both_goals_time_s)
            assert_payload(r['ego_exit_time_s'],goal.exit_reached_time_s)
            assert_payload(r['post_completion_observed_s'],goal.safety_observation_s())
            movement=r['executed_snapshot']['other_v_lateral_mps']
            visible=(abs(r['other_lateral_m'])<3.1 or abs(movement)>.2) if summary['family']=='vehicle_merge' else (r['other_lateral_m']<3.8 or abs(movement)>.2)
            if cue is None and visible:cue=r['time_s']
        assert_payload(summary['ego_goal_time_s'],goal.ego_goal_time_s)
        assert_payload(summary['other_goal_time_s'],other_time)
        assert_payload(summary['both_goals_time_s'],goal.both_goals_time_s)
        assert_payload(summary['ego_exit_time_s'],goal.exit_reached_time_s)
        assert_payload(summary['post_completion_observed_s'],goal.safety_observation_s())
        assert_payload(summary['post_completion_required_s'],goal.spec.safety_tail_s)
        if summary['status']=='completed':assert goal.ready() and not summary['collision']
        dependence=0;changes=0;early=0
        for p in plans:
            s=planner.Scene(**p['scene'])
            conditional,options=planner.choose(s,'response',effective['planning'],p['model_proposal_speed_mps'])
            unconditioned,unc=planner.choose(s,'response_unconditioned',effective['planning'],p['model_proposal_speed_mps'])
            assert [asdict(o['candidate']) for o in options]==[asdict(o['candidate']) for o in unc]
            dependent=any(o['forecasts']!=options[0]['forecasts'] for o in options)
            dependence+=dependent;changes+=conditional['candidate'].name!=unconditioned['candidate'].name
            early+=dependent and (cue is None or p['step']*cfg['simulation_dt_s']<cue)
        entry={**metrics[summary['episode_id']],**checked,'handoff_step':handoff.frame,
            'handoff_state':state,'observable_commit_cue_s':cue,'NPC_commit_s':summary['other_start_time_s'],
            'counterfactual_candidate_dependent_plans':dependence,
            'candidate_dependent_plans_before_observable_cue':early,
            'same_state_conditioning_choice_changes':changes,'safety_tail_observed_s':goal.safety_observation_s()}
        cases.append(entry)
        key=(summary['family'],summary['seed'],summary['condition'],summary['initial_variant'])
        group=groups.setdefault(key,{});assert summary['method'] not in group
        group[summary['method']]={'entry':entry,'initial':initial,'rows':rows}
    pairs=[]
    for key,methods in sorted(groups.items()):
        assert set(methods)==set(protocol['methods'])
        reference=methods['response'];first=reference['entry']['handoff_state'];comparisons=[]
        for method,current in methods.items():
            if method=='response':continue
            assert current['initial']['protocol']==reference['initial']['protocol']
            assert current['initial']['npc_parameters']==reference['initial']['npc_parameters']
            second=current['entry']['handoff_state'];differences={}
            for role in ['ego','other']:
                position=math.dist(first[role]['position_m'],second[role]['position_m'])
                velocity=math.dist(first[role]['velocity_mps'],second[role]['velocity_mps'])
                rotation=max(abs((a-b+180)%360-180) for a,b in zip(first[role]['rotation_deg'],second[role]['rotation_deg']))
                assert position<=.25 and velocity<=.25 and rotation<=1.,(key,method,role,position,velocity,rotation)
                prefix_errors=[math.dist(a[role]['position_m'],b[role]['position_m']) for a,b in zip(reference['rows'][:first['step']],current['rows'][:second['step']])]
                differences[role]={'handoff_position_difference_m':position,'handoff_velocity_difference_mps':velocity,
                    'handoff_rotation_difference_deg':rotation,'prefix_position_RMSE_m':math.sqrt(statistics.mean(v*v for v in prefix_errors))}
            comparisons.append({'compared_to_response':method,'physical_matching':differences})
        pairs.append({'family':key[0],'seed':key[1],'condition':key[2],'initial_variant':key[3],
            'cases':{m:v['entry']['episode_id'] for m,v in methods.items()},'prefix_matching':comparisons})
    assert len(pairs)==protocol['paired_groups']
    result={'run_id':args.run.name,'checks':{'status':'passed','episodes':len(cases),'matched_groups':len(pairs),
        'decisions_recomputed':sum(c['decisions_recomputed'] for c in cases),'prefix_and_handoff':'passed',
        'history_controls_and_NPC_decisions':'passed','checkpoint_exit_and_safety_tail':'passed'},
        'handoff_tolerances':{'position_m':.25,'velocity_mps':.25,'rotation_deg':1.},
        'cases':cases,'groups':pairs,'analysis_script_sha256':sha(Path(__file__)),
        'common_auditor_sha256':sha(batch/'tools/common_method_audit.py'),'history_auditor_sha256':sha(history_auditor_path),
        'safety_audit_sha256':sha(args.out/'safety_record_audit.json')}
    (args.out/'handoff_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks']))


if __name__=='__main__':main()
