"""Locate candidate risk relative to the task goal in the frozen planner."""
from pathlib import Path
import argparse
import hashlib
import importlib.util
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def exposure(module,scene,candidate,forecast,dt,goal):
    defaults=(2.4,.95) if scene.family=='vehicle_merge' else ((.3,.3) if scene.family=='pedestrian_cross' else (.83,.3))
    other_half=(scene.other_half_length_m or defaults[0],scene.other_half_width_m or defaults[1])
    ego_half=(scene.ego_half_length_m,scene.ego_half_width_m)
    heading=math.atan2(scene.other_v_lateral_mps,scene.other_v_s_mps) if math.hypot(scene.other_v_s_mps,scene.other_v_lateral_mps)>.1 else (0. if scene.family=='vehicle_merge' else -math.pi/2)
    parts={'before_goal_s':0.,'goal_crossing_interval_s':0.,'strictly_after_goal_s':0.};first=None
    for i,(ego,other) in enumerate(zip(candidate['states'][1:],forecast['states'][1:]),1):
        previous=forecast['states'][i-1];ds,dy=other[0]-previous[0],other[1]-previous[1]
        if math.hypot(ds,dy)>1e-6:heading=math.atan2(dy,ds)
        overlap,_=module.rectangle_risk(other[0]-ego[0],other[1],ego_half,other_half,heading)
        if not overlap:continue
        if first is None:first={'future_time_s':i*dt,'ego_s_m':ego[0],'other_s_m':other[0],'other_lateral_m':other[1]}
        key='before_goal_s' if ego[0]<goal else ('strictly_after_goal_s' if candidate['states'][i-1][0]>=goal else 'goal_crossing_interval_s')
        parts[key]+=dt
    return {**parts,'first_overlap':first}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--family',default='vehicle_merge');args=parser.parse_args();run=args.run;args.out.mkdir(parents=True,exist_ok=True)
    spec=importlib.util.spec_from_file_location('terminal_frozen_planning',run/'source/planning.py')
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    cfg=read(run/'config.json');protocol=cfg['baseline_protocol'];goal=protocol['ego_goal_s_m'];dt=protocol['planning']['dt_s']
    entries=[];inputs=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        if summary['family']!=args.family:continue
        path=run/summary['episode_id']/'plans.jsonl';plans=[json.loads(x) for x in path.read_text('utf-8').splitlines()]
        active=0;slow=0;only_after=0;witnesses=[]
        for plan in plans:
            if plan['scene']['ego_s_m']>=goal:continue
            active+=1;scene=module.Scene(**plan['scene'])
            cruise=next(o for o in plan['options'] if o['candidate']['name']=='cruise')
            selected=next(o for o in plan['options'] if o['candidate']['name']==plan['selected'])
            parts=[]
            for forecast,cost in zip(cruise['forecasts'],cruise['cost']['hypotheses']):
                item=exposure(module,scene,cruise['candidate'],forecast,dt,goal)
                assert abs(sum(item[k] for k in ['before_goal_s','goal_crossing_interval_s','strictly_after_goal_s'])-cost['collision_exposure_s'])<1e-8
                parts.append({'weight':forecast['weight'],'hypothesis':forecast['hypothesis'],**item})
            chosen_slower=selected['candidate']['target_speed_mps']<cruise['candidate']['target_speed_mps']-1e-6
            slow+=chosen_slower
            post_only=all(p['before_goal_s']==0. and p['goal_crossing_interval_s']==0. for p in parts) and any(p['strictly_after_goal_s']>0 for p in parts)
            if chosen_slower and post_only:
                only_after+=1
                if len(witnesses)<5:
                    witnesses.append({'step':plan['step'],'time_s':plan['step']*cfg['simulation_dt_s'],
                        'ego_s_m':scene.ego_s_m,'ego_speed_mps':scene.ego_speed_mps,'other_s_m':scene.other_s_m,
                        'other_v_s_mps':scene.other_v_s_mps,'selected':plan['selected'],
                        'selected_target_speed_mps':selected['candidate']['target_speed_mps'],
                        'cruise_cost':cruise['cost']['total'],'selected_cost':selected['cost']['total'],
                        'cruise_exposure':parts})
        entries.append({'episode_id':summary['episode_id'],'method':summary['method'],'status':summary['status'],
            'active_plans':active,'slower_than_cruise_selections':slow,
            'slower_selections_with_cruise_risk_strictly_beyond_goal':only_after,'witnesses':witnesses})
        inputs.append({'path':path.relative_to(run).as_posix(),'bytes':path.stat().st_size,'sha256':sha(path)})
    result={'run_id':run.name,'captured_run_stage':read(run/'status.json')['stage'],'family':args.family,
        'ego_goal_s_m':goal,'goal_fields_in_planner_config':[k for k in protocol['planning'] if 'goal' in k],
        'goal_fields_in_scene':[k for k in module.Scene.__dataclass_fields__ if 'goal' in k],
        'analysis_script_sha256':sha(Path(__file__)),'frozen_planner_sha256':sha(run/'source/planning.py'),
        'config_sha256':sha(run/'config.json'),'episodes':entries,'inputs':inputs}
    (args.out/'terminal_horizon_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps([{k:v for k,v in x.items() if k!='witnesses'} for x in entries],ensure_ascii=False,indent=2))


if __name__=='__main__':main()
