"""Isolate common candidate-library effects and measure repeated release deferrals."""
from pathlib import Path
import argparse
import copy
import hashlib
import importlib.util
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def deferral_streaks(plans,protocol,dt,ego_goal_time):
    profiles={p['name']:p for p in protocol['planning']['segment_profiles']}
    result=[];streak=[]
    def finish():
        if len(streak)<2:return
        times=[p['step']*dt for p in streak]
        result.append({'first_plan_time_s':times[0],'last_plan_time_s':times[-1],
            'plans':len(streak),'duration_s':times[-1]-times[0],
            'first_promised_release_time_s':times[0]+profiles[streak[0]['selected']]['switch_time_s'],
            'last_promised_release_time_s':times[-1]+profiles[streak[-1]['selected']]['switch_time_s'],
            'first_target_speed_mps':profiles[streak[0]['selected']]['before_speed_mps'],
            'ego_progress_during_streak_m':streak[-1]['scene']['ego_s_m']-streak[0]['scene']['ego_s_m']})
    for plan in plans:
        profile=profiles.get(plan['selected']);time_s=plan['step']*dt
        deferred=profile is not None and profile['after_speed_mps']>profile['before_speed_mps'] and (ego_goal_time is None or time_s<ego_goal_time)
        same_target=not streak or profile is not None and profile['before_speed_mps']==profiles[streak[-1]['selected']]['before_speed_mps']
        if not deferred or not same_target:
            finish();streak=[]
        if deferred:streak.append(plan)
    finish()
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();batch=Path(__file__).resolve().parents[1]
    path=batch/'tools/analyze_handoff.py';spec=importlib.util.spec_from_file_location('segments_handoff_auditor',path)
    audit=importlib.util.module_from_spec(spec);sys.modules[spec.name]=audit;spec.loader.exec_module(audit);audit.main()
    cfg=read(args.run/'config.json');metrics={e['episode_id']:e for e in read(args.out/'method_summary.json')['episodes']}
    handoff={e['episode_id']:e['handoff_state'] for e in read(args.out/'handoff_audit.json')['cases']}
    groups={};streaks=[]
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');protocol=initial['protocol']
        library=protocol['planning']['candidate_library'];assert library in ['constant','segmented']
        key=(summary['family'],summary['seed'],summary['condition'],summary['method'])
        assert library not in groups.setdefault(key,{})
        groups[key][library]={'initial':initial,'metric':metrics[summary['episode_id']],'handoff':handoff[summary['episode_id']]}
        plans=[json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]
        deferred=deferral_streaks(plans,protocol,cfg['simulation_dt_s'],summary['ego_goal_time_s'])
        streaks.append({'episode_id':summary['episode_id'],'library':library,'streaks':deferred,
            'maximum_resumption_deferral_duration_s':max((s['duration_s'] for s in deferred),default=0.)})
    pairs=[]
    for key,modes in sorted(groups.items()):
        assert set(modes)=={'constant','segmented'};a,b=modes['constant'],modes['segmented']
        pa=copy.deepcopy(a['initial']['protocol']);pb=copy.deepcopy(b['initial']['protocol'])
        del pa['planning']['candidate_library'];del pb['planning']['candidate_library']
        assert pa==pb and a['initial']['npc_parameters']==b['initial']['npc_parameters']
        distances={}
        for role in ['ego','other']:
            first,second=a['handoff'][role],b['handoff'][role]
            position=math.dist(first['position_m'],second['position_m']);velocity=math.dist(first['velocity_mps'],second['velocity_mps'])
            angle=max(abs((x-y+180)%360-180) for x,y in zip(first['rotation_deg'],second['rotation_deg']))
            assert position<=.25 and velocity<=.25 and angle<=1.
            distances[role]={'position_m':position,'velocity_mps':velocity,'rotation_deg':angle}
        before,after=a['metric'],b['metric'];completed=before['status']==after['status']=='completed'
        pairs.append({'family':key[0],'seed':key[1],'condition':key[2],'method':key[3],
            'constant':before,'segmented':after,'matched_handoff':distances,
            'segmented_minus_constant':{'safe_completions':int(after['status']=='completed')-int(before['status']=='completed'),
                'collisions':int(after['collision'])-int(before['collision']),
                'both_goal_time_s':after['both_goal_time_s']-before['both_goal_time_s'] if completed else None,
                'sum_goal_times_s':after['sum_goal_times_s']-before['sum_goal_times_s'] if completed else None}})
    assert len(pairs)==cfg['baseline_protocol']['paired_groups']
    result={'run_id':args.run.name,'checks':{'status':'passed','candidate_library_pairs':len(pairs),
        'single_factor_protocol_match':'passed','cross_library_handoff_match':'passed'},
        'pairs':pairs,'resumption_deferrals':streaks,'analysis_script_sha256':sha(Path(__file__)),
        'handoff_auditor_sha256':sha(path),'handoff_audit_sha256':sha(args.out/'handoff_audit.json')}
    (args.out/'segment_pairs.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['checks']))


if __name__=='__main__':main()
