"""Project executed actor states and latch the three independent passage goals."""
import math
from mixed_rules import Actor,Snapshot


def validate_protocol(protocol,dt):
    if dt!=.05:raise ValueError('Mixed-scene physics is calibrated at0.05s')
    if protocol.get('recording_protocol')!='actor_lifecycle_v2':raise ValueError('Actor lifecycle protocol is required')
    for key in ['minimum_actor_extent_m','collision_event_drain_timeout_s']:
        value=protocol[key]
        if type(value) not in [int,float] or not math.isfinite(value) or not 0<value<=1:raise ValueError('Invalid lifecycle threshold')
    for key in ['route_length_m','ego_goal_s_m','ego_exit_s_m','post_completion_sim_s','timeout_sim_s','timeout_wall_s','prefix_duration_s']:
        value=protocol[key]
        if type(value) not in [int,float] or not math.isfinite(value) or value<=0:raise ValueError('Invalid protocol field: '+key)
    if not 0<protocol['ego_goal_s_m']<protocol['ego_exit_s_m']<=protocol['route_length_m']-5.:raise ValueError('Invalid route goals')
    for key in ['prefix_target_speed_mps','cruise_target_speed_mps','yield_target_speed_mps']:
        value=protocol[key]
        if type(value) not in [int,float] or not math.isfinite(value) or not 0<=value<=6.:raise ValueError('Invalid intervention target')
    for key in ['crossing_kinds','seeds','conditions','actions']:
        values=protocol[key]
        if not isinstance(values,list) or not values or len(values)!=len(set(values)):raise ValueError('Duplicate or missing protocol axis')
    if not set(protocol['crossing_kinds'])<={'pedestrian','bicycle'} or not set(protocol['conditions'])<={'responsive','fixed'}:
        raise ValueError('Unknown participant or condition')
    if any(type(s) is not int or not 0<=s<2**31 for s in protocol['seeds']):raise ValueError('Invalid scene seed')
    if not set(protocol['actions'])<={'hold','early_yield','late_yield'}:raise ValueError('Unknown intervention')
    for key in ['video_image_size','top_image_size']:
        size=protocol.get(key,[800,480])
        if not isinstance(size,list) or len(size)!=2 or any(type(v) is not int or not 64<=v<=1920 for v in size):raise ValueError('Invalid camera dimensions')
    for action in protocol['actions']:
        if action=='hold':continue
        start,end=protocol['intervention_windows_s'][action]
        if any(type(t) not in [int,float] or not math.isfinite(t) for t in [start,end]) or not protocol['prefix_duration_s']<=start<end<protocol['timeout_sim_s']:
            raise ValueError('Invalid intervention interval')
        if any(abs(round(t/dt)*dt-t)>1e-8 for t in [start,end]):raise ValueError('Intervention time must align with a physics frame')
    mode=protocol.get('mode','intervention')
    if mode=='intervention':expected=math.prod(len(protocol[k]) for k in ['crossing_kinds','seeds','conditions','actions'])
    elif mode=='geometry':
        if protocol.get('collision_evidence_protocol')!='pair_coverage_v2':raise ValueError('Explicit pair-coverage protocol required')
        cases=protocol['geometry_cases']
        if not cases or len(cases)!=len(set(cases)) or not set(cases)<={'crossing_traverse','contact_merger','contact_crosser','contact_merger_crosser','post_contact_lifecycle'}:raise ValueError('Invalid geometry cases')
        if 'post_contact_lifecycle' in cases and protocol['crossing_kinds']!=['pedestrian']:raise ValueError('Lifecycle fixture is calibrated for pedestrian removal')
        for key in ['contact_guard_frames','lifecycle_guard_frames']:
            if type(protocol[key]) is not int or protocol[key]<2:raise ValueError('Physical contacts require guard frames')
        impulse=protocol['minimum_collision_impulse']
        if type(impulse) not in [int,float] or not math.isfinite(impulse) or impulse<=0:raise ValueError('Invalid positive-contact threshold')
        expected=len(cases)*len(protocol['crossing_kinds'])*len(protocol['seeds'])
        timeout=protocol['geometry_timeout_sim_s']
        if type(timeout) not in [int,float] or not math.isfinite(timeout) or not 0<timeout<=protocol['timeout_sim_s']:raise ValueError('Invalid physical geometry budget')
    else:raise ValueError('Unknown mixed-scene mode')
    variants=protocol.get('peer_gate_variants',{})
    if variants:
        if not isinstance(variants,dict) or len(variants)!=2 or any(not isinstance(k,str) or not k.isidentifier() or type(v) not in [int,float] or not math.isfinite(v) or not protocol['prefix_duration_s']<=v<protocol['timeout_sim_s'] for k,v in variants.items()):raise ValueError('Invalid peer gate variants')
        if len(set(variants.values()))!=2:raise ValueError('Peer gate values must differ')
        expected*=len(variants)
    if protocol['expected_episodes']!=expected:raise ValueError('Expected episode count differs from the protocol grid')


