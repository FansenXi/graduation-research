"""Audit unchanged zero-age repetitions and quantify the task-cutoff sensitivity."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import math
import statistics
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def trajectory_comparison(first,second):
    def rows(entry):
        folder=entry['run']['path']/entry['metric']['episode_id']
        return [json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
    a,b=rows(first),rows(second);stop=min(len(a),len(b))
    risks=[next((i for i,r in enumerate(values) if r['footprint_intersection_area_m2']>0 or any(r['collisions'].values())),len(values)) for values in [a,b]]
    stop=min(stop,*risks);assert stop>0
    first_target_difference=None
    for x,y in zip(a[:stop],b[:stop]):
        assert x['step']==y['step'] and abs(x['time_s']-y['time_s'])<1e-8
        first,second=x['ego_target_speed_mps'],y['ego_target_speed_mps']
        assert (first is None)==(second is None)
        if first_target_difference is None and first is not None and abs(first-second)>1e-5:
            first_target_difference=x['time_s']
    return {'matched_frames_before_first_risk':stop,'interval_end_s':a[stop-1]['time_s'],
        'ego_progress_RMSE_m':math.sqrt(statistics.mean((x['ego_progress_m']-y['ego_progress_m'])**2 for x,y in zip(a[:stop],b[:stop]))),
        'other_progress_RMSE_m':math.sqrt(statistics.mean((x['other_progress_m']-y['other_progress_m'])**2 for x,y in zip(a[:stop],b[:stop]))),
        'first_target_difference_time_s':first_target_difference}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--baseline-run',type=Path,required=True);parser.add_argument('--baseline-out',type=Path,required=True)
    args=parser.parse_args();batch=Path(__file__).resolve().parents[1]
    source=batch/'tools/analyze_latency_factors.py';spec=importlib.util.spec_from_file_location('identity_factor_auditor',source)
    factor=importlib.util.module_from_spec(spec);sys.modules[spec.name]=factor;spec.loader.exec_module(factor)
    run=factor.load_run(args.run);baseline=factor.load_run(args.baseline_run)
    cases=factor.entries(run,args.out);reference=factor.entries(baseline,args.baseline_out)
    expected=run['cfg']['baseline_protocol'];assert expected['methods']==['response','response_compensated']
    assert len(cases)==expected['expected_episodes']==6 and expected['paired_groups']==3
    reference=[e for e in reference if e['metric']['family']=='vehicle_merge' and e['metric']['method'] in expected['methods'] and
        e['protocol']['planner_observation_delay_s']==e['protocol']['npc_observation_delay_s']==0.]
    assert len(reference)==2
    originals={e['metric']['method']:e for e in reference};groups={};matches=[]
    for e in cases:
        assert e['protocol']['planner_observation_delay_s']==e['protocol']['npc_observation_delay_s']==0.
        assert e['metric']['family']=='vehicle_merge'
        m=e['metric'];a=originals[m['method']];factor.matched(a,e,set())
        entry={**factor.pair('repeat_against_original',a,e,set()),'trajectory_variation':trajectory_comparison(a,e)}
        matches.append(entry);group=groups.setdefault(m['initial_variant'],{})
        assert m['method'] not in group;group[m['method']]=e
    paired=[]
    for variant,group in sorted(groups.items()):
        assert set(group)==set(expected['methods'])
        a,b=group['response'],group['response_compensated']
        paired.append({'repeat_variant':variant,**factor.pair('zero_age_identity',a,b,set()),
            'trajectory_variation':trajectory_comparison(a,b)})
    assert len(paired)==expected['paired_groups']
    probe=factor.forecast_probe(run,cases)
    assert probe['checks']['held_candidate_samples']==probe['checks']['zero_age_identity_checks']>0
    assert all(c['same_state_choice_changes']==0 and c['mean_error_before_compensation_m']==c['mean_error_after_compensation_m'] for c in probe['cases'])
    probe['analysis_script_sha256']=sha(source)
    (args.out/'compensation_prediction_probe.json').write_text(json.dumps(probe,indent=2)+'\n','utf-8')
    stats=[]
    for method in expected['methods']:
        items=[e for e in reference+cases if e['metric']['method']==method]
        progress=[min(e['protocol']['ego_goal_s_m'],e['metric']['ego_progress_m']) for e in items]
        times=[e['metric']['ego_goal_time_s'] for e in items if e['metric']['status']=='completed']
        stats.append({'method':method,'runs_including_original':len(items),'safe_completions':sum(e['metric']['status']=='completed' for e in items),
            'collision_runs':sum(e['metric']['collision'] for e in items),'goal_capped_progress_mean_m':statistics.mean(progress),
            'goal_capped_progress_min_m':min(progress),'goal_capped_progress_max_m':max(progress),
            'goal_times_when_completed_s':times,'all_cases':[e['metric'] for e in items]})
    result={'run_id':args.run.name,'baseline_run_id':args.baseline_run.name,'checks':{'status':'passed',
        'repeat_episodes':len(cases),'matched_method_pairs':len(paired),'matched_original_comparisons':len(matches),
        'identical_same_state_predictions':probe['checks']['held_candidate_samples'],'runtime_model_and_protocol_match':'passed'},
        'task_budget_s':expected['timeout_sim_s'],'goal_s_m':expected['ego_goal_s_m'],
        'metric_definition':'All runs retain the40m target and24s cutoff; censored progress is reported alongside completion.',
        'aggregate_including_original':stats,'method_pairs':paired,'original_repetitions':matches,
        'analysis_script_sha256':sha(Path(__file__)),'matching_auditor_sha256':sha(source),
        'latency_audit_sha256':sha(args.out/'latency_audit.json'),'prediction_probe_sha256':sha(args.out/'compensation_prediction_probe.json')}
    (args.out/'identity_repeat_summary.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks']))


if __name__=='__main__':main()
