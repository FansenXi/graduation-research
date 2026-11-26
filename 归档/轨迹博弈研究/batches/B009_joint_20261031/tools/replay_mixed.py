"""Evaluate three-party forecasts at matched, audited physical observations."""
from dataclasses import replace
import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys


BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH))
from joint_prediction import Actor,Scene,Settings,predict


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def schedule(t,action,protocol):
    if t<protocol['prefix_duration_s']:return protocol['prefix_target_speed_mps']
    if action!='hold':
        start,end=protocol['intervention_windows_s'][action]
        if start<=t<end:return protocol['yield_target_speed_mps']
    return protocol['cruise_target_speed_mps']


def risk_boundary(rows):
    stop=len(rows);origin=rows[0]['frame']
    for i,row in enumerate(rows):
        overlap=row['footprint_intersection_area_m2']
        if overlap is not None and overlap>0 or row['ego_exit_time_s'] is not None or row['executed_snapshot'] is None:stop=min(stop,i)
        for events in row['collisions'].values():
            for event in events:stop=min(stop,event['frame']-origin)
    return stop


def errors(branches,role,index,truth,threshold):
    values=[(b['weight'],next(a for a in b['trajectory'][index]['actors'] if a.role==role)) for b in branches]
    distances=[math.hypot(a.s_m-truth.s_m,a.lateral_m-truth.lateral_m) for _,a in values]
    mean_s=sum(w*a.s_m for w,a in values);mean_y=sum(w*a.lateral_m for w,a in values)
    p=sum(w*float(a.speed_mps>threshold) for w,a in values);label=float(truth.speed_mps>threshold)
    return {'expected_distance_m':sum(w*d for (w,_),d in zip(values,distances)),
        'mean_position_error_m':math.hypot(mean_s-truth.s_m,mean_y-truth.lateral_m),
        'minimum_hypothesis_error_m':min(distances),'moving_probability':p,'moving_label':label,'moving_brier':(p-label)**2}


