"""Evaluate motion-axis forecasts using observed history and completed run data."""
from pathlib import Path
import argparse
import collections
import hashlib
import json
import math
import statistics
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]
sys.path.insert(0,str(batch/'prototypes'))
from axis_speed import AxisSpeed


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,default=batch/'configs/velocity_probe.json')
    parser.add_argument('--out',type=Path,default=batch/'results/velocity_probe');args=parser.parse_args();cfg=read(args.config)
    args.out.mkdir(parents=True,exist_ok=True);episodes=[];sources=[]
    for source in cfg['sources']:
        run=root/source['path'];assert read(run/'status.json')['stage']=='passed'
        pilot=read(run/'pilot_summary.json');assert pilot['completed']==pilot['expected']==len(pilot['episodes'])
        source_record={'run_id':run.name,'role':source['role'],'episodes':len(pilot['episodes']),'eligible_episodes':0,'inputs':[]}
        for summary in pilot['episodes']:
            folder=run/summary['episode_id'];initial=read(folder/'initial_state.json')
            rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
            cut=next((i for i,r in enumerate(rows) if r['footprint_intersection_area_m2']>0 or any(r['collisions'].values())),len(rows))
            rows=rows[:cut];family=summary['family'];yaw=math.radians(initial['ego']['rotation_deg'][2]);c=math.cos(yaw);s=math.sin(yaw)
            estimator=AxisSpeed(**cfg['estimator']);records=[];seen_motion=False
            for row in rows:
                vx,vy,_=row['other']['velocity_mps'];vs=vx*c+vy*s;vl=-vx*s+vy*c
                raw=max(0.,vs if family=='vehicle_merge' else -vl)
                estimate=estimator.update(row['time_s'],raw)
                cue=(abs(row['other_lateral_m'])<3.1 or abs(vl)>.2) if family=='vehicle_merge' else (row['other_lateral_m']<3.8 or abs(vl)>.2)
                seen_motion=seen_motion or cue
                axis=row['other_progress_m'] if family=='vehicle_merge' else row['other_lateral_m']
                records.append({'axis':axis,'time_s':row['time_s'],'speed':raw,'estimate':estimate,'eligible':seen_motion})
            errors=collections.defaultdict(list)
            for horizon in cfg['horizon_frames']:
                seconds=horizon*cfg['simulation_dt_s']
                for i,record in enumerate(records[:-horizon]):
                    if not record['eligible']:continue
                    observed=records[i+horizon];assert abs(observed['time_s']-record['time_s']-seconds)<1e-8
                    phase='stationary' if record['speed']<cfg['estimator']['stop_threshold_mps'] else 'moving'
                    speeds={'fixed_prior':cfg['family_prior_mps'][family],'observed_velocity':record['speed'],'ema_stop':record['estimate']}
                    for method,speed in speeds.items():
                        predicted=record['axis']+speed*seconds if family=='vehicle_merge' else record['axis']-speed*seconds
                        errors[(seconds,phase,method)].append(abs(predicted-observed['axis']))
            if errors:source_record['eligible_episodes']+=1
            for (seconds,phase,method),values in sorted(errors.items()):
                episodes.append({'run_id':run.name,'episode_id':summary['episode_id'],'family':family,'seed':summary['seed'],
                    'horizon_s':seconds,'observed_phase':phase,'method':method,'windows':len(values),
                    'mean_abs_axis_error_m':statistics.mean(values),'rmse_axis_m':math.sqrt(statistics.mean(x*x for x in values))})
            for name in ['initial_state.json','steps.jsonl','summary.json']:
                p=folder/name;source_record['inputs'].append({'path':p.relative_to(run).as_posix(),'bytes':p.stat().st_size,'sha256':sha(p)})
        sources.append(source_record)
    grouped=collections.defaultdict(list)
    for entry in episodes:grouped[(entry['run_id'],entry['horizon_s'],entry['observed_phase'],entry['method'])].append(entry)
    aggregate=[{'run_id':key[0],'horizon_s':key[1],'observed_phase':key[2],'method':key[3],
        'episodes':len(values),'windows':sum(v['windows'] for v in values),
        'equal_episode_mean_abs_axis_error_m':statistics.mean(v['mean_abs_axis_error_m'] for v in values)} for key,values in sorted(grouped.items())]
    result={'probe_id':cfg['probe_id'],'analysis_script_sha256':sha(Path(__file__)),'estimator_sha256':sha(batch/'prototypes/axis_speed.py'),
        'config_sha256':sha(args.config),'config':cfg,'measurement':'absolute motion-axis linear-extrapolation error after an observed motion cue',
        'inputs_to_estimator':['observed time','current projected speed'],'excluded':'frames at or after first projected overlap or collision',
        'aggregate':aggregate,'episode_metrics':episodes,'source_manifest':sources}
    (args.out/'velocity_probe.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps([x for x in aggregate if x['horizon_s']==.2],ensure_ascii=False,indent=2))


if __name__=='__main__':main()
