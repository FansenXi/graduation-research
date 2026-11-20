"""Audit the complete paired probe with independent swept geometry and causal replay."""
import argparse
from collections import Counter,defaultdict
import hashlib,json
from itertools import product
from pathlib import Path
import time
import numpy as np
from shapely.geometry import LineString,Point,box
from calibrate_event_features import digest,save
from interaction_mechanism import (ACTIONS,PREDICTORS,WorldSnapshot,pack_parameters,generate_ego_plans,predict_responses,evaluate_plans)


def first_cross(values,threshold,dt):
    indexes=np.flatnonzero(values>=threshold)
    if not len(indexes):return None
    i=int(indexes[0])
    return 0. if i==0 else float((i-1+(threshold-values[i-1])/(values[i]-values[i-1]))*dt)


def independent_ego(initial,actions,cruise,c,dt):
    out=np.empty((len(actions)+1,5));out[0]=initial
    for i,action in enumerate(actions):
        previous=out[i];target=0. if action==1 else min(cruise+c['proceed_speed_increment_mps'],c['maximum_speed_mps']) if action==2 else cruise
        desired=np.clip((target-previous[2])/c['velocity_relaxation_s'],-c['maximum_deceleration_mps2'],c['maximum_acceleration_mps2'])
        command=np.clip(desired,previous[3]-c['command_jerk_limit_mps3']*dt,previous[3]+c['command_jerk_limit_mps3']*dt)
        velocity=np.clip(previous[2]+command*dt,0.,c['maximum_speed_mps'])
        out[i+1]=[previous[0]+(previous[2]+velocity)*dt/2,previous[1],velocity,command,(velocity-previous[2])/dt]
    return out


class GeometryOracle:
    def __init__(self,p):
        self.rectangle=box(-p[1],-p[2],p[1],p[2]);self.radius=p[3];self.cache={};self.requested_intervals=0;self.distinct_intervals=0

    def clearances(self,ego,ped):
        xy=np.ascontiguousarray(ped[:,:2]-ego[:,:2],dtype=np.float64)
        key=(len(xy),hashlib.sha256(xy.tobytes()).digest());self.requested_intervals+=len(xy)-1
        if key not in self.cache:
            result=[]
            for a,b in zip(xy[:-1],xy[1:]):
                geometry=Point(a) if np.array_equal(a,b) else LineString([a,b])
                result.append(geometry.distance(self.rectangle)-self.radius)
            self.cache[key]=np.array(result);self.distinct_intervals+=len(result)
        return self.cache[key]


def expected_metrics(ego,ped,clear,p,free_ego,free_ped):
    dt=p[0];ego_goal=first_cross(ego[:,0],p[5],dt);ped_goal=first_cross(ped[:,1],p[6],dt);contacts=np.flatnonzero(clear<=0);start=np.flatnonzero(ped[:,4]==2)
    acceleration=ego[:,4];jerk=np.diff(acceleration)/dt
    applicable=min(ped[0,1],p[6])<=ego[0,1]+p[2]+p[3] and max(ped[0,1],p[6])>=ego[0,1]-p[2]-p[3]
    def estimate(values,goal,speed):
        t=first_cross(values,goal,dt)
        return t if t is not None else (len(values)-1)*dt+max(0.,goal-values[-1])/max(speed,.1)
    return dict(minimum_clearance_m=float(clear.min()),collision=bool(len(contacts)),first_contact_interval_s=[float(contacts[0]*dt),float((contacts[0]+1)*dt)] if len(contacts) else None,
                crossing_event_applicable=bool(applicable),crossing_start_censored=bool(applicable and not len(start)),
                pedestrian_crossing_start_s=float(start[0]*dt) if len(start) else None,ego_arrival_s=first_cross(ego[:,0]+p[1],ped[0,0]-p[3],dt),ego_rear_clear_s=first_cross(ego[:,0]-p[1],ped[0,0]+p[3],dt),
                pedestrian_corridor_entry_s=first_cross(ped[:,1],ego[0,1]-p[2]-p[3],dt),pedestrian_corridor_clear_s=first_cross(ped[:,1],ego[0,1]+p[2]+p[3],dt),
                ego_goal_time_s=ego_goal,pedestrian_goal_time_s=ped_goal,ego_goal_censored=ego_goal is None,pedestrian_goal_censored=ped_goal is None,
                ego_delay_s=max(0.,ego_goal-free_ego) if ego_goal is not None else None,pedestrian_delay_s=max(0.,ped_goal-free_ped) if ped_goal is not None else None,
                ego_remaining_m=max(0.,p[5]-ego[-1,0]),pedestrian_remaining_m=max(0.,p[6]-ped[-1,1]),ego_delay_proxy_s=max(0.,estimate(ego[:,0],p[5],max(ego[0,2],.1))-free_ego),pedestrian_delay_proxy_s=max(0.,estimate(ped[:,1],p[6],p[7])-free_ped),
                pedestrian_waiting_s=float((ped[1:,4]==1).sum()*dt),ego_progress_m=float(min(p[5],ego[-1,0])-ego[0,0]),pedestrian_progress_m=float(ped[-1,1]-ped[0,1]),
                acceleration_rms_mps2=float(np.sqrt(np.mean(acceleration[1:]**2))),jerk_rms_mps3=float(np.sqrt(np.mean(jerk**2))),peak_absolute_jerk_mps3=float(np.abs(jerk).max()))


