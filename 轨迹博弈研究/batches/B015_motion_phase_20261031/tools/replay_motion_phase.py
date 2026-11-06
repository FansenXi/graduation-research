"""Evaluate past-state motion phases on matched audited three-party trajectories."""
from dataclasses import asdict, replace
from pathlib import Path
import argparse
import collections
import csv
import hashlib
import importlib.util
import json
import statistics
import sys
import time

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path[:0]=[str(BATCH),str(ROOT/'tools')]
from joint_prediction import Actor,Scene,Settings
from motion_phase import MotionHistory,PhaseSettings
from phase_prediction import predict
from verify_numbers import assert_payload


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
ERROR_FIELDS=['expected_distance_m','mean_position_error_m','minimum_hypothesis_error_m','moving_brier']


def aggregate(samples,keys):
    groups={}
    for row in samples:groups.setdefault(tuple(row[k] for k in keys),[]).append(row)
    return [dict(zip(keys,key))|{'samples':len(rows),**{name:statistics.mean(r[name] for r in rows) for name in ERROR_FIELDS}} for key,rows in sorted(groups.items())]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--design',type=Path,default=BATCH/'configs/replay.json');parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    design=read(args.design);phase_path=BATCH/'configs/motion_phase.json';phase_settings=PhaseSettings.from_config(read(phase_path))
    prediction_path=BATCH/'configs/prediction.json';values=read(prediction_path)['prediction'];values['gap_margins_s']=tuple(values['gap_margins_s']);settings=Settings(**values)
    reference_path=ROOT/'batches/B009_joint_20261031/tools/replay_mixed.py'
    assert sha(BATCH/'joint_prediction.py')==sha(reference_path.parents[1]/'joint_prediction.py')
    spec=importlib.util.spec_from_file_location('phase_replay_reference',reference_path);ref=importlib.util.module_from_spec(spec);sys.modules[spec.name]=ref;spec.loader.exec_module(ref)
    assert ref.Actor is Actor
    samples=[];cases=[];gates=[];timings={m:[] for m in design['modes']};trigger_counts=collections.Counter();input_audits={};history_observations=0
    for source in ['development','validation']:
        run=ROOT/design[source]['run'];audit_path=ROOT/design[source]['audit'];audit=read(audit_path);cfg=read(run/'config.json');protocol=cfg['baseline_protocol']
        assert read(run/'status.json')['stage']=='passed' and audit['checks']['status']=='passed' and audit['run_id']==run.name
        assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' and not read(run/'runtime_versions.json')['model_inference']
        assert protocol.get('mode','intervention')=='intervention'
        dt=cfg['simulation_dt_s'];assert dt==phase_settings.physics_dt_s
        ratio=round(settings.dt_s/dt);assert abs(ratio*dt-settings.dt_s)<1e-8
        offsets=[round(h/dt) for h in design['horizons_s']];assert all(abs(o*dt-h)<1e-8 and o%ratio==0 for o,h in zip(offsets,design['horizons_s']))
        settings=replace(settings,horizon_steps=max(offsets)//ratio);proof={v['episode_id']:v for v in audit['episodes']};input_audits[source]={'path':audit_path.relative_to(ROOT).as_posix(),'sha256':sha(audit_path)}
        for episode in read(run/'pilot_summary.json')['episodes']:
            folder=run/episode['episode_id'];path=folder/'steps.jsonl';assert sha(path)==proof[episode['episode_id']]['steps_sha256']
            initial=read(folder/'initial_state.json');effective=initial['protocol'];assert episode['ego_policy']=='scripted paired intervention'
            if source=='development':partition='development'
            else:
                assert episode['peer_variant'] in ['merge_early','merge_late']
                partition='holdout' if episode['seed']==109 or episode['peer_variant']=='merge_late' else 'repeat'
            rows=[json.loads(v) for v in path.read_text('utf-8').splitlines()];stop=ref.risk_boundary(rows);history=MotionHistory(phase_settings);anchors=0
            for i,row in enumerate(rows[:stop]):
                actors=tuple(Actor(**v) for v in row['executed_snapshot']['actors']);phase=history.observe(row['frame'],row['time_s'],actors);history_observations+=1
                if i%design['sample_stride_frames'] or i>=stop-max(offsets):continue
                assert phase.frame==row['frame'] and phase.time_s==row['time_s']
                scene=Scene(actors,**design['road_geometry'])
                targets=tuple(ref.schedule(row['time_s']+k*settings.dt_s,episode['action'],effective) for k in range(settings.horizon_steps))
                for k,target in enumerate(targets):
                    for j in range(ratio):assert abs(rows[i+k*ratio+j]['ego_target_speed_mps']-target)<1e-8
                forecasts={}
                for mode in design['modes']:
                    started=time.perf_counter();forecasts[mode]=predict(scene,targets,mode,settings,phase,phase_settings);timings[mode].append(time.perf_counter()-started)
                gates.append({'source':source,'partition':partition,'episode_id':episode['episode_id'],'anchor_step':i,'frame':row['frame'],'time_s':row['time_s'],'phases':[asdict(p) for p in phase.phases]})
                for branch in forecasts['phase_joint']:
                    for trigger in branch['motion_triggers']:
                        for role,reason in trigger.items():trigger_counts[(partition,role,reason)]+=1
                for horizon,offset in zip(design['horizons_s'],offsets):
                    truth={a['role']:Actor(**a) for a in rows[i+offset]['executed_snapshot']['actors']};index=offset//ratio-1
                    for role in ['merger','crosser']:
                        label=ref.phase_label(rows,i,offset,role)
                        for mode,branches in forecasts.items():
                            error=ref.errors(branches,role,index,truth[role],design['movement_threshold_mps'])
                            samples.append({'source':source,'partition':partition,'episode_id':episode['episode_id'],'condition':episode['condition'],'anchor_step':i,'anchor_time_s':row['time_s'],'horizon_s':horizon,'mode':mode,'role':role,'phase':label,'observed_phase':phase.phase(role).label,**error})
                anchors+=1
            cases.append({'source':source,'partition':partition,'episode_id':episode['episode_id'],'anchors':anchors,'history_observations':stop,'risk_boundary_step':stop,'steps_sha256':sha(path)})
    # Reproduce the prior baselines before interpreting the additional predictors.
    original_proof=ROOT/'batches/B009_joint_20261031/results/mixed_phase_long/mixed_prediction_replay.json';original=read(original_proof)
    original_csv=original_proof.parent/'sample_errors.csv';assert sha(original_csv)==original['sample_errors_sha256']
    with original_csv.open(encoding='utf-8') as stream:
        reference={(r['episode_id'],int(r['anchor_step']),float(r['horizon_s']),r['mode'],r['role']):r for r in csv.DictReader(stream)}
    reproduced=0
    for row in samples:
        if row['source']!='development' or row['mode'] not in ['cv','independent','joint']:continue
        key=(row['episode_id'],row['anchor_step'],row['horizon_s'],row['mode'],row['role']);old=reference[key]
        assert row['phase']==old['phase']
        names=ERROR_FIELDS+['moving_probability','moving_label'];assert_payload({k:row[k] for k in names},{k:float(old[k]) for k in names})
        reproduced+=1
    assert reproduced==len(reference) and sum(c['anchors'] for c in cases if c['source']=='development')==84
    keys=['partition','condition','mode','role','horizon_s'];metrics=aggregate(samples,keys)
    phase_metrics=aggregate(samples,keys+['phase']);observed_metrics=aggregate(samples,keys+['observed_phase'])
    args.out.mkdir(exist_ok=True,parents=True);sample_path=args.out/'sample_errors.csv'
    with sample_path.open('w',encoding='utf-8',newline='') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(samples[0]));writer.writeheader();writer.writerows(samples)
    gate_path=args.out/'phase_inputs.json';gate_path.write_text(json.dumps(gates,indent=2)+'\n','utf-8')
    result={'checks':{'status':'passed','episodes':len(cases),'matched_anchors':sum(c['anchors'] for c in cases),'history_observations':history_observations,'reference_baseline_sample_rows_reproduced':reproduced,'known_ego_schedule':'passed','pre_risk_and_pre_exit_windows':'passed'},
            'cases':cases,'metrics':metrics,'phase_metrics':phase_metrics,'observed_phase_metrics':observed_metrics,
            'model_wall_mean_ms':{m:1000*statistics.mean(v) for m,v in timings.items()},
            'phase_joint_trigger_counts':[{'partition':key[0],'role':key[1],'reason':key[2],'steps_over_all_hypotheses':value} for key,value in sorted(trigger_counts.items())],
            'input_audits':input_audits,'sample_errors_sha256':sha(sample_path),'phase_inputs_sha256':sha(gate_path),
            'reference_replay_sha256':sha(reference_path),'reference_baseline_result_sha256':sha(original_proof),
            'configuration_sha256':{p.relative_to(BATCH).as_posix():sha(p) for p in [args.design,phase_path,prediction_path]},
            'source_sha256':{p.relative_to(BATCH).as_posix():sha(p) for p in [Path(__file__),BATCH/'motion_phase.py',BATCH/'phase_prediction.py',BATCH/'joint_prediction.py']}}
    (args.out/'motion_phase_replay.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
