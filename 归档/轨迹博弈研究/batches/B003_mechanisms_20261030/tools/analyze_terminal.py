"""Audit terminal-profile decisions and six matched predictor/candidate pairs."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import json
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[3]
    sys.path.insert(0,str(root/'tools'))
    from verify_numbers import assert_payload
    from audit_safety_records import audit_run
    audit_source=root/'batches/B002_methods_20261030/tools/analyze_methods.py'
    spec=importlib.util.spec_from_file_location('shared_method_audit',audit_source)
    audit=importlib.util.module_from_spec(spec);spec.loader.exec_module(audit);audit.main()
    safety=audit_run(args.run,args.out)
    metrics=read(args.out/'method_summary.json');protocol=read(args.run/'config.json')['baseline_protocol']
    assert set(protocol['methods'])=={'cv','cv_terminal','response','response_terminal'}
    sys.path.insert(0,str(args.run/'source'))
    spec=importlib.util.spec_from_file_location('frozen_terminal_dispatch',args.run/'source/planning.py')
    planning=importlib.util.module_from_spec(spec);spec.loader.exec_module(planning)
    recomputed=0;groups={}
    for entry in metrics['episodes']:
        file=args.run/entry['episode_id']/'plans.jsonl'
        for line in file.read_text('utf-8').splitlines():
            plan=json.loads(line);scene=planning.Scene(**plan['scene'])
            selected,options=planning.choose(scene,entry['method'],protocol['planning'],plan['model_proposal_speed_mps'])
            assert selected['candidate'].name==plan['selected']
            rebuilt=[{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],'cost':o['cost']} for o in options]
            assert_payload(rebuilt,plan['options'])
            recomputed+=1
        key=(entry['family'],entry['seed'],entry['condition'],entry['initial_variant'])
        groups.setdefault(key,{})[entry['method']]=entry
    pairs=[]
    for key,methods in sorted(groups.items()):
        for predictor in ['cv','response']:
            a=methods[predictor];b=methods[predictor+'_terminal'];ta=a['ego_goal_time_s'];tb=b['ego_goal_time_s']
            pairs.append({'family':key[0],'seed':key[1],'condition':key[2],'initial_variant':key[3],'predictor':predictor,
                'original':a,'terminal':b,'terminal_minus_original':{
                    'both_completed':int(b['status']=='completed')-int(a['status']=='completed'),
                    'collision_episodes':int(b['collision'])-int(a['collision']),
                    'goal_capped_progress_m':min(protocol['ego_goal_s_m'],b['ego_progress_m'])-min(protocol['ego_goal_s_m'],a['ego_progress_m']),
                    'ego_goal_time_s_when_both_reached_goal':tb-ta if ta is not None and tb is not None else None,
                    'both_goal_time_s_when_both_completed':b['both_goal_time_s']-a['both_goal_time_s'] if b['both_goal_time_s'] is not None and a['both_goal_time_s'] is not None else None,
                    'sum_goal_times_s_when_both_completed':b['sum_goal_times_s']-a['sum_goal_times_s'] if b['sum_goal_times_s'] is not None and a['sum_goal_times_s'] is not None else None}})
    assert len(pairs)>=6
    result={'run_id':args.run.name,'analysis_script_sha256':sha(Path(__file__)),'shared_audit_sha256':sha(audit_source),
        'numeric_verification_sha256':sha(root/'tools/verify_numbers.py'),
        'safety_record_audit_sha256':sha(args.out/'safety_record_audit.json'),
        'checks':{'status':'passed','paired_groups':len(pairs),'decisions_recomputed':recomputed,
            'factor':'goal braking in the shared candidate trajectories'},'pairs':pairs,'aggregate':metrics['aggregate']}
    (args.out/'terminal_pairs.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks'],ensure_ascii=False))


if __name__=='__main__':main()
