"""Task lookup and shared convex-polygon geometry."""
from __future__ import annotations
import math
from .contracts import SceneSpec, GoalSpec
__all__=['validate_scene','resolve_goal','clearance_m','overlap_area_m2','inside_goal','rectangle_vertices']
_EPS=1e-10

def _cross(a,b,c):
    return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])

def _area(poly):
    return sum(p[0]*q[1]-q[0]*p[1] for p,q in zip(poly,poly[1:]+poly[:1]))*.5

def _ccw(poly):
    poly=tuple(tuple(p) for p in poly)
    if len(poly)<3 or any(len(p)!=2 or not all(math.isfinite(v) for v in p) for p in poly):
        raise ValueError('geometry: finite polygon with at least three vertices required')
    return poly if _area(poly)>=0 else tuple(reversed(poly))

def overlap_area_m2(polygon_a,polygon_b):
    output=list(_ccw(polygon_a));clip=_ccw(polygon_b)
    for a,b in zip(clip,clip[1:]+clip[:1]):
        source=output;output=[]
        if not source:break
        p=source[-1];p_side=_cross(a,b,p)
        for q in source:
            q_side=_cross(a,b,q)
            if (q_side>=-_EPS)!=(p_side>=-_EPS):
                denominator=p_side-q_side
                if abs(denominator)>_EPS:
                    t=p_side/denominator
                    output.append((p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1])))
            if q_side>=-_EPS:output.append(q)
            p=q;p_side=q_side
    return abs(_area(tuple(output))) if len(output)>=3 else 0.

def _point_segment(p,a,b):
    dx=b[0]-a[0];dy=b[1]-a[1];den=dx*dx+dy*dy
    t=max(0.,min(1.,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/den)) if den>_EPS else 0.
    return math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy)

def _intersect(a,b,c,d):
    x1,x2,x3,x4=_cross(a,b,c),_cross(a,b,d),_cross(c,d,a),_cross(c,d,b)
    if x1*x2<-_EPS and x3*x4<-_EPS:return True
    return min(_point_segment(a,c,d),_point_segment(b,c,d),_point_segment(c,a,b),_point_segment(d,a,b))<=_EPS

def clearance_m(polygon_a,polygon_b):
    a=_ccw(polygon_a);b=_ccw(polygon_b)
    if overlap_area_m2(a,b)>_EPS:return 0.
    result=math.inf
    for p,q in zip(a,a[1:]+a[:1]):
        for r,s in zip(b,b[1:]+b[:1]):
            if _intersect(p,q,r,s):return 0.
            result=min(result,_point_segment(p,r,s),_point_segment(q,r,s),_point_segment(r,p,q),_point_segment(s,p,q))
    return result

def rectangle_vertices(position_sl_m,half_extent_m,heading_rad):
    if len(position_sl_m)!=2 or len(half_extent_m)!=2 or min(half_extent_m)<=0 or not all(math.isfinite(x) for x in (*position_sl_m,*half_extent_m,heading_rad)):
        raise ValueError('geometry: finite center and positive extents required')
    s,l=position_sl_m;hs,hl=half_extent_m;c=math.cos(heading_rad);v=math.sin(heading_rad)
    return tuple((s+c*x-v*y,l+v*x+c*y) for x,y in [(hs,hl),(-hs,hl),(-hs,-hl),(hs,-hl)])

def inside_goal(position_sl_m,goal:GoalSpec):
    center=goal.region['center_sl_m']
    return math.dist(position_sl_m,center)<=goal.region['radius_m']

def resolve_goal(scene:SceneSpec,actor_id:str,goal_ref:str)->GoalSpec:
    for actor in scene.actors:
        if actor.actor_id==actor_id:
            for goal in (actor.task.final_goal,*actor.task.temporary_goals):
                if goal.goal_ref==goal_ref:return goal
    raise ValueError(f'goal: {actor_id} cannot resolve {goal_ref}')

