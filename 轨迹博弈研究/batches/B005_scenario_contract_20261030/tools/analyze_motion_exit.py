"""Compare fixed and observed-axis motion with unchanged goals and candidate controls."""
from pathlib import Path
from dataclasses import asdict
import argparse
import importlib.util
import hashlib
import json
import math
import statistics
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def motion_probe(run,planner):
    cases=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        if summary['method'] not in ['response','response_observed']:continue
        folder=run/summary['episode_id'];protocol=read(folder/'initial_state.json')['protocol']
        rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl')
        risk=next((r['step'] for r in rows if r['footprint_intersection_area_m2']>0 or any(r['collisions'].values())),len(rows))
        errors=[];changed=0;stopped=[]
        for p in plans:
            future=p['step']+protocol['planning_interval_frames']
            if future>=min(risk,len(rows)) or any(r['goal_brake_reason'] is not None for r in rows[p['step']:future+1]):continue
            assert all(r['selected_candidate']==p['selected'] for r in rows[p['step']:future])
            scene=planner.Scene(**p['scene'])
            first,one=planner.choose(scene,'response',protocol['planning'],p['model_proposal_speed_mps'])
            second,two=planner.choose(scene,'response_observed',protocol['planning'],p['model_proposal_speed_mps'])
            assert [asdict(o['candidate']) for o in one]==[asdict(o['candidate']) for o in two]
            assert [[f.weight for f in o['forecasts']] for o in one]==[[f.weight for f in o['forecasts']] for o in two]
            values=[]
            for options in [one,two]:
                option=next(o for o in options if o['candidate'].name==p['selected'])
                assert len(option['forecasts'])==3
                s=sum(f.weight*f.states[1][0] for f in option['forecasts'])
                y=sum(f.weight*f.states[1][1] for f in option['forecasts'])
                values.append(math.hypot(s-rows[future]['other_progress_m'],y-rows[future]['other_lateral_m']))
            errors.append(values)
            if rows[p['step']]['other_progress_m']>=protocol['npc_exit_s_m'] and rows[p['step']]['other_speed_mps']<.02:stopped.append(values)
            changed+=abs(first['candidate'].target_speed_mps-second['candidate'].target_speed_mps)>1e-8
        cases.append({'episode_id':summary['episode_id'],'method':summary['method'],'npc_exit_s_m':protocol['npc_exit_s_m'],
            'samples':len(errors),'same_state_first_target_changes':changed,
            'mean_position_error_fixed_m':statistics.mean(e[0] for e in errors) if errors else None,
            'mean_position_error_observed_m':statistics.mean(e[1] for e in errors) if errors else None,
            'stopped_NPC_samples':len(stopped),
            'stopped_NPC_error_fixed_m':statistics.mean(e[0] for e in stopped) if stopped else None,
            'stopped_NPC_error_observed_m':statistics.mean(e[1] for e in stopped) if stopped else None,
            'steps_sha256':sha(folder/'steps.jsonl'),'plans_sha256':sha(folder/'plans.jsonl')})
    assert cases
    return {'run_id':run.name,'checks':{'status':'passed','episodes':len(cases),'same_target_interval_samples':sum(c['samples'] for c in cases)},
        'scope':'Two forecasts use the same executed ego candidate; target speed is held for0.2s and low-level control updates every0.05s, before first risk and forced braking.',
        'cases':cases}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--probe-only',action='store_true');args=parser.parse_args()
    audited=read(args.out/'contract_pairs.json');assert audited['checks']['status']=='passed' and audited['run_id']==args.run.name
    source=Path(__file__).resolve().parent/'analyze_contract.py';assert audited['analysis_script_sha256']==sha(source)
    sys.path.insert(0,str(args.run/'source'))
    spec=importlib.util.spec_from_file_location('motion_exit_frozen_planner',args.run/'source/planning.py')
    planner=importlib.util.module_from_spec(spec);sys.modules[spec.name]=planner;spec.loader.exec_module(planner)
    probe=motion_probe(args.run,planner);probe['analysis_script_sha256']=sha(Path(__file__))
    (args.out/'motion_estimate_prediction_probe.json').write_text(json.dumps(probe,indent=2)+'\n','utf-8')
    print(json.dumps(probe['checks']))
    if args.probe_only:return
    cfg=read(args.run/'config.json');assert set(cfg['baseline_protocol']['methods'])=={'response','response_observed'}
    metrics={c['episode_id']:c for c in audited['cases']};groups={}
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');level=initial['protocol']['npc_exit_s_m']
        group=groups.setdefault(level,{})
        assert summary['method'] not in group;group[summary['method']]={'initial':initial,'metric':metrics[summary['episode_id']]}
    pairs=[]
    for level,methods in sorted(groups.items()):
        assert set(methods)=={'response','response_observed'};a,b=methods['response'],methods['response_observed']
        assert a['initial']['protocol']==b['initial']['protocol'] and a['initial']['npc_parameters']==b['initial']['npc_parameters']
        for role in ['ego','other']:
            x,y=a['initial'][role],b['initial'][role]
            assert math.dist(x['position_m'],y['position_m'])<.01 and math.dist(x['velocity_mps'],y['velocity_mps'])<.01
            assert max(abs((p-q+180)%360-180) for p,q in zip(x['rotation_deg'],y['rotation_deg']))<.1
        x,y=a['metric'],b['metric'];completed=x['status']==y['status']=='completed'
        pairs.append({'npc_exit_s_m':level,'fixed_response':x,'observed_response':y,
            'observed_minus_fixed':{'safe_completion':int(y['status']=='completed')-int(x['status']=='completed'),
                'collision':int(y['collision'])-int(x['collision']),
                'goal_capped_progress_m':min(40.,y['ego_progress_m'])-min(40.,x['ego_progress_m']),
                'both_goal_time_s':y['both_goal_time_s']-x['both_goal_time_s'] if completed else None}})
    assert len(pairs)==2
    result={'run_id':args.run.name,'checks':{'status':'passed','estimator_pairs':len(pairs),'candidate_goal_control_protocol_match':'passed'},
        'pairs':pairs,'analysis_script_sha256':sha(Path(__file__)),'contract_audit_sha256':sha(args.out/'contract_pairs.json'),
        'prediction_probe_sha256':sha(args.out/'motion_estimate_prediction_probe.json')}
    (args.out/'motion_exit_pairs.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
