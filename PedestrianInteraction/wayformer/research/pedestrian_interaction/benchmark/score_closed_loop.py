"""Independent executed-motion score and trace audit for frozen B110 runs.

The private actor is loaded only for evaluator-side unobstructed references.
No forecasts or policies are fitted, and original logs are never modified.
"""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import sys
import time

metric=None


def sha(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()


def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False)


def load(path,name):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec);sys.modules[name]=module
    spec.loader.exec_module(module)
    return module


def same_state(a,b,tolerance=1e-7):
    return max(abs(a[k]-b[k]) for k in ('x','speed','acceleration'))<=tolerance


def xy_at(segment,t):
    a,b=segment['begin_s'],segment['end_s']
    q=min(1.,max(0.,(t-a)/(b-a))) if b>a else 0.
    return tuple(x+(y-x)*q for x,y in zip(segment['start_xy_m'],segment['end_xy_m']))


def goal_on_ped_segment(segment,goal):
    a,b=segment['start_xy_m'],segment['end_xy_m']
    length=math.dist(a,b)
    if math.dist(a,goal)<=1e-7:return segment['begin_s']
    if length and math.dist(b,goal)<=1e-7:
        return segment['begin_s']+(segment['end_s']-segment['begin_s'])*math.dist(a,goal)/length
    return None


def free_pedestrian(start,world_source,engine,geometry,common):
    world=world_source.World(start['spec'],engine,geometry,common)
    no_vehicle=dict(ego_visible_now=False,visible_vehicle_history=[])
    for k in range(20):world.actor_tick((-2000000+k*100000)/1e6,.1,no_vehicle)
    initial=world.xy();actual=start['spec']['actors'][0]['position_m']
    if math.dist([initial.x,initial.y],actual)>1e-7:
        raise ValueError('No-vehicle reference failed formal pedestrian anchor')
    if world.actor.phase!=start['private_actor']['phase']:
        raise ValueError('No-vehicle reference failed formal pedestrian phase')
    if world.standing:
        return dict(completion_s=0.,status='remain_outside',segments=[],vehicle_removed=True,
                    initial_xy_m=[initial.x,initial.y],private_policy_evaluator_only=True)
    goal=start['goals']['pedestrian']['goal_xy_m'];records=[]
    for k in range(1200):
        parts=world.actor_tick(k*.1,.1,no_vehicle)
        for s in parts:
            records.append(dict(time_s=k*.1,**s))
            reached=goal_on_ped_segment(s,goal)
            if reached is not None:
                return dict(completion_s=k*.1+reached,status='complete',segments=records,
                    vehicle_removed=True,initial_xy_m=[initial.x,initial.y],
                    private_policy_evaluator_only=True,commit_s=world.actor.commit_s,
                    exogenous_wait_and_pause_preserved=True)
    return dict(completion_s=None,status='reference_did_not_complete',segments=records,
                vehicle_removed=True,private_policy_evaluator_only=True)


def covered(parts,begin_key,end_key,dt):
    spans=sorted((p[begin_key],p[end_key]) for p in parts if p[end_key]-p[begin_key]>1e-10)
    return bool(spans) and abs(spans[0][0])<1e-7 and abs(spans[-1][1]-dt)<1e-7 and all(abs(a[1]-b[0])<1e-7 for a,b in zip(spans,spans[1:]))


