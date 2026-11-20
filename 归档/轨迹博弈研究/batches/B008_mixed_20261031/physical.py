"""Shared actor and collision-sensor setup for mixed interventions and physical gates."""
import math
import queue
from trajectory_game.carla_support import actor_state
from trajectory_game.actor_lifecycle import capture,snapshot_membership


ROLES=['ego','merger','crosser']


def contact_spec(case,kind):
    if case=='crossing_traverse':return None,(),(),{}
    if case=='contact_merger':return 'ego',('ego','merger'),('ego','merger'),{'merger':[8.,0.,0.,.5]}
    if case in ['contact_crosser','post_contact_lifecycle']:
        return 'ego',('ego','crosser'),('ego',) if kind=='pedestrian' else ('ego','crosser'),{'crosser':[8.,0.,-90.,1. if kind=='pedestrian' else .5]}
    if case=='contact_merger_crosser':
        return 'merger',('merger','crosser'),('merger',) if kind=='pedestrian' else ('merger','crosser'),{'merger':[8.,0.,0.,.5],'crosser':[16.,0.,-90.,1. if kind=='pedestrian' else .5]}
    raise ValueError('Unknown physical contact case')


def contact_proof(events,pair,observers,minimum_impulse):
    return {role:any(e['other_role']==next(p for p in pair if p!=role) and math.sqrt(sum(x*x for x in e['impulse']))>=minimum_impulse for e in events[role]) for role in observers}


def route_location(carla,start,s,y=0.,z=.5):
    f=start.get_forward_vector();r=start.get_right_vector();p=start.location
    return carla.Location(x=p.x+s*f.x+y*r.x,y=p.y+s*f.y+y*r.y,z=p.z+z)


def spawn_actors(world,carla,start,kind,seed,settings,owned,layout=None):
    if kind not in ['pedestrian','bicycle']:raise ValueError('Unknown crossing body')
    poses={'ego':[0.,0.,0.,.5],'merger':[8.,-3.5,0.,.5],
        'crosser':[settings['cross_conflict_s_m'],4.2,-90.,1. if kind=='pedestrian' else .5]}
    if layout is not None:
        if not set(layout)<=set(ROLES):raise ValueError('Unknown spawn role')
        for role,pose in layout.items():
            if len(pose)!=4 or any(type(v) not in [int,float] or not math.isfinite(v) for v in pose):raise ValueError('Invalid spawn pose')
            poses[role]=list(pose)
    lib=world.get_blueprint_library();actors={}
    for role in ROLES:
        if role=='ego':bp=lib.find('vehicle.lincoln.mkz_2020');bp.set_attribute('role_name','hero')
        elif role=='merger':bp=lib.find('vehicle.tesla.model3')
        elif kind=='bicycle':bp=lib.find('vehicle.diamondback.century')
        else:
            walkers=sorted(lib.filter('walker.pedestrian.*'),key=lambda b:b.id);bp=walkers[seed%len(walkers)]
            if bp.has_attribute('is_invincible'):bp.set_attribute('is_invincible','false')
        s,y,offset,z=poses[role]
        actor=world.spawn_actor(bp,carla.Transform(route_location(carla,start,s,y,z),carla.Rotation(yaw=start.rotation.yaw+offset)))
        owned.append(actor);actors[role]=actor
        if role!='crosser' or kind=='bicycle':actor.apply_control(carla.VehicleControl(brake=1.))
    return actors


def attach_collision_sensors(world,carla,actors,owned):
    events={r:[] for r in ROLES};role_by_id={a.id:r for r,a in actors.items()};registered={}
    for role,actor in actors.items():
        sensor=world.spawn_actor(world.get_blueprint_library().find('sensor.other.collision'),carla.Transform(),attach_to=actor);owned.append(sensor)
        def callback(event,key=role):
            events[key].append({'frame':event.frame,'other_id':event.other_actor.id,
                'other_role':role_by_id.get(event.other_actor.id,'environment'),'other_type':event.other_actor.type_id,
                'impulse':[event.normal_impulse.x,event.normal_impulse.y,event.normal_impulse.z]})
        sensor.listen(callback);registered[role]={'sensor_id':sensor.id,'actor_id':actor.id,'actor_type':actor.type_id}
    return events,registered


def camera(world,carla,width,height,fov,transform,owned,parent=None):
    bp=world.get_blueprint_library().find('sensor.camera.rgb')
    for key,value in [('image_size_x',width),('image_size_y',height),('fov',fov),('sensor_tick',0)]:bp.set_attribute(key,str(value))
    sensor=world.spawn_actor(bp,transform,attach_to=parent) if parent is not None else world.spawn_actor(bp,transform)
    owned.append(sensor);images=queue.Queue();sensor.listen(images.put);return sensor,images


def pair_geometry(states):
    from shapely.geometry import MultiPoint
    import itertools
    polygons={r:MultiPoint([(p[0],p[1]) for p in state['bounding_box_world_vertices_m']]).convex_hull for r,state in states.items()}
    return {'_'.join(pair):{'clearance_m':float(polygons[pair[0]].distance(polygons[pair[1]])),
        'intersection_area_m2':float(polygons[pair[0]].intersection(polygons[pair[1]]).area)} for pair in itertools.combinations(ROLES,2)}


def capture_states(world,actors,minimum_extent_m):
    snapshot=world.get_snapshot();present=snapshot_membership(snapshot,actors)
    raw,availability=capture(actors,actor_state,present,minimum_extent_m)
    return raw,{'world_snapshot_frame':snapshot.frame,'present_actor_ids':present,'actor_availability':availability,
        'missing_actor_roles':[role for role,value in availability.items() if value['status']!='live']}


def applied_controls(actors,available_roles,kind):
    values={};errors={}
    for role in available_roles:
        try:
            c=actors[role].get_control()
            values[role]={'speed':c.speed,'direction':[c.direction.x,c.direction.y,c.direction.z]} if role=='crosser' and kind=='pedestrian' else {'steer':c.steer,'throttle':c.throttle,'brake':c.brake}
        except Exception as error:errors[role]=repr(error)
    return values,errors
