"""Execute the full frozen paired-response grid and rolling-decision mechanism probe."""
import argparse
from collections import Counter
from itertools import product
import hashlib,json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest,save
from interaction_mechanism import (ACTIONS,PREDICTORS,WorldSnapshot,pack_parameters,inferred_phase,ego_rollout,ego_step,
    pedestrian_step,pedestrian_rollout,generate_ego_plans,predict_responses,evaluate_plans,trajectory_clearances,crossing_time,estimated_completion)


def snapshot_at(ego,ped,times,at,cruise,overlap,history_s=2.):
    first=int(np.searchsorted(times[:at+1],times[at]-history_s-1e-10))
    return WorldSnapshot(float(times[at]),ego[at].copy(),ped[at,:4].copy(),
                         np.column_stack([times[first:at+1],ego[first:at+1]]),np.column_stack([times[first:at+1],ped[first:at+1,:4]]),float(cruise),bool(overlap))


def snapshot_hash(snapshot):
    h=hashlib.sha256()
    for value in [snapshot.ego,snapshot.pedestrian,snapshot.ego_history,snapshot.pedestrian_history,np.array([snapshot.cruise_speed_mps,float(snapshot.route_overlap)])]:h.update(np.ascontiguousarray(value,dtype=np.float64).tobytes())
    return h.hexdigest()


def scenario_grid(config,p):
    g=config['initial_grid'];rows=[]
    for distance,speed,phase,margin,hold in product(g['ego_distance_to_crossing_m'],g['ego_speed_mps'],g['pedestrian_phase'],g['actual_gap_margin_s'],g['actual_safe_evidence_duration_s']):
        init=config['phase_initialization'][phase];overlap=phase!='no_route_overlap';ego=np.array([-distance,init['ego_y_m'],speed,0.,0.],float)
        velocity=0. if phase=='waiting' else p[7];state=inferred_phase(init['pedestrian_y_m'],ego[1],overlap,p)
        ped=np.array([init['pedestrian_x_m'],init['pedestrian_y_m'],0.,velocity,float(state),0.])
        pair_hash=hashlib.sha256(np.r_[ego,ped,margin,hold,speed,float(overlap)].astype(np.float64).tobytes()).hexdigest()
        rows.append(dict(scenario_id=f'S{len(rows)+1:04d}',phase=phase,ego_distance_m=distance,cruise_speed_mps=speed,actual_gap_margin_s=margin,actual_safe_evidence_s=hold,route_overlap=overlap,initial_ego=ego.tolist(),initial_pedestrian=ped.tolist(),paired_initial_sha256=pair_hash))
    if len(rows)!=config['expected_initial_states']:raise ValueError('Frozen grid size differs')
    return rows


def free_times(ego,ped,cruise,steps,p):
    e=ego_rollout(ego,2,cruise,steps,p)
    y=np.minimum(p[6],ped[1]+np.arange(steps+1)*p[0]*p[7])
    return estimated_completion(e[:,0],p[5],cruise,p[0]),estimated_completion(y,p[6],p[7],p[0])


