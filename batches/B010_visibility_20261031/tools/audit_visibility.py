"""Recompute camera visibility and gated observations from lossless physical frames."""
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import itertools
import json
import math
from pathlib import Path
import sys
import numpy as np
from PIL import Image


BATCH=Path(__file__).resolve().parents[1];sys.path.insert(0,str(BATCH.parents[1]/'tools'))
from verify_numbers import assert_payload


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args();run=args.run.resolve();cfg=read(run/'config.json');protocol=cfg['baseline_protocol']
    assert read(run/'status.json')['stage']=='passed' and not read(run/'runtime_versions.json')['model_inference']
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    attribution=read(run/'renderer_gpu_attribution.json');assert attribution and all(e['gpu_uuid']==cfg['gpu_uuid'] for e in attribution)
    for name,digest in read(run/'source_sha256.json').items():assert sha(run/'source'/name)==digest
    spec=importlib.util.spec_from_file_location('physical_visibility_frozen',run/'source/visibility.py');module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    audit_config=BATCH/'configs/audit.json';tolerances=read(audit_config)
    pilot=read(run/'pilot_summary.json');assert pilot['completed']==pilot['expected']==len(pilot['episodes'])==protocol['expected_episodes'];cases=[];all_rows={};maximum_projection_error=0.
    for summary in pilot['episodes']:
        folder=run/summary['episode_id'];assert read(folder/'summary.json')==summary and summary['calibration_passed']
        initial=read(folder/'initial_state.json');assert initial['protocol']==protocol;rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        assert len(rows)==summary['steps']==round(protocol['duration_s']/cfg['simulation_dt_s']);track=module.VisibleTrack(protocol['minimum_visible_pixels'],protocol['maximum_track_age_s']);calls=0;maximum_age=0.;hidden_cached=0;last_snapshot=None;changes=[]
        yaw=math.radians(initial['road_yaw_deg']);f=(math.cos(yaw),math.sin(yaw));right=(-f[1],f[0]);origin=initial['route_start']
        for i,row in enumerate(rows):
            assert row['step']==i and abs(row['time_s']-i*cfg['simulation_dt_s'])<1e-8 and row['action_applies_from_frame']==row['frame']+1
            if i:assert row['frame']==rows[i-1]['frame']+1
            metadata=row['sensor_metadata'];assert metadata['rgb']['frame']==metadata['instance']['frame']==row['frame']
            assert_payload(metadata['rgb'],metadata['instance'],absolute=1e-6)
            p=(folder/row['instance_frame']).resolve();assert p.is_relative_to(folder.resolve())
            rgba=np.asarray(Image.open(p).convert('RGBA'));bgra=rgba[:,:,[2,1,0,3]]
            assert list(bgra.shape[:2])==[protocol['image_size'][1],protocol['image_size'][0]]
            pixels=module.visible_pixels(bgra,initial['actors']['crosser']['id'],tuple(protocol['crosser_semantic_tags']));assert_payload(pixels,row['pixel_measurement'])
            def reader():
                nonlocal calls
                calls+=1;state=row['actors']['crosser'];x,y,_=state['position_m'];vx,vy,_=state['velocity_mps']
                return module.Measurement(row['frame'],row['time_s'],(x-origin[0])*f[0]+(y-origin[1])*f[1],(x-origin[0])*right[0]+(y-origin[1])*right[1],vx*f[0]+vy*f[1],vx*right[0]+vy*right[1])
            observation=track.update(row['frame'],row['time_s'],pixels['pixel_count'],reader)
            reconstructed=asdict(observation);saved=dict(row['observation']);a=reconstructed.pop('sample');b=saved.pop('sample');assert_payload(reconstructed,saved)
            assert (a is None)==(b is None)
            if a is not None:
                assert a.keys()==b.keys() and a['frame']==b['frame'] and a['time_s']==b['time_s']
                for key in ['s_m','lateral_m','v_s_mps','v_lateral_mps']:
                    error=abs(a[key]-b[key]);limit=tolerances['velocity_projection_absolute_tolerance_mps'] if key.startswith('v_') else tolerances['position_projection_absolute_tolerance_m']
                    assert error<=limit,(key,a[key],b[key]);maximum_projection_error=max(maximum_projection_error,error)
            assert calls==row['measurement_reader_calls']
            if observation.age_s is not None:maximum_age=max(maximum_age,observation.age_s)
            if not observation.visible and observation.sample is not None:hidden_cached+=1
            if last_snapshot is None or observation.visible!=last_snapshot.visible:changes.append({'frame':row['frame'],'time_s':row['time_s'],'visible':observation.visible,'pixel_count':pixels['pixel_count']})
            last_snapshot=observation
            present=summary['case']=='static' or summary['case']=='blink' and protocol['blink_start_s']<=row['time_s']<protocol['blink_end_s']
            assert row['occluder_present']==present and ('occluder' in row['actors'])==present
            assert not any(row['collisions'].values())
            for a,b in itertools.combinations(row['actors'].values(),2):
                av=a['bounding_box_world_vertices_m'];bv=b['bounding_box_world_vertices_m']
                assert any(max(p[axis] for p in av)<=min(p[axis] for p in bv) or max(p[axis] for p in bv)<=min(p[axis] for p in av) for axis in [0,1]),'Calibration actor projected boxes may overlap'
            assert math.dist(row['actors']['ego']['position_m'],initial['actors']['ego']['position_m'])<tolerances['stationary_ego_drift_limit_m']
            assert math.hypot(*row['actors']['ego']['velocity_mps'][:2])<tolerances['stationary_ego_speed_limit_mps']
        assert changes==summary['visibility_changes'];assert calls==summary['measurement_reader_calls']==summary['visible_frames']
        assert len(rows)-calls==summary['hidden_frames']
        early=[r for r in rows if r['time_s']<protocol['blink_start_s']];middle=[r for r in rows if protocol['blink_start_s']<=r['time_s']<protocol['crosser_start_s']];late=[r for r in rows if r['time_s']>=protocol['blink_end_s']];minimum=protocol['minimum_calibration_frames']
        if summary['case']=='clear':assert all(r['observation']['visible'] for r in early)
        elif summary['case']=='static':assert sum(not r['observation']['visible'] for r in early)>=minimum and sum(r['observation']['visible'] for r in late)>=minimum
        else:assert sum(r['observation']['visible'] for r in early)>=minimum and sum(not r['observation']['visible'] for r in middle)>=protocol['blink_minimum_hidden_frames'] and sum(r['observation']['visible'] for r in late)>=minimum and hidden_cached>0
        cleanup=read(folder/'cleanup_receipt.json');assert cleanup['status']=='passed' and not cleanup['requested_world_tick']
        if 'occluder_settle_frames' in protocol:
            settled=summary['occluder_settlements'];assert len(settled)==(0 if summary['case']=='clear' else 1)
            for entry in settled:
                assert entry['speed_before_freeze_mps']<=protocol['maximum_settling_speed_mps']
                for row in rows:
                    if row['occluder_present'] and row['frame']>entry['observed_world_frame']:
                        assert math.dist(row['actors']['occluder']['position_m'],entry['settled_state']['position_m'])<1e-4
        assert (folder/'rgb.mp4').stat().st_size>0
        cases.append({'case':summary['case'],'episode_id':summary['episode_id'],'frames':len(rows),'visible_frames':calls,'hidden_frames':len(rows)-calls,'hidden_cached_frames':hidden_cached,'maximum_observation_age_s':maximum_age,'visibility_changes':changes,'steps_sha256':sha(folder/'steps.jsonl')});all_rows[summary['case']]=rows
    paired=[];reference=all_rows['clear']
    for name in ['static','blink']:
        values=all_rows[name];differences={role:math.sqrt(sum(math.dist(a['actors'][role]['position_m'],b['actors'][role]['position_m'])**2 for a,b in zip(reference,values))/len(reference)) for role in ['ego','crosser']}
        assert max(differences.values())<tolerances['paired_trajectory_RMSE_limit_m'];paired.append({'case':name,'positions_RMSE_m':differences})
    result={'run_id':run.name,'checks':{'status':'passed','cases':len(cases),'frames':sum(c['frames'] for c in cases),'lossless_instance_decoding':'passed','RGB_instance_frame_and_pose_match':'passed','visible_only_measurement_refresh':'passed','hidden_age_and_cold_start':'passed','paired_stationary_ego_and_crossing':'passed','calibration_actor_separation':'passed','maximum_projection_reconstruction_error':maximum_projection_error},'cases':cases,'paired_physical_trajectories':paired,'audit_configuration_sha256':sha(audit_config),'analysis_script_sha256':sha(Path(__file__)),'frozen_visibility_source_sha256':sha(run/'source/visibility.py')}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'visibility_audit.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
