"""Verify moving RGB/instance views, cached motion and paired physical trajectories."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import itertools
import json
import math
import sys
import numpy as np
from PIL import Image

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];sys.path.insert(0,str(ROOT/'tools'))
from verify_numbers import assert_payload


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(t) for t in p.read_text('utf-8').splitlines()]


def check_delivery(receipt,identifiers):
    assert receipt['status']=='passed' and receipt['requested_world_tick'] is False and not receipt['errors']
    assert math.isfinite(receipt['wall_duration_s']) and receipt['wall_duration_s']>=0
    assert len(receipt['requests'])==len(receipt['responses'])==len(identifiers)
    assert {v['role']:v['actor_id'] for v in receipt['requests']}==identifiers
    assert {v['role']:v['requested_actor_id'] for v in receipt['responses']}==identifiers
    assert all(v['actor_id']==v['requested_actor_id'] and not v['error'] for v in receipt['responses'])


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);parser.add_argument('--diagnostic',action='store_true');args=parser.parse_args();run=args.run;cfg=read(run/'config.json');p=cfg['baseline_protocol']
    run_stage=read(run/'status.json')['stage']
    assert run_stage in (['passed','failed'] if args.diagnostic else ['passed']) and p['mode']=='calibration' and not read(run/'runtime_versions.json')['model_inference']
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    gpu=read(run/'renderer_gpu_attribution.json');assert gpu and all(x['gpu_uuid']==cfg['gpu_uuid'] for x in gpu)
    for name,digest in read(run/'source_sha256.json').items():assert sha(run/'source'/name)==digest
    sys.path.insert(0,str(run/'source'));from visibility import VisibleTrack,visible_pixels;from observer import measure_visible,project_actor,mounted_position;from goals import Checkpoint,GoalSpec;from closed_loop import validate,geometry
    from trajectory_game.response_rules import vehicle_control,target_heading_deg
    validate(p,cfg['simulation_dt_s']);design_path=BATCH/'configs/audit.json';tol=read(design_path);pilot=read(run/'pilot_summary.json')
    assert len(pilot['episodes'])==pilot['completed']==pilot['expected']==p['expected_episodes'];cases=[];all_rows={};max_mount=0.
    for summary in pilot['episodes']:
        folder=run/summary['episode_id'];assert read(folder/'summary.json')==summary
        assert summary['status']==('calibration_passed' if summary['calibration_passed'] else 'calibration_failed')
        if not args.diagnostic:assert summary['calibration_passed']
        initial=read(folder/'initial_state.json');assert initial['protocol']==p;rows=lines(folder/'steps.jsonl');assert len(rows)==summary['steps']==round(p['duration_s']/cfg['simulation_dt_s'])
        case=summary['case'];kind=summary['crossing_kind'];origin=initial['route_start'];yaw=initial['road_yaw_deg'];angle=math.radians(yaw);right=(-math.sin(angle),math.cos(angle));track=VisibleTrack(p['minimum_visible_pixels'],p['maximum_track_age_s']);calls=0;other_goal=None;control_errors=[]
        goals=Checkpoint(GoalSpec(p['ego_goal_mode'],p['ego_goal_s_m'],p['ego_exit_s_m'],p['post_completion_sim_s']));changes=[];last_visible=None;hidden_moving=0;maximum_age=0.;cold=0;known={r:s['id'] for r,s in initial['actors'].items()}
        for i,row in enumerate(rows):
            assert row['step']==i and abs(row['time_s']-i*cfg['simulation_dt_s'])<1e-8 and row['action_applies_from_frame']==row['frame']+1
            if i:assert row['frame']==rows[i-1]['frame']+1
            assert not row['missing_actor_roles'] and row['measurement_error'] is None and not row.get('terminal_without_actions')
            assert row['world_snapshot_frame']==row['frame'] and all(x['status']=='live' and x['proxy_alive'] and x['snapshot_present'] for x in row['actor_availability'].values())
            present=case=='static' or case=='blink' and p['blink_start_s']<=row['time_s']<p['blink_end_s'];assert row['occluder_present']==present and set(row['actors'])==({'ego','crosser','occluder'} if present else {'ego','crosser'})
            if present and 'occluder' not in known:known['occluder']=row['actors']['occluder']['id'];assert i==round(p['blink_start_s']/cfg['simulation_dt_s'])
            assert set(row['present_actor_ids'])=={s['id'] for s in row['actors'].values()}
            for role,state in row['actors'].items():assert state['id']==known[role] and row['actor_availability'][role]['actor_id']==state['id']
            metadata=row['sensor_metadata'];assert metadata['rgb']['frame']==metadata['instance']['frame']==row['frame'];assert_payload(metadata['rgb'],metadata['instance'],absolute=1e-6)
            assert abs(metadata['rgb']['timestamp']-rows[0]['sensor_metadata']['rgb']['timestamp']-i*cfg['simulation_dt_s'])<1e-6
            expected=mounted_position(row['actors']['ego'],p['camera_location_m']);mount_error=math.dist(expected,metadata['rgb']['position_m']);max_mount=max(max_mount,mount_error);assert mount_error<=tol['camera_mount_position_absolute_m']
            assert max(abs((a-b+180)%360-180) for a,b in zip(metadata['rgb']['rotation_deg'],row['actors']['ego']['rotation_deg']))<=tol['camera_mount_rotation_absolute_deg']
            path=(folder/row['instance_frame']).resolve();assert path.is_relative_to(folder.resolve());rgba=np.asarray(Image.open(path).convert('RGBA'));bgra=rgba[:,:,[2,1,0,3]];assert list(bgra.shape[:2])==[p['image_size'][1],p['image_size'][0]]
            pixels=visible_pixels(bgra,initial['actors']['crosser']['id'],tuple(initial['semantic_tags']));assert_payload(pixels,row['pixel_measurement'])
            def reader():
                nonlocal calls
                calls+=1;return measure_visible(row['actors']['crosser'],row['frame'],row['time_s'],origin,yaw,kind)
            obs=track.update(row['frame'],row['time_s'],pixels['pixel_count'],reader);assert_payload(asdict(obs),row['observation']);assert calls==row['measurement_reader_calls']
            if obs.sample is None:cold+=1
            if obs.age_s is not None:maximum_age=max(maximum_age,obs.age_s)
            if not obs.visible and obs.valid_for_planning and math.hypot(obs.sample.v_s_mps,obs.sample.v_lateral_mps)>p['movement_threshold_mps']:hidden_moving+=1
            if last_visible is None or obs.visible!=last_visible:changes.append({'frame':row['frame'],'time_s':row['time_s'],'visible':obs.visible,'pixel_count':pixels['pixel_count']})
            last_visible=obs.visible;own=project_actor(row['actors']['ego'],origin,yaw,'ego','vehicle');other=project_actor(row['actors']['crosser'],origin,yaw,'crosser',kind)
            if other_goal is None and other.lateral_m<=p['crosser_goal_y_m']:other_goal=row['time_s']
            goals.update(row['time_s'],own.s_m,other_goal);assert row['ego_goal_time_s']==goals.ego_goal_time_s and row['other_goal_time_s']==other_goal and row['both_goals_time_s']==goals.both_goals_time_s
            heading=target_heading_deg(own.s_m,own.lateral_m,own.s_m+6.,0.,yaw);other_target=p['calibration_speed_by_kind'][kind] if row['time_s']>=p['calibration_start_by_kind'][kind] and other_goal is None else 0.
            commands={'ego':vehicle_control(own.speed_mps,p['calibration_target_speed_mps'],row['actors']['ego']['rotation_deg'][2],heading)}
            if kind=='pedestrian':commands['crosser']={'speed':other_target,'direction':[-right[0],-right[1],0.]}
            else:commands['crosser']=vehicle_control(other.speed_mps,other_target,row['actors']['crosser']['rotation_deg'][2],yaw-90.)
            assert_payload(commands,row['controls'],absolute=1e-5);assert row['planning_phase']=='calibration' and row['NPC_decision'] is None
            if p.get('control_delivery')=='sync_batch':check_delivery(row['control_delivery'],{r:known[r] for r in ['ego','crosser']})
            if i:
                try:assert_payload(row['applied_controls_at_frame'],rows[i-1]['controls'],absolute=1e-5)
                except AssertionError:
                    if not args.diagnostic:raise
                    control_errors.append({'step':i,'frame':row['frame'],'actual':row['applied_controls_at_frame'],'expected_previous_command':rows[i-1]['controls']})
            assert_payload(geometry(row['actors']),row['pair_geometry']);assert not any(row['collisions'].values()) and all(v['intersection_area_m2']==0 for v in row['pair_geometry'].values())
            assert_payload(min(v['clearance_m'] for v in row['pair_geometry'].values()),row['footprint_clearance_m']);assert row['footprint_intersection_area_m2']==0.
            if i==len(rows)-1:
                drain=row['final_contact_drain'];assert drain['world_ticks_requested']==0 and drain['events']==row['collisions'] and not drain['condition_met'] and 0<=drain['elapsed_wall_s']<=p['collision_event_drain_timeout_s']+.1
        first=project_actor(rows[0]['actors']['ego'],origin,yaw,'ego','vehicle');last=project_actor(rows[-1]['actors']['ego'],origin,yaw,'ego','vehicle');progress=last.s_m-first.s_m
        assert progress>=p['minimum_ego_calibration_progress_m'] and math.dist(rows[0]['sensor_metadata']['rgb']['position_m'],rows[-1]['sensor_metadata']['rgb']['position_m'])>=p['minimum_ego_calibration_progress_m']
        visible=sum(r['observation']['visible'] for r in rows);assert visible==calls==summary['visible_frames']==summary['measurement_reader_calls'];assert summary['hidden_frames']==len(rows)-visible and summary['visibility_changes']==changes
        assert summary['collision'] is False and not any(summary['collision_events'].values()) and summary['peak_overlap_m2']==0. and summary['first_overlap_step'] is None
        assert_payload(min(r['footprint_clearance_m'] for r in rows),summary['minimum_clearance_m']);assert summary['ego_goal_time_s']==goals.ego_goal_time_s and summary['other_goal_time_s']==other_goal and summary['both_goals_time_s']==goals.both_goals_time_s
        early=[r for r in rows if r['time_s']<p['blink_start_s']];middle=[r for r in rows if p['blink_start_s']<=r['time_s']<p['blink_end_s']];late=[r for r in rows if r['time_s']>=p['blink_end_s']]
        early_visible=sum(r['observation']['visible'] for r in early);middle_hidden=sum(not r['observation']['visible'] for r in middle);late_visible=sum(r['observation']['visible'] for r in late)
        middle_moving=sum(not r['observation']['visible'] and r['observation']['valid_for_planning'] and r['observation']['sample'] is not None and math.hypot(r['observation']['sample']['v_s_mps'],r['observation']['sample']['v_lateral_mps'])>p['movement_threshold_mps'] for r in middle)
        requirements={'clear_early_all_visible':all(r['observation']['visible'] for r in early)} if case=='clear' else ({'static_early_hidden':len(early)-early_visible>=p['minimum_calibration_frames'],'static_late_visible':late_visible>=p['minimum_calibration_frames'],'static_cold_start':cold>0} if case=='static' else {'blink_early_visible':early_visible>=p['minimum_calibration_frames'],'blink_hidden_frames':middle_hidden>=p['blink_minimum_hidden_frames'],'blink_late_visible':late_visible>=p['minimum_calibration_frames'],'blink_hidden_motion':hidden_moving>=p['minimum_hidden_moving_frames']})
        if case=='blink':requirements['blink_hidden_motion']=middle_moving>=p['minimum_hidden_moving_frames']
        assert all(requirements.values())==summary['calibration_passed']
        if not args.diagnostic:assert all(requirements.values())
        assert summary['planning_calls']==0 and not (folder/'plans.jsonl').read_text('utf-8').strip() and (folder/'rgb.mp4').stat().st_size>0
        for entry in summary['occluder_settlements']:
            assert entry['speed_before_freeze_mps']<=p['maximum_settling_speed_mps']
            for row in rows:
                if row['occluder_present'] and row['frame']>entry['world_frame']:assert math.dist(row['actors']['occluder']['position_m'],entry['state']['position_m'])<1e-4
        if p.get('settling_records')=='per_initialization_frame_and_freeze_attempt':
            trace=read(folder/'occluder_settling_trace.json')
            assert len(trace)==(p['occluder_settle_frames'] if case=='static' else 0)
            for i,item in enumerate(trace):
                assert item['setup_step']==i and (i==0 or item['world_frame']==trace[i-1]['world_frame']+1)
                assert_payload(item['speed_mps'],math.sqrt(sum(v*v for v in item['state']['velocity_mps'])))
            attempts=read(folder/'occluder_freeze_attempts.json') if case!='clear' else []
            assert len(attempts)==len(summary['occluder_settlements'])
            for attempt,settled in zip(attempts,summary['occluder_settlements']):
                assert attempt['accepted'] and attempt['maximum_settling_speed_mps']==p['maximum_settling_speed_mps']
                assert attempt['speed_mps']<=p['maximum_settling_speed_mps']
                assert attempt['stage']==settled['stage'] and attempt['world_frame']==settled['world_frame']
                assert_payload(attempt['state'],settled['state'])
                assert_payload(attempt['speed_mps'],settled['speed_before_freeze_mps'])
        cleanup=read(folder/'cleanup_receipt.json');assert cleanup['status']=='passed' and cleanup['requested_world_tick'] is False and not cleanup['errors']
        if p.get('control_delivery')=='sync_batch':
            deliveries=read(folder/'setup_control_deliveries.json');assert len(deliveries)==(2 if case=='clear' else 3)
            for setup in deliveries:
                role=setup['stage'].removesuffix('_setup');assert role in known
                check_delivery(setup['receipt'],{role:known[role]})
        cases.append({'episode_id':summary['episode_id'],'case':case,'kind':kind,'seed':summary['seed'],'frames':len(rows),'visible_frames':visible,'hidden_frames':len(rows)-visible,'hidden_cached_moving_frames':hidden_moving,'blink_interval_hidden_frames':middle_hidden,'blink_interval_hidden_moving_frames':middle_moving,'visibility_requirements':requirements,'applied_control_mismatches':control_errors,'cold_start_frames':cold,'maximum_observation_age_s':maximum_age,'ego_progress_m':progress,'steps_sha256':sha(folder/'steps.jsonl')});all_rows[(kind,summary['seed'],case)]=rows
    pairs=[]
    for kind,seed,case in all_rows:
        if case=='clear':continue
        left=all_rows[(kind,seed,'clear')];right=all_rows[(kind,seed,case)];assert len(left)==len(right);errors={}
        for role in ['ego','crosser']:
            positions=[math.dist(a['actors'][role]['position_m'],b['actors'][role]['position_m']) for a,b in zip(left,right)];velocities=[math.dist(a['actors'][role]['velocity_mps'],b['actors'][role]['velocity_mps']) for a,b in zip(left,right)]
            ep=math.sqrt(sum(x*x for x in positions)/len(positions));ev=math.sqrt(sum(x*x for x in velocities)/len(velocities));matched=ep<=tol['paired_position_RMSE_limit_m'] and ev<=tol['paired_velocity_RMSE_limit_mps']
            if not args.diagnostic:assert matched
            errors[role]={'position_RMSE_m':ep,'velocity_RMSE_mps':ev,'matched':matched}
        pairs.append({'kind':kind,'seed':seed,'case_vs_clear':case,'actor_errors':errors})
    result={'run_id':run.name,'checks':{'status':'diagnosed_failed_run' if args.diagnostic else 'passed','episodes':len(cases),'frames':sum(c['frames'] for c in cases),'lossless_masks_and_lazy_reads':'passed','camera_mount_and_motion':'passed','cached_motion_and_age':'passed','scripted_physical_controls':'failed' if any(c['applied_control_mismatches'] for c in cases) else 'passed','matched_physical_trajectories':'passed' if all(e['matched'] for pair in pairs for e in pair['actor_errors'].values()) else 'failed','maximum_camera_mount_error_m':max_mount},'visibility_acceptance_passed':all(all(c['visibility_requirements'].values()) for c in cases),'run_stage':run_stage,'cases':cases,'paired_trajectories':pairs,'audit_design_sha256':sha(design_path),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(exist_ok=True,parents=True);(args.out/('moving_visibility_diagnosis.json' if args.diagnostic else 'moving_visibility_audit.json')).write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
