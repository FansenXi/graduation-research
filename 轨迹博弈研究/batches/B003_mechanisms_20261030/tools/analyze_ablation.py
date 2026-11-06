"""Audit the complete paired ablation and derive within-scene outcome differences."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import json
import statistics
import sys


def read(path):return json.loads(path.read_text('utf-8'))


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[3]
    base_source=root/'batches/B002_methods_20261030/tools/analyze_methods.py'
    spec=importlib.util.spec_from_file_location('method_run_audit',base_source)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);module.main()
    metrics=read(args.out/'method_summary.json');protocol=read(args.run/'config.json')['baseline_protocol']
    assert set(protocol['methods'])=={'response','response_unconditioned'}
    sys.path.insert(0,str(root/'tools'));from verify_numbers import assert_payload
    sys.path.insert(0,str(args.run/'source'))
    spec=importlib.util.spec_from_file_location('frozen_action_dispatch',args.run/'source/planning.py')
    planning=importlib.util.module_from_spec(spec);spec.loader.exec_module(planning)
    groups={};common_prediction_plans=0;conditional_prediction_plans=0
    recomputed=0;same_state_checks=[]
    for entry in metrics['episodes']:
        folder=args.run/entry['episode_id']
        plans=[json.loads(x) for x in (folder/'plans.jsonl').read_text().splitlines()]
        for plan in plans:
            options=plan['options'];first=options[0]['forecasts'];assert len(first)==3
            scene=planning.Scene(**plan['scene'])
            selected,rebuilt_options=planning.choose(scene,entry['method'],protocol['planning'],plan['model_proposal_speed_mps'])
            assert selected['candidate'].name==plan['selected']
            rebuilt=[{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],
                'cost':o['cost']} for o in rebuilt_options]
            assert_payload(rebuilt,options);recomputed+=1
            counterpart='response_unconditioned' if entry['method']=='response' else 'response'
            alternate,_=planning.choose(scene,counterpart,protocol['planning'],plan['model_proposal_speed_mps'])
            same_state_checks.append({'episode_id':entry['episode_id'],'step':plan['step'],'source_method':entry['method'],
                'selected':plan['selected'],'counterpart_selected':alternate['candidate'].name,
                'selection_changed':plan['selected']!=alternate['candidate'].name})
            if entry['method']=='response_unconditioned':
                assert all(option['forecasts']==first for option in options)
                common_prediction_plans+=1
            else:
                conditional_prediction_plans+=any(option['forecasts']!=first for option in options)
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text().splitlines()]
        choices=[r['selected_candidate'] for r in rows if r['selected_candidate'] is not None and
                 (entry['ego_goal_time_s'] is None or r['time_s']<entry['ego_goal_time_s'])]
        entry['candidate_switches_before_goal']=sum(a!=b for a,b in zip(choices,choices[1:]))
        key=(entry['family'],entry['seed'],entry['condition'],entry['initial_variant'])
        groups.setdefault(key,{})[entry['method']]=entry
    pairs=[]
    for key,methods in sorted(groups.items()):
        assert set(methods)==set(protocol['methods']);a=methods['response'];b=methods['response_unconditioned']
        goal=protocol['ego_goal_s_m'];ta=a['ego_goal_time_s'];tb=b['ego_goal_time_s']
        pairs.append({'family':key[0],'seed':key[1],'condition':key[2],'initial_variant':key[3],
            'conditioned':a,'unconditioned':b,
            'conditioned_minus_unconditioned':{'collision_episodes':int(a['collision'])-int(b['collision']),
                'both_completed':int(a['status']=='completed')-int(b['status']=='completed'),
                'goal_capped_progress_m':min(goal,a['ego_progress_m'])-min(goal,b['ego_progress_m']),
                'ego_goal_time_s_when_both_reached_goal':ta-tb if ta is not None and tb is not None else None,
                'both_goal_time_s_when_both_completed':a['both_goal_time_s']-b['both_goal_time_s'] if a['both_goal_time_s'] is not None and b['both_goal_time_s'] is not None else None,
                'sum_goal_times_s_when_both_completed':a['sum_goal_times_s']-b['sum_goal_times_s'] if a['sum_goal_times_s'] is not None and b['sum_goal_times_s'] is not None else None,
                'candidate_switches_before_goal':a['candidate_switches_before_goal']-b['candidate_switches_before_goal']}})
    assert len(pairs)==protocol['paired_groups'] and len(pairs)>0 and common_prediction_plans>0
    completed=[p for p in pairs if p['conditioned']['status']==p['unconditioned']['status']=='completed']
    fields=['ego_goal_time_s','other_goal_time_s','both_goal_time_s','sum_goal_times_s','other_waiting_s_before_goal']
    families=sorted({p['family'] for p in pairs})
    result={'run_id':args.run.name,'analysis_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'shared_audit_sha256':hashlib.sha256(base_source.read_bytes()).hexdigest(),
        'numeric_verification_sha256':hashlib.sha256((root/'tools/verify_numbers.py').read_bytes()).hexdigest(),
        'checks':{'status':'passed','paired_groups':len(pairs),'common_forecast_plans_checked':common_prediction_plans,
            'conditional_plans_with_candidate_dependence':conditional_prediction_plans,
            'decisions_recomputed':recomputed,'same_state_counterpart_checks':len(same_state_checks),
            'same_state_selection_changes':sum(p['selection_changed'] for p in same_state_checks),
            'three_hypotheses_preserved':True,'single_factor':'candidate dependence of response forecasts'},
        'paired_summary':{'completed_pairs':len(completed),
            'mean_on_identical_completed_groups':{m:{k:statistics.mean(p[m][k] for p in completed) for k in fields}
                for m in ['conditioned','unconditioned']} if completed else {},
            'same_state_by_family':{f:{'plans':sum(r['episode_id'].startswith(f+'_s') for r in same_state_checks),
                'selection_changes':sum(r['selection_changed'] and r['episode_id'].startswith(f+'_s') for r in same_state_checks)} for f in families}},
        'pairs':pairs,'aggregate':metrics['aggregate']}
    (args.out/'same_state_conditioning.json').write_text(json.dumps(same_state_checks,ensure_ascii=False,indent=2)+'\n','utf-8')
    (args.out/'ablation_pairs.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks'],ensure_ascii=False))


if __name__=='__main__':main()
