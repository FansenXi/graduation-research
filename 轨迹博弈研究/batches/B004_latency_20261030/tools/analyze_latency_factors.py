"""Pair latency factors and compare forecasts at identical executed candidates."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import math
import statistics
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
META={'protocol_id','families','seeds','conditions','methods','initial_variants','status','expected_episodes',
    'paired_groups','paired_factor','design_basis','purpose','candidate_basis','evidence'}


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def load_run(path):
    path=path.resolve()
    assert read(path/'status.json')['stage']=='passed'
    # Raw runs live at records/raw/<id>, receipts at records/receipts/<id>.
    receipt=path.parent.parent/'receipts'/path.name
    assert read(receipt/'export_receipt.json')['run_id']==path.name
    return {'path':path,'cfg':read(path/'config.json'),'sources':read(path/'source_sha256.json')}


def entries(run,out):
    audit=read(out/'latency_audit.json');summary=read(out/'method_summary.json')
    assert audit['run_id']==summary['run_id']==run['path'].name
    assert audit['checks']['status']==summary['checks']['status']=='passed'
    assert audit['analysis_script_sha256']==sha(batch/'tools/analyze_latency.py')
    assert audit['safety_record_audit_sha256']==sha(out/'safety_record_audit.json')
    assert summary['analysis_script_sha256']==sha(root/'batches/B002_methods_20261030/tools/analyze_methods.py')
    result=[]
    for metric in summary['episodes']:
        folder=run['path']/metric['episode_id'];initial=read(folder/'initial_state.json');actual=read(folder/'summary.json')
        assert all(actual[k]==v for k,v in metric.items() if k in actual)
        result.append({'run':run,'metric':metric,'initial':initial,'protocol':initial['protocol'],
            'inputs':{'initial_sha256':sha(folder/'initial_state.json'),'summary_sha256':sha(folder/'summary.json')}})
    assert len(result)==audit['checks']['episodes'];return result


def matched(a,b,changed):
    assert a['run']['sources']==b['run']['sources']
    for key in ['gpu_uuid','weights_sha256','upstream_source_commit','backbone_revision','simulation_dt_s']:
        assert a['run']['cfg'][key]==b['run']['cfg'][key]
    assert a['initial']['npc_parameters']==b['initial']['npc_parameters']
    assert a['initial']['route_start']==b['initial']['route_start']
    assert {k:v for k,v in a['protocol'].items() if k not in META|changed}=={k:v for k,v in b['protocol'].items() if k not in META|changed}
    for role in ['ego','other']:
        first=a['initial'][role];second=b['initial'][role]
        assert math.dist(first['position_m'],second['position_m'])<.01
        assert math.dist(first['velocity_mps'],second['velocity_mps'])<.01
        assert max(abs((x-y+180)%360-180) for x,y in zip(first['rotation_deg'],second['rotation_deg']))<.1


def pair(kind,a,b,changed):
    matched(a,b,changed);x=a['metric'];y=b['metric'];completed=x['status']==y['status']=='completed'
    fields=['ego_goal_time_s','other_goal_time_s','both_goal_time_s','sum_goal_times_s','ego_waiting_s_before_goal','other_waiting_s_before_goal']
    return {'kind':kind,'family':x['family'],'seed':x['seed'],'condition':x['condition'],
        'first':{'run_id':a['run']['path'].name,'metrics':x,'inputs':a['inputs'],
            'planner_age_s':a['protocol'].get('planner_observation_delay_s',0.),'NPC_age_s':a['protocol'].get('npc_observation_delay_s',0.)},
        'second':{'run_id':b['run']['path'].name,'metrics':y,'inputs':b['inputs'],
            'planner_age_s':b['protocol'].get('planner_observation_delay_s',0.),'NPC_age_s':b['protocol'].get('npc_observation_delay_s',0.)},
        'second_minus_first':{'safe_completion':int(y['status']=='completed')-int(x['status']=='completed'),
            'collision':int(y['collision'])-int(x['collision']),
            'goal_capped_progress_m':min(b['protocol']['ego_goal_s_m'],y['ego_progress_m'])-min(a['protocol']['ego_goal_s_m'],x['ego_progress_m']),
            'same_completed_group_differences_s':{key:y[key]-x[key] for key in fields} if completed else None}}


def forecast_probe(run,items):
    sys.path.insert(0,str(run['path']/'source'))
    spec=importlib.util.spec_from_file_location('latency_factor_frozen_planner',run['path']/'source/planning.py')
    planner=importlib.util.module_from_spec(spec);spec.loader.exec_module(planner);results=[]
    for entry in items:
        metric=entry['metric'];method=metric['method']
        if method not in ['cv','cv_compensated','response','response_compensated']:continue
        folder=run['path']/metric['episode_id'];rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        plans=[json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]
        first_risk=next((i for i,r in enumerate(rows) if r['footprint_intersection_area_m2']>0 or any(r['collisions'].values())),len(rows))
        interval=entry['protocol']['planning_interval_frames'];errors=[];changed=0;zero_age=0
        base='cv' if method.startswith('cv') else 'response'
        for plan in plans:
            future=plan['step']+interval
            if future>=min(len(rows),first_risk):continue
            if metric['ego_goal_time_s'] is not None and rows[future]['time_s']>=metric['ego_goal_time_s']:continue
            scene=planner.Scene(**plan['scene']);first,first_options=planner.choose(scene,base,entry['protocol']['planning'],plan['model_proposal_speed_mps'])
            second,second_options=planner.choose(scene,base+'_compensated',entry['protocol']['planning'],plan['model_proposal_speed_mps'])
            assert [o['candidate'] for o in first_options]==[o['candidate'] for o in second_options]
            if scene.other_observation_age_s==0.:
                assert first_options==second_options;zero_age+=1
            values=[]
            for options in [first_options,second_options]:
                option=next(o for o in options if o['candidate'].name==plan['selected'])
                forecasts=option['forecasts'];assert abs(sum(f.weight for f in forecasts)-1.)<1e-9
                s=sum(f.weight*f.states[1][0] for f in forecasts);y=sum(f.weight*f.states[1][1] for f in forecasts)
                values.append(math.hypot(s-rows[future]['other_progress_m'],y-rows[future]['other_lateral_m']))
            errors.append(values);changed+=first['candidate'].name!=second['candidate'].name
        results.append({'episode_id':metric['episode_id'],'family':metric['family'],'source_method':method,
            'planner_age_s':entry['protocol'].get('planner_observation_delay_s',0.),'NPC_age_s':entry['protocol'].get('npc_observation_delay_s',0.),
            'held_candidate_samples':len(errors),'zero_age_identity_checks':zero_age,'same_state_choice_changes':changed,
            'mean_error_before_compensation_m':statistics.mean(v[0] for v in errors) if errors else None,
            'mean_error_after_compensation_m':statistics.mean(v[1] for v in errors) if errors else None,
            'steps_sha256':sha(folder/'steps.jsonl'),'plans_sha256':sha(folder/'plans.jsonl')})
    return {'run_id':run['path'].name,'scope':'Both predictors receive the same past state and the actually selected ego candidate.',
        'evaluation_interval':'One held-control interval, before ego goal and before first projection overlap or physical collision record.',
        'cases':results,'checks':{'status':'passed','episodes':len(results),
            'held_candidate_samples':sum(r['held_candidate_samples'] for r in results),'zero_age_identity_checks':sum(r['zero_age_identity_checks'] for r in results)}}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--baseline-run',type=Path);parser.add_argument('--baseline-out',type=Path);parser.add_argument('--probe-only',action='store_true')
    args=parser.parse_args();run=load_run(args.run);items=entries(run,args.out);pairs=[]
    if not args.probe_only:
        methods=set(run['cfg']['baseline_protocol']['methods'])
        keys=sorted({(e['metric']['family'],e['metric']['seed'],e['metric']['condition']) for e in items})
        def one(group,predicate):
            found=[e for e in group if predicate(e)];assert len(found)==1;return found[0]
        if methods=={'cv','cv_compensated','response','response_compensated'}:
            for key in keys:
                group=[e for e in items if (e['metric']['family'],e['metric']['seed'],e['metric']['condition'])==key]
                for age in [0.,.5]:
                    for predictor in ['cv','response']:
                        a=one(group,lambda e:e['metric']['method']==predictor and e['protocol']['planner_observation_delay_s']==age)
                        b=one(group,lambda e:e['metric']['method']==predictor+'_compensated' and e['protocol']['planner_observation_delay_s']==age)
                        pairs.append(pair('compensation',a,b,set()))
                for method in methods:
                    a=one(group,lambda e:e['metric']['method']==method and e['protocol']['planner_observation_delay_s']==0.)
                    b=one(group,lambda e:e['metric']['method']==method and e['protocol']['planner_observation_delay_s']==.5)
                    pairs.append(pair('observation_age',a,b,{'planner_observation_delay_s'}))
        else:
            assert args.baseline_run is not None and args.baseline_out is not None
            baseline=load_run(args.baseline_run);reference=entries(baseline,args.baseline_out)
            for entry in items:
                m=entry['metric'];target='response' if m['method']=='response_observed' else m['method']
                a=one(reference,lambda e:all(e['metric'][k]==m[k] for k in ['family','seed','condition']) and
                    e['metric']['method']==target and e['protocol']['planner_observation_delay_s']==e['protocol']['npc_observation_delay_s']==0.)
                kind='motion_estimate' if m['method']=='response_observed' else 'reaction_age'
                assert methods==({'response_observed'} if kind=='motion_estimate' else {'cv','response'})
                pairs.append(pair(kind,a,entry,set() if kind=='motion_estimate' else {'npc_observation_delay_s'}))
        result={'run_id':args.run.name,'checks':{'status':'passed','pairs':len(pairs),
            'paired_kinds':{kind:sum(p['kind']==kind for p in pairs) for kind in sorted({p['kind'] for p in pairs})}},
            'pairs':pairs,'analysis_script_sha256':sha(Path(__file__)),'latency_audit_sha256':sha(args.out/'latency_audit.json'),
            'method_summary_sha256':sha(args.out/'method_summary.json')}
        configured_groups=run['cfg']['baseline_protocol']['paired_groups']
        assert result['checks']['paired_kinds'].get('compensation',len(pairs))==configured_groups
        (args.out/'factor_pairs.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
        print(json.dumps(result['checks']))
    eligible=any(e['metric']['method'] in ['cv','cv_compensated','response','response_compensated'] for e in items)
    if args.probe_only:assert eligible,'No observation-compensation predictor in this run'
    if eligible:
        probe=forecast_probe(run,items);probe['analysis_script_sha256']=sha(Path(__file__))
        (args.out/'compensation_prediction_probe.json').write_text(json.dumps(probe,ensure_ascii=False,indent=2)+'\n','utf-8')
        print(json.dumps(probe['checks']))


if __name__=='__main__':main()