def phase_label(rows,start,offset,role):
    current=rows[start]['NPC_decisions'][role]['mode']
    return 'decision_change' if any(row['NPC_decisions'][role]['mode']!=current for row in rows[start+1:start+offset+1]) else 'steady'


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--physical-audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);parser.add_argument('--replay-config',type=Path,default=BATCH/'configs/replay.json');args=parser.parse_args()
    run=args.run.resolve();audit=read(args.physical_audit);cfg=read(run/'config.json');protocol=cfg['baseline_protocol']
    assert read(run/'status.json')['stage']=='passed' and audit['checks']['status']=='passed' and audit['run_id']==run.name
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert not read(run/'runtime_versions.json')['model_inference']
    assert protocol.get('mode','intervention')=='intervention'
    prediction_config=BATCH/'configs/prediction.json';replay_config=args.replay_config;design=read(replay_config)
    values=read(prediction_config)['prediction'];values['gap_margins_s']=tuple(values['gap_margins_s']);settings=Settings(**values)
    dt=cfg['simulation_dt_s'];ratio=round(settings.dt_s/dt);assert abs(ratio*dt-settings.dt_s)<1e-8
    offsets=[round(h/dt) for h in design['horizons_s']];assert all(o>0 and o%ratio==0 for o in offsets)
    assert all(abs(o*dt-h)<1e-8 for o,h in zip(offsets,design['horizons_s']))
    settings=replace(settings,horizon_steps=max(offsets)//ratio);stride=design['sample_stride_frames'];assert type(stride) is int and stride>0 and stride%ratio==0
    proof={e['episode_id']:e for e in audit['episodes']};aggregates={};phase_aggregates={};sample_rows=[];cases=[];samples=0;witness=None;changed_roles={r:0 for r in ['merger','crosser']}
    for episode in read(run/'pilot_summary.json')['episodes']:
        folder=run/episode['episode_id'];assert sha(folder/'steps.jsonl')==proof[episode['episode_id']]['steps_sha256']
        initial=read(folder/'initial_state.json');assert initial['protocol']==protocol and episode['ego_policy']=='scripted paired intervention'
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()];stop=risk_boundary(rows);count=0
        for i in range(0,max(0,stop-max(offsets)),stride):
            anchor=rows[i];assert anchor['step']==i
            actors=tuple(Actor(**a) for a in anchor['executed_snapshot']['actors']);scene=Scene(actors,**design['road_geometry'])
            targets=tuple(schedule(anchor['time_s']+k*settings.dt_s,episode['action'],protocol) for k in range(settings.horizon_steps))
            for k,target in enumerate(targets):
                for j in range(ratio):
                    # Check the known action sequence against its actual commands; no future NPC labels enter prediction.
                    assert abs(rows[i+k*ratio+j]['ego_target_speed_mps']-target)<1e-8
            forecasts={mode:predict(scene,targets,mode,settings) for mode in ['cv','independent','joint']}
            for role in changed_roles:
                changed=any(any(abs(getattr(next(a for a in independent['actors'] if a.role==role),field)-getattr(next(a for a in joint['actors'] if a.role==role),field))>1e-9 for field in ['s_m','lateral_m','v_s_mps','v_lateral_mps']) for ib,jb in zip(forecasts['independent'],forecasts['joint']) for independent,joint in zip(ib['trajectory'],jb['trajectory']))
                changed_roles[role]+=int(changed)
            for horizon,offset in zip(design['horizons_s'],offsets):
                truth={a['role']:Actor(**a) for a in rows[i+offset]['executed_snapshot']['actors']};index=offset//ratio-1
                for mode,branches in forecasts.items():
                    for role in ['ego','merger','crosser']:
                        e=errors(branches,role,index,truth[role],design['movement_threshold_mps'])
                        key=(episode['crossing_kind'],episode['condition'],mode,role,horizon)
                        aggregates.setdefault(key,[]).append(e)
                        if role!='ego':
                            phase=phase_label(rows,i,offset,role);phase_aggregates.setdefault(key+(phase,),[]).append(e)
                            sample_rows.append({'episode_id':episode['episode_id'],'condition':episode['condition'],'anchor_step':i,'anchor_time_s':anchor['time_s'],'horizon_s':horizon,'mode':mode,'role':role,'phase':phase,**e})
                if witness is None and forecasts['joint'][0]['trajectory'][index]['actors'][2]!=forecasts['independent'][0]['trajectory'][index]['actors'][2]:
                    witness={'episode_id':episode['episode_id'],'anchor_time_s':anchor['time_s'],'horizon_s':horizon,
                        'independent':errors(forecasts['independent'],'crosser',index,truth['crosser'],design['movement_threshold_mps']),
                        'joint':errors(forecasts['joint'],'crosser',index,truth['crosser'],design['movement_threshold_mps'])}
            count+=1;samples+=1
        cases.append({'episode_id':episode['episode_id'],'anchors':count,'risk_or_exit_boundary_step':stop,'steps_sha256':sha(folder/'steps.jsonl')})
    assert samples>0
    summary=[]
    for key,items in sorted(aggregates.items()):
        summary.append(dict(zip(['crossing_kind','condition','mode','role','horizon_s'],key))|{'samples':len(items),
            **{name:statistics.mean(e[name] for e in items) for name in ['expected_distance_m','mean_position_error_m','minimum_hypothesis_error_m','moving_brier']}})
    phase_summary=[]
    for key,items in sorted(phase_aggregates.items()):
        phase_summary.append(dict(zip(['crossing_kind','condition','mode','role','horizon_s','phase'],key))|{'samples':len(items),**{name:statistics.mean(e[name] for e in items) for name in ['expected_distance_m','mean_position_error_m','minimum_hypothesis_error_m','moving_brier']}})
    args.out.mkdir(parents=True,exist_ok=True);sample_file=args.out/'sample_errors.csv'
    with sample_file.open('w',encoding='utf-8',newline='') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(sample_rows[0]));writer.writeheader();writer.writerows(sample_rows)
    result={'run_id':run.name,'checks':{'status':'passed','episodes':len(cases),'matched_anchors':samples,'known_ego_schedule_reconstruction':'passed','pre_risk_and_pre_exit_intervals':'passed'},
        'input_fields':['current executed actors','configured road geometry','known scripted future ego targets'],
        'horizons_s':design['horizons_s'],'cases':cases,'metrics':summary,'first_joint_difference':witness,
        'phase_metrics':phase_summary,'joint_changes_from_independent_anchors':changed_roles,'phase_definition':'Any actual NPC decision-mode change between anchor and horizon; evaluation labels only','sample_errors_sha256':sha(sample_file),'sample_error_rows':len(sample_rows),
        'physical_audit_sha256':sha(args.physical_audit),'configuration_sha256':sha(prediction_config),'replay_configuration_sha256':sha(replay_config),
        'prediction_source_sha256':sha(BATCH/'joint_prediction.py'),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'mixed_prediction_replay.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