def score_motion(start,ticks,ending,deps,world_source,protocol):
    engine,rolling,geometry,common=deps
    world=world_source.World(start['spec'],engine,geometry,common)
    limits=dict(protocol['constraints'],maximum_speed_mps=4.)
    state=engine.Vehicle(**start['formal_initial'])
    free_ego=metric.free_ego_reference(engine,rolling,state,world.goal,4.,limits)
    free_ped=free_pedestrian(start,world_source,engine,geometry,common)
    if free_ped['completion_s'] is None:raise ValueError('Cannot score delay against unavailable pedestrian reference')
    goal=start['goals']['pedestrian']['goal_xy_m']
    ego_done=0. if state.x>=world.goal else None
    ped_done=0. if world.standing else None
    errors=Counter();lower=upper=math.inf;unknown=contacts=pieces=0
    braking=emergency_duration=stationary_duration=0.
    margins=[];contact_intervals=[];last_ego=None;last_ped=None
    motion_digest=hashlib.sha256();clearance_by_tick=[]
    for index,row in enumerate(ticks):
        if row['tick']!=index or row['time_us']!=index*100000:errors['truth_clock']+=1
        t=row['time_us']/1e6
        if last_ego is not None and not same_state(last_ego,row['ego_start']):errors['ego_discontinuity']+=1
        if last_ped is not None and math.dist(last_ped,row['pedestrian_start_xy_m'])>1e-7:errors['pedestrian_discontinuity']+=1
        ego_parts=row['ego_segments'];ped_parts=row['pedestrian_segments']
        coverage=[dict(begin_s=p['offset_start_s'],end_s=p['offset_start_s']+p['duration_s']) for p in ego_parts]
        if not covered(coverage,'begin_s','end_s',.1):errors['ego_segment_coverage']+=1
        if not covered(ped_parts,'begin_s','end_s',.1):errors['pedestrian_segment_coverage']+=1
        for part in ego_parts:
            a=engine.Vehicle(**part['start']);d=part['duration_s'];j=part['jerk_mps3'];b=a.advance(d,j)
            if not same_state(vars(b),part['end']):errors['ego_segment_integration']+=1
            for key in metric.dynamics_bounds(a,d,j,limits):errors[key]+=1
            # These scenes declare a straight corridor. Test the full body.
            if a.x-2.45<-1e-7 or b.x+2.45>world.route.s[-1]+1e-7 or 1.>start['spec']['road']['straight_lane_half_width_m']+1e-7:
                errors['road_footprint']+=1
            braking+=metric.negative_acceleration_integral(a.acceleration,b.acceleration,d)
            a0,a1=a.acceleration,b.acceleration;threshold=-.8*limits['max_deceleration_mps2']
            if a0<=threshold and a1<=threshold:emergency_duration+=d
            elif (a0-threshold)*(a1-threshold)<0:
                fraction=(threshold-a0)/(a1-a0)
                emergency_duration+=d*(fraction if a0<threshold else 1-fraction)
            if max(abs(a.speed),abs(b.speed))<=.05:stationary_duration+=d
            if ego_done is None and a.x<world.goal<=b.x:
                ego_done=t+part['offset_start_s']+metric._root_station(a,j,world.goal,d)
        if ped_done is None:
            for part in ped_parts:
                p=goal_on_ped_segment(part,goal)
                if p is not None:ped_done=t+p;break
        cuts=sorted(set([0.,.1,*[p['offset_start_s'] for p in ego_parts],
             *[p['offset_start_s']+p['duration_s'] for p in ego_parts],
             *[p['begin_s'] for p in ped_parts],*[p['end_s'] for p in ped_parts]]))
        cuts=[min(.1,max(0.,v)) for v in cuts if -1e-8<=v<=.1+1e-8]
        tick_low=tick_high=math.inf
        for left,right in zip(cuts,cuts[1:]):
            if right-left<=1e-10:continue
            mid=(left+right)/2
            ep=next((p for p in ego_parts if p['offset_start_s']-1e-9<=mid<=p['offset_start_s']+p['duration_s']+1e-9),None)
            pp=next((p for p in ped_parts if p['begin_s']-1e-9<=mid<=p['end_s']+1e-9),None)
            if ep is None or pp is None:unknown+=1;continue
            state=engine.Vehicle(**ep['start']).advance(left-ep['offset_start_s'],ep['jerk_mps3'])
            result=metric.swept_constant_jerk(engine,geometry,world.route,state,right-left,ep['jerk_mps3'],
                 xy_at(pp,left),xy_at(pp,right),world.scene.footprint)
            pieces+=result['pieces']
            if result['lower_m'] is not None:
                tick_low=min(tick_low,result['lower_m']);tick_high=min(tick_high,result['upper_m'])
            if result['collision'] is None:unknown+=1
            if result['collision'] is True:
                contacts+=1;contact_intervals.append([t+left,t+right])
        lower=min(lower,tick_low);upper=min(upper,tick_high)
        clearance_by_tick.append(dict(tick=index,time_s=t,lower_m=None if math.isinf(tick_low) else tick_low,upper_m=None if math.isinf(tick_high) else tick_high))
        m=metric.braking_margin(engine,rolling,engine.Vehicle(**row['ego_start']),world.conflict-2.45-.35-.5,limits)
        margins.append(dict(time_s=t,**m))
        motion_digest.update(canonical({k:row[k] for k in ('time_us','ego_start','ego_end','ego_segments','pedestrian_start_xy_m','pedestrian_end_xy_m')}).encode())
        last_ego,last_ped=row['ego_end'],row['pedestrian_end_xy_m']
    end_time=len(ticks)*.1;failure=ending['exit_reason'] not in ('both_complete','timeout')
    ego=metric.completion_record(ego_done,free_ego['completion_s'],end_time,20.,terminal_failure=failure)
    ped=metric.completion_record(ped_done,free_ped['completion_s'],end_time,20.,already_complete=world.standing,terminal_failure=failure)
    collision=True if contacts else None if unknown else False
    completed=ego['completed'] and ped['completed']
    actual_constraints_pass=not errors and collision is False
    applicable_no_conflict=start['spec']['actors'][0]['private_policy'] in ('keep_waiting','continue_parallel','walk_parallel_outside_route','stand_outside_route')
    before_conflict=[m['value_m'] for m in margins if m['value_m'] is not None and m['value_m']>=0]
    result=dict(run_id=start['run_id'],scenario_id=start['scenario_id'],family=start['family'],method=start['method'],
        seed=start['seed'],exit_reason=ending['exit_reason'],executed_ticks=len(ticks),end_time_s=end_time,
        collision=collision,contact_subintervals=contacts,unknown_geometry_intervals=unknown,
        minimum_clearance_lower_m=None if math.isinf(lower) else lower,minimum_clearance_upper_m=None if math.isinf(upper) else upper,
        swept_leaf_intervals=pieces,contact_intervals_s=contact_intervals,actual_constraint_errors=dict(errors),
        constraint_violation=bool(errors),checked_physical_and_clock_constraints_pass=actual_constraints_pass,
        right_of_way=dict(status='unknown',reason='B099 requires right_of_way; B110 v2/v3 provides a descriptive string but no frozen executable priority predicate'),
        physical_both_completed=completed,contact_free_physical_both_completed=completed and actual_constraints_pass,
        legal_both_completed=None,ego=ego,pedestrian=ped,
        both_delay_s=ego['delay_s']+ped['delay_s'] if completed else None,
        both_delay_lower_bound_s=ego['delay_lower_bound_s']+ped['delay_lower_bound_s'],
        timeout=ending['exit_reason']=='timeout',fallback_count=ending['fallback_count'],
        braking_integral_mps=braking,free_braking_integral_mps=free_ego['braking_integral_mps'],
        unnecessary_braking=dict(applicable=applicable_no_conflict,value_mps=max(0.,braking-free_ego['braking_integral_mps']) if applicable_no_conflict else None),
        emergency_deceleration_duration_s=emergency_duration,stationary_duration_s=stationary_duration,
        motion_sha256=motion_digest.hexdigest(),warmup_sha256=start['warmup_sha256'],
        reported_nominal_ego_free_s=start['goals']['ego']['free_time_s'],
        reported_nominal_ped_free_s=start['goals']['pedestrian']['free_time_s'])
    return result,dict(ego=free_ego,pedestrian=free_ped),dict(clearance=clearance_by_tick,braking_margin=margins)


