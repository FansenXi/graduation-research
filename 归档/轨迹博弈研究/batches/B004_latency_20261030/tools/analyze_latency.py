"""Audit physical observation ledgers, frozen predictions and actual controls."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec)
    sys.modules[name]=m;spec.loader.exec_module(m);return m


def audit_episode(folder,summary,history_module,rules,planner,assert_payload):
    initial=read(folder/'initial_state.json');protocol=initial['protocol']
    angle=math.radians(initial['ego']['rotation_deg'][2]);cos_yaw=math.cos(angle);sin_yaw=math.sin(angle);origin=initial['route_start']
    delay=protocol.get('planner_observation_delay_s',0.);reaction_delay=protocol.get('npc_observation_delay_s',0.)
    history=history_module.History();warmup=read(folder/'warmup_history.json');assert len(warmup)==20
    for snapshot in warmup:history.push(history_module.Snapshot(**snapshot))
    npc=rules.Participant(summary['family'],summary['condition'],summary['conflict_s_m'],initial['npc_parameters'])
    rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
    plans={p['step']:p for p in [json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]}
    ages=[];maximum_control_error=0.;decisions=0
    for i,row in enumerate(rows):
        sample=history_module.Snapshot(**row['executed_snapshot']);history.push(sample)
        assert sample.frame==row['frame'] and sample.time_s==row['time_s']
        assert_payload([sample.ego_s_m,sample.ego_speed_mps,sample.other_s_m,sample.other_lateral_m,sample.other_speed_mps],
            [row['ego_progress_m'],row['ego_speed_mps'],row['other_progress_m'],row['other_lateral_m'],row['other_speed_mps']])
        x,y,_=row['other']['position_m'];vx,vy,_=row['other']['velocity_mps']
        assert_payload([sample.other_s_m,sample.other_lateral_m,sample.other_v_s_mps,sample.other_v_lateral_mps],
            [(x-origin[0])*cos_yaw+(y-origin[1])*sin_yaw,-(x-origin[0])*sin_yaw+(y-origin[1])*cos_yaw,vx*cos_yaw+vy*sin_yaw,-vx*sin_yaw+vy*cos_yaw],absolute=1e-5)
        observed=history.observe(row['time_s'],delay);reacted=history.observe(row['time_s'],reaction_delay)
        assert observed is not None and reacted is not None
        for expected,actual in [(observed,row['planner_observation']),(reacted,row['npc_ego_observation'])]:
            assert actual['frame']==expected.sample.frame
            assert_payload(actual,{'frame':expected.sample.frame,'time_s':expected.sample.time_s,'age_s':expected.age_s})
            ages.append(expected.age_s)
        decision=npc.decide(rules.Observation(sample.time_s,reacted.sample.ego_s_m,reacted.sample.ego_speed_mps,
            sample.other_s_m,sample.other_lateral_m,sample.other_speed_mps))
        assert_payload(asdict(decision),row['npc_decision'])
        if i:
            previous=rows[i-1]
            assert_payload(row['ego_control_at_frame'],previous['ego_control'],absolute=1e-5)
            maximum_control_error=max(maximum_control_error,max(abs(row['ego_control_at_frame'][k]-previous['ego_control'][k]) for k in ['steer','throttle','brake']))
            if summary['family']=='pedestrian_cross':
                assert_payload(row['other_control_at_frame']['speed'],previous['other_control']['target_speed_mps'],absolute=1e-5)
                assert_payload(row['other_control_at_frame']['direction'],previous['other_control']['direction'],absolute=1e-5)
            else:assert_payload(row['other_control_at_frame'],previous['other_control'],absolute=1e-5)
        if i in plans:
            plan=plans[i];past=observed.sample;scene=planner.Scene(**plan['scene'])
            assert_payload(plan['observation'],row['planner_observation'])
            assert_payload([scene.ego_s_m,scene.ego_speed_mps,scene.other_s_m,scene.other_lateral_m,scene.other_v_s_mps,scene.other_v_lateral_mps,scene.other_observation_age_s],
                [sample.ego_s_m,sample.ego_speed_mps,past.other_s_m,past.other_lateral_m,past.other_v_s_mps,past.other_v_lateral_mps,observed.age_s],absolute=1e-5)
            selected,options=planner.choose(scene,summary['method'],protocol['planning'],plan['model_proposal_speed_mps'])
            assert selected['candidate'].name==plan['selected']
            rebuilt=[{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']],'cost':o['cost']} for o in options]
            assert_payload(rebuilt,plan['options']);assert_payload(selected['metadata'],plan['planner_metadata'])
            if summary['method'].startswith('cv'):
                assert all(o['forecasts']==options[0]['forecasts'] for o in options)
            decisions+=1
    return {'episode_id':summary['episode_id'],'status':summary['status'],'frames':len(rows),
        'planner_observation_delay_s':delay,'npc_observation_delay_s':reaction_delay,'plans':len(plans),
        'decisions_recomputed':decisions,'maximum_applied_control_error':maximum_control_error,
        'maximum_observation_age_s':max(ages)}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=Path(__file__).resolve().parents[3]
    sys.path.insert(0,str(root/'tools'));from verify_numbers import assert_payload
    from audit_safety_records import audit_run
    common_source=root/'batches/B002_methods_20261030/tools/analyze_methods.py'
    common=module('latency_common_audit',common_source);common.main()
    safety=audit_run(args.run,args.out)
    run=args.run;sys.path.insert(0,str(run/'source'))
    history_module=module('frozen_latency_history',run/'source/history.py')
    rules=module('frozen_latency_rules',run/'source/trajectory_game/response_rules.py')
    planner=module('frozen_latency_dispatch',run/'source/planning.py')
    cases=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        cases.append(audit_episode(run/summary['episode_id'],summary,history_module,rules,planner,assert_payload))
    result={'run_id':run.name,'checks':{'status':'passed','episodes':len(cases),'decisions_recomputed':sum(c['decisions_recomputed'] for c in cases),
        'physical_history_selection':'passed','NPC_decision_reconstruction':'passed','last_tick_applied_controls':'passed',
        'maximum_applied_control_error':max(c['maximum_applied_control_error'] for c in cases),
        'maximum_observation_age_s':max(c['maximum_observation_age_s'] for c in cases)},'cases':cases,
        'analysis_script_sha256':sha(Path(__file__)),'shared_audit_sha256':sha(common_source),
        'safety_record_audit_sha256':sha(args.out/'safety_record_audit.json'),
        'numeric_verification_sha256':sha(root/'tools/verify_numbers.py')}
    (args.out/'latency_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks'],ensure_ascii=False))


if __name__=='__main__':main()
