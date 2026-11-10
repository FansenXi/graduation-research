"""Compare paired interventions against recorded state and control evidence."""
from pathlib import Path
import argparse
import csv
import hashlib
import json
import math


def read(path):return json.loads(path.read_text('utf-8'))


def write(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n','utf-8')


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--quiet',action='store_true')
    args=parser.parse_args();run=args.run;out=args.out;out.mkdir(parents=True,exist_ok=True)
    assert read(run/'status.json')['stage']=='passed'
    pilot=read(run/'pilot_summary.json');assert pilot['completed']==pilot['expected']
    config=read(run/'config.json');dt=config['simulation_dt_s']
    assert config['gpu_index']==4 and config['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    devices=read(run/'renderer_gpu_attribution.json')
    assert devices and all(d['gpu_uuid']==config['gpu_uuid'] for d in devices)
    for name,digest in read(run/'source_sha256.json').items():assert hashlib.sha256((run/'source'/name).read_bytes()).hexdigest()==digest
    groups={};episode_metrics=[]
    for summary in pilot['episodes']:
        directory=run/summary['episode_id']
        rows=[json.loads(x) for x in (directory/'steps.jsonl').read_text().splitlines()]
        assert len(rows)==summary['steps']
        assert all(r['step']==i and r['action_applies_from_frame']==r['frame']+1 for i,r in enumerate(rows))
        assert all(b['frame']==a['frame']+1 and abs(b['time_s']-a['time_s']-dt)<1e-6 for a,b in zip(rows,rows[1:]))
        assert all(math.isfinite(r['ego_progress_m']) and math.isfinite(r['other_progress_m']) for r in rows)
        group=(summary['family'],summary['seed'],summary['condition'])
        groups.setdefault(group,{})[summary['action']]={'summary':summary,'rows':rows,'initial':read(directory/'initial_state.json')}
        keys=['episode_id','family','seed','condition','action','status','collision','ego_completion','other_completion',
              'other_start_time_s','other_enter_shared_time_s','other_clear_shared_time_s','other_goal_time_s',
              'min_footprint_clearance_m','peak_footprint_intersection_area_m2','simulation_duration_s']
        metric={k:summary[k] for k in keys}
        metric['mean_ego_speed_mps']=sum(r['ego_speed_mps'] for r in rows)/len(rows)
        metric['mean_other_speed_mps']=sum(r['other_speed_mps'] for r in rows)/len(rows)
        episode_metrics.append(metric)
    pairs=[]
    for (family,seed,condition),data in groups.items():
        assert set(data)=={'hold','yield'}
        a,b=data['hold'],data['yield']
        initial={}
        for role in ['ego','other']:
            x,y=a['initial'][role],b['initial'][role]
            pos=math.dist(x['position_m'],y['position_m']);vel=math.dist(x['velocity_mps'],y['velocity_mps'])
            rot=max(abs((i-j+180)%360-180) for i,j in zip(x['rotation_deg'],y['rotation_deg']))
            initial[role]={'position_difference_m':pos,'velocity_difference_mps':vel,'rotation_difference_deg':rot}
            assert pos<=.01 and vel<=.01 and rot<=.1
        assert a['initial']['npc_parameters']==b['initial']['npc_parameters']
        common=list(zip(a['rows'],b['rows']))
        # Analyze the shared pre-contact observation interval separately.
        collision_steps=[]
        geometry_steps=[]
        for entry in [a,b]:
            first_frame=entry['rows'][0]['frame']
            collision_steps.extend(event['frame']-first_frame
                for events in entry['summary']['collision_events'].values() for event in events)
            geometry_steps.extend(row['step'] for row in entry['rows'] if row['footprint_intersection_area_m2']>0)
        risk_steps=collision_steps+geometry_steps
        contact_limit=min(risk_steps) if risk_steps else len(common)
        precontact=[]
        for i,(x,y) in enumerate(common):
            if i>=contact_limit:break
            if any(x['collisions'].values()) or any(y['collisions'].values()):break
            precontact.append((x,y))
        assert precontact
        distance=[math.dist(x['other']['position_m'][:2],y['other']['position_m'][:2]) for x,y in precontact]
        speed_delta=[abs(x['npc_decision']['target_speed_mps']-y['npc_decision']['target_speed_mps']) for x,y in precontact]
        control_delta=[abs(x['other_control'][key]-y['other_control'][key])
            for x,y in precontact for key in x['other_control']]
        pair={'family':family,'seed':seed,'condition':condition,'initial_state_difference':initial,
            'precontact_common_steps':len(precontact),'other_xy_rmse_m':math.sqrt(sum(d*d for d in distance)/len(distance)),
            'maximum_other_xy_difference_m':max(distance),'maximum_npc_target_speed_difference_mps':max(speed_delta),
            'maximum_other_control_difference':max(control_delta),
            'first_collision_step':min(collision_steps) if collision_steps else None,
            'first_geometry_overlap_step':min(geometry_steps) if geometry_steps else None,
            'response_analysis_boundary':'First projected overlap or collision event in either episode.',
            'mode_difference_steps':sum(x['npc_decision']['mode']!=y['npc_decision']['mode'] for x,y in precontact),
            'hold_status':a['summary']['status'],'yield_status':b['summary']['status'],
            'hold_other_start_time_s':a['summary']['other_start_time_s'],'yield_other_start_time_s':b['summary']['other_start_time_s'],
            'hold_other_enter_shared_time_s':a['summary']['other_enter_shared_time_s'],
            'yield_other_enter_shared_time_s':b['summary']['other_enter_shared_time_s']}
        enter_a=pair['hold_other_enter_shared_time_s'];enter_b=pair['yield_other_enter_shared_time_s']
        pair['yield_minus_hold_entry_time_s']=None if enter_a is None or enter_b is None else enter_b-enter_a
        pairs.append(pair)
        curves=[{'time_s':x['time_s'],'hold_ego_speed':x['ego_speed_mps'],'yield_ego_speed':y['ego_speed_mps'],
            'hold_other_speed':x['other_speed_mps'],'yield_other_speed':y['other_speed_mps'],
            'hold_mode':x['npc_decision']['mode'],'yield_mode':y['npc_decision']['mode'],
            'other_xy_difference_m':math.dist(x['other']['position_m'][:2],y['other']['position_m'][:2])} for x,y in common]
        path=out/f'{family}_s{seed}_{condition}_curves.csv'
        with path.open('w',newline='',encoding='utf-8-sig') as f:
            writer=csv.DictWriter(f,fieldnames=list(curves[0]));writer.writeheader();writer.writerows(curves)
    write(out/'response_summary.json',{'run_id':run.name,'episodes':episode_metrics,'pairs':pairs,
        'checks':{'episode_count':len(episode_metrics),'paired_groups':len(pairs),'initial_states':'passed',
                  'frame_and_action_timing':'passed','source_hashes':'passed','physical_renderer_gpu':4}})
    with (out/'episodes.csv').open('w',newline='',encoding='utf-8-sig') as f:
        writer=csv.DictWriter(f,fieldnames=list(episode_metrics[0]));writer.writeheader();writer.writerows(episode_metrics)
    print(json.dumps({'episodes':len(episode_metrics),'paired_groups':len(pairs),
        'collision_episodes':sum(e['collision'] for e in episode_metrics),
        **({} if args.quiet else {'pairs':pairs})},ensure_ascii=False,indent=2))


if __name__=='__main__':main()
