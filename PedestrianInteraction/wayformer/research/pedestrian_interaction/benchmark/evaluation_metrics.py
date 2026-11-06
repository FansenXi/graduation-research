"""Independent closed-loop metrics over executed motion, reusing frozen geometry."""
from dataclasses import dataclass
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import sys


def load_reused(root):
    registry = json.loads((Path(root)/'batches/B097_pilot_closed_loop_response/protocol_v1.json').read_text())['sources']
    modules, hashes = {}, {}
    for key in ('engine', 'rolling', 'route_geometry'):
        ref = registry[key]
        path = Path(root)/ref['path']
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != ref['sha256']:
            raise ValueError('Frozen source differs: '+str(path))
        spec = importlib.util.spec_from_file_location('b112_'+key, path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        modules[key], hashes[key] = module, dict(path=str(path),sha256=actual)
    return modules, hashes


def percentile(values, probability):
    if not 0 <= probability <= 1:
        raise ValueError('Invalid quantile')
    x = sorted(float(v) for v in values)
    if not x:
        return None
    if not all(math.isfinite(v) for v in x):
        raise ValueError('Nonfinite metric')
    q = (len(x)-1)*probability
    lo, hi = math.floor(q), math.ceil(q)
    return x[lo]+(q-lo)*(x[hi]-x[lo])


def crossing_time(times, values, goal):
    """First threshold crossing, with interpolation; never extrapolate a timeout."""
    if not times or len(times)!=len(values) or any(b<=a for a,b in zip(times,times[1:])):
        raise ValueError('Invalid completion time series')
    if values[0]>=goal:
        return float(times[0])
    for ta,tb,a,b in zip(times,times[1:],values,values[1:]):
        if a<goal<=b:
            return float(ta+(tb-ta)*(goal-a)/(b-a))
    return None


def completion_record(time, free_time, end_time, deadline, already_complete=False, terminal_failure=False):
    if free_time<0 or end_time<0 or deadline<0 or end_time>deadline+1e-7:
        raise ValueError('Invalid task/free-time clock')
    time = 0. if already_complete else time
    completed = time is not None and time<=deadline+1e-9
    if completed and (time<0 or time>end_time+1e-7):
        raise ValueError('Goal lies beyond recorded execution')
    return dict(completed=completed,completion_s=float(time) if completed else None,
        delay_s=max(0.,time-free_time) if completed else None,
        delay_lower_bound_s=max(0.,(time if completed else end_time)-free_time),
        censored=not completed,timeout=not completed and end_time>=deadline-1e-7,
        incomplete_log=not completed and end_time<deadline-1e-7 and not terminal_failure,
        failure_terminated=not completed and terminal_failure,free_time_s=free_time)


def negative_acceleration_integral(a0, a1, duration):
    """Integral max(-a(t),0) for linear acceleration, including zero crossings."""
    if duration<0:
        raise ValueError('Negative interval')
    if a0<=0 and a1<=0:
        return -.5*(a0+a1)*duration
    if a0>=0 and a1>=0:
        return 0.
    fraction = -a0/(a1-a0)
    return -.5*a0*fraction*duration if a0<0 else -.5*a1*(1-fraction)*duration


def dynamics_bounds(state, duration, jerk, limits):
    end=state.advance(duration,jerk)
    speeds=[state.speed,end.speed]
    if jerk:
        t=-state.acceleration/jerk
        if 0<t<duration:
            speeds.append(state.advance(t,jerk).speed)
    errors=[]
    eps=1e-7
    if min(speeds)<-eps: errors.append('negative_speed')
    if max(speeds)>limits['maximum_speed_mps']+eps: errors.append('speed_limit')
    if min(state.acceleration,end.acceleration)<-limits['max_deceleration_mps2']-eps: errors.append('deceleration_limit')
    if max(state.acceleration,end.acceleration)>limits['max_acceleration_mps2']+eps: errors.append('acceleration_limit')
    if abs(jerk)>limits['max_abs_jerk_mps3']+eps: errors.append('jerk_limit')
    return errors


def braking_margin(engine, rolling, state, stop_station, limits):
    """Jerk-limited stopping witness using the inherited solver and initial a."""
    if stop_station is None:
        return dict(value_m=None,status='not_applicable')
    try:
        if abs(state.speed)<1e-8 and abs(state.acceleration)<1e-8:
            stopped=state
            segments=[]
        else:
            segments=rolling.settle(state,-max(0.,state.speed),limits['max_deceleration_mps2'],limits['max_abs_jerk_mps3'])
            stopped=rolling.advance(state,segments)
        if abs(stopped.speed)>1e-6 or abs(stopped.acceleration)>1e-6:
            raise ValueError('Stopping witness is not at rest')
        return dict(value_m=stop_station-stopped.x,status='physical_stopping_witness',
            stopping_station_m=stopped.x,stopping_time_s=sum(d for d,j in segments),
            safety_certificate=False)
    except ValueError as e:
        return dict(value_m=None,status='stopping_witness_unavailable',reason=str(e),safety_certificate=False)


def free_ego_reference(engine, rolling, state, goal, cruise, limits):
    """Evaluator-only no-pedestrian reference, preserving the formal x/v/a."""
    if state.x>=goal:
        return dict(completion_s=0.,segments=[],braking_integral_mps=0.)
    segments=rolling.settle(state,cruise-state.speed,limits['max_acceleration_mps2'],limits['max_abs_jerk_mps3'])
    elapsed=braking=0.
    records=[]
    for duration,jerk in [*segments,(max(0.,goal-state.x)/max(cruise,1e-9)+10.,0.)]:
        if duration<=1e-12:
            continue
        if state.advance(duration,jerk).x>=goal:
            duration=_root_station(state,jerk,goal,duration)
            final=True
        else:
            final=False
        errors=dynamics_bounds(state,duration,jerk,dict(limits,maximum_speed_mps=cruise))
        if errors:
            raise ValueError('Invalid free reference: '+','.join(errors))
        end=state.advance(duration,jerk)
        records.append(dict(begin_s=elapsed,duration_s=duration,jerk_mps3=jerk,start=vars(state),end=vars(end)))
        braking+=negative_acceleration_integral(state.acceleration,end.acceleration,duration)
        elapsed+=duration
        state=end
        if final:
            return dict(completion_s=elapsed,segments=records,braking_integral_mps=braking)
    raise ValueError('Free reference did not reach the goal')


def _root_station(state, jerk, station, duration):
    lo,hi=0.,duration
    for _ in range(55):
        mid=(lo+hi)/2
        if state.advance(mid,jerk).x<station:lo=mid
        else:hi=mid
    return (lo+hi)/2


def swept_constant_jerk(engine, geometry, route, state, duration, jerk, p0, p1, footprint,
                        precision_m=1e-4, contact_epsilon_m=1e-8, max_depth=24):
    """Bound actual cubic ego + linear pedestrian motion by the reused sweep.

    Pedestrian route knots and speed changes must already split the interval.
    Each straight ego-route piece has |cubic - chord| <= max|a|*dt**2/8.
    """
    if duration<=0 or precision_m<=0:
        raise ValueError('Invalid sweep interval')
    end=state.advance(duration,jerk)
    if state.x<-1e-8 or end.x>route.s[-1]+1e-8 or end.x<state.x-1e-8:
        return dict(status='unknown_route_coverage',collision=None,lower_m=None,upper_m=None,pieces=0)
    cuts=[0.,duration]
    for station in route.s[1:-1]:
        if state.x<station<end.x:
            cuts.append(_root_station(state,jerk,station,duration))
    cuts=sorted(cuts)
    results=[]
    def evaluate(ta,tb,depth):
        a,b=state.advance(ta,jerk),state.advance(tb,jerk)
        pa=tuple(x+(y-x)*ta/duration for x,y in zip(p0,p1))
        pb=tuple(x+(y-x)*tb/duration for x,y in zip(p0,p1))
        raw=geometry.clearance(route,a.x,b.x,pa,pb,footprint,engine.swept_clearance)
        if raw is None:
            raise ValueError('Unexpected surveyed-route gap')
        error=max(abs(a.acceleration),abs(b.acceleration))*(tb-ta)**2/8.
        lo,hi=raw-error,raw+error
        ambiguous=lo<=contact_epsilon_m<hi
        if depth<max_depth and (error>precision_m or ambiguous and error>contact_epsilon_m/4):
            mid=(ta+tb)/2
            evaluate(ta,mid,depth+1)
            evaluate(mid,tb,depth+1)
        else:
            results.append((lo,hi,ta,tb,error))
    for ta,tb in zip(cuts,cuts[1:]):
        evaluate(ta,tb,0)
    lower=min(x[0] for x in results)
    upper=min(x[1] for x in results)
    # Route corner rotation is bounded by the inherited implementation. A bound
    # below zero at a corner is a possible contact until a smooth route is given.
    corner_possible=False
    for t in cuts[1:-1]:
        s=state.advance(t,jerk).x
        knot=min(route.s[1:-1],key=lambda q:abs(q-s))
        pt=tuple(x+(y-x)*t/duration for x,y in zip(p0,p1))
        corner=geometry.corner_bound(route,knot,pt,footprint,engine.swept_clearance)
        lower=min(lower,corner)
        corner_possible|=corner<=contact_epsilon_m
    collision=upper<=contact_epsilon_m
    return dict(status='contact' if collision else 'possible_contact' if lower<=contact_epsilon_m else 'clear',
        collision=collision if collision or lower>contact_epsilon_m else None,
        lower_m=lower,upper_m=upper,pieces=len(results),corner_bound_possible=corner_possible,
        maximum_chord_error_m=max(r[4] for r in results),
        first_contact_interval_s=next(([r[2],r[3]] for r in results if r[1]<=contact_epsilon_m),None))


def hierarchy_key(result):
    if result['collision'] is None:
        raise ValueError('Unknown collision coverage cannot enter a safety ranking')
    if result['constraint_violation'] is None or result['legal_both_completed'] is None:
        raise ValueError('Unknown constraint or legal completion cannot enter a legal ranking')
    delay=result.get('both_delay_s')
    return (int(bool(result['collision'])),int(bool(result['constraint_violation'])),
        int(not result['legal_both_completed']),math.inf if delay is None else delay)


def summarize_runs(rows):
    n=len(rows)
    successful=[r for r in rows if r['legal_both_completed'] is True]
    unknown_legal=sum(r['legal_both_completed'] is None for r in rows)
    unknown_constraints=sum(r['constraint_violation'] is None for r in rows)
    delays=[r['both_delay_s'] for r in successful]
    return dict(runs=n,collisions=sum(r['collision'] is True for r in rows),
        unknown_collision=sum(r['collision'] is None for r in rows),
        constraint_violations=sum(r['constraint_violation'] is True for r in rows),
        unknown_constraints=unknown_constraints,unknown_legal_completion=unknown_legal,
        known_legal_both_completed=len(successful),
        legal_both_completed=None if unknown_legal else len(successful),
        legal_both_completion_rate=len(successful)/n if n and not unknown_legal else None,
        timeouts=sum(bool(r['timeout']) for r in rows),
        successful_both_delay_mean_s=sum(delays)/len(delays) if delays else None,
        successful_both_delay_p95_s=percentile(delays,.95),
        all_run_delay_lower_bound_mean_s=sum(r['both_delay_lower_bound_s'] for r in rows)/n if n else None)
