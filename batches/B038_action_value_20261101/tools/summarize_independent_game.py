"""Summarize every audited independent-NPC intervention or frozen-method case."""
import argparse
import csv
import hashlib
import itertools
import json
import math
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
    cfg=read(run/'config.json');protocol=cfg['baseline_protocol'];assert audit['status']=='passed' and audit['run_id']==run.name
    assert len(audit['episodes'])==protocol['expected_episodes']
    entries=[];groups={};all_inputs={}
    for entry in audit['episodes']:
        folder=run/entry['episode_id'];summary=read(folder/'summary.json');initial=read(folder/'initial_state.json');rows=lines(folder/'steps.jsonl')
        assert sha(folder/'steps.jsonl')==entry['steps_sha256'] and sha(folder/'plans.jsonl')==entry['plans_sha256']
        all_inputs[entry['episode_id']]={'steps':entry['steps_sha256'],'plans':entry['plans_sha256'],'summary':sha(folder/'summary.json')}
        dt=cfg['simulation_dt_s'];start=initial['protocol']['ego_prefix_duration_s'];stop=round(start/dt)
        measured=outcome(summary,rows,start,dt,evaluation['waiting_speed_threshold_mps'])
        if measured['completed']:assert not measured['collision'] and measured['safety_tail_observed_s']+1e-8>=measured['safety_tail_required_s']
        case={'episode_id':entry['episode_id'],'seed':summary['seed'],'variant':summary['initial_variant'],
              'NPC_style':summary['npc_style'],'NPC_controller':summary['npc_controller'],'method':summary['method'],**measured}
        entries.append(case);groups.setdefault((case['seed'],case['variant'],case['NPC_style']),[]).append({'entry':case,'rows':rows,'handoff':stop})
    pairs=[];expected_pairs=0
    for key,group in groups.items():
        assert len(group)==len(protocol['methods']) and {x['entry']['method'] for x in group}==set(protocol['methods'])
        order={m:i for i,m in enumerate(protocol['methods'])};group.sort(key=lambda x:order[x['entry']['method']]);expected_pairs+=math.comb(len(group),2)
        for a,b in itertools.combinations(group,2):
            assert a['handoff']==b['handoff'];prefix=prefix_difference(a['rows'],b['rows'],a['handoff'])
            assert prefix['maximum_actor_position_difference_m']<=evaluation['matched_position_tolerance_m']
            assert prefix['maximum_actor_velocity_difference_mps']<=evaluation['matched_velocity_tolerance_mps']
            assert prefix['maximum_prefix_control_difference']<=evaluation['matched_control_tolerance']
            effect=response_effect(a['rows'],b['rows'],a['handoff'],evaluation['NPC_position_difference_threshold_m'],evaluation['NPC_speed_difference_threshold_mps'])
            first_action=next(({'time_s':x['time_s'],'left_target_mps':x['ego_target_speed_mps'],'right_target_mps':y['ego_target_speed_mps']}
                               for x,y in zip(a['rows'],b['rows']) if not x['terminal_without_actions'] and not y['terminal_without_actions']
                               and abs(x['ego_target_speed_mps']-y['ego_target_speed_mps'])>1e-6),None)
            pair={'seed':key[0],'variant':key[1],'NPC_style':key[2],'left_method':a['entry']['method'],'right_method':b['entry']['method'],
                  'left_episode':a['entry']['episode_id'],'right_episode':b['entry']['episode_id'],'prefix':prefix,'response':effect,
                  'first_target_difference':first_action,'statuses':[a['entry']['status'],b['entry']['status']],
                  'right_minus_left':{field:difference(a['entry'][field],b['entry'][field]) for field in ['NPC_start_time_s','NPC_goal_time_s','ego_goal_time_s','both_goals_time_s','ego_waiting_after_handoff_s','NPC_waiting_after_handoff_s','minimum_clearance_m']}}
            pairs.append(pair)
    assert len(groups)==protocol['paired_groups'] and len(pairs)==expected_pairs
    aggregate=[]
    for method in protocol['methods']:
        subset=[x for x in entries if x['method']==method];success=[x for x in subset if x['completed']]
        aggregate.append({'method':method,'cases':len(subset),'completed':sum(x['completed'] for x in subset),
                          'contacts':sum(x['collision'] for x in subset),'timeouts':sum(x['status']=='timeout' for x in subset),
                          'all_status_counts':{status:sum(x['status']==status for x in subset) for status in sorted({x['status'] for x in subset})},
                          'mean_both_goals_time_completed_s':statistics.mean(x['both_goals_time_s'] for x in success) if success else None,
                          'minimum_clearance_m':min(x['minimum_clearance_m'] for x in subset),
                          'mean_ego_waiting_after_handoff_s':statistics.mean(x['ego_waiting_after_handoff_s'] for x in subset),
                          'mean_NPC_waiting_after_handoff_s':statistics.mean(x['NPC_waiting_after_handoff_s'] for x in subset),
                          'mean_planning_ms':statistics.mean(x['planning_mean_ms'] for x in subset)})
    return {'status':'passed','run_id':run.name,'experiment_kind':protocol['experiment_kind'],'cases':entries,'paired_comparisons':pairs,
            'method_summaries':aggregate,'matched_groups':len(groups),'input_sha256':all_inputs,
            'completion_definition':evaluation['completion'],'response_interval':evaluation['response_interval']}


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--evaluation',type=Path)
    args=parser.parse_args();frozen_evaluation=args.run/'source/configs/evaluation_v1.json'
    evaluation=args.evaluation or frozen_evaluation
    assert sha(evaluation)==sha(frozen_evaluation),'Primary metrics must use the evaluation frozen with this physical run'
    result=summarize(args.run,read(args.audit),read(evaluation))
    result.update(audit_sha256=sha(args.audit),evaluation_sha256=sha(evaluation),analysis_script_sha256=sha(Path(__file__)),metrics_source_sha256=sha(ROOT/'tools/game_metrics.py'))
    args.out.mkdir(parents=True,exist_ok=False);(args.out/'independent_comparison.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    with (args.out/'independent_metrics.csv').open('w',newline='',encoding='utf-8') as file:
        writer=csv.DictWriter(file,list(result['cases'][0]));writer.writeheader();writer.writerows(result['cases'])
    print(json.dumps({'status':'passed','cases':len(result['cases']),'pairs':len(result['paired_comparisons']),'matched_groups':result['matched_groups']}))


if __name__=='__main__':main()
