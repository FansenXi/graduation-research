"""Capture current actor availability before creating a planning snapshot."""
import math
import time


def _safe_payload(value):
    if isinstance(value,float) and not math.isfinite(value):return None
    if isinstance(value,dict):return {k:_safe_payload(v) for k,v in value.items()}
    if isinstance(value,(tuple,list)):return [_safe_payload(v) for v in value]
    return value


def snapshot_membership(world_snapshot,actors):
    found=[]
    for actor in actors.values():
        snapshot=world_snapshot.find(actor.id)
        if snapshot is not None and snapshot.id==actor.id:found.append(actor.id)
    return found


def capture(actors,state_reader,present_ids,minimum_extent_m=1e-6):
    if type(minimum_extent_m) not in [int,float] or not math.isfinite(minimum_extent_m) or minimum_extent_m<=0:raise ValueError('Positive extent threshold required')
    present=set(present_ids);states={};availability={}
    for role,actor in actors.items():
        proxy_alive=bool(actor.is_alive);known={'actor_id':actor.id,'proxy_alive':proxy_alive,'snapshot_present':actor.id in present}
        if not known['snapshot_present'] or not proxy_alive:
            availability[role]={**known,'status':'removed'};continue
        try:
            state=state_reader(actor)
            fields=[state[k] for k in ['position_m','velocity_mps','rotation_deg']]
            vertices=state['bounding_box_world_vertices_m']
            valid=len(vertices)==8 and all(len(v)==3 for v in vertices+fields)
            valid=valid and all(type(x) in [int,float] and math.isfinite(x) for values in vertices+fields for x in values)
            valid=valid and state['id']==actor.id
            if not valid:availability[role]={**known,'status':'invalid_state','state':_safe_payload(state)};continue
            extents=[max(p[a] for p in vertices)-min(p[a] for p in vertices) for a in [0,1]]
            if min(extents)<=minimum_extent_m:
                availability[role]={**known,'status':'degenerate_geometry','projected_world_extents_m':extents,'state':state};continue
            states[role]=state;availability[role]={**known,'status':'live'}
        except Exception as error:availability[role]={**known,'status':'read_error','error':repr(error)}
    return states,availability


def drain_events(events,predicate,timeout_s=.5,clock=time.monotonic,sleep=time.sleep):
    if type(timeout_s) not in [int,float] or not math.isfinite(timeout_s) or not 0<=timeout_s<=2.:raise ValueError('Invalid collision drain limit')
    start=clock();deadline=start+timeout_s;captures=0
    while True:
        current={role:list(values) for role,values in events.items()};captures+=1;ready=bool(predicate(current));now=clock()
        if ready or now>=deadline:
            return {'events':current,'condition_met':ready,'elapsed_wall_s':now-start,'captures':captures,'world_ticks_requested':0}
        sleep(min(.01,deadline-now))


def contact_covers(roles,events):
    involved=set()
    for observer,values in events.items():
        for event in values:
            involved.add(observer)
            if event.get('other_role') in events:involved.add(event['other_role'])
    return bool(roles) and set(roles)<=involved