def rollout_metrics(ego,ped,p,free_ego,free_ped):
    clear=trajectory_clearances(ego,ped[:,:2],p);contact=np.flatnonzero(clear<=0);dt=p[0]
    def observed_time(values,threshold):
        t=float(crossing_time(values,threshold,dt));return t if np.isfinite(t) else None
    ego_goal=observed_time(ego[:,0],p[5]);ped_goal=observed_time(ped[:,1],p[6]);start=np.flatnonzero(ped[:,4]==2)
    a=ego[:,4];j=np.diff(a)/dt
    applicable=min(ped[0,1],p[6])<=ego[0,1]+p[2]+p[3] and max(ped[0,1],p[6])>=ego[0,1]-p[2]-p[3]
    return dict(minimum_clearance_m=float(clear.min()),collision=bool(len(contact)),first_contact_interval_s=[float(contact[0]*dt),float((contact[0]+1)*dt)] if len(contact) else None,
                crossing_event_applicable=bool(applicable),crossing_start_censored=bool(applicable and not len(start)),
                pedestrian_crossing_start_s=float(start[0]*dt) if len(start) else None,
                ego_arrival_s=observed_time(ego[:,0]+p[1],ped[0,0]-p[3]),ego_rear_clear_s=observed_time(ego[:,0]-p[1],ped[0,0]+p[3]),
                pedestrian_corridor_entry_s=observed_time(ped[:,1],ego[0,1]-p[2]-p[3]),pedestrian_corridor_clear_s=observed_time(ped[:,1],ego[0,1]+p[2]+p[3]),
                ego_goal_time_s=ego_goal,pedestrian_goal_time_s=ped_goal,ego_goal_censored=ego_goal is None,pedestrian_goal_censored=ped_goal is None,
                ego_delay_s=max(0.,ego_goal-free_ego) if ego_goal is not None else None,pedestrian_delay_s=max(0.,ped_goal-free_ped) if ped_goal is not None else None,
                ego_remaining_m=max(0.,p[5]-ego[-1,0]),pedestrian_remaining_m=max(0.,p[6]-ped[-1,1]),
                ego_delay_proxy_s=max(0.,estimated_completion(ego[:,0],p[5],max(ego[0,2],.1),dt)-free_ego),
                pedestrian_delay_proxy_s=max(0.,estimated_completion(ped[:,1],p[6],p[7],dt)-free_ped),
                pedestrian_waiting_s=float((ped[1:,4]==1).sum()*dt),ego_progress_m=float(min(p[5],ego[-1,0])-ego[0,0]),pedestrian_progress_m=float(ped[-1,1]-ped[0,1]),
                acceleration_rms_mps2=float(np.sqrt(np.mean(a[1:]**2))),jerk_rms_mps3=float(np.sqrt(np.mean(j*j))),peak_absolute_jerk_mps3=float(np.max(np.abs(j))))


