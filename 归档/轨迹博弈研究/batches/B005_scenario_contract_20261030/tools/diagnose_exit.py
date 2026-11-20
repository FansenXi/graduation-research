"""Trace stopping boundaries, safety-tail contact and observed-motion alternatives."""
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
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();audited=read(args.out/'contract_pairs.json');assert audited['checks']['status']=='passed'
    sys.path.insert(0,str(args.run/'source'))
    spec=importlib.util.spec_from_file_location('exit_frozen_planner',args.run/'source/planning.py')
    planner=importlib.util.module_from_spec(spec);sys.modules[spec.name]=planner;spec.loader.exec_module(planner)
    cases=[];response_cases={}
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');protocol=initial['protocol']
        rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl');by_frame={r['frame']:r for r in rows}
        stop=next((r for r in rows if r['other_progress_m']>=protocol['npc_exit_s_m']),None)
        stopped=next((r for r in rows if stop is not None and r['step']>=stop['step'] and r['other_speed_mps']<.02),None)
        geometry=next((r for r in rows if r['footprint_intersection_area_m2']>0),None)
        recorded=next((r for r in rows if any(r['collisions'].values())),None)
        event_frame=min((e['frame'] for events in summary['collision_events'].values() for e in events),default=None)
        event=by_frame[event_frame] if event_frame is not None else None
        if event is not None:assert recorded is not None and recorded['frame']>=event['frame']
        entry={'episode_id':summary['episode_id'],'method':summary['method'],'npc_exit_s_m':protocol['npc_exit_s_m'],
            'status':summary['status'],'NPC_stop_override_time_s':stop['time_s'] if stop else None,
            'NPC_observed_below_002mps_time_s':stopped['time_s'] if stopped else None,
            'ego_goal_time_s':summary['ego_goal_time_s'],'both_goals_time_s':summary['both_goals_time_s'],
            'first_projected_overlap_time_s':geometry['time_s'] if geometry else None,
            'first_collision_event_time_s':event['time_s'] if event else None,
            'first_collision_record_time_s':recorded['time_s'] if recorded else None,
            'collision_after_both_goals_s':event['time_s']-summary['both_goals_time_s'] if event and summary['both_goals_time_s'] is not None else None,
            'safety_tail_observed_s':summary['post_completion_observed_s'],'observed_motion_counterfactuals':[],
            'steps_sha256':sha(folder/'steps.jsonl'),'plans_sha256':sha(folder/'plans.jsonl')}
        if summary['method']=='response':
            response_cases[protocol['npc_exit_s_m']]=(rows,entry)
            candidates=[]
            for plan in plans:
                step=plan['step'];row=rows[step]
                if stopped is None or step<stopped['step'] or geometry is not None and step>=geometry['step']:continue
                scene=planner.Scene(**plan['scene'])
                selected,options=planner.choose(scene,'response',protocol['planning'],plan['model_proposal_speed_mps'])
                observed,alternatives=planner.choose(scene,'response_observed',protocol['planning'],plan['model_proposal_speed_mps'])
                assert [asdict(o['candidate']) for o in options]==[asdict(o['candidate']) for o in alternatives]
                original=next(o for o in alternatives if o['candidate'].name==selected['candidate'].name)
                candidates.append({'step':step,'time_s':row['time_s'],'ego_s_m':row['ego_progress_m'],
                    'other_s_m':row['other_progress_m'],'observed_other_speed_mps':row['other_speed_mps'],
                    'original_choice':selected['candidate'].name,'observed_motion_choice':observed['candidate'].name,
                    'original_target_mps':selected['candidate'].target_speed_mps,'observed_target_mps':observed['candidate'].target_speed_mps,
                    'predicted_NPC_advance_in_02s_m':sum(f.weight*(f.states[1][0]-f.states[0][0]) for f in selected['forecasts']),
                    'original_collision_exposure_s':sum(h['weight']*h['collision_exposure_s'] for h in selected['cost']['hypotheses']),
                    'same_candidate_observed_motion_collision_exposure_s':sum(h['weight']*h['collision_exposure_s'] for h in original['cost']['hypotheses'])})
            entry['stopped_NPC_decisions_recomputed']=len(candidates)
            entry['observed_motion_first_target_changes']=sum(abs(c['original_target_mps']-c['observed_target_mps'])>1e-8 for c in candidates)
            if candidates:
                entry['mean_predicted_NPC_advance_in_02s_m']=statistics.mean(c['predicted_NPC_advance_in_02s_m'] for c in candidates)
                indices=sorted({0,len(candidates)//2,len(candidates)-1})
                entry['observed_motion_counterfactuals']=[candidates[i] for i in indices]
        cases.append(entry)
    first,second=response_cases[45.],response_cases[75.]
    trigger=first[1]['NPC_stop_override_time_s'];assert trigger is not None
    prefix=[(a,b) for a,b in zip(first[0],second[0]) if a['time_s']<trigger]
    assert prefix and all(a['step']==b['step'] for a,b in prefix)
    comparison={'until_time_exclusive_s':trigger,'frames':len(prefix),
        'ego_progress_RMSE_m':math.sqrt(statistics.mean((a['ego_progress_m']-b['ego_progress_m'])**2 for a,b in prefix)),
        'NPC_progress_RMSE_m':math.sqrt(statistics.mean((a['other_progress_m']-b['other_progress_m'])**2 for a,b in prefix)),
        'same_ego_control_frames':sum(a['ego_control']==b['ego_control'] for a,b in prefix)}
    result={'run_id':args.run.name,'checks':{'status':'passed','episodes':len(cases),'stopped_NPC_decisions_recomputed':sum(c.get('stopped_NPC_decisions_recomputed',0) for c in cases)},
        'cases':cases,'response_prefix_before_stop_override':comparison,
        'counterfactual_scope':'Observed-motion alternatives recomputed at identical saved states; physical tests follow separately.',
        'analysis_script_sha256':sha(Path(__file__)),'contract_audit_sha256':sha(args.out/'contract_pairs.json')}
    (args.out/'exit_failure_witnesses.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps(result,indent=2))


if __name__=='__main__':main()
