"""Measured response and task metrics for matched independent-participant cases."""
import math
import statistics


def actors(row):
    return row.get('actors') or {role:row.get(role) for role in ['ego','other']}


def risk(row):
    if any(not isinstance(actors(row).get(role),dict) for role in ['ego','other']): return True
    return any(row['collisions'].values()) or row['footprint_intersection_area_m2'] > 0.


def difference(a,b):
    return None if a is None or b is None else b-a


def response_effect(left,right,start_step,position_threshold=.15,speed_threshold=.2):
    """Compare measured motion in the common physical interval before either risk."""
    common=[];end_reason='end_of_common_record'
    for a,b in zip(left,right):
        assert a['step']==b['step'] and abs(a['time_s']-b['time_s'])<1e-8
        if risk(a) or risk(b):end_reason='first_contact_overlap_or_missing_actor';break
        if a['step']>=start_step:common.append((a,b))
    positions=[math.dist(actors(a)['other']['position_m'][:2],actors(b)['other']['position_m'][:2]) for a,b in common]
    speeds=[abs(a['other_speed_mps']-b['other_speed_mps']) for a,b in common]
    assert all(set(a['other_control'])==set(b['other_control']) for a,b in common)
    controls=[abs(a['other_control'][key]-b['other_control'][key]) for a,b in common for key in a['other_control']]
    def first(values,threshold):return next((common[i][0]['time_s'] for i,value in enumerate(values) if value>threshold),None)
    return {'common_pre_risk_samples':len(common),'interval_start_s':common[0][0]['time_s'] if common else None,
            'interval_end_s':common[-1][0]['time_s'] if common else None,'interval_end_reason':end_reason,
            'NPC_position_RMSE_m':math.sqrt(statistics.mean(v*v for v in positions)) if positions else None,
            'maximum_NPC_position_difference_m':max(positions) if positions else None,
            'maximum_NPC_speed_difference_mps':max(speeds) if speeds else None,
            'maximum_NPC_control_difference':max(controls) if controls else None,
            'first_NPC_position_difference_s':first(positions,position_threshold),
            'first_NPC_speed_difference_s':first(speeds,speed_threshold)}


def prefix_difference(left,right,handoff_step):
    samples=[(a,b) for a,b in zip(left,right) if a['step']<=handoff_step]
    assert samples and samples[-1][0]['step']==handoff_step
    positions=[math.dist(actors(a)[role]['position_m'],actors(b)[role]['position_m']) for a,b in samples for role in ['ego','other']]
    velocities=[math.dist(actors(a)[role]['velocity_mps'],actors(b)[role]['velocity_mps']) for a,b in samples for role in ['ego','other']]
    controls=[abs(a[role+'_control'][key]-b[role+'_control'][key]) for a,b in samples if a['step']<handoff_step for role in ['ego','other'] for key in ['steer','throttle','brake']]
    return {'prefix_and_handoff_samples':len(samples),'maximum_actor_position_difference_m':max(positions),
            'maximum_actor_velocity_difference_mps':max(velocities),'maximum_prefix_control_difference':max(controls)}


def comfort_metrics(rows,start_s,ego_goal_s,dt_s):
    comfort=[]
    for row in rows:
        if risk(row):break
        if row['time_s']>=start_s and (ego_goal_s is None or row['time_s']<ego_goal_s):comfort.append(row)
    acceleration=[(b['ego_speed_mps']-a['ego_speed_mps'])/dt_s for a,b in zip(comfort,comfort[1:]) if b['step']==a['step']+1]
    return {'pre_risk_ego_acceleration_RMS_mps2':math.sqrt(statistics.mean(a*a for a in acceleration)) if acceleration else None,
            'pre_risk_peak_ego_braking_mps2':max(0.,-min(acceleration)) if acceleration else None,
            'comfort_interval_end_s':comfort[-1]['time_s'] if comfort else None}


def outcome(summary,rows,handoff_s,dt_s,waiting_threshold=.2):
    def waiting(role):
        goal=summary[role+'_goal_time_s'];speed='ego_speed_mps' if role=='ego' else 'other_speed_mps'
        return sum(r['time_s']>=handoff_s and (goal is None or r['time_s']<goal) and r.get(speed,float('inf'))<waiting_threshold for r in rows)*dt_s
    return {'status':summary['status'],'completed':summary['status']=='completed','collision':summary['collision'],
            'ego_completion':summary['ego_completion'],'NPC_completion':summary['other_completion'],
            'ego_goal_time_s':summary['ego_goal_time_s'],'NPC_start_time_s':summary['other_start_time_s'],
            'NPC_goal_time_s':summary['other_goal_time_s'],'both_goals_time_s':summary['both_goals_time_s'],
            'ego_waiting_after_handoff_s':waiting('ego'),'NPC_waiting_after_handoff_s':waiting('other'),
            'minimum_clearance_m':summary['min_footprint_clearance_m'],
            'peak_overlap_m2':summary['peak_footprint_intersection_area_m2'],
            'safety_tail_observed_s':summary['post_completion_observed_s'],
            'safety_tail_required_s':summary['post_completion_required_s'],
            **comfort_metrics(rows,handoff_s,summary['ego_goal_time_s'],dt_s),
            'planning_mean_ms':summary['planning_mean_ms'],'planning_p95_ms':summary['planning_p95_ms']}
