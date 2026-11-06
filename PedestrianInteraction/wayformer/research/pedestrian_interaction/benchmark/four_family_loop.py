"""Four-family orchestration over inherited dynamics, actor progress and Route."""
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import asdict
from datetime import datetime, timezone
import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import sys
import time
import traceback
from types import SimpleNamespace

import numpy as np


def encode(value):
    if isinstance(value,np.ndarray):return value.tolist()
    if isinstance(value,np.generic):return value.item()
    if hasattr(value,'__dataclass_fields__'):return encode(asdict(value))
    if isinstance(value,dict):return {k:encode(v) for k,v in value.items()}
    if isinstance(value,(list,tuple)):return [encode(v) for v in value]
    return value


def digest(value):
    return hashlib.sha256(json.dumps(encode(value),sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()


def load(path,name):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec)
    sys.modules[name]=module;spec.loader.exec_module(module);return module


class World:
    """One private progress actor, public road and inherited longitudinal vehicle."""
    def __init__(self,spec,engine,geometry,common):
        self.spec,self.engine,self.geometry=spec,engine,geometry
        actor=spec['actors'][0];o=spec['engineering_overrides'];p=actor['position_m']
        self.policy=actor['private_policy'];self.speed=actor['private_nominal_speed_mps']
        self.standing=self.policy in ('keep_waiting','stand_outside_route')
        self.moving=spec['family'] in ('visible_crossing','roadside_motion') or self.policy=='walk_parallel_outside_route'
        self.axis=1. if p[1]<0 else -1.
        self.initial_heading=math.atan2(self.axis,0.) if spec['family'] in ('visible_crossing','curb_departure') else 0.
        self.anchor_progress=2*self.speed if self.moving else 0.
        prior=(p[0]-2*self.speed,p[1]) if 'parallel' in self.policy or spec['family']=='roadside_motion' else (p[0],p[1]-self.axis*2*self.speed)
        points=[prior,tuple(p)] if self.moving else [tuple(p)]
        if spec['family'] in ('visible_crossing','curb_departure'):
            points.append((p[0],self.axis*2.7))
        elif self.policy=='turn_toward_lane':
            points.extend([(p[0]+2.,p[1]),(p[0]+4.,0.),(p[0]+6.,self.axis*2.7)])
        else:
            points.append((p[0]+8.,p[1]))
        self.path=geometry.Route(points)
        end=spec['road']['corridor_end_x_m']+o['public_road_extension_m']
        self.route=geometry.Route([(-20.,0.),(end,0.)])
        self.goal=20+spec['ego']['goal_x_m'];self.conflict=20+spec['conflict_station_m']
        self.settings=dict(common,crossing_x=self.conflict,vehicle_goal=self.goal,pedestrian_goal=self.path.s[-1],
            near_curb=self.anchor_progress+(2. if self.policy=='turn_toward_lane' else 0.),
            far_curb=self.path.s[-1],nominal_speed_mps=4.,pedestrian_speed=self.speed)
        self.actor=engine.Pedestrian(0.,'approach' if self.policy=='turn_toward_lane' else 'committed' if self.moving else 'waiting')
        self.scene=SimpleNamespace(route=self.route,settings=self.settings,footprint=(2.45,1.,.35),clear=1.35)
        self.pause_until=None;self.did_pause=False;self.formal_ped_complete=None
        self.last_heading=self.initial_heading

    def xy(self):return self.path.pose(min(self.actor.y,self.path.s[-1]))

    def actor_tick(self,now,dt,public_view):
        start=self.actor.y;before=self.xy();policy=self.policy
        if self.standing:return [dict(begin_s=0.,end_s=dt,start_xy_m=[before.x,before.y],end_xy_m=[before.x,before.y],speed_mps=0.)]
        if now>=0 and self.spec['family']=='curb_departure':
            if now<.8:return [dict(begin_s=0.,end_s=dt,start_xy_m=[before.x,before.y],end_xy_m=[before.x,before.y],speed_mps=0.)]
            if self.actor.phase=='waiting':self._respond(now,public_view)
        if now>=0 and policy=='turn_toward_lane' and self.actor.phase=='waiting':self._respond(now,public_view)
        if now>=0 and policy=='pause_mid_crossing' and not self.did_pause and self.actor.y>=self.anchor_progress+.6:
            self.did_pause=True;self.pause_until=now+1.2
        if self.pause_until is not None and now<self.pause_until:
            return [dict(begin_s=0.,end_s=dt,start_xy_m=[before.x,before.y],end_xy_m=[before.x,before.y],speed_mps=0.)]
        self.engine.Pedestrian.move(self.actor,dt,dict(self.settings,pedestrian_speed=self.speed))
        end=self.actor.y;cuts=[start,*[q for q in self.path.s if start<q<end],end]
        segments=[];elapsed=0.
        if end>start:
            for a,b in zip(cuts,cuts[1:]):
                x,y=self.path.pose(a),self.path.pose(b);span=(b-a)/self.speed
                segments.append(dict(begin_s=elapsed,end_s=elapsed+span,start_xy_m=[x.x,x.y],end_xy_m=[y.x,y.y],speed_mps=self.speed))
                elapsed+=span
        if elapsed<dt-1e-9 or not segments:
            q=self.xy();segments.append(dict(begin_s=elapsed,end_s=dt,start_xy_m=[q.x,q.y],end_xy_m=[q.x,q.y],speed_mps=0.))
        after=self.xy()
        if math.hypot(after.x-before.x,after.y-before.y)>1e-8:self.last_heading=math.atan2(after.y-before.y,after.x-before.x)
        return segments

    def _respond(self,now,view):
        if view['ego_visible_now']:
            row=view['visible_vehicle_history'][-1]
            observed=self.engine.ObservedVehicle(row['station_m'],row['speed_mps'],row['observed_acceleration_mps2'])
        else:
            # Declared unobstructed empty visible road, not a hidden vehicle query.
            observed=self.engine.ObservedVehicle(self.conflict-100.,0.,0.)
        self.actor.decide(observed,now,2,'brake_and_gap',self.settings)

    def actor_complete(self):return self.standing or self.actor.y>=self.path.s[-1]-1e-7

    def goals(self):
        extra=(1.0 if self.spec['family']=='curb_departure' and not self.standing else .2 if self.policy=='turn_toward_lane' else 1.2 if self.policy=='pause_mid_crossing' else 0.)
        return dict(ego=dict(station_m=self.goal,world_xy_m=[self.goal-20.,0.],free_time_s=(self.goal-20.)/4.),
            pedestrian=dict(task='remain_outside' if self.standing else 'reach_exit',already_complete_at_start=self.standing,
                goal_xy_m=[self.path.points[-1][0],self.path.points[-1][1]],
                free_time_s=0. if self.standing else (self.path.s[-1]-self.anchor_progress)/self.speed+extra,
                free_reference_components=dict(distance_m=0. if self.standing else self.path.s[-1]-self.anchor_progress,
                    walking_speed_mps=self.speed,private_exogenous_wait_or_pause_s=extra)))


def actor_record(world,vehicle,now_us,previous=None):
    pos=world.xy();pose=world.route.pose(vehicle.x)
    observed_a=vehicle.acceleration if previous is None else (vehicle.speed-previous.speed)/.1
    return dict(time_us=now_us,station_m=vehicle.x,ego_xy_m=[pose.x,pose.y],pedestrian_xy_m=[pos.x,pos.y],
                speed_mps=vehicle.speed,observed_acceleration_mps2=observed_a)


def frame(world,vehicle,record,previous=None):
    pedxy=record['pedestrian_xy_m'];vel=[0.,0.] if previous is None else [(pedxy[i]-previous['pedestrian_xy_m'][i])/.1 for i in (0,1)]
    visible=math.dist(pedxy,record['ego_xy_m'])<=60.
    return dict(time_us=record['time_us'],actors=[dict(track_id=-1,xy_m=record['ego_xy_m'],yaw_rad=0.,yaw_source='body_pose',
        velocity_xy_mps=[vehicle.speed,0.],length_m=4.9,width_m=2.,type_id=5,measurement_valid=True,visible_to_ego=True),
        dict(track_id=1,xy_m=pedxy if visible else None,yaw_rad=world.last_heading if visible else None,yaw_source='body_pose',
        velocity_xy_mps=vel if visible else None,length_m=.7,width_m=.7,type_id=3,measurement_valid=visible,visible_to_ego=visible)],signals=[])


def warmup(world,engine,action_time):
    braking=world.spec['engineering_overrides']['initial_braking']
    commands=[0.]*10+([-1.]*10 if braking else [0.]*10)
    relative=engine.Vehicle(0.,4.,0.)
    for j in commands:relative=relative.advance(.1,j)
    state=engine.Vehicle(20.-relative.x,4.,0.);history=[];frames=[];truth=[]
    first=actor_record(world,state,-2000000);history.append(first);frames.append(frame(world,state,first))
    for k,j in enumerate(commands):
        now=-2000000+k*100000;before=state
        view=action_time.pedestrian_view(now,history,history[-1]['pedestrian_xy_m'],dict(range_m=60.,occlusion='none_explicit_scope'))
        actor_segments=world.actor_tick(now/1e6,.1,view)
        state=state.advance(.1,j)
        assert -1e-8<=state.speed<=4.+1e-8 and -3<=state.acceleration<=2 and abs(j)<=4
        row=actor_record(world,state,now+100000,before);history.append(row);frames.append(frame(world,state,row,history[-2]))
        truth.append(dict(time_us=now,ego_start=before,ego_end=state,ego_segments=[dict(duration_s=.1,jerk_mps3=j,start=before,end=state)],pedestrian_segments=actor_segments))
    assert abs(state.x-20.)<1e-7
    assert math.dist(history[-1]['pedestrian_xy_m'],world.spec['actors'][0]['position_m'])<1e-7
    return state,history,frames,truth


@contextmanager
def record_samples(rolling):
    original=rolling.sample;records={}
    def sampled(initial,segments,times):
        result=original(initial,segments,times);records[id(result)]=dict(initial=initial,segments=list(segments));return result
    rolling.sample=sampled
    try:yield records
    finally:rolling.sample=original


def interval_states(engine,initial,segments,begin,end):
    out=[];clock=0.;state=initial
    for duration,jerk in [*segments,(100.,0.)]:
        left=max(begin,clock);right=min(end,clock+duration)
        if right>left+1e-10:
            start=state.advance(left-clock,jerk);finish=start.advance(right-left,jerk)
            out.append(dict(offset_start_s=left-begin,duration_s=right-left,jerk_mps3=jerk,start=start,end=finish))
        state=state.advance(duration,jerk);clock+=duration
        if clock>=end-1e-10:break
    return out


def menu(world,vehicle,history,now_us,times,engine,rolling,adapter,design,protocol):
    synthetic=[dict(time_us=row['time_us'],progress_m=world.axis*row['pedestrian_xy_m'][1],observable_to_ego=True) for row in history[-3:]]
    with record_samples(rolling) as records:
        plans,missing,gate=adapter.observation_menu(engine,rolling,world.scene,design,vehicle,now_us,times,
                                                   ['maintain','early_stop','late_stop'],synthetic,protocol['recovery'])
        capture={k:records[id(v)] for k,v in plans.items()}
        # A public outside/nonapproaching cue proposes recovery; shared risk and backup still decide execution.
        recent=history[-3:];ys=[abs(row['pedestrian_xy_m'][1]) for row in recent]
        outside=len(recent)==3 and recent[-1]['time_us']==now_us and min(ys)>protocol['recovery']['outside_clearance_y_m'] and ys[-1]>=ys[0]-1e-8
        gate['outside_cue']=dict(threshold_m=protocol['recovery']['outside_clearance_y_m'],
            observation_times_us=[r['time_us'] for r in recent],absolute_y_m=ys,
            not_approaching=ys[-1]>=ys[0]-1e-8,outside=outside)
        if outside and not gate['recovery_allowed']:
            recover=deepcopy(design);recover['action_profiles']['early_stop']['restart_time_s']=now_us/1e6
            extra,_=rolling.menu(engine,dict(vehicle_speed_mps=4.),recover,world.settings,vehicle,now_us/1e6,times,['maintain'])
            for k,v in extra.items():plans[k]=v;capture[k]=records[id(v)]
            gate['additional_recovery_cue']='observed_outside_and_not_approaching'
        try:
            seg=rolling.settle(vehicle,-min(vehicle.speed,1.),.7,4.)
            path=rolling.sample(vehicle,seg,times);rolling.bound_check(path,.1,design['vehicle_limits'],4.)
            plans['coast']=path;capture['coast']=records[id(path)]
        except ValueError as error:missing['coast']=str(error)
        try:
            seg=rolling.settle(vehicle,-vehicle.speed,3.,4.)
            path=rolling.sample(vehicle,seg,times);rolling.bound_check(path,.1,design['vehicle_limits'],4.)
            plans['emergency_brake']=path;capture['emergency_brake']=records[id(path)]
        except ValueError as error:missing['emergency_brake']=str(error)
    return plans,capture,missing,gate


def grade(world,path,forecast_paths,weights,geometry,engine,rolling,adapter,design,times,protocol,coefficients):
    gaps=[geometry.series(world.route,path,walk,world.scene.footprint,engine.swept_clearance) for walk in forecast_paths]
    pad=3.*.1**2/8
    risks=[any(g is None or g-pad<=0 for g in row) for row in gaps]
    risk=float(np.dot(weights,risks));road=all(0<=v.x<=world.route.s[-1] for v in path)
    safe_states=[g-pad for row in gaps for g in row if g is not None]
    free=max(0.,world.goal-path[0].x)/4.
    reached=next((times[i] for i,v in enumerate(path) if v.x>=world.goal),None)
    completion=reached if reached is not None else times[-1]+max(0.,world.goal-path[-1].x)/max(path[-1].speed,.1)
    acceleration=[v.acceleration for v in path]
    components=dict(ego_delay=max(0.,completion-free),pedestrian_delay=0.,collision_probability=risk,
        soft_clearance_integral=sum(float(w)*sum(max(0.,.5-g)**2*.1 for g in row if g is not None) for w,row in zip(weights,gaps)),
        acceleration_squared_integral=sum(a*a*.1 for a in acceleration[1:]),
        jerk_squared_integral=sum(((b-a)/.1)**2*.1 for a,b in zip(acceleration,acceleration[1:])))
    backup=adapter.backup(engine,rolling,geometry,world.scene,path[5],design,times,forecast_paths[0,5])
    certificate=False;backup_risk=None
    if backup['physically_executable']:
        states=backup['states'][:len(path)-5]
        bg=[geometry.series(world.route,states,walk[5:5+len(states)],world.scene.footprint,engine.swept_clearance) for walk in forecast_paths]
        backup_risk=float(np.dot(weights,[any(g is None or g-pad<=0 for g in row) for row in bg]))
        certificate=backup_risk==0. and abs(states[-1].speed)<1e-6 and backup['route_supported_through_stop']
    terminal=states[-1] if backup.get('states') else None
    backup={k:v for k,v in backup.items() if k!='states'}
    backup.update(model_backup_contact_probability=backup_risk,safe_certificate=certificate,
                  certificate_kind='model_conditional_backup',terminal_state=terminal,
                  checked_from_offset_s=.5,checked_until_offset_s=5.,
                  backup_abs_offset_s=[.5+i*.1 for i in range(46)],forecast_support_end_s=5.,
                  stopping_end_s=None if 'stopping_time_s' not in backup else .5+backup['stopping_time_s'],
                  unknown_tail=backup.get('stopping_time_s',float('inf'))>4.5,
                  certificate_scope='same finite forecast and 5s horizon; stopped terminal; not global guarantee')
    reasons=[]
    if not road:reasons.append('road_support')
    if risk>protocol['safety']['predicted_contact_probability_max']:reasons.append('predicted_contact')
    if not certificate:reasons.append('terminal_backup_unverified')
    return dict(physical=True,road=road,priority_rule='yield for predicted occupied crossing; no lateral pass',
        predicted_contact_probability=risk,risk_threshold=0.,minimum_prediction_clearance_m=min(safe_states) if safe_states else None,
        cost_components=components,cost=sum(coefficients[k]*v for k,v in components.items()),
        pedestrian_delay_proxy='common action-independent forecast term set to zero; private goal unused',
        backup=backup,eligible=not reasons,rejection_reasons=reasons,ego_interpolation_error_bound_m=pad)


def run_one(spec,method,deps,forecaster,protocol,append_decision,append_truth):
    engine,geometry,rolling,adapter,action_time,design,common,coefficients=deps
    world=World(spec,engine,geometry,common);vehicle,history,frames,prelude=warmup(world,engine,action_time)
    run_id=spec['scenario_id']+'__'+method;goals=world.goals();warmup_sha=digest(prelude)
    times=[i*.1 for i in range(51)];initial_backup=adapter.backup(engine,rolling,geometry,world.scene,vehicle,design,times,history[-1]['pedestrian_xy_m'])
    initial_backup={k:v for k,v in initial_backup.items() if k!='states'}
    append_truth(dict(event='run_start',run_id=run_id,scenario_id=spec['scenario_id'],family=spec['family'],method=method,
        seed=spec['seed'],spec=spec,goals=goals,warmup=prelude,warmup_sha256=warmup_sha,formal_initial=vehicle,
        initial_backup=initial_backup,private_actor=dict(policy=world.policy,path=world.path.points,phase=world.actor.phase)))
    current=None;ego_done=None;ped_done=0. if world.standing else None;fallbacks=0;min_gap=float('inf');collision=False
    for tick in range(200):
        now_us=tick*100000;timer={};timer['observation_build_start_ns']=time.perf_counter_ns()
        if tick%5==0:
            road_x=[-20.,world.route.points[-1][0]]
            request=dict(schema_version='closed_loop_observation_v1',scene=spec['scenario_id'],track_id=1,cutoff_us=now_us,
                observation_ref=run_id+f':obs:{tick}',frames=deepcopy(frames[-21:]),
                public_map=[dict(id='road_center',xy_m=[[x,0.] for x in road_x],type_id=0),
                            dict(id='road_left',xy_m=[[x,1.75] for x in road_x],type_id=0),
                            dict(id='road_right',xy_m=[[x,-1.75] for x in road_x],type_id=0)])
            timer['prediction_start_ns']=time.perf_counter_ns()
            forecast_error=None
            try:
                obs,forecast,evidence=forecaster.forecast(request,method,50)
                predicted=forecast.scene_paths(obs,50);weights=np.asarray(forecast.probabilities)
            except forecaster.api.ForecastUnavailable as error:
                forecast_error=str(error);predicted=None;weights=None;evidence=dict(status='unavailable',reason=forecast_error)
            timer['menu_start_ns']=time.perf_counter_ns()
            public_history=[r for r,f in zip(history,frames) if f['actors'][1]['visible_to_ego']]
            plans,capture,missing,gate=menu(world,vehicle,public_history,now_us,times,engine,rolling,adapter,design,protocol)
            timer['scoring_start_ns']=time.perf_counter_ns();candidates=[]
            for name,path in plans.items():
                if predicted is not None:
                    row=grade(world,path,predicted,weights,geometry,engine,rolling,adapter,design,times,protocol,coefficients)
                else:
                    physical=adapter.backup(engine,rolling,geometry,world.scene,path[5],design,times,public_history[-1]['pedestrian_xy_m'])
                    physical={k:v for k,v in physical.items() if k!='states'}
                    row=dict(eligible=False,rejection_reasons=['forecast_unavailable:'+str(forecast_error)],
                        risk_threshold=0.,predicted_contact_probability=None,cost=None,backup=dict(physical,safe_certificate=False,certificate_kind='unknown_forecast'))
                candidates.append(dict(candidate_id=name,states=path,time_us=[now_us+i*100000 for i in range(51)],
                    controls=capture[name]['segments'],**row))
            for name,reason in missing.items():candidates.append(dict(candidate_id=name,eligible=False,rejection_reasons=[reason],physically_available=False))
            timer['filter_start_ns']=time.perf_counter_ns();legal=[row for row in candidates if row.get('eligible')]
            if legal:chosen=min(legal,key=lambda r:r['cost'])['candidate_id'];fallback=False
            else:
                chosen='emergency_brake' if 'emergency_brake' in plans else next(iter(plans));fallback=True;fallbacks+=1
            current=dict(path=plans[chosen],control=capture[chosen],start_tick=tick,selected=chosen)
            timer['dispatch_end_ns']=time.perf_counter_ns()
            append_decision(dict(schema_version='B110_loop_log_v1',event='decision',run_id=run_id,scenario_id=spec['scenario_id'],family=spec['family'],method=method,
                seed=spec['seed'],tick=tick,time_us=now_us,clock_version='b195_action_clock_v2',observation=request,
                latest_visible_us={str(a['track_id']):now_us for a in request['frames'][-1]['actors'] if a['visible_to_ego']},
                forecast=dict(status='unavailable' if forecast_error else 'available',reason=forecast_error,prediction_id=run_id+f':pred:{tick}',input_obs_ref=request['observation_ref'],available_at_us=now_us,
                    available_at_wall_ns=timer['menu_start_ns'],time_us=[now_us+i*100000 for i in range(51)],paths_world_m=predicted,probabilities=weights,evidence=evidence),
                candidates=candidates,recovery_gate=gate,selected=chosen,fallback=fallback,
                proposal_id=run_id+f':proposal:{tick}',issued_at_us=now_us,effective_at_us=now_us,
                selected_execution_prefix=plans[chosen][1:6],delay_us=0,delay_queue=[],timing_ns=timer))
        offset=tick-current['start_tick'];before=vehicle;ped_before=history[-1]['pedestrian_xy_m']
        view=action_time.pedestrian_view(now_us,history[-21:],ped_before,protocol['visibility'])
        actor_segments=world.actor_tick(tick*.1,.1,view)
        ego_segments=interval_states(engine,current['control']['initial'],current['control']['segments'],offset*.1,(offset+1)*.1)
        vehicle=current['path'][offset+1]
        assert ego_segments and max(abs(getattr(ego_segments[-1]['end'],k)-getattr(vehicle,k)) for k in ('x','speed','acceleration'))<1e-7
        row=actor_record(world,vehicle,now_us+100000,before);history.append(row);frames.append(frame(world,vehicle,row,history[-2]))
        gap=geometry.series(world.route,[before,vehicle],[ped_before,row['pedestrian_xy_m']],world.scene.footprint,engine.swept_clearance)[0]
        if gap is not None:min_gap=min(min_gap,gap);collision|=gap<=0.
        if ego_done is None and vehicle.x>=world.goal:ego_done=(tick+1)*.1
        if ped_done is None and world.actor_complete():ped_done=(tick+1)*.1
        append_truth(dict(event='tick',run_id=run_id,scenario_id=spec['scenario_id'],family=spec['family'],method=method,seed=spec['seed'],tick=tick,time_us=now_us,
            ego_start=before,ego_end=vehicle,ego_segments=ego_segments,pedestrian_start_xy_m=ped_before,pedestrian_end_xy_m=row['pedestrian_xy_m'],
            pedestrian_segments=actor_segments,actor_progress_m=world.actor.y,private_phase=world.actor.phase,private_pause_until_s=world.pause_until,
            pedestrian_public_view=view,selected=current['selected'],proposal_id=run_id+f':proposal:{current["start_tick"]}',
            observed_endpoint_gap_m=gap,ego_complete=ego_done is not None,pedestrian_complete=ped_done is not None))
        if ego_done is not None and ped_done is not None:break
    reason='both_complete' if ego_done is not None and ped_done is not None else 'timeout'
    summary=dict(run_id=run_id,scenario_id=spec['scenario_id'],family=spec['family'],method=method,seed=spec['seed'],
        warmup_sha256=warmup_sha,ticks=tick+1,exit_reason=reason,ego_completion_s=ego_done,pedestrian_completion_s=ped_done,
        fallback_count=fallbacks,endpoint_linear_sweep_collision=collision,minimum_endpoint_linear_gap_m=min_gap,
        goals=goals,initial_backup=initial_backup)
    append_truth(dict(event='run_end',**summary));return summary
