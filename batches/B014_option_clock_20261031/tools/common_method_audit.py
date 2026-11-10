"""Audit method integration, comparable inputs, decisions and closed-loop metrics."""
from pathlib import Path
import argparse
import csv
import hashlib
import itertools
import json
import math
import statistics


def read(path):return json.loads(path.read_text('utf-8'))


def control_execution_error(rows,plans,summary,initial):
    by_step={p['step']:p for p in plans};target=None;name=None;maximum=0.
    road_yaw=initial['ego']['rotation_deg'][2];angle=math.radians(road_yaw)
    origin=initial['route_start']
    for row in rows:
        if row['step'] in by_step:
            plan=by_step[row['step']];name=plan['selected']
            target=next(o['candidate']['target_speed_mps'] for o in plan['options'] if o['candidate']['name']==name)
        goal=summary['ego_goal_time_s'] is not None and row['time_s']>=summary['ego_goal_time_s']
        mode=initial['protocol'].get('ego_goal_mode','legacy_checkpoint_brake')
        assert mode in ['legacy_checkpoint_brake','pass_through']
        brake=(goal and mode=='legacy_checkpoint_brake') or row.get('ego_exit_time_s') is not None
        if brake:expected={'steer':0.,'throttle':0.,'brake':1.}
        elif row['control_phase']=='common_prefix':
            assert row['selected_candidate'] is None
            target=initial['protocol']['ego_prefix_target_speed_mps']
            assert row['ego_target_speed_mps']==target
            x,y,_=row['ego']['position_m'];lateral=-(x-origin[0])*math.sin(angle)+(y-origin[1])*math.cos(angle)
            heading=road_yaw+math.degrees(math.atan2(-lateral,6.))
            error=(heading-row['ego']['rotation_deg'][2]+180)%360-180
            expected={'steer':max(-.6,min(.6,error/45.)),
                'throttle':max(0.,min(.7,.55*(target-row['ego_speed_mps']))),
                'brake':max(0.,min(1.,-.6*(target-row['ego_speed_mps'])))}
        elif summary['method']=='simlingo' or row['step']==0:expected=row['model_control']
        else:
            assert row['selected_candidate']==name and abs(row['ego_target_speed_mps']-target)<1e-9
            x,y,_=row['ego']['position_m'];lateral=-(x-origin[0])*math.sin(angle)+(y-origin[1])*math.cos(angle)
            heading=road_yaw+math.degrees(math.atan2(-lateral,6.))
            error=(heading-row['ego']['rotation_deg'][2]+180)%360-180
            velocity_error=target-row['ego_speed_mps']
            expected={'steer':max(-.6,min(.6,error/45.)),
                'throttle':max(0.,min(.7,.55*velocity_error)),
                'brake':max(0.,min(1.,-.6*velocity_error))}
        maximum=max(maximum,max(abs(expected[k]-row['ego_control'][k]) for k in expected))
    assert maximum<1e-5,maximum
    return maximum


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();run=args.run;out=args.out;out.mkdir(parents=True,exist_ok=True)
    assert read(run/'status.json')['stage']=='passed'
    cfg=read(run/'config.json');protocol=cfg['baseline_protocol'];pilot=read(run/'pilot_summary.json')
    expected=set(itertools.product(protocol['families'],protocol['seeds'],protocol['conditions'],
                                   [v['id'] for v in protocol['initial_variants']],protocol['methods']))
    observed={(e['family'],e['seed'],e['condition'],e['initial_variant'],e['method']) for e in pilot['episodes']}
    assert len(pilot['episodes'])==pilot['completed']==pilot['expected']==len(expected) and observed==expected
    devices=read(run/'renderer_gpu_attribution.json')
    assert devices and all(d['gpu_uuid']==cfg['gpu_uuid'] for d in devices)
    inference_devices=read(run/'inference_gpu_attribution.json')['records']
    assert inference_devices and all(d['gpu_uuid']==cfg['gpu_uuid'] for d in inference_devices)
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    for name,digest in read(run/'source_sha256.json').items():assert hashlib.sha256((run/'source'/name).read_bytes()).hexdigest()==digest
    groups={};metrics=[];response_changed=0;matched_forecasts=0
    for summary in pilot['episodes']:
        path=run/summary['episode_id'];assert read(path/'summary.json')==summary
        rows=[json.loads(x) for x in (path/'steps.jsonl').read_text().splitlines()]
        plans=[json.loads(x) for x in (path/'plans.jsonl').read_text().splitlines()]
        assert len(rows)==summary['steps'] and len(plans)==summary['plan_count']
        assert all(r['step']==i and r['frame']+1==r['action_applies_from_frame'] for i,r in enumerate(rows))
        assert all(b['frame']==a['frame']+1 and abs(b['time_s']-a['time_s']-.05)<1e-6 for a,b in zip(rows,rows[1:]))
        for row in rows:
            c=row['ego_control'];assert -1<=c['steer']<=1 and 0<=c['throttle']<=1 and 0<=c['brake']<=1
        prediction_rows=sum(r['model_prediction']['speed_wps'] is not None for r in rows)
        assert prediction_rows==len(rows)-1
        if summary['method']=='simlingo':
            assert not plans
            for row in rows:
                if summary.get('ego_goal_mode','legacy_checkpoint_brake')=='pass_through':
                    uses_model_control=row.get('goal_brake_reason') is None
                else:uses_model_control=summary['ego_goal_time_s'] is None or row['time_s']<summary['ego_goal_time_s']
                if uses_model_control:
                    assert row['ego_control']==row['model_control']
        else:
            assert plans and [p['step'] for p in plans]==list(range(summary['planner_handoff_step'],len(rows),protocol['planning_interval_frames']))
        forecast_errors=[];ego_rollout_errors=[]
        for plan in plans:
            assert not {'npc_parameters','npc_decision','condition','seed','commit_time'} & set(plan['scene'])
            options=plan['options'];names={o['candidate']['name'] for o in options}
            assert {'cruise','slow','wait','model_proposal'}<=names
            selected=next(o for o in options if o['candidate']['name']==plan['selected'])
            assert selected['cost']['total']<=min(o['cost']['total'] for o in options)+1e-6
            if summary['method'] in ['cv','cv_terminal']:
                assert all(o['forecasts'][0]['states']==options[0]['forecasts'][0]['states'] for o in options)
            else:
                reference=next(o for o in options if o['candidate']['name']=='cruise')
                wait=next(o for o in options if o['candidate']['name']=='wait')
                response_changed+=any(a['states']!=b['states'] for a,b in zip(reference['forecasts'],wait['forecasts']))
            future_step=plan['step']+protocol['planning_interval_frames']
            future_time=future_step*cfg['simulation_dt_s']
            if future_step<len(rows) and (summary['ego_goal_time_s'] is None or future_time<summary['ego_goal_time_s']):
                actual=rows[future_step];forecasts=selected['forecasts']
                assert abs(sum(f['weight'] for f in forecasts)-1.)<1e-9
                x=sum(f['weight']*f['states'][1][0] for f in forecasts)
                y=sum(f['weight']*f['states'][1][1] for f in forecasts)
                forecast_errors.append(math.hypot(x-actual['other_progress_m'],y-actual['other_lateral_m']))
                ego_rollout_errors.append(abs(selected['candidate']['states'][1][0]-actual['ego_progress_m']))
                matched_forecasts+=1
        initial=read(path/'initial_state.json')
        control_error=control_execution_error(rows,plans,summary,initial)
        key=(summary['family'],summary['seed'],summary['condition'],summary['initial_variant'])
        groups.setdefault(key,[]).append({'initial':initial,'sensors':summary['sensor_specifications']})
        keys=['episode_id','family','seed','condition','initial_variant','method','status','ego_completion',
              'other_completion','collision','simulation_duration_s','ego_goal_time_s','other_goal_time_s',
              'other_enter_shared_time_s','min_footprint_clearance_m','peak_footprint_intersection_area_m2',
              'plan_count','planning_mean_ms','planning_p95_ms','inference_mean_ms']
        entry={k:summary[k] for k in keys}
        both_completed=summary['status']=='completed'
        entry['both_goal_time_s']=max(summary['ego_goal_time_s'],summary['other_goal_time_s']) if both_completed else None
        entry['sum_goal_times_s']=summary['ego_goal_time_s']+summary['other_goal_time_s'] if both_completed else None
        first_risk=next((i for i,r in enumerate(rows) if r['footprint_intersection_area_m2']>0 or any(r['collisions'].values())),len(rows))
        task_rows=[r for r in rows if summary['ego_goal_time_s'] is None or r['time_s']<summary['ego_goal_time_s']]
        comfort_rows=task_rows[:first_risk]
        acceleration=[(b['ego_speed_mps']-a['ego_speed_mps'])/.05 for a,b in zip(comfort_rows,comfort_rows[1:])]
        entry.update(ego_progress_m=rows[-1]['ego_progress_m'],model_prediction_rows=prediction_rows,
            maximum_recorded_control_reconstruction_error=control_error,
            one_interval_other_prediction_error_m=statistics.mean(forecast_errors) if forecast_errors else None,
            one_interval_ego_rollout_error_m=statistics.mean(ego_rollout_errors) if ego_rollout_errors else None,
            pre_contact_acceleration_rms_mps2=math.sqrt(statistics.mean(x*x for x in acceleration)) if acceleration else 0.,
            comfort_interval_end_s=comfort_rows[-1]['time_s'] if comfort_rows else None,
            ego_waiting_s_before_goal=sum(r['ego_speed_mps']<.2 for r in task_rows)*.05,
            other_waiting_s_before_goal=sum(r['other_speed_mps']<.2 for r in rows if summary['other_goal_time_s'] is None or r['time_s']<summary['other_goal_time_s'])*.05)
        assert (path/'front.mp4').stat().st_size>0
        metrics.append(entry)
    for group in groups.values():
        first=group[0]
        for current in group[1:]:
            assert first['sensors']==current['sensors']
            assert first['initial']['npc_parameters']==current['initial']['npc_parameters']
            for role in ['ego','other']:
                a,b=first['initial'][role],current['initial'][role]
                assert math.dist(a['position_m'],b['position_m'])<.01
                assert math.dist(a['velocity_mps'],b['velocity_mps'])<.01
                assert max(abs((x-y+180)%360-180) for x,y in zip(a['rotation_deg'],b['rotation_deg']))<.1
    aggregate=[]
    for method in protocol['methods']:
        subset=[m for m in metrics if m['method']==method]
        ego_times=[m['ego_goal_time_s'] for m in subset if m['ego_goal_time_s'] is not None and not m['collision']]
        both_times=[m['both_goal_time_s'] for m in subset if m['both_goal_time_s'] is not None]
        sum_times=[m['sum_goal_times_s'] for m in subset if m['sum_goal_times_s'] is not None]
        aggregate.append({'method':method,'episodes':len(subset),'both_completed':sum(m['status']=='completed' for m in subset),
            'ego_completed':sum(m['ego_completion'] for m in subset),'collision_episodes':sum(m['collision'] for m in subset),
            'mean_ego_goal_time_when_completed_s':statistics.mean(ego_times) if ego_times else None,
            'mean_both_goal_time_when_completed_s':statistics.mean(both_times) if both_times else None,
            'mean_sum_goal_times_when_completed_s':statistics.mean(sum_times) if sum_times else None,
            'mean_planning_ms':statistics.mean(m['planning_mean_ms'] for m in subset)})
    result={'run_id':run.name,'analysis_script_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'episodes':metrics,'aggregate':aggregate,
        'checks':{'status':'passed','episodes':len(metrics),'matched_initial_groups':len(groups),
            'official_model_prediction_records':'passed','shared_sensor_specifications':'passed',
            'original_model_controls':'passed' if 'simlingo' in protocol['methods'] else 'not_applicable',
            'candidate_target_control_and_goal_override':'passed',
            'candidate_selection_records':'passed',
            'response_plans_with_candidate_dependent_forecasts':response_changed,
            'matched_single_interval_forecast_samples':matched_forecasts,'physical_gpu':4},
        'prediction_error_interval_s':protocol['planning_interval_frames']*cfg['simulation_dt_s'],
        'metric_intervals':{'prediction':'one held-control interval before the ego goal override',
            'comfort':'before ego goal and before first projected overlap or collision record',
            'waiting':'before ego goal'},
        'input_groups':{'simlingo':'official sensors and navigation','cv_response':'shared executed CARLA state and model proposals'}}
    (out/'method_summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    with (out/'episodes.csv').open('w',newline='',encoding='utf-8-sig') as f:
        writer=csv.DictWriter(f,fieldnames=list(metrics[0]));writer.writeheader();writer.writerows(metrics)
    if {'cv','response'}<=set(protocol['methods']):
        matched={}
        for entry in metrics:
            if entry['method'] in ['cv','response']:
                key=(entry['family'],entry['seed'],entry['condition'],entry['initial_variant'])
                matched.setdefault(key,{})[entry['method']]=entry
        pairs=[{'family':key[0],'seed':key[1],'condition':key[2],'initial_variant':key[3],**methods} for key,methods in sorted(matched.items())]
        assert all({'cv','response'}<=set(p) for p in pairs)
        completed=[p for p in pairs if p['cv']['status']==p['response']['status']=='completed']
        fields=['ego_goal_time_s','other_goal_time_s','both_goal_time_s','sum_goal_times_s','ego_waiting_s_before_goal','other_waiting_s_before_goal']
        comparison={'run_id':run.name,'all_pairs':len(pairs),'both_completed_pairs':len(completed),
            'mean_on_identical_completed_groups':{m:{k:statistics.mean(p[m][k] for p in completed) for k in fields} for m in ['cv','response']} if completed else {},
            'joint_completion_faster_response':sum(p['response']['both_goal_time_s']<p['cv']['both_goal_time_s']-1e-6 for p in completed),
            'joint_completion_slower_response':sum(p['response']['both_goal_time_s']>p['cv']['both_goal_time_s']+1e-6 for p in completed),
            'pairs':pairs,'analysis_script_sha256':result['analysis_script_sha256']}
        (out/'cv_response_pairs.json').write_text(json.dumps(comparison,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({'checks':result['checks'],'aggregate':aggregate},ensure_ascii=False,indent=2))


if __name__=='__main__':main()