def validate_scene(scene:SceneSpec)->None:
    ids=[a.actor_id for a in scene.actors]
    if not ids or len(ids)!=len(set(ids)):raise ValueError('scene.actors: unique nonempty actor IDs required')
    if sum(a.role=='ego' for a in scene.actors)!=1:raise ValueError('scene.actors: exactly one ego required')
    if any(type(v)is not int or v<0 for v in [scene.timeout_frames,scene.tail_frames,scene.warmup_frames]) or scene.timeout_frames<=0:
        raise ValueError('scene: invalid frame budget')
    if scene.road_frame!='road_s_l_right_v1':raise ValueError('scene.road_frame: unsupported coordinate frame')
    families = {'pedestrian_cross': [('ego', 'vehicle'), ('npc', 'pedestrian')],
                'vehicle_merge': [('ego', 'vehicle'), ('npc', 'vehicle')],
                'bicycle_cross': [('ego', 'vehicle'), ('npc', 'bicycle')],
                'merge_pedestrian': [('ego', 'vehicle'), ('npc', 'pedestrian'), ('npc', 'vehicle')]}
    if scene.family not in families or sorted((a.role, a.kind) for a in scene.actors) != families[scene.family]:
        raise ValueError('scene.actors: unsupported role/kind combination')
    merge = scene.public_geometry.merge
    if scene.family in ('vehicle_merge', 'merge_pedestrian'):
        if (merge is None or not 0 <= merge.start_s_m < merge.end_s_m <= scene.map['route_length_m']
                or not math.isclose(abs(merge.source_lane_l_m-merge.target_lane_l_m), merge.lane_width_m, abs_tol=.25)
                or merge.lane_width_m <= 0):
            raise ValueError('scene: invalid adjacent merge lanes or interval')
        if len({tuple(a.task.final_goal.region['center_sl_m']) for a in scene.actors if a.kind == 'vehicle'}) != 1:
            raise ValueError('scene: merge requires one shared pass line')
    elif merge is not None:
        raise ValueError('scene: merge geometry requires vehicle_merge')
    for actor in scene.actors:
        rectangle_vertices(actor.initial_state.position_sl_m,actor.point_half_extent_m,actor.initial_state.body_heading_rad)
        goals=(actor.task.final_goal,*actor.task.temporary_goals)
        if len({g.goal_ref for g in goals})!=len(goals):raise ValueError('task: duplicate goal IDs')
        if actor.task.final_goal.kind!='final' or any(g.kind!='temporary' for g in actor.task.temporary_goals):raise ValueError('task: wrong goal kind')
        for goal in goals:
            if goal.owner_actor_id!=actor.actor_id:raise ValueError('task: goal owned by another actor')
            center=goal.region['center_sl_m'];radius=goal.region['radius_m']
            if len(center)!=2 or not all(math.isfinite(x) for x in center) or not math.isfinite(radius) or radius<=0:raise ValueError('task: invalid goal region')
        vehicle_merge = merge is not None and actor.kind == 'vehicle'
        ego_pass_line = actor.role == 'ego' and actor.kind == 'vehicle' and actor.task.completion_rule == 'past_goal_line'
        expected = 'past_goal_line' if vehicle_merge or ego_pass_line else 'inside_goal_and_stopped'
        if actor.task.completion_rule != expected or actor.task.dwell_frames < 1:
            raise ValueError('task: unsupported completion rule')
        if vehicle_merge:
            line, lane = actor.task.final_goal.region['center_sl_m']
            runout = actor.task.runout_s_m
            if (lane != merge.target_lane_l_m or runout is None or not merge.end_s_m <= line < runout <= scene.map['route_length_m']
                    or actor.task.temporary_goals or not actor.blueprint.startswith('vehicle.')):
                raise ValueError('task: invalid merge pass line or runout')
        elif ego_pass_line:
            line, lane = actor.task.final_goal.region['center_sl_m']
            lo, hi = scene.public_geometry.ego_lane_lateral_bounds_m
            runout = actor.task.runout_s_m
            if (not lo <= lane <= hi or runout is None
                    or not scene.public_geometry.conflict_s_m < line < runout <= scene.map['route_length_m']
                    or actor.task.temporary_goals):
                raise ValueError('task: invalid ego pass line or runout')