def compare(actual,expected,label):
    if expected is None:
        if actual is not None:raise ValueError(label+' censoring differs')
    elif isinstance(expected,bool):
        if actual is not expected:raise ValueError(label+' boolean differs')
    elif not np.allclose(actual,expected,atol=1e-8,rtol=1e-8):raise ValueError(label+' numeric value differs')


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--results',type=Path,required=True);parser.add_argument('--output',type=Path,required=True);args=parser.parse_args();started=time.time()
    parent=json.loads((args.results/'summary.json').read_text());config=json.loads((args.results/'protocol.json').read_text());p=pack_parameters(config)
    if parent['status']!='COMPLETE' or digest(args.results/'trajectories.npz')!=parent['trajectories_sha256'] or digest(Path(config['source_protocol_path']))!=parent['protocol_sha256']:raise ValueError('Complete source-bound probe required')
    scenarios=json.loads((args.results/'scenarios.json').read_text());n=len(scenarios);g=config['initial_grid'];keys=['ego_distance_to_crossing_m','ego_speed_mps','pedestrian_phase','actual_gap_margin_s','actual_safe_evidence_duration_s']
    expected_grid=set(product(*(g[k] for k in keys)));actual_grid={(s['ego_distance_m'],s['cruise_speed_mps'],s['phase'],s['actual_gap_margin_s'],s['actual_safe_evidence_s']) for s in scenarios}
    if actual_grid!=expected_grid or n!=len(expected_grid) or n!=parent['scenarios']:raise ValueError('Full grid differs')
    with np.load(args.results/'trajectories.npz',allow_pickle=False) as z:data={key:z[key] for key in z.files}
    steps=round(config['simulation_horizon_s']/p[0]);horizon=round(config['prediction_horizon_s']/p[0]);interval=round(config['replan_interval_s']/p[0]);decision_steps=list(range(0,steps,interval));times=data['times_s'];weights=np.array(config['response_model']['prediction_type_probabilities'])
    if not np.array_equal(times,np.arange(steps+1)*p[0]):raise ValueError('Simulator clock differs')
    for name in ['paired_ego','rolling_ego']:
        if data[name].shape!=(n,3,steps+1,5) or not np.isfinite(data[name]).all():raise ValueError('Ego trajectory axes differ')
    for name in ['paired_pedestrian','rolling_pedestrian']:
        if data[name].shape!=(n,3,steps+1,6) or not np.isfinite(data[name]).all():raise ValueError('Pedestrian trajectory axes differ')
    if data['initial_responses'].shape!=(n,3,3,len(weights),horizon+1,2) or not np.isfinite(data['initial_responses']).all():raise ValueError('Response axes differ')
    rows={name:json.loads((args.results/(name+'.json')).read_text()) for name in ['paired_metrics','replay_metrics','rolling_metrics','initial_prediction_metrics','rolling_group_summary']};lookup={s['scenario_id']:i for i,s in enumerate(scenarios)}
    oracle=GeometryOracle(p);counts=Counter();free={}
    for i,scene in enumerate(scenarios):
        initial=np.array(scene['initial_ego']);ped=np.array(scene['initial_pedestrian']);phase=config['phase_initialization'][scene['phase']]
        compare(initial,[-scene['ego_distance_m'],phase['ego_y_m'],scene['cruise_speed_mps'],0.,0.],'initial ego')
        compare(ped[:2],[phase['pedestrian_x_m'],phase['pedestrian_y_m']],'initial pedestrian')
        identity=hashlib.sha256(np.r_[initial,ped,scene['actual_gap_margin_s'],scene['actual_safe_evidence_s'],scene['cruise_speed_mps'],float(scene['route_overlap'])].astype(np.float64).tobytes()).hexdigest()
        if identity!=scene['paired_initial_sha256']:raise ValueError('Paired identity differs')
        free_ego=independent_ego(initial,np.full(steps,2),scene['cruise_speed_mps'],config['ego_control'],p[0]);free_ped=np.minimum(p[6],ped[1]+np.arange(steps+1)*p[0]*p[7]);e_time=first_cross(free_ego[:,0],p[5],p[0]);h_time=first_cross(free_ped,p[6],p[0])
        free[i]=(e_time if e_time is not None else steps*p[0]+max(0.,p[5]-free_ego[-1,0])/scene['cruise_speed_mps'],h_time if h_time is not None else steps*p[0]+max(0.,p[6]-free_ped[-1])/p[7])
        for family in ['paired','rolling']:
            for a in range(3):
                ego=data[family+'_ego'][i,a];human=data[family+'_pedestrian'][i,a]
                compare(ego[0],initial,'paired/rolling initial ego');compare(human[0],ped,'paired/rolling initial human')
                actions=np.full(steps,a) if family=='paired' else np.repeat(data['decision_actions'][i,a],interval)[:steps]
                compare(ego,independent_ego(initial,actions,scene['cruise_speed_mps'],config['ego_control'],p[0]),'ego control integration')
                if (np.diff(human[:,1])<-1e-10).any() or (np.diff(human[:,1])>p[7]*p[0]+1e-10).any() or (np.diff(human[:,4])<0).any():raise ValueError('Human motion/phase contract differs')
                compare(human[1:,3],np.diff(human[:,1])/p[0],'visible pedestrian velocity');counts['control_and_motion_traces']+=1
        response=data['initial_responses'][i]
        for method in [0,1]:
            if any(not np.array_equal(response[method,0],response[method,a]) for a in [1,2]):raise ValueError('Independent initial response changes with plan')
            counts['independent_response_cases']+=1
        if not scene['route_overlap']:
            for family in ['paired_pedestrian','rolling_pedestrian']:
                if any(not np.array_equal(data[family][i,0],data[family][i,a]) for a in [1,2]):raise ValueError('Non-conflict actual response changes')
            for method in range(3):
                if any(not np.array_equal(response[method,0],response[method,a]) for a in [1,2]):raise ValueError('Non-conflict predicted response changes')
            counts['nonconflict_cases']+=1
    for family,name in [('paired','paired_metrics'),('replay','replay_metrics'),('rolling','rolling_metrics')]:
        seen=set()
        for row in rows[name]:
            s=lookup[row['scenario_id']];a=ACTIONS.index(row['action']) if family!='rolling' else PREDICTORS.index(row['predictor']);key=(s,a)
            if key in seen:raise ValueError('Duplicate published rollout')
            seen.add(key);ego=data['rolling_ego' if family=='rolling' else 'paired_ego'][s,a];ped=data['rolling_pedestrian'][s,a] if family=='rolling' else data['paired_pedestrian'][s,0 if family=='replay' else a]
            if family=='paired' and row['paired_initial_sha256']!=scenarios[s]['paired_initial_sha256']:raise ValueError('Published pairing differs')
            expected=expected_metrics(ego,ped,oracle.clearances(ego,ped),p,*free[s])
            if family=='rolling':expected['action_switches']=int(np.count_nonzero(np.diff(data['decision_actions'][s,a])))
            for k,v in expected.items():compare(row['metrics'][k],v,family+'/'+k);counts['published_metric_fields']+=1
            counts['published_rollouts']+=1
        if len(seen)!=n*3:raise ValueError('Published rollout coverage incomplete')
    by_visible=defaultdict(list)
    for i,scene in enumerate(scenarios):by_visible[(scene['ego_distance_m'],scene['cruise_speed_mps'],scene['phase'])].append(i)
    for indexes in by_visible.values():
        reference=data['initial_responses'][indexes[0]]
        if any(data['initial_input_sha256'][indexes[0]]!=data['initial_input_sha256'][i] for i in indexes[1:]):raise ValueError('Private type changed visible input hash')
        if any(not np.array_equal(reference,data['initial_responses'][i]) for i in indexes[1:]):raise ValueError('Hidden actual type changed a fixed visible prediction')
    counts['visible_initial_groups']=len(by_visible)
    seen=set()
    for row in rows['initial_prediction_metrics']:
        s=lookup[row['scenario_id']];m=PREDICTORS.index(row['predictor']);a=ACTIONS.index(row['action']);key=(s,m,a)
        if key in seen:raise ValueError('Duplicate prediction metric')
        seen.add(key);pred=data['initial_responses'][s,m,a];gt=data['paired_pedestrian'][s,a,:horizon+1,:2];ego=data['paired_ego'][s,a,:horizon+1]
        distance=np.linalg.norm(pred[:,1:]-gt[None,1:],axis=-1);truth=oracle.clearances(ego,gt).min()<=0
        probability=float(sum(w*float(oracle.clearances(ego,path).min()<=0) for w,path in zip(weights,pred)))
        expected=dict(mean_hypothesis_ADE_m=float(weights@distance.mean(axis=1)),minK_ADE_m=float(distance.mean(axis=1).min()),mean_path_ADE_m=float(np.linalg.norm((weights[:,None,None]*pred[:,1:]).sum(axis=0)-gt[1:],axis=1).mean()),predicted_collision_probability=probability,actual_collision_in_prediction_horizon=bool(truth),collision_brier=float((probability-truth)**2),initial_plan_score=float(data['decision_scores'][s,m,0,a]))
        for k,v in expected.items():compare(row[k],v,'initial prediction/'+k)
        if row['input_sha256']!=str(data['initial_input_sha256'][s]):raise ValueError('Initial visible input binding differs')
        counts['initial_prediction_rows']+=1
    if len(seen)!=n*9:raise ValueError('Prediction metric coverage incomplete')
    sensitivities=json.loads((args.results/'response_sensitivity.json').read_text())
    if len(sensitivities)!=n or len({r['scenario_id'] for r in sensitivities})!=n:raise ValueError('Response sensitivity coverage differs')
    for row in sensitivities:
        i=lookup[row['scenario_id']];paths=data['paired_pedestrian'][i];differences=[np.linalg.norm(paths[a,1:,:2]-paths[b,1:,:2],axis=1).mean() for a in range(3) for b in range(a)]
        start_times=[]
        for path in paths:
            start=np.flatnonzero(path[:,4]==2);start_times.append(float(start[0]*p[0]) if len(start) else None)
        for actual,expected in zip(row['crossing_start_times_s'],start_times):compare(actual,expected,'response start time')
        finite=[v for v in start_times if v is not None]
        compare(row['maximum_pair_mean_response_difference_m'],max(differences),'response displacement variation');compare(row['finite_start_range_s'],max(finite)-min(finite) if finite else None,'response start range')
        applicable=scenarios[i]['route_overlap']
        if row['crossing_event_applicable']!=applicable or row['censored_starts']!=(sum(t is None for t in start_times) if applicable else 0) or row['not_applicable_starts']!=(0 if applicable else 3):raise ValueError('Response event applicability/censoring differs')
        counts['response_sensitivity_rows']+=1
    traces=set()
    for line in (args.results/'decision_trace.jsonl').open():
        r=json.loads(line);s=lookup[r['scenario_id']];m=PREDICTORS.index(r['predictor']);step=round(r['time_s']/p[0]);d=decision_steps.index(step);key=(s,m,d)
        if key in traces:raise ValueError('Duplicate decision')
        traces.add(key)
        if r['time_s']!=times[step] or r['observed_through_s']!=times[step]:raise ValueError('Decision uses a future observation')
        ego=data['rolling_ego'][s,m];ped=data['rolling_pedestrian'][s,m];first=int(np.searchsorted(times[:step+1],times[step]-config['execution_rules']['history_duration_s']-1e-10))
        e_history=np.column_stack([times[first:step+1],ego[first:step+1]]);h_history=np.column_stack([times[first:step+1],ped[first:step+1,:4]])
        values=[ego[step],ped[step,:4],e_history,h_history,np.array([scenarios[s]['cruise_speed_mps'],float(scenarios[s]['route_overlap'])])]
        h=hashlib.sha256()
        for value in values:h.update(np.ascontiguousarray(value,dtype=np.float64).tobytes())
        if h.hexdigest()!=r['input_sha256']:raise ValueError('Decision input contains a different observation prefix')
        snapshot=WorldSnapshot(float(times[step]),ego[step],ped[step,:4],e_history,h_history,scenarios[s]['cruise_speed_mps'],scenarios[s]['route_overlap']);plans=generate_ego_plans(snapshot,horizon,p);responses=predict_responses(snapshot,plans,PREDICTORS[m],config,p);scores,details=evaluate_plans(snapshot,plans,responses,config,p)
        compare(r['candidate_scores'],scores,'causal candidate scores');compare(data['decision_scores'][s,m,d],scores,'saved candidate scores');compare(r['collision_probabilities'],[x['collision_probability'] for x in details],'causal candidate collision risk')
        if r['selected_action']!=ACTIONS[int(scores.argmin())] or int(data['decision_actions'][s,m,d])!=int(scores.argmin()):raise ValueError('Selected action differs')
        counts['causal_decisions_replayed']+=1
    if len(traces)!=n*3*len(decision_steps):raise ValueError('Decision trace coverage incomplete')
    for aggregate in rows['rolling_group_summary']:
        group=[r for r in rows['rolling_metrics'] if r['phase']==aggregate['phase'] and r['predictor']==aggregate['predictor']]
        if aggregate['runs']!=len(group):raise ValueError('Grouped rollout count differs')
        for field,v in aggregate.items():
            if not isinstance(v,dict):continue
            samples=[r['metrics'][field] for r in group if r['metrics'][field] is not None];compare(v['mean'],float(np.mean(samples)) if samples else None,'group mean')
            if v['count']!=len(samples) or v['missing']!=len(group)-len(samples):raise ValueError('Group censoring differs')
            counts['grouped_metric_fields']+=1
    args.output.mkdir(parents=True,exist_ok=False)
    result=dict(status='COMPLETE',passed=True,scenarios=n,counts=dict(counts),geometry_interval_requests=oracle.requested_intervals,distinct_shapely_intervals=oracle.distinct_intervals,trajectory_sha256=parent['trajectories_sha256'],source_summary_sha256=digest(args.results/'summary.json'),verification='All trajectory families and prediction risks checked with Shapely; all causal decisions replayed from observed prefixes; all published core metrics and group summaries reconstructed',elapsed_s=time.time()-started)
    save(args.output/'summary.json',result);print(json.dumps(result))


if __name__=='__main__':main()