def recursive_keys(value):
    if isinstance(value,dict):
        for key,v in value.items():yield key;yield from recursive_keys(v)
    elif isinstance(value,list):
        for v in value:yield from recursive_keys(v)


def audit_trace(start,ticks,decisions,deps,world_source,protocol,coefficients):
    engine,rolling,geometry,common=deps;world=world_source.World(start['spec'],engine,geometry,common)
    errors=Counter();notes=Counter();cycles=[];predtime=[];candidate_counts=Counter();cost_checks=0
    rejected_execution=[];public_checks=actor_view_checks=0;recover_anchors=[]
    truth_by_time={r['time_us']:r for r in ticks}
    warmup={r['time_us']:r for r in start['warmup']}
    all_before={**warmup,**truth_by_time}
    expected_decisions=list(range(0,len(ticks),5))
    if [d['tick'] for d in decisions]!=expected_decisions:errors['decision_clock_or_missing']+=1
    forbidden={'private_policy','private_actor','private_wait_s','private_pause_s','private_nominal_speed_mps','future_actor_path','private_phase','goal_xy_m','goals','actor_progress_m'}
    for d in decisions:
        now=d['time_us'];obs=d['observation'];fc=d['forecast'];frames=obs['frames'];timing=d['timing_ns']
        if obs['cutoff_us']!=now or obs['scene']!=start['scenario_id']:errors['observation_cutoff_or_identity']+=1
        if len(frames)!=21 or [f['time_us'] for f in frames]!=list(range(now-2000000,now+1,100000)):errors['history_clock']+=1
        if forbidden.intersection(recursive_keys(obs)):errors['private_fields_in_observation']+=1
        for frame in frames:
            ref=all_before.get(frame['time_us'])
            if ref is None:errors['observation_without_executed_provenance']+=1;continue
            ep=world.route.pose(ref['ego_start']['x']);pp=ref.get('pedestrian_start_xy_m')
            if pp is None:pp=ref['pedestrian_segments'][0]['start_xy_m']
            for actor in frame['actors']:
                public_checks+=1;expected=[ep.x,ep.y] if actor['track_id']==-1 else pp
                if not actor['measurement_valid'] or not actor['visible_to_ego'] or math.dist(actor['xy_m'],expected)>1e-7:
                    errors['observation_provenance_or_visibility']+=1
        if fc['input_obs_ref']!=obs['observation_ref'] or fc['available_at_us']>d['effective_at_us']:errors['forecast_causality']+=1
        if fc['time_us']!=[now+i*100000 for i in range(51)]:errors['forecast_clock']+=1
        evidence=fc['evidence']
        if evidence.get('request_sha256')!=hashlib.sha256(canonical(obs).encode()).hexdigest():errors['request_sha']+=1
        if evidence.get('future_label_reads')!=0 or evidence.get('optimizer_steps')!=0:errors['forecast_label_or_training_access']+=1
        if evidence.get('field_budget')!='full_visible_context':errors['field_budget']+=1
        if fc['status']=='available':
            weights=fc['probabilities'];paths=fc['paths_world_m']
            if len(weights)!=len(paths) or abs(sum(weights)-1.)>1e-5 or min(weights)<0:errors['forecast_probability']+=1
            if any(len(p)!=51 or any(not all(math.isfinite(x) for x in q) for q in p) for p in paths):errors['forecast_finiteness_or_shape']+=1
        else:notes['forecast_unavailable']+=1
        candidates=d['candidates'];candidate_counts.update(c['candidate_id'] for c in candidates)
        chosen=next(c for c in candidates if c['candidate_id']==d['selected'])
        if not chosen.get('eligible'):
            rejected_execution.append(dict(time_us=now,candidate_id=d['selected'],fallback=d['fallback'],rejection_reasons=chosen.get('rejection_reasons')))
            if not d['fallback']:errors['ineligible_without_fallback']+=1
        if d['selected_execution_prefix']!=chosen['states'][1:6]:errors['logged_execution_prefix']+=1
        legal=[c for c in candidates if c.get('eligible')]
        if legal and d['selected']!=min(legal,key=lambda c:c['cost'])['candidate_id']:errors['selection_not_minimum_cost']+=1
        for c in candidates:
            if 'states' not in c:
                if c.get('eligible') or not c.get('rejection_reasons'):errors['unavailable_candidate_trace']+=1
                continue
            if c['time_us']!=fc['time_us']:errors['candidate_clock']+=1
            if not same_state(c['states'][0],truth_by_time[now]['ego_start']):errors['candidate_initial_state']+=1
            computed=world_source.interval_states(engine,engine.Vehicle(**c['states'][0]),c['controls'],0.,5.)
            for p in computed:
                if metric.dynamics_bounds(p['start'],p['duration_s'],p['jerk_mps3'],dict(protocol['constraints'],maximum_speed_mps=4.)):
                    errors['candidate_dynamic_limit']+=1
            for k in range(1,51):
                parts=world_source.interval_states(engine,engine.Vehicle(**c['states'][0]),c['controls'],(k-1)*.1,k*.1)
                if not same_state(vars(parts[-1]['end']),c['states'][k]):errors['candidate_control_state_alignment']+=1
            if c.get('risk_threshold')!=0.:errors['risk_threshold']+=1
            if c.get('cost') is not None:
                reconstructed=sum(coefficients[k]*v for k,v in c['cost_components'].items());cost_checks+=1
                if abs(reconstructed-c['cost'])>1e-7*max(1.,abs(c['cost'])):errors['cost_arithmetic']+=1
            backup=c.get('backup',{})
            if backup.get('safe_certificate'):
                if backup.get('certificate_kind')!='model_conditional_backup' or backup.get('unknown_tail') or backup.get('stopping_end_s',math.inf)>backup.get('forecast_support_end_s',-math.inf)+1e-7:
                    errors['backup_unknown_tail_or_scope']+=1
                if backup.get('checked_from_offset_s')!=.5 or backup.get('checked_until_offset_s')!=5.:
                    errors['backup_absolute_support']+=1
                term=backup.get('terminal_state',{})
                if abs(term.get('speed',1.))>1e-6 or abs(term.get('acceleration',1.))>1e-6:errors['backup_terminal_not_rest']+=1
                if backup.get('model_backup_contact_probability')!=0. or not backup.get('route_supported_through_stop'):errors['backup_admission']+=1
            if c.get('eligible') and (c.get('predicted_contact_probability')!=0. or not backup.get('safe_certificate')):errors['eligible_safety_filter']+=1
        keys=['observation_build_start_ns','prediction_start_ns','menu_start_ns','scoring_start_ns','filter_start_ns','dispatch_end_ns']
        times=[timing[k] for k in keys]
        if any(b<a for a,b in zip(times,times[1:])):errors['wall_clock_monotonicity']+=1
        cycle=(times[-1]-times[0])/1e6;prediction=(times[2]-times[1])/1e6
        cycles.append(cycle);predtime.append(prediction)
        if d['issued_at_us']!=now or d['effective_at_us']!=now or d['delay_us']!=0 or d['delay_queue']:errors['control_delay_contract']+=1
        gate=d['recovery_gate']
        if gate.get('recovery_allowed') or gate.get('outside_cue',{}).get('outside'):recover_anchors.append(now/1e6)
        for k in range(d['tick'],min(d['tick']+5,len(ticks))):
            row=ticks[k];offset=k-d['tick']
            if row['proposal_id']!=d['proposal_id'] or row['selected']!=d['selected']:errors['execution_link']+=1
            if not same_state(row['ego_end'],chosen['states'][offset+1]):errors['executed_state_differs_from_selected']+=1
    for row in ticks:
        view=row['pedestrian_public_view'];now=row['time_us']
        if view['actual_cutoff_us']!=now:errors['pedestrian_observation_cutoff']+=1
        for h in view['visible_vehicle_history']:
            actor_view_checks+=1
            if h['time_us']>now or h['time_us'] not in all_before:errors['pedestrian_future_or_missing_provenance']+=1;continue
            state=all_before[h['time_us']]['ego_start']
            if abs(h['station_m']-state['x'])>1e-7 or abs(h['speed_mps']-state['speed'])>1e-7:errors['pedestrian_executed_vehicle_provenance']+=1
    # Recovery remains censored when legal cruising speed never returns.
    reaction=next((r['time_us']/1e6 for r in ticks if min(r['ego_start']['acceleration'],r['ego_end']['acceleration'])<=-.5),None)
    anchor=next((t for t in recover_anchors if reaction is not None and t>=reaction),None)
    recovery=None
    if anchor is not None:
        for i,row in enumerate(ticks):
            if row['time_us']/1e6<anchor:continue
            if i+3<=len(ticks) and all(min(r['ego_start']['speed'],r['ego_end']['speed'])>=3.8-1e-7 for r in ticks[i:i+3]):
                recovery=row['time_us']/1e6-anchor;break
    def lat(values):return dict(count=len(values),p50_ms=metric.percentile(values,.5),p95_ms=metric.percentile(values,.95),max_ms=max(values,default=None),deadline_ms=500.,deadline_misses=sum(v>500. for v in values))
    return dict(status='PASS' if not errors else 'FAIL',errors=dict(errors),notes=dict(notes),decisions=len(decisions),
        observation_actor_provenance_checks=public_checks,pedestrian_executed_history_checks=actor_view_checks,
        cost_checks=cost_checks,candidate_occurrences=dict(candidate_counts),selected_rejected_fallbacks=rejected_execution,
        control_cycle=lat(cycles),prediction=lat(predtime),
        latency_scope='timed observation-build through dispatch; synchronous inference and scoring; logger serialization and simulator advance outside timed cycle; startup separate',
        recovery=dict(first_braking_observed_s=reaction,first_public_clear_after_braking_s=anchor,
            recovery_duration_s=recovery,censored=anchor is not None and recovery is None),
        used_fields=sorted(set(tuple(d['forecast']['evidence'].get('used_fields',[])) for d in decisions)),
        available_budget='full_visible_context',semantic_priority_status='unknown')