def snapshot_from_states(time_s,states,origin,road_yaw_deg,cross_kind):
    angle=math.radians(road_yaw_deg);c,s=math.cos(angle),math.sin(angle);actors=[]
    for role in ['ego','merger','crosser']:
        state=states[role];x,y,_=state['position_m'];vx,vy,_=state['velocity_mps']
        vertices=state['bounding_box_world_vertices_m']
        along=[(p[0]-origin[0])*c+(p[1]-origin[1])*s for p in vertices]
        lateral=[-(p[0]-origin[0])*s+(p[1]-origin[1])*c for p in vertices]
        actors.append(Actor(role,'vehicle' if role!='crosser' else cross_kind,
            (x-origin[0])*c+(y-origin[1])*s,-(x-origin[0])*s+(y-origin[1])*c,
            vx*c+vy*s,-vx*s+vy*c,(max(along)-min(along))*.5,(max(lateral)-min(lateral))*.5))
    return Snapshot(time_s,tuple(actors))


def intervention_target(time_s,action,protocol):
    if not math.isfinite(time_s) or time_s<0 or action not in protocol['actions']:raise ValueError('Invalid intervention state')
    if time_s<protocol['prefix_duration_s']:return protocol['prefix_target_speed_mps']
    if action!='hold':
        start,end=protocol['intervention_windows_s'][action]
        if start<=time_s<end:return protocol['yield_target_speed_mps']
    return protocol['cruise_target_speed_mps']


class Goals:
    def __init__(self,protocol,settings):
        self.ego_goal=protocol['ego_goal_s_m'];self.ego_exit=protocol['ego_exit_s_m']
        self.merge_goal=settings['merge']['merge_goal_s_m'];self.cross_goal=-settings['cross']['crossing_half_width_m']
        self.required_tail=protocol['post_completion_sim_s'];self.times={r:None for r in ['ego','merger','crosser']}
        self.all_time=None;self.exit_time=None;self.last_time=None
        values=[self.ego_goal,self.ego_exit,self.merge_goal,self.cross_goal,self.required_tail]
        if any(type(v) not in [int,float] or not math.isfinite(v) for v in values):raise ValueError('Non-finite goal')
        if not 0<self.ego_goal<self.ego_exit or self.merge_goal<=0 or self.cross_goal>=0 or self.required_tail<0:raise ValueError('Invalid goals')

    def update(self,snapshot):
        t=snapshot.time_s
        if self.last_time is not None and t<=self.last_time:raise ValueError('Goal clock must advance')
        self.last_time=t;ego=snapshot.actor('ego');merger=snapshot.actor('merger');cross=snapshot.actor('crosser')
        reached={'ego':ego.s_m>=self.ego_goal,'merger':merger.s_m>=self.merge_goal and abs(merger.lateral_m)<.5,
            'crosser':cross.lateral_m<=self.cross_goal}
        for role,done in reached.items():
            if done and self.times[role] is None:self.times[role]=t
        if self.exit_time is None and ego.s_m>=self.ego_exit:self.exit_time=t
        if self.all_time is None and all(v is not None for v in self.times.values()):self.all_time=max(self.times.values())

    def observed_tail_s(self):return 0. if self.all_time is None else self.last_time-self.all_time

    def advance_unavailable(self,time_s):
        if type(time_s) not in [int,float] or not math.isfinite(time_s) or time_s<0 or self.last_time is not None and time_s<=self.last_time:raise ValueError('Terminal clock must advance')
        self.last_time=time_s

    def ready(self):return self.all_time is not None and self.observed_tail_s()+1e-8>=self.required_tail

    def record(self):
        return {'goal_times_s':dict(self.times),'all_goals_time_s':self.all_time,
            'ego_exit_time_s':self.exit_time,'post_completion_observed_s':self.observed_tail_s()}


def participant_settings(protocol,kind,seed,variant):
    from mixed_rules import parameters,validate
    settings=parameters(kind,seed)
    variants=protocol.get('peer_gate_variants',{})
    if variant not in variants:raise ValueError('Unknown peer intervention variant')
    settings['merge']['decision_start_s']=variants[variant]
    validate(settings)
    return settings
