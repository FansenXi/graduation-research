"""CARLA adapters extracted from the verified B000 harness (90f0a4b)."""
import math
import queue
import time


def select_route(world,protocol,carla):
    choices=[]
    length=protocol['route_length_m']
    for start in sorted(world.get_map().get_spawn_points(),key=lambda p:(p.location.x,p.location.y)):
        first=world.get_map().get_waypoint(start.location,project_to_road=True,lane_type=carla.LaneType.Driving)
        right=first.get_right_lane()
        if right is not None and right.lane_type==carla.LaneType.Driving:
            continue
        route=[first]
        for _ in range(math.ceil(length/2.)):
            next_points=route[-1].next(2.)
            if len(next_points)!=1:break
            nxt=next_points[0]
            yaw=abs((nxt.transform.rotation.yaw-first.transform.rotation.yaw+180)%360-180)
            left=nxt.get_left_lane()
            if nxt.is_junction or yaw>5. or left is None or left.lane_type!=carla.LaneType.Driving:
                break
            a=nxt.transform.get_forward_vector();b=left.transform.get_forward_vector()
            if a.x*b.x+a.y*b.y<.99:break
            route.append(nxt)
        if (len(route)-1)*2.>=length and not first.is_junction:
            choices.append(route)
    if not choices:raise RuntimeError('No straight route with a same-direction adjacent lane')
    return choices[protocol.get('route_index',0)]


def actor_state(actor):
    t=actor.get_transform();v=actor.get_velocity();box=actor.bounding_box
    return {'id':actor.id,'type':actor.type_id,'position_m':[t.location.x,t.location.y,t.location.z],
        'rotation_deg':[t.rotation.roll,t.rotation.pitch,t.rotation.yaw],
        'velocity_mps':[v.x,v.y,v.z],
        'bounding_box_world_vertices_m':[[p.x,p.y,p.z] for p in box.get_world_vertices(t)]}


def matching_frame(buffer,frame,timeout=20):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        try:value=buffer.get(timeout=min(1.,max(.01,deadline-time.monotonic())))
        except queue.Empty:continue
        if value.frame==frame:return value
        if value.frame>frame:raise RuntimeError('Sensor frame exceeds world frame')
    raise TimeoutError('Camera frame timed out')