def compare_pairs(all_rows,all_ticks,all_decisions,starts):
    grouped=defaultdict(list)
    for row in all_rows:grouped[row['scenario_id']].append(row)
    result=[]
    for scene,rows in sorted(grouped.items()):
        for i,a in enumerate(rows):
            for b in rows[i+1:]:
                at,bt=all_ticks[a['run_id']],all_ticks[b['run_id']]
                ad,bd=all_decisions[a['run_id']],all_decisions[b['run_id']]
                divergence=next((x['time_us']/1e6 for x,y in zip(at,bt) if not same_state(x['ego_end'],y['ego_end'])),None)
                public_div=None;prediction_div=None;selected_div=None
                for x,y in zip(ad,bd):
                    ox={k:v for k,v in x['observation'].items() if k!='observation_ref'}
                    oy={k:v for k,v in y['observation'].items() if k!='observation_ref'}
                    if public_div is None and ox!=oy:public_div=x['time_us']/1e6
                    if prediction_div is None and x['forecast']['paths_world_m']!=y['forecast']['paths_world_m']:prediction_div=x['time_us']/1e6
                    if selected_div is None and x['selected']!=y['selected']:selected_div=x['time_us']/1e6
                sa,sb=starts[a['run_id']],starts[b['run_id']]
                result.append(dict(scenario_id=scene,methods=[a['method'],b['method']],
                    same_spec=sa['spec']==sb['spec'],same_seed=a['seed']==b['seed'],same_warmup=a['warmup_sha256']==b['warmup_sha256'],
                    first_ego_motion_divergence_interval_start_s=divergence,
                    identical_executed_ego_and_pedestrian_motion=a['motion_sha256']==b['motion_sha256'],
                    first_observation_divergence_s=public_div,first_prediction_divergence_s=prediction_div,
                    first_selected_name_divergence_s=selected_div))
    return result