def aggregate_records(rows,group_keys):
    grouped={}
    for r in rows:
        key=tuple(r[k] for k in group_keys);grouped.setdefault(key,[]).append(r)
    output=[]
    for key,group in grouped.items():
        record=dict(zip(group_keys,key),runs=len(group));metrics=group[0]['metrics']
        for name,value in metrics.items():
            if isinstance(value,(float,int,bool)) or value is None:
                values=[r['metrics'][name] for r in group if r['metrics'][name] is not None]
                record[name]=dict(mean=float(np.mean(values)) if values else None,count=len(values),missing=len(group)-len(values))
        output.append(record)
    return output


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol',type=Path,required=True);parser.add_argument('--output',type=Path,required=True);args=parser.parse_args();started=time.time()
    config=json.loads(args.protocol.read_text());p=pack_parameters(config)
    if config['status']!='FROZEN_BEFORE_PROBE' or config['training_enabled']:raise ValueError('Frozen untrained mechanism policy required')
    source=config['calibration_source']
    if digest(Path(source['path']))!=source['sha256']:raise ValueError('Calibration source changed')
    calibration=json.loads(Path(source['path']).read_text())
    if calibration['held_out_contexts_opened'] or calibration['moving_absolute_quantiles']['speed'][2]!=p[7]:raise ValueError('Pedestrian speed is not calibration-bound')
    steps=round(config['simulation_horizon_s']/p[0]);pred_steps=round(config['prediction_horizon_s']/p[0]);interval=round(config['replan_interval_s']/p[0]);times=np.arange(steps+1)*p[0]
    scenarios=scenario_grid(config,p);n=len(scenarios);types=len(config['response_model']['prediction_gap_margins_s']);decisions=len(range(0,steps,interval))
    args.output.mkdir(parents=True,exist_ok=False);save(args.output/'protocol.json',dict(config,source_protocol_path=str(args.protocol),source_protocol_sha256=digest(args.protocol)))
    save(args.output/'scenarios.json',scenarios)
    paired_ego=np.empty((n,3,steps+1,5));paired_ped=np.empty((n,3,steps+1,6));rolling_ego=np.empty((n,3,steps+1,5));rolling_ped=np.empty((n,3,steps+1,6))
    predictions=np.empty((n,3,3,types,pred_steps+1,2));decision_scores=np.empty((n,3,decisions,3));decision_actions=np.empty((n,3,decisions),np.int8)
    paired=[];replay=[];errors=[];rolling=[];sensitivity=[];input_checks=Counter();initial_hashes=[]
    with (args.output/'decision_trace.jsonl').open('x') as trace:
        for s,scene in enumerate(scenarios):
            initial_ego=np.array(scene['initial_ego']);initial_ped=np.array(scene['initial_pedestrian']);cruise=scene['cruise_speed_mps'];overlap=scene['route_overlap'];margin=scene['actual_gap_margin_s'];hold=scene['actual_safe_evidence_s']
            snap=snapshot_at(initial_ego[None],initial_ped[None],np.array([0.]),0,cruise,overlap);plans=generate_ego_plans(snap,pred_steps,p);input_hash=snapshot_hash(snap);initial_hashes.append(input_hash)
            free_ego,free_ped=free_times(initial_ego,initial_ped,cruise,steps,p)
            for a,action in enumerate(ACTIONS):
                e=ego_rollout(initial_ego,a,cruise,steps,p);h=pedestrian_rollout(e,initial_ped,margin,hold,overlap,p);paired_ego[s,a]=e;paired_ped[s,a]=h
                paired.append(dict(scenario_id=scene['scenario_id'],phase=scene['phase'],action=action,paired_initial_sha256=scene['paired_initial_sha256'],metrics=rollout_metrics(e,h,p,free_ego,free_ped)))
            for a,action in enumerate(ACTIONS):replay.append(dict(scenario_id=scene['scenario_id'],phase=scene['phase'],action=action,metrics=rollout_metrics(paired_ego[s,a],paired_ped[s,0],p,free_ego,free_ped)))
            pair_differences=[float(np.linalg.norm(paired_ped[s,a,1:,:2]-paired_ped[s,b,1:,:2],axis=1).mean()) for a in range(3) for b in range(a)]
            start_times=[r['metrics']['pedestrian_crossing_start_s'] for r in paired[-3:]];finite=[t for t in start_times if t is not None]
            sensitivity.append(dict(scenario_id=scene['scenario_id'],phase=scene['phase'],maximum_pair_mean_response_difference_m=max(pair_differences),crossing_start_times_s=start_times,finite_start_range_s=max(finite)-min(finite) if finite else None,crossing_event_applicable=overlap,censored_starts=sum(t is None for t in start_times) if overlap else 0,not_applicable_starts=0 if overlap else len(start_times)))
            for m,method in enumerate(PREDICTORS):
                responses=predict_responses(snap,plans,method,config,p);predictions[s,m]=responses.trajectories
                if method!='plan_conditioned_response' and any(not np.array_equal(responses.trajectories[0],responses.trajectories[a]) for a in [1,2]):raise ValueError('Independent response changed with ego candidate')
                if not overlap and any(not np.array_equal(responses.trajectories[0],responses.trajectories[a]) for a in [1,2]):raise ValueError('Irrelevant ego plan changed non-conflict response')
                input_checks['independent_invariance' if method!='plan_conditioned_response' else 'conditioned_interface']+=1
                scores,details=evaluate_plans(snap,plans,responses,config,p)
                for a,action in enumerate(ACTIONS):
                    gt=paired_ped[s,a,:pred_steps+1,:2];distance=np.linalg.norm(responses.trajectories[a,:,1:]-gt[None,1:],axis=-1)
                    truth=trajectory_clearances(paired_ego[s,a,:pred_steps+1],gt,p).min()<=0
                    errors.append(dict(scenario_id=scene['scenario_id'],phase=scene['phase'],predictor=method,action=action,input_sha256=input_hash,
                                       mean_hypothesis_ADE_m=float(responses.probabilities@distance.mean(axis=1)),minK_ADE_m=float(distance.mean(axis=1).min()),
                                       mean_path_ADE_m=float(np.linalg.norm(np.einsum('k,ktd->td',responses.probabilities,responses.trajectories[a,:,1:])-gt[1:],axis=1).mean()),
                                       predicted_collision_probability=details[a]['collision_probability'],actual_collision_in_prediction_horizon=bool(truth),collision_brier=float((details[a]['collision_probability']-truth)**2),initial_plan_score=float(scores[a])))
                e=np.empty((steps+1,5));h=np.empty((steps+1,6));e[0]=initial_ego;h[0]=initial_ped;chosen=0;at_decision=0
                for i in range(steps):
                    if i%interval==0:
                        visible=snapshot_at(e,h,times,i,cruise,overlap);candidate=generate_ego_plans(visible,pred_steps,p);response=predict_responses(visible,candidate,method,config,p);values,diagnostics=evaluate_plans(visible,candidate,response,config,p);chosen=int(values.argmin())
                        decision_scores[s,m,at_decision]=values;decision_actions[s,m,at_decision]=chosen;at_decision+=1
                        trace.write(json.dumps(dict(scenario_id=scene['scenario_id'],predictor=method,time_s=float(times[i]),observed_through_s=visible.time_s,input_sha256=snapshot_hash(visible),selected_action=ACTIONS[chosen],candidate_scores=values.tolist(),collision_probabilities=[d['collision_probability'] for d in diagnostics]))+'\n')
                    e[i+1]=ego_step(e[i],chosen,cruise,p);h[i+1]=pedestrian_step(h[i],e[i+1],margin,hold,overlap,p)
                rolling_ego[s,m]=e;rolling_ped[s,m]=h
                metrics=rollout_metrics(e,h,p,free_ego,free_ped);metrics['action_switches']=int(np.count_nonzero(np.diff(decision_actions[s,m])))
                rolling.append(dict(scenario_id=scene['scenario_id'],phase=scene['phase'],predictor=method,metrics=metrics))
            if not overlap and any(not np.array_equal(paired_ped[s,0],paired_ped[s,a]) for a in [1,2]):raise ValueError('Non-conflict actual response changed with ego action')
            if (s+1)%6==0:trace.flush();save(args.output/'status.json',dict(status='RUNNING',scenarios=s+1,expected_scenarios=n,elapsed_s=time.time()-started))
    np.savez_compressed(args.output/'trajectories.npz',times_s=times,paired_ego=paired_ego,paired_pedestrian=paired_ped,rolling_ego=rolling_ego,rolling_pedestrian=rolling_ped,initial_responses=predictions,decision_scores=decision_scores,decision_actions=decision_actions,initial_input_sha256=np.asarray(initial_hashes))
    for name,value in [('paired_metrics',paired),('replay_metrics',replay),('initial_prediction_metrics',errors),('rolling_metrics',rolling),('response_sensitivity',sensitivity),('rolling_group_summary',aggregate_records(rolling,['phase','predictor']))]:save(args.output/(name+'.json'),value)
    save(args.output/'acceptance_checks.json',dict(status='PASSED',scenario_grid=n,paired_runs=len(paired),rolling_runs=len(rolling),prediction_comparisons=len(errors),actual_nonconflict_cases=sum(not s['route_overlap'] for s in scenarios),independent_invariance_checks=input_checks['independent_invariance'],visible_observation_contract='Validated for every prediction call; private phase/evidence/type excluded from snapshot',swept_geometry='Exact for linearly interpolated sampled states; independent audit pending'))
    result=dict(status='COMPLETE',result_schema_version='interaction_probe_result_v1_1',scenarios=n,paired_runs=len(paired),rolling_runs=len(rolling),prediction_comparisons=len(errors),decision_records=n*3*decisions,trajectories_sha256=digest(args.output/'trajectories.npz'),protocol_sha256=digest(args.protocol),elapsed_s=time.time()-started,training_enabled=False,physical_gpus=[])
    save(args.output/'summary.json',result);save(args.output/'status.json',result);print(json.dumps(result))


if __name__=='__main__':main()
