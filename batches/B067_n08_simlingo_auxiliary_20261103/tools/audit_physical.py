"""Audit a collected B067 run. Input is immutable; output is a separate JSON file."""
import argparse
from collections import Counter
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path
import sys

import numpy as np

BATCH=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
RELEASE=BATCH/'release' if (BATCH/'release').is_dir() else BATCH
sys.path.insert(0,str(RELEASE))
from auxiliary_policy import METHODS,decide
from planning import Scene
from model_adapter import official_speed_proposal


def read(path): return json.loads(path.read_text(encoding='utf-8'))
def sha(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def require(ok,message):
    if not ok:raise AssertionError(message)


def close(a,b,tol=1e-6):
    if isinstance(a,dict) and isinstance(b,dict):
        return set(a)==set(b) and all(close(a[k],b[k],tol) for k in a)
    if isinstance(a,(tuple,list)) and isinstance(b,(tuple,list)):
        return len(a)==len(b) and all(close(x,y,tol) for x,y in zip(a,b))
    if isinstance(a,bool) or isinstance(b,bool): return a is b
    if isinstance(a,(int,float)) and isinstance(b,(int,float)):
        return math.isfinite(a) and math.isfinite(b) and math.isclose(a,b,rel_tol=tol,abs_tol=tol)
    return a==b


def cmd(row,key='ego_control'):
    x=row.get(key)
    return {k:x[k] for k in ('steer','throttle','brake')} if x is not None else None


def finite_waypoints(row):
    data=row['model_prediction']['speed_wps']
    if data is None:return None
    try:
        p=np.asarray(data[0],dtype=np.float32)
        if not np.isfinite(p).all():return None
        return p
    except (ValueError,TypeError,IndexError): return None


def audit_case(root,case,p):
    name=case['episode_id'];folder=root/name;summary=read(folder/'summary.json')
    require(name==summary['episode_id'] and summary['method'] in METHODS,'episode ID or method mismatch')
    require(summary['status'] in ('completed','timeout','collision','offroute'),'infrastructure failure: '+name)
    require(read(folder/'cleanup_receipt.json')['status']=='passed','actor cleanup: '+name)
    require(read(folder/'model_sensor_cleanup.json')['status']=='passed','sensor cleanup: '+name)
    with (folder/'steps.jsonl').open(encoding='utf-8') as f:rows=[json.loads(x) for x in f]
    with (folder/'plans.jsonl').open(encoding='utf-8') as f:plans=[json.loads(x) for x in f]
    require(len(rows)==summary['steps'] and len(plans)==summary['plan_count'],'record lengths: '+name)
    method=summary['method'];handoff=summary['planner_handoff_step'];dt=.05;tol=1e-5
    counts={'readbacks':0,'other_readbacks':0,'sensor_frames':0,'proposals':0,'native_direct_frames':0,
            'native_missing_proposals':0,'agent_internal_vs_applied_differences':0,'model_invalid_values':0}
    first_raw_diff=None;contacts=[];overlap=[];first=None
    merge_alignment=None;handoff_plan=None
    post_other_goal_choices=Counter()
    from types import SimpleNamespace
    speed_cfg=SimpleNamespace(carla_fps=20,data_save_freq=5,wp_dilation=1)
    for i,row in enumerate(rows):
        require(row['step']==i and abs(row['time_s']-i*dt)<=1e-7,'step clock: '+name)
        if first is None:first=row['frame']
        require(row['frame']==first+i and row['world_snapshot_frame']==row['frame'],'world frame gap: '+name)
        events=[e for val in row['collisions'].values() for e in val]
        if events and not contacts:contacts=[{'step':i,'events':events}]
        if row.get('footprint_intersection_area_m2',0)>0 and not overlap:overlap=[{'step':i,'area_m2':row['footprint_intersection_area_m2']}]
        if row.get('terminal_without_actions'):continue
        if (merge_alignment is None and not contacts and not overlap
                and (row.get('npc_decision') or {}).get('committed')
                and abs(row['other_lateral_m']-p['npc_policy']['target_lateral_m'])<=.5):
            merge_alignment={'step':i,'time_s':row['time_s'],
                             'other_minus_ego_progress_m':row['other_progress_m']-row['ego_progress_m']}
        require(row['action_applies_from_frame']==row['frame']+1,'command frame: '+name)
        if i and cmd(rows[i-1]) is not None:
            require(close(cmd(rows[i-1]),cmd(row,'ego_control_at_frame'),tol),'ego readback: '+name)
            counts['readbacks']+=1
        if i and cmd(rows[i-1],'other_control') is not None:
            require(close(cmd(rows[i-1],'other_control'),cmd(row,'other_control_at_frame'),tol),'other readback: '+name)
            counts['other_readbacks']+=1
        md=row['model_sensor_metadata'];require(set(md)=={'rgb_0','imu','gps','speed'},'sensor set: '+name)
        require(all(x['frame']==row['frame'] for x in md.values()),'sensor frame: '+name)
        require(all(abs(v['timestamp']-row['world_elapsed_seconds'])<=1e-6 for v in md.values() if 'timestamp' in v),'sensor timestamp: '+name)
        counts['sensor_frames']+=1
        if i and row['agent_control_before_step'] is not None and rows[i-1].get('agent_control_after_step') is not None:
            require(close(row['agent_control_before_step'],rows[i-1]['agent_control_after_step'],1e-7),'agent control continuity: '+name)
        internal=row['agent_control_before_step'];applied=cmd(row,'ego_control_at_frame')
        if internal is not None and applied is not None and not close(internal,applied,tol):
            counts['agent_internal_vs_applied_differences']+=1
            if first_raw_diff is None:first_raw_diff={'step':i,'internal':internal,'applied':applied}
        counts['model_invalid_values']+=sum(row['model_prediction_nonfinite'].values())
        proposal=row['model_proposal_speed_mps'];status=row['model_proposal_status']['status']
        if proposal is not None:
            points=finite_waypoints(row);require(points is not None,'missing valid waypoints: '+name)
            desired=official_speed_proposal(np,points,speed_cfg)
            require(abs(desired-proposal)<=2e-6 and status=='ok','speed formula: '+name)
            counts['proposals']+=1
        elif i>=handoff:
            require(method=='native_after_prefix' and status in ('invalid','unavailable'),'missing PI proposal: '+name)
            counts['native_missing_proposals']+=1
        source=row['ego_control_source'];override=row['control_override_reason']
        if i<handoff:
            require(source=='shared_pi_prefix','wrong prefix control source: '+name)
        elif method=='native_after_prefix':
            if override:
                require(source=='route_boundary_override' and close(cmd(row),{'steer':0.,'throttle':0.,'brake':1.}),'native boundary override: '+name)
            else:
                require(source=='native_official' and close(cmd(row),row['model_control'],1e-7),'native control changed: '+name)
                counts['native_direct_frames']+=1
        else:require(source=='shared_pi','wrong PI control source: '+name)
    for plan in plans:
        step=plan['step'];require(step<len(rows) and plan['frame']==rows[step]['frame'],'plan alignment: '+name)
        proposal=plan['model_proposal_speed_mps']
        calculated=decide(method,Scene(**plan['scene']),p['planning'],proposal)
        require(plan['shadow_status']==calculated['status'] and plan['shadow_selected']==calculated['shadow_selected'],'shadow result: '+name)
        expected=[{'candidate':asdict(o['candidate']),'forecasts':[asdict(f) for f in o['forecasts']], 'cost':o['cost']} for o in calculated['options']]
        require(close(plan['options'],expected,1e-7),'candidate forecasts or costs: '+name)
        selected=calculated['selected_candidate'] or 'native_official'
        require(plan['selected']==selected and rows[step]['selected_candidate']==selected,'selected action: '+name)
        if method!='native_after_prefix' and not rows[step]['goal_brake_reason']:
            require(abs(rows[step]['ego_target_speed_mps']-calculated['target_speed_mps'])<=1e-7,'selected target: '+name)
        if step==handoff:
            handoff_plan={'step':step,'model_proposal_speed_mps':proposal,'selected':selected,
                          'shadow_selected':plan['shadow_selected'],
                          'candidate_costs':{x['candidate']['name']:x['cost'] for x in plan['options']}}
        if rows[step]['other_goal_time_s'] is not None and rows[step]['ego_goal_time_s'] is None:
            post_other_goal_choices[selected]+=1
    return {'episode_id':name,'method':method,'status':summary['status'],'frames':len(rows),'plans':len(plans),
            'ego_completion':summary['ego_completion'],'other_completion':summary['other_completion'],
            'ego_goal_time_s':summary['ego_goal_time_s'],'other_goal_time_s':summary['other_goal_time_s'],
            'both_goal_time_s':summary['both_goals_time_s'],'collision':summary['collision'],
            'contact_first':contacts,'overlap_first':overlap,'min_clearance_m':summary['min_footprint_clearance_m'],
            'peak_overlap_m2':summary['peak_footprint_intersection_area_m2'],'counts':counts,
            'merge_alignment':merge_alignment,'handoff_plan':handoff_plan,
            'other_commit_time_s':summary['other_start_time_s'],
            'post_other_goal_choices':dict(post_other_goal_choices),
            'first_internal_vs_applied':first_raw_diff,'steps_sha256':sha(folder/'steps.jsonl'),
            'plans_sha256':sha(folder/'plans.jsonl'),'_rows':rows}


def pair(a,b):
    rows_a,rows_b=a['_rows'],b['_rows'];n=min(len(rows_a),len(rows_b));first=None
    for i in range(n):
        ca,cb=cmd(rows_a[i]),cmd(rows_b[i])
        if ca is not None and cb is not None and not close(ca,cb,1e-5):first=i;break
    end_prefix=n if first is None else first+1
    max_position=max_velocity=max_control=0.;missing_prefix=False
    for i in range(end_prefix):
        for actor in ('ego','other'):
            aa,bb=rows_a[i]['actors'].get(actor),rows_b[i]['actors'].get(actor)
            if aa is None or bb is None:
                missing_prefix=True;continue
            max_position=max(max_position,math.dist(aa['position_m'],bb['position_m']))
            max_velocity=max(max_velocity,math.dist(aa['velocity_mps'],bb['velocity_mps']))
            if first is None or i<first:
                ca,cb=cmd(rows_a[i],actor+'_control'),cmd(rows_b[i],actor+'_control')
                if ca is None or cb is None:
                    missing_prefix=True;continue
                max_control=max(max_control,max(abs(ca[k]-cb[k]) for k in ca))
    cutoff=n;reason='end_of_shorter_episode'
    for i in range(n):
        x,y=rows_a[i],rows_b[i]
        if any(v for row in (x,y) for v in row['collisions'].values()) or any(row.get('footprint_intersection_area_m2',0)>0 for row in (x,y)):
            cutoff=i;reason='contact_or_overlap';break
        if any(row.get(k) is not None for row in (x,y) for k in ('ego_goal_time_s','other_goal_time_s')):
            cutoff=i;reason='first_final_goal';break
        if any(row.get('missing_actor_roles') for row in (x,y)):
            cutoff=i;reason='missing_actor';break
    response=None
    if first is not None:
        for i in range(first+1,cutoff):
            x,y=rows_a[i],rows_b[i]
            dp=math.hypot(x['other_progress_m']-y['other_progress_m'],x['other_lateral_m']-y['other_lateral_m'])
            dv=abs(x['other_speed_mps']-y['other_speed_mps'])
            if dp>=.15 or dv>=.2:
                response={'step':i,'time_s':x['time_s'],'position_difference_m':dp,'speed_difference_mps':dv};break
    return {'methods':[a['method'],b['method']],'first_control_difference_step':first,
            'prefix_state_end_inclusive':end_prefix-1,'max_prefix_position_difference_m':max_position,
            'max_prefix_velocity_difference_mps':max_velocity,'max_prefix_control_difference':max_control,
            'prefix_missing_actor_or_control':missing_prefix,
            'prefix_matches':not missing_prefix and max_position<=1e-4 and max_velocity<=1e-4 and max_control<=1e-5,
            'opponent_response':response,'response_thresholds':{'position_m':.15,'speed_mps':.2},
            'response_window_end_step_exclusive':cutoff,'response_window_end_reason':reason,
            'interpretation':'Paired closed-loop divergence; after the first different control, observations and histories can diverge.'}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();root=args.run;manifest=read(BATCH/'records/release_manifest.json')
    source=read(root/'source_sha256.json');expected={x['path']:x['sha256'] for x in manifest['files']}
    require(source==expected,'run snapshot differs from frozen B067 release')
    require(all((RELEASE/name).is_file() and sha(RELEASE/name)==digest for name,digest in expected.items()),
            'local audit source differs from frozen B067 release')
    cfg=read(root/'config.json');p=cfg['baseline_protocol'];require(p==read(RELEASE/'configs/three_arm.json'),'protocol mismatch')
    require(read(root/'status.json')['stage']=='passed','launcher not passed')
    uuid='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    renderer=read(root/'renderer_gpu_attribution.json');inference=read(root/'inference_gpu_attribution.json')['records']
    require(renderer and inference and all(x['gpu_uuid']==uuid for x in renderer+inference),'GPU4 attribution')
    episodes=read(root/'pilot_summary.json')['episodes'];require(len(episodes)==3,'episode count')
    cases=[audit_case(root,c,p) for c in episodes];by_method={c['method']:c for c in cases}
    require(set(by_method)==set(METHODS),'missing or duplicated method')
    pairs=[pair(by_method[a],by_method[b]) for a,b in [('native_after_prefix','proposal_pi'),('proposal_pi','response_pi'),('native_after_prefix','response_pi')]]
    out={'schema':'n08.simlingo_auxiliary.physical_audit.v1','status':'passed','run_id':root.name,
         'frozen_release_sha256':manifest['sha256'],'gpu_uuid':uuid,'renderer_processes':renderer,'inference_processes':inference,
         'cases':[{k:v for k,v in c.items() if k!='_rows'} for c in cases],'pairs':pairs,
         'scientific_limitation':'One development initial state; the official group uses the shared physical prefix. Paired response and candidate effects are assessed separately.'}
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','run_id':root.name,'cases':[(c['method'],c['status']) for c in cases],
                      'pairs':pairs},ensure_ascii=False))


if __name__=='__main__':main()
