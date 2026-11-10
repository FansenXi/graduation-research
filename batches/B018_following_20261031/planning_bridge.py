"""Planning accepts current executed state, public geometry and shared settings."""
from dataclasses import asdict,is_dataclass
import math
import time
from joint_prediction import Actor,Scene,Settings
from motion_phase import MotionHistory,PhaseSettings
from phase_prediction import choose
from following_candidates import FollowingSettings,candidates as add_following_candidates
from ledger import validate_protocol


def encode(value):
    if is_dataclass(value):return encode(asdict(value))
    if isinstance(value,dict):return {key:encode(item) for key,item in value.items()}
    if isinstance(value,(tuple,list)):return [encode(item) for item in value]
    return value


def settings_from_config(config):
    required={'prediction','candidate_speeds_mps','road_geometry','motion_phase'}
    if not required<=set(config) or set(config)-required-{'following_candidates'}:raise ValueError('Unknown planning inputs')
    FollowingSettings.from_config(config.get('following_candidates'))
    PhaseSettings.from_config(config['motion_phase'])
    values=dict(config['prediction']);values['gap_margins_s']=tuple(values['gap_margins_s']);settings=Settings(**values)
    speeds=config['candidate_speeds_mps']
    if not isinstance(speeds,dict) or not speeds or any(not isinstance(name,str) or not name for name in speeds):raise ValueError('Named common candidates required')
    if any(type(v) not in [int,float] or not math.isfinite(v) or not 0<=v<=settings.maximum_speed_mps for v in speeds.values()):raise ValueError('Candidate exceeds common speed cap')
    if len(set(speeds.values()))!=len(speeds):raise ValueError('Duplicate common candidate targets')
    geometry=config['road_geometry']
    if set(geometry)!={'merge_conflict_s_m','cross_conflict_s_m','ego_goal_s_m','merger_goal_s_m','cross_goal_lateral_m'} or any(type(v) not in [int,float] or not math.isfinite(v) for v in geometry.values()):raise ValueError('Invalid public road geometry')
    if not 0<geometry['merge_conflict_s_m']<geometry['cross_conflict_s_m']<geometry['ego_goal_s_m'] or geometry['merger_goal_s_m']<=0 or geometry['cross_goal_lateral_m']>=0:raise ValueError('Invalid public goal order')
    return settings


def validate_planning_protocol(protocol,physics_dt):
    if protocol.get('mode')!='closed_loop':raise ValueError('Closed-loop protocol required')
    base={**protocol,'mode':'intervention','expected_episodes':math.prod(len(protocol[k]) for k in ['crossing_kinds','seeds','conditions','actions'])}
    validate_protocol(base,physics_dt)
    methods=protocol['methods']
    if not isinstance(methods,list) or not methods or len(methods)!=len(set(methods)) or not set(methods)<={'cv','goal_cv','independent','joint','phase_joint'}:raise ValueError('Invalid prediction methods')
    expected=math.prod(len(protocol[k]) for k in ['crossing_kinds','seeds','conditions','methods'])
    if protocol['expected_episodes']!=expected:raise ValueError('Planning grid count differs')
    settings=settings_from_config(protocol['planning']);ratio=round(settings.dt_s/physics_dt)
    if ratio<1 or abs(ratio*physics_dt-settings.dt_s)>1e-8:raise ValueError('Decision time must align with physical frames')
    if abs(round(protocol['prefix_duration_s']/settings.dt_s)*settings.dt_s-protocol['prefix_duration_s'])>1e-8:raise ValueError('Handoff must align with decision frames')
    geometry=protocol['planning']['road_geometry']
    if geometry['ego_goal_s_m']!=protocol['ego_goal_s_m']:raise ValueError('Planning and physical goals differ')
    if not 0<geometry['merge_conflict_s_m']<geometry['cross_conflict_s_m']<geometry['ego_goal_s_m']:raise ValueError('Invalid shared road geometry')
    for value in protocol['matching'].values():
        if type(value) not in [int,float] or not math.isfinite(value) or value<=0:raise ValueError('Invalid matching tolerance')


class Controller:
    def __init__(self,planning_config,method,physics_dt,prefix_duration_s,prefix_target_mps):
        self.settings=settings_from_config(planning_config)
        if method not in ['cv','goal_cv','independent','joint','phase_joint']:raise ValueError('Unknown prediction method')
        self.phase_settings=PhaseSettings.from_config(planning_config['motion_phase'])
        if abs(self.phase_settings.physics_dt_s-physics_dt)>1e-8:raise ValueError('History and physical clocks must match')
        self.history=MotionHistory(self.phase_settings)
        self.following_settings=FollowingSettings.from_config(planning_config.get('following_candidates'))
        if type(physics_dt) not in [int,float] or not math.isfinite(physics_dt) or physics_dt<=0:raise ValueError('Invalid physics time')
        self.ratio=round(self.settings.dt_s/physics_dt);self.prefix_steps=round(prefix_duration_s/physics_dt)
        if self.ratio<1 or abs(self.ratio*physics_dt-self.settings.dt_s)>1e-8 or abs(self.prefix_steps*physics_dt-prefix_duration_s)>1e-8 or self.prefix_steps%self.ratio:raise ValueError('Planning clocks must align')
        if type(prefix_target_mps) not in [int,float] or not math.isfinite(prefix_target_mps) or not 0<=prefix_target_mps<=self.settings.maximum_speed_mps:raise ValueError('Invalid prefix target')
        self.method=method;self.physics_dt=physics_dt;self.prefix_target=prefix_target_mps
        self.geometry=dict(planning_config['road_geometry']);self.candidates={name:(speed,)*self.settings.horizon_steps for name,speed in planning_config['candidate_speeds_mps'].items()}
        self.last_step=None;self.last_frame=None;self.target=None;self.plan_step=None;self.plan_frame=None

    def advance(self,snapshot,step,frame):
        if type(step) is not int or step<0 or type(frame) is not int or frame<0 or self.last_step is not None and step!=self.last_step+1:raise ValueError('Physical planner clock must advance consecutively')
        if self.last_step is None and step!=0 or self.last_frame is not None and frame!=self.last_frame+1:raise ValueError('Frame sequence must start with step0 and advance consecutively')
        if abs(snapshot.time_s-step*self.physics_dt)>1e-8:raise ValueError('Executed snapshot time differs from physical step')
        self.last_step=step;self.last_frame=frame
        observed=tuple(Actor(**asdict(actor)) for actor in snapshot.actors)
        phase=self.history.observe(frame,snapshot.time_s,observed)
        if step<self.prefix_steps:return self.prefix_target,None,'prefix'
        if (step-self.prefix_steps)%self.ratio:return self.target,None,'held'
        scene=Scene(observed,**self.geometry)
        start=time.perf_counter()
        candidates,following=add_following_candidates(scene,self.candidates,self.settings,self.following_settings)
        selected,options=choose(scene,candidates,self.method,self.settings,phase,self.phase_settings);elapsed=time.perf_counter()-start
        self.target=candidates[selected['candidate']][0];self.plan_step=step;self.plan_frame=frame
        record={'step':step,'frame':frame,'time_s':snapshot.time_s,'action_applies_from_frame':frame+1,'method':self.method,
            'scene':asdict(scene),'candidates':candidates,'selected':selected['candidate'],'selected_cost':selected['cost'],
            'target_speed_mps':self.target,'options':options,'wall_duration_s':elapsed,'motion_phase':encode(phase),'following_candidate_generation':following}
        return self.target,record,'planned'
