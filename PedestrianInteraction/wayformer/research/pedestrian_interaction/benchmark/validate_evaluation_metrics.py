"""Small independent analytic and boundary cases, not outcome tuning."""
import argparse
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import importlib.util
import sys

m=None


def main(args):
    global m
    spec=importlib.util.spec_from_file_location('b112_explicit_metric',args.metrics_source)
    m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
    modules,sources=m.load_reused(args.project)
    engine,rolling,geometry=(modules[k] for k in ('engine','rolling','route_geometry'))
    results={}
    def record(name,value):results[name]=value
    route=geometry.Route([(0.,0.),(20.,0.)])
    footprint=(1.,.5,.2)
    endpoint_gaps=[engine.swept_clearance(p,p,*footprint) for p in ((-3.,0.),(3.,0.))]
    sweep=m.swept_constant_jerk(engine,geometry,route,engine.Vehicle(5.,0.,0.),.1,0.,(2.,0.),(8.,0.),footprint)
    assert min(endpoint_gaps)>0 and sweep['collision'] is True
    record('contact_between_safe_endpoints',dict(endpoints=endpoint_gaps,sweep=sweep))
    tangent=engine.swept_clearance((-3.,.7),(3.,.7),*footprint)
    separate=engine.swept_clearance((-3.,.7001),(3.,.7001),*footprint)
    assert abs(tangent)<1e-12 and separate>0
    record('tangent_is_contact',dict(tangent=tangent,separated=separate))
    initial=engine.swept_clearance((0.,0.),(0.,0.),*footprint)
    assert initial<0
    record('initial_overlap',initial)
    # Exact relative x is 1.3-t+t^2, with min 1.05 at t=.5. The
    # endpoint-linear approximation is constantly 1.3 and misses the contact.
    state=engine.Vehicle(5.,2.,-2.)
    old=engine.swept_clearance((1.3,0.),(1.3,0.),*footprint)
    nonlinear=m.swept_constant_jerk(engine,geometry,route,state,1.,0.,(6.3,0.),(7.3,0.),footprint)
    exact=1.05-1.-.2
    assert old>0 and nonlinear['collision'] is True and nonlinear['lower_m']<=exact+1e-10<=nonlinear['upper_m']+1e-10
    assert nonlinear['upper_m']-nonlinear['lower_m']<2.1e-4
    record('constant_acceleration_contact_missed_by_linear_endpoints',dict(old_gap=old,exact_gap=exact,bounded=nonlinear))
    # The same failure exists at the actual 0.1s clock: x_rel=1.201-.1t+t^2.
    fine=m.swept_constant_jerk(engine,geometry,route,state,.1,0.,(6.201,0.),(6.391,0.),footprint)
    assert fine['collision'] is True and fine['lower_m']<=-.0015+1e-10<=fine['upper_m']+1e-10
    record('point_one_second_nonlinear_contact',fine)
    unknown=m.swept_constant_jerk(engine,geometry,route,engine.Vehicle(19.9,2.,0.),.1,0.,(3.,3.),(3.,3.),footprint)
    assert unknown['collision'] is None and unknown['status']=='unknown_route_coverage'
    record('unknown_route_not_clear',unknown)
    geometry.verify_geometry(engine.swept_clearance)
    record('inherited_route_geometry_regressions',6)
    t=m.crossing_time([0.,.1,.2],[0.,.4,.8],.6)
    assert abs(t-.15)<1e-12
    record('fractional_goal_crossing',t)
    assert m.crossing_time([0.,1.],[0.,.9],1.) is None
    r=m.completion_record(None,1.,2.,2.)
    assert r['timeout'] and r['delay_s'] is None and r['delay_lower_bound_s']==1.
    record('timeout_censored_not_extrapolated',r)
    stationary=m.completion_record(None,0.,1.,20.,already_complete=True)
    assert stationary['completed'] and stationary['completion_s']==0 and not stationary['timeout']
    record('remain_outside_goal_already_complete',stationary)
    failure=m.completion_record(None,1.,.5,20.,terminal_failure=True)
    assert failure['failure_terminated'] and not failure['incomplete_log']
    record('early_failure_retained',failure)
    assert abs(m.negative_acceleration_integral(-1.,1.,1.)-.25)<1e-12
    record('deceleration_zero_crossing_integral',.25)
    assert m.percentile([], .95) is None and abs(m.percentile([1,2,3,4],.95)-3.85)<1e-12
    record('p95_linear_interpolation',3.85)
    limits=dict(max_deceleration_mps2=3.,max_acceleration_mps2=2.,max_abs_jerk_mps3=4.)
    margin=m.braking_margin(engine,rolling,engine.Vehicle(5.,0.,0.),6.,limits)
    assert margin['value_m']==1. and not margin['safety_certificate']
    record('stationary_stopping_witness_not_certificate',margin)
    free=m.free_ego_reference(engine,rolling,engine.Vehicle(0.,3.5,-1.),20.,4.,limits)
    assert free['completion_s']>5. and free['braking_integral_mps']>0
    assert abs(free['segments'][-1]['end']['x']-20.)<1e-9
    record('same_initial_acceleration_free_reference',free)
    # A positive speed peak can occur inside the interval even if both endpoint
    # speeds respect the cap.
    violated=m.dynamics_bounds(engine.Vehicle(0.,1.,1.),1.,-2.,dict(limits,maximum_speed_mps=1.1))
    assert 'speed_limit' in violated
    record('internal_speed_peak_checked',violated)
    zero=dict(collision=False,constraint_violation=False,legal_both_completed=True,both_delay_s=0.)
    slow=dict(zero,both_delay_s=1.)
    crash=dict(zero,collision=True)
    assert m.hierarchy_key(zero)<m.hierarchy_key(slow)<m.hierarchy_key(crash)
    record('safety_then_completion_then_delay_no_zero_bug',True)
    rows=[dict(zero,timeout=False,both_delay_lower_bound_s=0.),
          dict(collision=False,constraint_violation=False,legal_both_completed=False,timeout=True,both_delay_s=None,both_delay_lower_bound_s=3.)]
    summary=m.summarize_runs(rows)
    assert summary['runs']==2 and summary['legal_both_completion_rate']==.5 and summary['successful_both_delay_mean_s']==0.
    assert summary['all_run_delay_lower_bound_mean_s']==1.5
    record('success_mean_does_not_hide_timeout',summary)
    unknown=dict(zero,legal_both_completed=None,timeout=False,both_delay_lower_bound_s=0.)
    rejected=False
    try:m.hierarchy_key(unknown)
    except ValueError:rejected=True
    summary_unknown=m.summarize_runs([unknown])
    assert rejected and summary_unknown['legal_both_completed'] is None and summary_unknown['legal_both_completion_rate'] is None
    assert summary_unknown['unknown_legal_completion']==1
    record('unknown_priority_is_not_legal_failure_or_success',summary_unknown)
    unknown_constraint=dict(unknown,constraint_violation=None)
    summary_constraint=m.summarize_runs([unknown_constraint])
    assert summary_constraint['unknown_constraints']==1 and summary_constraint['constraint_violations']==0
    record('unknown_constraint_is_counted_explicitly',summary_constraint)
    out=dict(status='PASS',created_at=datetime.datetime.now(datetime.timezone.utc).isoformat(),
        tests=len(results),results=results,reused_sources=sources,
        metric_source_sha256=hashlib.sha256(Path(m.__file__).read_bytes()).hexdigest(),
        validator_source_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        pid=os.getpid(),nice=os.nice(0),cpu_threads=1,physical_gpus=[],exit_code=0)
    args.output.parent.mkdir(exist_ok=True,parents=True)
    args.output.write_text(json.dumps(out,indent=2)+'\n')
    print(json.dumps(dict(status='PASS',tests=len(results),physical_gpus=[])))


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--project',type=Path,required=True);p.add_argument('--output',type=Path,required=True)
    p.add_argument('--metrics-source',type=Path,required=True)
    main(p.parse_args())
