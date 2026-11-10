"""Summarize all eight audited fallback cases and the gate's actual activity."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import statistics
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from game_metrics import response_effect,prefix_difference,outcome,difference

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def summarize(run,audit,evaluation):
    assert audit['status']=='passed' and audit['run_fully_audited'] and audit['scope']=='complete_registered_run'
    assert audit['run_id']==run.name and len(audit['episodes'])==audit['registered_episode_count']==8
    cfg=read(run/'config.json');p=cfg['baseline_protocol'];dt=cfg['simulation_dt_s']
    assert p['methods']==['mlp_conditional','mlp_conditional_cv_fallback'] and p['expected_episodes']==8
    results=[];groups={}
    for e in audit['episodes']:
        folder=run/e['episode_id'];summary=read(folder/'summary.json');initial=read(folder/'initial_state.json')
        assert sha(folder/'steps.jsonl')==e['steps_sha256'] and sha(folder/'plans.jsonl')==e['plans_sha256']
        rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl');handoff_s=initial['protocol']['ego_prefix_duration_s']
        value=outcome(summary,rows,handoff_s,dt,evaluation['waiting_speed_threshold_mps'])
        case={'episode_id':e['episode_id'],'variant':e['initial_variant'],'controller':e['post_handoff_controller'],'method':e['method'],**value}
        gate=[];reasons={}
        for plan in plans:
            if e['method']=='mlp_conditional':
                assert 'fallback' not in plan['planner_metadata'];continue
            meta=plan['planner_metadata']['fallback'];reasons[meta['reason']]=reasons.get(meta['reason'],0)+1
            if meta['active']:
                option=next(x for x in plan['options'] if x['candidate']['name']==plan['selected'])
                assert all(h['collision_exposure_s']==0. for h in option['cost']['hypotheses'])
                gate.append({'step':plan['step'],'time_s':plan['step']*dt,'learned_choice':meta['original_learned_choice'],
                             'chosen':plan['selected'],'target_mps':option['candidate']['target_speed_mps']})
        case.update(fallback_active_plans=len(gate),fallback_first_time_s=gate[0]['time_s'] if gate else None,
                    fallback_reason_counts=reasons,fallback_active_choices=gate)
        results.append(case);groups.setdefault((case['variant'],case['controller']),{})[case['method']]={'entry':case,'rows':rows,'handoff':round(handoff_s/dt)}
    pairs=[]
    for (variant,controller),group in groups.items():
        assert set(group)==set(p['methods']);a,b=[group[m] for m in p['methods']]
        assert a['handoff']==b['handoff'];prefix=prefix_difference(a['rows'],b['rows'],a['handoff'])
        assert prefix['maximum_actor_position_difference_m']<=evaluation['matched_position_tolerance_m']
        assert prefix['maximum_actor_velocity_difference_mps']<=evaluation['matched_velocity_tolerance_mps'] and prefix['maximum_prefix_control_difference']<=evaluation['matched_control_tolerance']
        first=next(({'time_s':x['time_s'],'baseline_target_mps':x['ego_target_speed_mps'],'fallback_target_mps':y['ego_target_speed_mps']}
                    for x,y in zip(a['rows'],b['rows']) if not x['terminal_without_actions'] and not y['terminal_without_actions']
                    and abs(x['ego_target_speed_mps']-y['ego_target_speed_mps'])>1e-6),None)
        pairs.append({'variant':variant,'controller':controller,'baseline':a['entry']['episode_id'],'fallback':b['entry']['episode_id'],
                      'statuses':[a['entry']['status'],b['entry']['status']],'contacts':[a['entry']['collision'],b['entry']['collision']],
                      'prefix':prefix,'NPC_response':response_effect(a['rows'],b['rows'],a['handoff'],evaluation['NPC_position_difference_threshold_m'],evaluation['NPC_speed_difference_threshold_mps']),
                      'first_target_difference':first,'right_minus_left':{field:difference(a['entry'][field],b['entry'][field]) for field in ['NPC_start_time_s','ego_goal_time_s','NPC_goal_time_s','both_goals_time_s','ego_waiting_after_handoff_s','NPC_waiting_after_handoff_s','minimum_clearance_m']}})
    assert len(pairs)==p['paired_groups']==4
    aggregate=[]
    for method in p['methods']:
        subset=[x for x in results if x['method']==method]
        aggregate.append({'method':method,'cases':len(subset),'completed':sum(x['completed'] for x in subset),'contacts':sum(x['collision'] for x in subset),
                          'all_status_counts':{status:sum(x['status']==status for x in subset) for status in sorted({x['status'] for x in subset})},
                          'minimum_clearance_m':min(x['minimum_clearance_m'] for x in subset),
                          'mean_planning_ms':statistics.mean(x['planning_mean_ms'] for x in subset),'fallback_active_plans':sum(x['fallback_active_plans'] for x in subset)})
    return {'status':'passed','run_id':run.name,'cases':results,'paired_comparisons':pairs,'method_summaries':aggregate,
            'scope':'Two-environment mechanism and compatibility experiment; all scientific outcomes retained.'}


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();evaluation=BATCH/'records/evaluation_v1.json';result=summarize(args.run,read(args.audit),read(evaluation));result.update(audit_sha256=sha(args.audit),evaluation_sha256=sha(evaluation),analysis_script_sha256=sha(Path(__file__)),metrics_source_sha256=sha(ROOT/'tools/game_metrics.py'))
    args.out.mkdir(parents=True,exist_ok=False);(args.out/'fallback_comparison.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    fields=['episode_id','variant','controller','method','status','completed','collision','ego_goal_time_s','NPC_start_time_s','NPC_goal_time_s','both_goals_time_s','minimum_clearance_m','ego_waiting_after_handoff_s','NPC_waiting_after_handoff_s','pre_risk_ego_acceleration_RMS_mps2','pre_risk_peak_ego_braking_mps2','comfort_interval_end_s','planning_mean_ms','fallback_active_plans','fallback_first_time_s']
    with (args.out/'fallback_metrics.csv').open('w',newline='',encoding='utf-8') as file:
        writer=csv.DictWriter(file,fields,extrasaction='ignore');writer.writeheader();writer.writerows(result['cases'])
    print(json.dumps({'status':'passed','cases':len(result['cases']),'pairs':len(result['paired_comparisons'])}))


if __name__=='__main__':main()
