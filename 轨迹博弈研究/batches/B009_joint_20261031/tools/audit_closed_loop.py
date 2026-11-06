"""Audit simultaneous NPC decisions, physical controls, goals and paired interventions."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import itertools
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();run=args.run;out=args.out;out.mkdir(parents=True,exist_ok=True)
    root=Path(__file__).resolve().parents[3];sys.path[:0]=[str(run/'source'),str(root/'tools')]
    from verify_numbers import assert_payload
    import verify_numbers
    from physical_audit_support import verify_availability,verify_cleanup
    from shapely.geometry import MultiPoint
    import shapely
    from mixed_rules import MixedPolicy,parameters
    from ledger import Goals,snapshot_from_states
    from planning_bridge import Controller,validate_planning_protocol,encode
    from trajectory_game.response_rules import vehicle_control,target_heading_deg
    assert read(run/'status.json')['stage']=='passed';cfg=read(run/'config.json');protocol=cfg['baseline_protocol'];dt=cfg['simulation_dt_s']
    validate_planning_protocol(protocol,dt);assert protocol.get('mode')=='closed_loop' and not cfg['capture_inference_gpu']
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert not read(run/'runtime_versions.json')['model_inference']
    gpu=read(run/'renderer_gpu_attribution.json');assert gpu and all(p['gpu_uuid']==cfg['gpu_uuid'] for p in gpu)
    for name,digest in read(run/'source_sha256.json').items():assert sha(run/'source'/name)==digest
    pilot=read(run/'pilot_summary.json');expected=set(itertools.product(protocol['crossing_kinds'],protocol['seeds'],protocol['conditions'],protocol['methods']))
    assert len(pilot['episodes'])==pilot['completed']==pilot['expected']==protocol['expected_episodes']==len(expected)
    assert {(e['crossing_kind'],e['seed'],e['condition'],e['method']) for e in pilot['episodes']}==expected
    groups={};metrics=[];frames=0;maximum_applied_error=0.
    for summary in pilot['episodes']:
        folder=run/summary['episode_id'];assert read(folder/'summary.json')==summary
        initial=read(folder/'initial_state.json');settings=parameters(summary['crossing_kind'],summary['seed'])
        assert settings==initial['private_NPC_settings']==summary['private_NPC_settings']
        policy=MixedPolicy(summary['condition'],settings);goals=Goals(initial['protocol'],settings)
        controller=Controller(protocol['planning'],summary['method'],dt,protocol['prefix_duration_s'],protocol['prefix_target_speed_mps'])
        plans=lines(folder/'plans.jsonl');plan_by_step={p['step']:p for p in plans};assert len(plan_by_step)==len(plans);recomputed_plans=0
        rows=lines(folder/'steps.jsonl');assert len(rows)==summary['steps'];frames+=len(rows)
        roles=['ego','merger','crosser'];previous={r:[] for r in roles};started={r:None for r in ['merger','crosser']};guard=None
        mapping={a['id']:r for r,a in initial['actors'].items()};registered=read(folder/'collision_sensor_registration.json')
        assert set(registered)==set(roles) and all(registered[r]['actor_id']==initial['actors'][r]['id'] for r in roles)
        first_risk=None;wait={r:0. for r in roles}
        last_valid=None;last_valid_frame=None
        for i,row in enumerate(rows):
            terminal=row.get('terminal_without_actions',False)
            assert row['step']==i and abs(row['time_s']-i*dt)<1e-8
            assert row['action_applies_from_frame']==(None if terminal else row['frame']+1)
            if i:assert row['frame']==rows[i-1]['frame']+1
            verify_availability(row,initial)
            for role in roles:
                current=row['collisions'][role];assert current[:len(previous[role])]==previous[role]
                for event in current:
                    assert rows[0]['frame']<=event['frame']<=row['frame'] and event['other_role']==mapping.get(event['other_id'],'environment')
                previous[role]=current
            if i:
                applied=row['applied_controls_at_frame'];expected_applied={r:rows[i-1]['controls'][r] for r in applied}
                assert_payload(applied,expected_applied,absolute=1e-5)
                for role,commands in applied.items():
                    for key,value in commands.items():
                        old=expected_applied[role][key]
                        maximum_applied_error=max(maximum_applied_error,max(abs(a-b) for a,b in zip(value,old)) if isinstance(value,list) else abs(value-old))
            if len(row['actors'])==3:
                snap=snapshot_from_states(row['time_s'],row['actors'],initial['route_start'],initial['road_yaw_deg'],summary['crossing_kind'])
                assert_payload(asdict(snap),row['executed_snapshot']);last_valid=snap;last_valid_frame=row['frame'];goals.update(snap)
                polygons={r:MultiPoint([(v[0],v[1]) for v in row['actors'][r]['bounding_box_world_vertices_m']]).convex_hull for r in roles}
                pairs={}
                for a,b in itertools.combinations(roles,2):pairs[a+'_'+b]={'clearance_m':float(polygons[a].distance(polygons[b])),'intersection_area_m2':float(polygons[a].intersection(polygons[b]).area)}
                assert_payload(pairs,row['pair_geometry'])
                assert_payload(min(v['clearance_m'] for v in pairs.values()),row['footprint_clearance_m'])
                assert_payload(max(v['intersection_area_m2'] for v in pairs.values()),row['footprint_intersection_area_m2'])
            else:
                assert terminal and row['executed_snapshot'] is None and row['pair_geometry']=={} and row['footprint_clearance_m'] is None and row['footprint_intersection_area_m2'] is None
                goals.advance_unavailable(row['time_s'])
            assert row['last_valid_snapshot_frame']==last_valid_frame
            assert_payload(goals.record(),{k:row[k] for k in goals.record()})
            if goals.ready() and guard is None:guard=row['frame']
            assert row['completion_guard_frame']==guard
            if terminal:
                from trajectory_game.actor_lifecycle import contact_covers
                assert i==len(rows)-1 and any(previous.values()) and row['terminal_reason']=='collision'
                unavailable=set(row['missing_actor_roles'])|set(row['applied_control_read_errors'])
                assert not unavailable or contact_covers(unavailable,previous)
                assert row['controls']=={} and row['NPC_decisions'] is None and row['ego_target_speed_mps'] is None
                assert row['pair_geometry_complete']==(len(row['actors'])==3)
                assert_payload(asdict(last_valid),row['last_valid_executed_snapshot'])
            else:
                assert len(row['actors'])==3 and set(row['applied_controls_at_frame'])==set(roles)
                merger,crosser=policy.decide(snap);assert_payload({'merger':asdict(merger),'crosser':asdict(crosser)},row['NPC_decisions'])
                if started['merger'] is None and merger.mode=='merge':started['merger']=row['time_s']
                if started['crosser'] is None and crosser.committed:started['crosser']=row['time_s']
                if goals.exit_time is None:
                    target,expected_plan,phase=controller.advance(snap,i,row['frame'])
                    if expected_plan is None:assert i not in plan_by_step
                    else:
                        saved=plan_by_step[i];assert math.isfinite(saved['wall_duration_s']) and saved['wall_duration_s']>0
                        assert_payload(encode({k:v for k,v in expected_plan.items() if k!='wall_duration_s'}),{k:v for k,v in saved.items() if k!='wall_duration_s'})
                        recomputed_plans+=1
                else:target=0.;phase='exit';assert i not in plan_by_step
                assert row['planning_phase']==phase and row['planner_plan_step']==controller.plan_step and row['planner_plan_frame']==controller.plan_frame
                expected_commands={}
                for role,speed,desired_y,lookahead in [('ego',target,0.,6.),('merger',merger.target_speed_mps,merger.target_lateral_m,5.)]:
                    a=snap.actor(role);heading=target_heading_deg(a.s_m,a.lateral_m,a.s_m+lookahead,desired_y,initial['road_yaw_deg'])
                    expected_commands[role]=vehicle_control(a.speed_mps,speed,row['actors'][role]['rotation_deg'][2],heading)
                if goals.exit_time is not None:target=0.;expected_commands['ego']={'steer':0.,'throttle':0.,'brake':1.}
                if summary['crossing_kind']=='pedestrian':
                    angle=math.radians(initial['road_yaw_deg']);expected_commands['crosser']={'speed':crosser.target_speed_mps,'direction':[math.sin(angle),-math.cos(angle),0.]}
                else:expected_commands['crosser']=vehicle_control(snap.actor('crosser').speed_mps,crosser.target_speed_mps,row['actors']['crosser']['rotation_deg'][2],initial['road_yaw_deg']-90.)
                assert_payload(expected_commands,row['controls'],absolute=1e-6);assert_payload(target,row['ego_target_speed_mps'])
            overlap=row['footprint_intersection_area_m2']
            if first_risk is None and ((overlap is not None and overlap>0) or any(previous.values())):first_risk=i
            if first_risk is None:
                for role in roles:
                    if goals.times[role] is None and snap.actor(role).speed_mps<.2:wait[role]+=dt
        assert_payload(goals.record(),{k:summary[k] for k in goals.record()})
        assert previous==summary['collision_events'] and bool(any(previous.values()))==summary['collision']
        assert (summary['status']=='collision')==summary['collision']
        if summary['status']=='completed':assert goals.ready() and guard is not None and rows[-1]['frame']>guard and not summary['collision']
        assert_payload(min(r['footprint_clearance_m'] for r in rows if r['footprint_clearance_m'] is not None),summary['min_footprint_clearance_m'])
        assert_payload(max(r['footprint_intersection_area_m2'] for r in rows if r['footprint_intersection_area_m2'] is not None),summary['peak_footprint_intersection_area_m2'])
        first_overlap=next((r['step'] for r in rows if r['footprint_intersection_area_m2'] is not None and r['footprint_intersection_area_m2']>0),None)
        assert summary['first_footprint_overlap_step']==first_overlap
        for name in ['front.mp4','top.mp4']:assert (folder/name).stat().st_size>0
        verify_cleanup(read(folder/'cleanup_receipt.json'))
        assert summary['terminal_actor_availability']==rows[-1]['actor_availability'] and summary['final_valid_snapshot_frame']==last_valid_frame
        assert_payload(asdict(last_valid),summary['final_valid_executed_snapshot'])
        assert_payload(rows[-1]['executed_snapshot'],summary['final_executed_snapshot'])
        assert recomputed_plans==len(plans)==summary['planning_calls']
        assert_payload(sum(p['wall_duration_s'] for p in plans)/len(plans),summary['planning_mean_wall_s'])
        assert_payload(max(p['wall_duration_s'] for p in plans),summary['planning_max_wall_s'])
        metric={k:summary[k] for k in ['episode_id','crossing_kind','seed','condition','method','status','goal_times_s','all_goals_time_s','collision','post_completion_observed_s']}
        metric.update(planning_calls=len(plans),planning_mean_wall_s=summary['planning_mean_wall_s'],planning_max_wall_s=summary['planning_max_wall_s'],plans_sha256=sha(folder/'plans.jsonl'),NPC_start_times_s=started,pre_risk_waiting_s=wait,first_risk_time_s=rows[first_risk]['time_s'] if first_risk is not None else None,
            final_progress={a.role:{'s_m':a.s_m,'lateral_m':a.lateral_m} for a in last_valid.actors},final_progress_frame=last_valid_frame,steps_sha256=sha(folder/'steps.jsonl'))
        metrics.append(metric);groups.setdefault((summary['crossing_kind'],summary['seed'],summary['condition']),{})[summary['method']]={'initial':initial,'rows':rows,'metric':metric}
    comparisons=[]
    for key,methods in sorted(groups.items()):
        assert set(methods)==set(protocol['methods']);baseline=methods[protocol['methods'][0]];prefix_count=round(protocol['prefix_duration_s']/dt)
        for method,entry in methods.items():
            if method==protocol['methods'][0]:continue
            assert entry['initial']['protocol']==baseline['initial']['protocol'] and entry['initial']['private_NPC_settings']==baseline['initial']['private_NPC_settings']
            deviations={'position_m':0.,'velocity_mps':0.,'yaw_deg':0.}
            for role in ['ego','merger','crosser']:
                a,b=baseline['initial']['actors'][role],entry['initial']['actors'][role]
                assert math.dist(a['position_m'],b['position_m'])<.01 and math.dist(a['velocity_mps'],b['velocity_mps'])<.01
            for i in range(prefix_count+1):
                a,b=baseline['rows'][i],entry['rows'][i];assert a['step']==b['step']==i
                if i<prefix_count:
                    assert a['ego_target_speed_mps']==b['ego_target_speed_mps']==protocol['prefix_target_speed_mps']
                    assert_payload(a['controls'],b['controls'],absolute=1e-5)
                for role in ['ego','merger','crosser']:
                    x,y=a['actors'][role],b['actors'][role]
                    deviations['position_m']=max(deviations['position_m'],math.dist(x['position_m'],y['position_m']))
                    deviations['velocity_mps']=max(deviations['velocity_mps'],math.dist(x['velocity_mps'],y['velocity_mps']))
                    deviations['yaw_deg']=max(deviations['yaw_deg'],abs((x['rotation_deg'][2]-y['rotation_deg'][2]+180)%360-180))
            assert deviations['position_m']<=protocol['matching']['position_tolerance_m'] and deviations['velocity_mps']<=protocol['matching']['velocity_tolerance_mps'] and deviations['yaw_deg']<=protocol['matching']['yaw_tolerance_deg']
            x,y=baseline['metric'],entry['metric']
            comparisons.append({'crossing_kind':key[0],'seed':key[1],'condition':key[2],'baseline_method':protocol['methods'][0],'method':method,'matched_prefix_control_frames':prefix_count,'maximum_prefix_and_handoff_deviation':deviations,
                'NPC_start_differences_s':{r:y['NPC_start_times_s'][r]-x['NPC_start_times_s'][r] if x['NPC_start_times_s'][r] is not None and y['NPC_start_times_s'][r] is not None else None for r in ['merger','crosser']},
                'all_goal_time_difference_s':y['all_goals_time_s']-x['all_goals_time_s'] if x['status']==y['status']=='completed' else None})
    result={'run_id':run.name,'checks':{'status':'passed','episodes':len(metrics),'frames':frames,'matched_method_groups':len(groups),'full_candidate_plans_recomputed':sum(m['planning_calls'] for m in metrics),
        'same_snapshot_NPC_reconstruction':'passed','shared_candidates_and_prediction_costs':'passed','common_prefix_and_handoff':'passed','applied_control_reconstruction':'passed','maximum_applied_control_error':maximum_applied_error,
        'all_three_pair_geometries_recomputed':'passed','all_goals_and_safety_tail':'passed','event_roles_and_frames':'passed','terminal_actor_availability_and_historical_state':'passed'},
        'episodes':metrics,'comparisons':comparisons,'analysis_script_sha256':sha(Path(__file__)),
        'lifecycle_verification_sha256':sha(Path(__file__).with_name('physical_audit_support.py')),'numeric_verification_sha256':sha(Path(verify_numbers.__file__)),'shapely_version':shapely.__version__}
    (out/'closed_loop_audit.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