def summarize(rows):
    complete=[r for r in rows if r['contact_free_physical_both_completed']]
    return dict(episodes=len(rows),actual_contacts=sum(r['collision'] is True for r in rows),
        unknown_collision=sum(r['collision'] is None for r in rows),physical_constraint_violations=sum(r['constraint_violation'] for r in rows),
        contact_free_physical_both_completed=len(complete),physical_both_completion_rate=len(complete)/len(rows),
        legal_both_completed=None,priority_unknown_episodes=len(rows),timeouts=sum(r['timeout'] for r in rows),
        fallback_decisions=sum(r['fallback_count'] for r in rows),
        successful_ego_delay_mean_s=sum(r['ego']['delay_s'] for r in complete)/len(complete) if complete else None,
        successful_ped_delay_mean_s=sum(r['pedestrian']['delay_s'] for r in complete)/len(complete) if complete else None,
        successful_both_delay_mean_s=sum(r['both_delay_s'] for r in complete)/len(complete) if complete else None,
        successful_both_delay_p95_s=metric.percentile([r['both_delay_s'] for r in complete],.95),
        all_episode_delay_lower_bound_mean_s=sum(r['both_delay_lower_bound_s'] for r in rows)/len(rows),
        min_actual_clearance_lower_m=min(r['minimum_clearance_lower_m'] for r in rows),
        min_actual_clearance_upper_m=min(r['minimum_clearance_upper_m'] for r in rows))


