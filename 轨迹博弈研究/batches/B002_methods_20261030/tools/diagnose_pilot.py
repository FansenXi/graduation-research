"""Trace pilot failures and recompute both predictors at identical observed states."""
from pathlib import Path
from dataclasses import asdict,replace
import argparse
import importlib.util
import hashlib
import json
import math
import statistics
import sys


def read(path):return json.loads(path.read_text('utf-8'))
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--family')
    args=parser.parse_args();run=args.run;out=args.out;out.mkdir(parents=True,exist_ok=True)
    spec=importlib.util.spec_from_file_location('frozen_pilot_planning',run/'source/planning.py')
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    protocol=read(run/'config.json')['baseline_protocol'];config={**module.DEFAULTS,**protocol['planning']}
    interval=protocol['planning_interval_frames'];dt=config['dt_s']
    assert abs(interval*.05-dt)<1e-9
    result={'run_id':run.name,'analysis_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'captured_run_stage':read(run/'status.json')['stage'],'family_filter':args.family,
        'recomputation_source':'source/planning.py frozen with this run',
        'prediction_error_condition':'both predictors receive the candidate actually selected in this episode',
        'extra_follow_condition':'offline candidate-cost comparison at saved states','episodes':[]}
    for summary in read(run/'pilot_summary.json')['episodes']:
        if args.family is not None and summary['family']!=args.family:continue
        folder=run/summary['episode_id'];rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl')
        def first(predicate):
            row=next((r for r in rows if predicate(r)),None)
            return {k:row[k] for k in ['step','time_s','ego_progress_m','ego_speed_mps','other_progress_m','other_lateral_m','ego_control','model_proposal_speed_mps','npc_decision']} if row else None
        events={'first_positive_throttle':first(lambda r:r['ego_control']['throttle']>0),
            'first_ego_motion':first(lambda r:r['ego_speed_mps']>.2),
            'first_positive_footprint_overlap':first(lambda r:r['footprint_intersection_area_m2']>0),
            'first_collision_record':first(lambda r:any(r['collisions'].values()))}
        samples=[];phase_errors={};extra_follow=0;disagreements=0;switches=0;previous=None;active=0
        for plan in plans:
            step=plan['step'];row=rows[step]
            if summary['ego_goal_time_s'] is not None and row['time_s']>=summary['ego_goal_time_s']:continue
            active+=1;scene=module.Scene(**plan['scene']);proposal=plan['model_proposal_speed_mps']
            recomputed={};forecast_options={}
            for method in ['cv','response']:
                selected,options=module.choose(scene,method,config,proposal)
                recomputed[method]=selected;forecast_options[method]=options
            actual=recomputed[summary['method']]
            recorded=next(o for o in plan['options'] if o['candidate']['name']==plan['selected'])
            assert actual['candidate'].name==plan['selected']
            assert abs(actual['cost']['total']-recorded['cost']['total'])<1e-8
            if recomputed['cv']['candidate'].name!=recomputed['response']['candidate'].name:disagreements+=1
            if previous is not None and previous!=plan['selected']:switches+=1
            previous=plan['selected']
            extra=None
            if scene.family=='vehicle_merge' and scene.other_v_s_mps>.2 and scene.other_s_m>scene.ego_s_m:
                follow=module.candidates(scene,{**config,'slow_speed_mps':scene.other_v_s_mps})[1]
                follow=replace(follow,name='observed_follow')
                forecasts=module.response_forecast(scene,follow,config)
                follow_cost=module.cost(scene,follow,forecasts,config)
                extra={'target_speed_mps':follow.target_speed_mps,'cost':follow_cost['total']}
                if follow_cost['total']<recomputed['response']['cost']['total']:extra_follow+=1
            future_time=(step+interval)*.05
            if step+interval<len(rows) and (summary['ego_goal_time_s'] is None or future_time<summary['ego_goal_time_s']):
                observed=rows[step+interval]
                phase=row['npc_decision']['mode']
                if row['other_speed_mps']<.1 and row['other_progress_m']>44:phase='stationary_at_scene_exit'
                for method in ['cv','response']:
                    predict={'cv':module.constant_velocity,'response':module.response_forecast}[method]
                    forecast=predict(scene,actual['candidate'],config)
                    x=sum(f.weight*f.states[1][0] for f in forecast);y=sum(f.weight*f.states[1][1] for f in forecast)
                    error=math.hypot(x-observed['other_progress_m'],y-observed['other_lateral_m'])
                    phase_errors.setdefault(phase,{}).setdefault(method,[]).append(error)
            if not samples or step%40==1 or step==plans[-1]['step']:
                samples.append({'step':step,'time_s':row['time_s'],'scene':asdict(scene),'executed_selection':plan['selected'],
                    'same_state_selections':{m:{'name':v['candidate'].name,'target_speed_mps':v['candidate'].target_speed_mps,
                        'cost':v['cost']} for m,v in recomputed.items()},'extra_follow_candidate':extra})
        result['episodes'].append({'episode_id':summary['episode_id'],'method':summary['method'],'status':summary['status'],
            'events':events,'other_start_time_s':summary['other_start_time_s'],'ego_progress_m':summary['ego_progress_m'],
            'active_plan_count':active,'selected_candidate_switches':switches,'same_state_predictor_selection_disagreements':disagreements,
            'extra_observed_follow_has_lower_response_cost':extra_follow,
            'one_control_interval_errors_by_actual_npc_phase':{phase:{m:{'samples':len(v),'mean_m':statistics.mean(v),
                'max_m':max(v)} for m,v in methods.items()} for phase,methods in phase_errors.items()},'witnesses':samples})
    (out/'pilot_failure_witnesses.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps([{k:v for k,v in e.items() if k not in ['witnesses','events']} for e in result['episodes']],ensure_ascii=False,indent=2))


if __name__=='__main__':main()