def main(args):
    global metric
    metric=load(args.metrics_source,'b112_explicit_score_metrics')
    began=time.time();root=args.project;out=args.output
    out.mkdir(parents=True,exist_ok=False)
    (out/'status.json').write_text(json.dumps(dict(state='RUNNING',pid=os.getpid(),nice=os.getpriority(os.PRIO_PROCESS,0),cpu_threads=1,gpu=[])))
    modules,reuse=metric.load_reused(root);engine=modules['engine'];rolling=modules['rolling'];geometry=modules['route_geometry']
    registry=json.loads((root/'batches/B097_pilot_closed_loop_response/protocol_v1.json').read_text())['sources']
    def frozen(key):
        p=root/registry[key]['path']
        if sha(p)!=registry[key]['sha256']:raise ValueError('Source drift: '+key)
        return json.loads(p.read_text())
    common=engine.shared_parameters(frozen('fixed_design'),frozen('cost'),frozen('fixed_protocol'))
    coefficients=frozen('cost')['planning_cost']
    source=args.world_source
    if sha(source)!=args.world_source_sha256:raise ValueError('World source drift')
    world_source=load(source,'b112_frozen_world')
    protocol=json.loads(args.protocol.read_text())
    if (protocol['step_us'],protocol['replan_ticks'],protocol['history_points'],protocol['forecast_steps'],protocol['timeout_s'])!=(100000,5,21,50,20.):
        raise ValueError('Scorer clock differs from the frozen B112 contract')
    specs={s['scenario_id']:s for s in protocol['scenarios']}
    rows=[];starts={};all_ticks={};all_decisions={};source_receipts=[]
    deps=engine,rolling,geometry,common
    for run in args.runs:
        source_receipts.append(dict(path=str(run),files={p.name:dict(bytes=p.stat().st_size,mtime_ns=p.stat().st_mtime_ns,sha256=sha(p)) for p in [run/'decision_trace.jsonl',run/'evaluation_truth.jsonl',run/'receipt.json']}))
        groups=defaultdict(lambda:dict(ticks=[],decisions=[]))
        with (run/'evaluation_truth.jsonl').open() as f:
            for line in f:
                r=json.loads(line);g=groups[r['run_id']]
                if r['event']=='tick':g['ticks'].append(r)
                else:g[r['event']]=r
        with (run/'decision_trace.jsonl').open() as f:
            for line in f:
                r=json.loads(line);groups[r['run_id']]['decisions'].append(r)
        receipt=json.loads((run/'receipt.json').read_text())
        if receipt['protocol_sha256']!=sha(args.protocol):raise ValueError('Run protocol differs from the score protocol')
        if len(groups)!=len(receipt['results']):raise ValueError('Registered result dropped')
        for run_id,g in groups.items():
            if run_id in starts:raise ValueError('Duplicate episode across input runs')
            if g['run_start']['spec']!=specs[g['run_start']['scenario_id']]:raise ValueError('Run scene differs from frozen protocol')
            row,reference,details=score_motion(g['run_start'],g['ticks'],g['run_end'],deps,world_source,protocol)
            row['trace_audit']=audit_trace(g['run_start'],g['ticks'],g['decisions'],deps,world_source,protocol,coefficients)
            rows.append(row);starts[run_id]=g['run_start'];all_ticks[run_id]=g['ticks'];all_decisions[run_id]=g['decisions']
            dest=out/'episodes'/run_id;dest.mkdir(parents=True)
            for name,value in [('score.json',row),('free_reference.json',reference),('motion_details.json',details)]:
                (dest/name).write_text(json.dumps(value,indent=2,allow_nan=False)+'\n')
            (out/'status.json').write_text(json.dumps(dict(state='RUNNING',pid=os.getpid(),completed_episodes=len(rows),latest=run_id)))
            print(json.dumps(dict(completed=run_id,collision=row['collision'],gap_lower=row['minimum_clearance_lower_m'],timeout=row['timeout'],trace=row['trace_audit']['status'],errors=row['trace_audit']['errors'])),flush=True)
    for method in set(r['method'] for r in rows):
        scenes=[r['scenario_id'] for r in rows if r['method']==method]
        if len(scenes)!=len(specs) or set(scenes)!=set(specs):raise ValueError('Method has missing or repeated registered scenes: '+method)
    summary=dict(version='B112_independent_scores_v3_explicit_sources',created_utc=datetime.now(timezone.utc).isoformat(),
        score_status='SCORED_WITH_RIGHT_OF_WAY_UNRESOLVED',
        all=summarize(rows),by_method={m:summarize([r for r in rows if r['method']==m]) for m in sorted(set(r['method'] for r in rows))},
        by_family={m:summarize([r for r in rows if r['family']==m]) for m in sorted(set(r['family'] for r in rows))},
        episodes=rows,paired_control_differences=compare_pairs(rows,all_ticks,all_decisions,starts),
        input_receipts=source_receipts,reused_sources=reuse,
        world_source=dict(path=str(source),sha256=sha(source)),
        score_protocol=dict(path=str(args.protocol),sha256=sha(args.protocol)),
        scoring_source_sha256=sha(__file__),metric_source_sha256=sha(metric.__file__),
        resources=dict(pid=os.getpid(),nice=os.getpriority(os.PRIO_PROCESS,0),cpu_threads=1,physical_gpus=[],optimizer_steps=0),
        elapsed_s=time.time()-began)
    for r in source_receipts:
        for name,record in r['files'].items():
            p=Path(r['path'])/name
            if p.stat().st_size!=record['bytes'] or p.stat().st_mtime_ns!=record['mtime_ns'] or sha(p)!=record['sha256']:
                raise ValueError('Log changed during audit: '+str(p))
    (out/'scores.json').write_text(json.dumps(summary,indent=2,allow_nan=False)+'\n')
    (out/'status.json').write_text(json.dumps(dict(state='COMPLETE',exit_code=0,episodes=len(rows),elapsed_s=time.time()-began)))


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--project',type=Path,required=True)
    p.add_argument('--world-source',type=Path,required=True);p.add_argument('--world-source-sha256',required=True)
    p.add_argument('--protocol',type=Path,required=True);p.add_argument('--metrics-source',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True);p.add_argument('--runs',type=Path,nargs='+',required=True)
    main(p.parse_args())
