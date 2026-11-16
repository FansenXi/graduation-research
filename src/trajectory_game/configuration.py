"""Strict parsing and single-episode assembly of the registered core."""
from __future__ import annotations
from collections.abc import Mapping
from dataclasses import fields,replace
from pathlib import Path
import json,math
from .contracts import (RunSpec,SceneSpec,ActorSpec,InitialStateSpec,GoalSpec,TaskSpec,PublicGeometry,MergeGeometry,ClockSpec,MotionSpec,PreferenceSpec,ObservationSpec,FeatureSpec,BeliefModelSpec,ResponseModelSpec,DelaySpec,BehaviorIntent)
from .scenario import validate_scene
from .randomness import KeyedRandom
from .observation import ObservationBuilder,FeatureEncoder
from .belief import BeliefTracker
from .response import ResponseModel
from .behavior import RulePolicy,BeliefPolicy,PpoPolicy,TemporalPolicy,MobilMergePolicy,VisualRolePolicy,PureVisualRolePolicy
from .merge import IDMParameters
from .policy_models import validate_policy_model
from .scheduler import IntentScheduler
from .motion import MotionGenerator,MergeMotionGenerator
from .execution import MotionExecutor
from .point_simulator import PointSimulator
from .carla_adapter import CarlaAdapter
from .ego import FixedEgoProvider,ReactiveEgoProvider,EgoPlanningProvider,SimLingoEgoProvider,SimLingoBridgeProvider
from .recording import Recorder
from .evaluation import TaskEvaluator
from .runtime import ParticipantComponents,EpisodeComponents
__all__=['load_run_spec','load_run_spec_bytes','assemble']
_ARCH='trajectory_game.core.v2.1'
_MERGE_ARCH='trajectory_game.core.v2.2'
_COVERAGE_ARCH='trajectory_game.core.v2.3'
_CONTROL={'kind':'vehicle_pi','mode':'pi_hold','throttle_gain':.55,'brake_gain':.6,'maximum_throttle':.7,'maximum_brake':1.,'integral_gain':.2,'integral_limit':3.,'stop_hold_target_limit_mps':.05,'stop_hold_brake':1.,'maximum_target_mps':6.}
_STEERING=('steering_gain_per_m','steering_soft_speed_mps','max_wheel_angle_rad','wheelbase_m','steer_limit')

def _typed(cls,values,path):
    if not isinstance(values,dict):raise ValueError(path+': object required')
    unknown=set(values)-{f.name for f in fields(cls)}
    if unknown:raise ValueError(path+': unknown fields '+','.join(sorted(unknown)))
    try:return cls(**values)
    except (TypeError,ValueError) as exc:raise ValueError(path+': '+str(exc)) from exc

def _finite(value,path='config'):
    if type(value) is float and not math.isfinite(value):raise ValueError(path+': non-finite number')
    if isinstance(value,dict):
        for key,child in value.items():_finite(child,path+'.'+key)
    if isinstance(value,list):
        for i,child in enumerate(value):_finite(child,path+f'[{i}]')

def _actor(raw):
    d=dict(raw);path='scene.actors.'+d.get('actor_id','?');task=dict(d['task'])
    task['final_goal']=_typed(GoalSpec,task['final_goal'],path+'.task.final_goal')
    task['temporary_goals']=tuple(_typed(GoalSpec,g,path+'.task.temporary_goals') for g in task.get('temporary_goals',[]))
    d['task']=_typed(TaskSpec,task,path+'.task');d['initial_state']=_typed(InitialStateSpec,d['initial_state'],path+'.initial_state')
    d['motion']=_typed(MotionSpec,dict(d['motion'],kind=d['kind']),path+'.motion')
    d['preferences']=_typed(PreferenceSpec,d.get('preferences',{}),path+'.preferences')
    if d['role']=='npc' and d['kind']=='vehicle':
        d['observation']=_typed(ObservationSpec,d['observation'],path+'.observation')
        d['reaction_delay']=_typed(DelaySpec,d['reaction_delay'],path+'.reaction_delay')
    elif d['role']=='npc':
        for key,cls in [('observation',ObservationSpec),('feature_spec',FeatureSpec),('belief',BeliefModelSpec),('response',ResponseModelSpec),('reaction_delay',DelaySpec)]:
            if key != 'belief' or d['kind'] == 'pedestrian':
                d[key]=_typed(cls,d[key],path+'.'+key)
    elif d.get('behavior', {}).get('kind') == 'reactive_yield':
        d['observation'] = _typed(ObservationSpec, d['observation'], path+'.observation')
        d['feature_spec'] = _typed(FeatureSpec, d['feature_spec'], path+'.feature_spec')
    elif d.get('behavior', {}).get('kind') in ('predictive_ego','simlingo_bridge'):
        d['observation'] = _typed(ObservationSpec, d['observation'], path+'.observation')
    if d['kind']!='pedestrian':d['executor']=dict(_CONTROL,**d['executor'])
    return _typed(ActorSpec,d,path)

def _validate_merge(actor, scene):
    if actor.behavior.get('kind') != 'mobil_merge' or actor.executor['kind'] != 'vehicle_pi_steer':
        raise ValueError('merge NPC requires MOBIL and steering execution')
    observation = actor.observation
    if (observation is None or observation.supported_visibility != 'range_only' or observation.range_m <= 0
            or type(observation.delay_frames) is not int or observation.delay_frames < 0
            or not 0 < observation.attention_probability <= 1):
        raise ValueError('merge observation requires range, delay and attention')
    if not 0 <= observation.noise.get('correlation', 0) < 1 or any(
            value < 0 for key, value in observation.noise.items() if key != 'correlation'):
        raise ValueError('invalid merge observation noise')
    delay = actor.reaction_delay
    if delay.kind != 'fixed' or type(delay.frames) is not int or delay.frames < 1:
        raise ValueError('merge requires a positive fixed intent delay')
    cfg = actor.behavior['mobil']
    ego_id = next(item.actor_id for item in scene.actors if item.role == 'ego')
    if cfg['required_neighbor_id'] != ego_id or not 0 <= cfg['politeness'] <= 1:
        raise ValueError('invalid merge neighbor or politeness')
    for key in ('safe_braking_mps2', 'lane_change_threshold_mps2', 'merge_length_m', 'reference_maximum_braking_mps2',
                'reference_braking_preview_s', 'alignment_tolerance_m', 'alignment_heading_rad'):
        if type(cfg[key]) not in (int, float) or not math.isfinite(cfg[key]) or cfg[key] <= 0:
            raise ValueError(f'invalid merge parameter {key}')
    geometry = scene.public_geometry.merge
    if not geometry.start_s_m < cfg['virtual_stop_s_m'] < geometry.end_s_m or cfg['merge_length_m'] >= geometry.end_s_m-geometry.start_s_m:
        raise ValueError('invalid merge longitudinal geometry')
    for key, minimum in (('decision_start_frame', 0), ('max_observation_age_frames', observation.delay_frames)):
        if type(cfg[key]) is not int or cfg[key] < minimum:
            raise ValueError(f'invalid merge clock parameter {key}')
    IDMParameters(**cfg['idm'])
    IDMParameters(**cfg['assumed_follower_idm'])


def _validate_predictive_ego(actor, spec):
    cfg = actor.behavior
    observation = actor.observation
    if (observation is None or observation.supported_visibility != 'range_only'
            or observation.range_m <= 0 or type(observation.delay_frames) is not int or observation.delay_frames < 0
            or not 0 < observation.attention_probability <= 1
            or not 0 <= observation.noise.get('correlation', 0) < 1
            or any(v < 0 for k, v in observation.noise.items() if k != 'correlation')):
        raise ValueError('predictive ego requires valid causal observation settings')
    if cfg['method'] not in ('cv', 'open_loop', 'conditioned'):
        raise ValueError('invalid predictive ego method')
    for key in ('planning_start_frame', 'recovery_frame', 'horizon_frames', 'prediction_stride_frames', 'max_observation_age_frames'):
        if type(cfg[key]) is not int:
            raise ValueError(f'invalid predictive ego timing {key}')
    if not 0 <= cfg['planning_start_frame'] < cfg['recovery_frame'] < spec.scene.timeout_frames:
        raise ValueError('invalid predictive ego phase boundaries')
    horizon, stride = cfg['horizon_frames'], cfg['prediction_stride_frames']
    if not 0 < stride <= horizon or horizon % stride or cfg['max_observation_age_frames'] < observation.delay_frames:
        raise ValueError('invalid predictive ego forecast stride or observation age')
    speeds = cfg['target_speeds_mps']
    if (set(speeds) != {'hold', 'slow', 'stop'} or any(len(v) != 2 for v in speeds.values())
            or any(not 0. == speeds['stop'][i] < speeds['slow'][i] < speeds['hold'][i] <= actor.motion.max_speed_mps
                   for i in (0, 1)) or not 0 < cfg['risk_buffer_m']):
        raise ValueError('invalid predictive ego candidates or clearance')
    settings = cfg.get('follow_recovery')
    if settings is not None:
        others = {item.kind: item.actor_id for item in spec.scene.actors if item.role == 'npc'}
        if (not isinstance(settings, Mapping) or set(settings) != {'enabled', 'merger_id', 'crosser_id', 'alignment_m',
                                                               'desired_gap_m', 'gain_per_s'}
                or type(settings['enabled']) is not bool or spec.scene.public_geometry.merge is None
                or not others.get('vehicle') or settings['merger_id'] != others['vehicle']
                or settings['crosser_id'] != others.get('pedestrian')
                or any(type(settings[k]) not in (int, float) or settings[k] <= 0
                       for k in ('alignment_m', 'desired_gap_m', 'gain_per_s'))):
            raise ValueError('follow recovery requires registered observed roles and positive gap settings')
    elif spec.scene.family == 'merge_pedestrian':
        raise ValueError('predictive triad requires follow recovery configuration')
    separation = cfg.get('close_separation')
    if separation is not None:
        if (not isinstance(separation, Mapping)
                or set(separation) != {'start_frame', 'within_frames', 'speed_mps', 'minimum_start_clearance_m'}
                or type(separation['start_frame']) is not int
                or not cfg['planning_start_frame'] <= separation['start_frame'] < spec.scene.timeout_frames
                or type(separation['within_frames']) is not int or not stride <= separation['within_frames'] <= horizon
                or type(separation['speed_mps']) not in (int, float)
                or not 0 < separation['speed_mps'] <= min(1.5, actor.motion.max_speed_mps, *speeds['hold'])
                or type(separation['minimum_start_clearance_m']) not in (int, float)
                or not 0 < separation['minimum_start_clearance_m'] < cfg['risk_buffer_m']):
            raise ValueError('invalid low-speed separation settings')


def _validate_vehicle_executor(executor, steering_allowed):
    kind_mode = (executor['kind'], executor['mode'])
    if kind_mode != ('vehicle_pi', 'pi_hold') and not (steering_allowed and kind_mode == ('vehicle_pi_steer', 'pi_track')):
        raise ValueError('unsupported vehicle executor')
    if any(executor[k] <= 0 for k in _CONTROL if k not in ('kind', 'mode')):
        raise ValueError('invalid PI settings')
    if max(executor[k] for k in ('maximum_throttle', 'maximum_brake', 'stop_hold_brake')) > 1:
        raise ValueError('vehicle actuator limits exceed one')
    if executor['kind'] == 'vehicle_pi_steer' and (any(not 0 < executor[k] for k in _STEERING)
            or executor['steer_limit'] > 1 or executor['max_wheel_angle_rad'] >= math.pi/2):
        raise ValueError('invalid steering limits')


def _validate(spec):
    if spec.schema_version!='trajectory_run.v2' or spec.architecture_id not in (_ARCH,_MERGE_ARCH,_COVERAGE_ARCH):raise ValueError('incompatible run schema or architecture')
    validate_scene(spec.scene)
    if type(spec.recording.get('driver_view', False)) is not bool:
        raise ValueError('recording.driver_view must be a boolean')
    is_merge = spec.scene.public_geometry.merge is not None
    is_coverage = spec.scene.family in ('bicycle_cross', 'merge_pedestrian')
    if spec.scene.family == 'vehicle_merge' and spec.architecture_id == _ARCH:
        raise ValueError('vehicle_merge requires v2.2')
    if is_coverage and spec.architecture_id != _COVERAGE_ARCH:
        raise ValueError('mixed or bicycle scenes require v2.3')
    backend = spec.resources.get('backend')
    if backend not in {'point', 'carla'}:
        raise ValueError('resources.backend: expected point or carla')
    geometry = spec.resources.get('capture_initial_actor_geometry', False)
    if type(geometry) is not bool or (geometry and backend != 'carla'):
        raise ValueError('resources.capture_initial_actor_geometry requires a boolean and the CARLA backend')
    if backend == 'carla':
        resources = spec.resources
        if (resources.get('server'), resources.get('gpu_index'), resources.get('gpu_uuid')) != (
            '10.128.131.169', 4, 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
        ):
            raise ValueError('CARLA requires the configured server169 GPU4 launcher')
        port = resources.get('rpc_port')
        if type(port) is not int or not 0 < port < 65536:
            raise ValueError('CARLA requires a valid RPC port')
        if any(math.hypot(*a.initial_state.velocity_sl_m) > 0 for a in spec.scene.actors):
            raise ValueError('CARLA MVP initial states must be stationary')
        if not 0 < spec.clock.physics_step_ns <= 100_000_000:
            raise ValueError('CARLA fixed step exceeds the substep budget')
    if not spec.episodes or len({e['episode_id'] for e in spec.episodes})!=len(spec.episodes):raise ValueError('episodes: unique episode IDs required')
    for episode in spec.episodes:
        key=episode['episode_id']
        if not isinstance(key,str) or not key or key in ['.','..'] or any(c in key for c in '/\\:'):raise ValueError('episode_id must be a simple directory name')
        if type(episode['seed'])is not int:raise ValueError('episodes.seed: integer required')
    for actor in spec.scene.actors:
        m=actor.motion
        positive=[m.desired_speed_mps,m.max_speed_mps,m.acceleration_limit,m.deceleration_limit,m.heading_rate_limit,m.stop_speed_epsilon]
        if any(v<=0 for v in positive) or m.desired_speed_mps>m.max_speed_mps:raise ValueError('motion: positive consistent limits required')
        gain = m.walker_acceleration_gain
        if gain is not None and (type(gain) not in (int, float) or not 0 < gain <= 1
                                 or backend != 'carla' or actor.kind != 'pedestrian'
                                 or spec.clock.physics_step_ns != 50_000_000):
            raise ValueError('walker_acceleration_gain requires a CARLA pedestrian and a 50 ms step')
        if any(v<0 for v in [actor.preferences.progress_weight,actor.preferences.waiting_weight,actor.preferences.risk_weight,actor.preferences.effort_weight,actor.preferences.switch_weight,actor.preferences.choice_temperature]):raise ValueError('preferences: nonnegative weights required')
        if actor.kind in ('pedestrian', 'bicycle'):
            visual_only=actor.kind=='pedestrian' and actor.behavior.get('kind')=='pure_visual_role'
            visibility='camera_only' if visual_only else 'range_only'
            if actor.observation.supported_visibility!=visibility or actor.observation.delay_frames<0 or actor.observation.range_m<=0 or not 0<=actor.observation.attention_probability<=1:raise ValueError('unsupported observation configuration')
            if not 0<=actor.observation.noise.get('correlation',0)<1 or any(v<0 for k,v in actor.observation.noise.items() if k!='correlation'):raise ValueError('observation: invalid noise')
            f=actor.feature_spec
            if f.spec_id!='ped_motion_causal_10hz_v1' or f.encoder_version!='v2' or f.fit_window_frames*spec.clock.physics_step_ns!=1000000000 or f.minimum_samples<2 or f.minimum_samples>f.fit_window_frames//spec.clock.observation_period_frames+1 or f.max_age_frames<0:raise ValueError('feature specification incompatible with clock/encoder')
            supported = ('rule',) if is_coverage else ('rule','belief','ppo','temporal')
            if actor.kind == 'pedestrian':
                supported += ('visual_role','pure_visual_role')
            if actor.behavior.get('kind') not in supported:raise ValueError('unsupported behavior kind')
            if actor.behavior.get('kind') == 'visual_role':
                _validate_visual_role(actor, spec)
            if visual_only:
                _validate_pure_visual_role(actor,spec)
            ready = actor.behavior.get('decision_start_frame', 0)
            if type(ready) is not int or not 0 <= ready < spec.scene.timeout_frames:
                raise ValueError('invalid rule decision start')
            variation = actor.behavior.get('crossing_variation')
            if variation is not None:
                if (actor.behavior['kind'] != 'rule' or not isinstance(variation, Mapping)
                        or set(variation) != {'style_weights', 'start_jitter_frames', 'hesitation_frames'}):
                    raise ValueError('crossing variation requires a rule policy and complete settings')
                weights = variation['style_weights']
                if (not isinstance(weights, Mapping) or set(weights) != {'responsive', 'hesitant', 'self_timed'}
                        or any(type(v) not in (float,int) or not 0 <= v <= 1 for v in weights.values())
                        or not math.isclose(sum(weights.values()), 1., abs_tol=1e-9)):
                    raise ValueError('crossing variation requires normalized style weights')
                for key, minimum in (('start_jitter_frames',0),('hesitation_frames',1)):
                    bounds = variation[key]
                    if (not isinstance(bounds,tuple) or len(bounds) != 2 or any(type(v) is not int for v in bounds)
                            or not minimum <= bounds[0] <= bounds[1] < spec.scene.timeout_frames-ready):
                        raise ValueError(f'invalid crossing variation bounds: {key}')
            if not actor.behavior.get('candidate_speeds_mps') or any(not 0<v<=m.max_speed_mps for v in actor.behavior['candidate_speeds_mps']):raise ValueError('invalid candidate speeds')
            if actor.behavior['semantic_speed_tolerance_mps']<=0 or actor.behavior['rule_time_margin_s']<0:raise ValueError('invalid behavior parameters')
            delay=actor.reaction_delay
            if delay.kind=='fixed':valid=type(delay.frames)is int and delay.frames>=1
            elif delay.kind=='discrete':valid=bool(delay.values) and len(delay.values)==len(delay.probabilities) and all(type(v)is int and v>=1 for v in delay.values) and all(p>=0 for p in delay.probabilities) and math.isclose(sum(delay.probabilities),1.,abs_tol=1e-9)
            else:valid=False
            if not valid:raise ValueError('reaction_delay: unsupported or invalid distribution')
            r=actor.response
            if r.horizon_frames<=0 or r.step_frames!=1 or r.other_reaction_delay_frames<0 or min(r.yield_deceleration_mps2,r.resume_acceleration_mps2,r.max_speed_mps)<=0:raise ValueError('response: invalid time or limits')
            if actor.kind == 'pedestrian':
                b=actor.belief;n=len(b.hypothesis_names)
                if tuple(b.hypothesis_names)!=('CRUISE','YIELD','RESUME') or len(b.initial_probabilities)!=n or len(b.transition_matrix)!=n or any(len(row)!=n for row in b.transition_matrix):raise ValueError('belief: wrong hypothesis dimensions')
                for row in (b.initial_probabilities,*b.transition_matrix):
                    if any(v<0 for v in row) or not math.isclose(sum(row),1.,abs_tol=1e-9):raise ValueError('belief: normalized probabilities required')
                if b.observation_uncertainty<=0 or not 0<b.probability_floor<1/n:raise ValueError('belief: invalid noise/floor')
                if actor.executor['kind']!='walker' or not 0<m.motion_heading_min_speed_mps<m.turn_speed_mps<=m.max_speed_mps:raise ValueError('invalid pedestrian executor/turn limits')
                validate_policy_model(actor, spec.clock)
            else:
                if actor.executor['kind'] != 'vehicle_pi_steer' or not actor.blueprint.startswith('vehicle.'):
                    raise ValueError('bicycle requires explicit wheeled blueprint and steering')
                _validate_vehicle_executor(actor.executor, True)
        else:
            _validate_vehicle_executor(actor.executor, is_merge)
            if actor.role == 'npc':
                _validate_merge(actor, spec.scene)
                continue
            kind = actor.behavior.get('kind', 'fixed')
            if kind not in ('fixed', 'reactive_yield', 'predictive_ego', 'simlingo_native', 'simlingo_bridge'):
                raise ValueError('unsupported ego behavior')
            if kind in ('simlingo_native', 'simlingo_bridge'):
                degraded = spec.resources.get('degraded_visual_audit', False)
                if type(degraded) is not bool:
                    raise ValueError('resources.degraded_visual_audit must be boolean')
                if spec.carla_quality != 'Epic' and not degraded:
                    raise ValueError('SimLingo baseline requires Epic rendering; degraded input requires an explicit audit flag')
                if spec.resources.get('model_sensor_profile','bench2drive') not in ('bench2drive','carla_defaults'):
                    raise ValueError('Unknown model sensor profile')
                start = actor.behavior.get('native_start_frame')
                if (backend != 'carla' or spec.clock.physics_step_ns != 50_000_000
                        or actor.task.completion_rule != 'past_goal_line'
                        or type(start) is not int or not 0 <= start < spec.scene.timeout_frames
                        or any(not spec.resources.get(key) for key in ('resources_root','carla_root','carla_python'))):
                    raise ValueError('SimLingo requires 20 Hz CARLA, official resources and an ego pass-line task')
                if kind == 'simlingo_native' and actor.observation is not None:
                    raise ValueError('native SimLingo uses its official sensors')
                if kind == 'simlingo_bridge':
                    _validate_simlingo_bridge(actor)
            predictive_triad = spec.scene.family == 'merge_pedestrian' and kind == 'predictive_ego'
            if is_coverage and kind != 'fixed' and not predictive_triad:
                raise ValueError('coverage families use a fixed ego intervention')
            if kind == 'reactive_yield':
                if any(type(actor.behavior.get(k)) not in (int, float) or actor.behavior[k] <= 0
                       for k in ('approach_distance_m', 'lateral_margin_m', 'crosswalk_half_length_m')):
                    raise ValueError('reactive_yield requires positive crossing bounds')
                if (actor.observation is None or actor.feature_spec is None
                        or actor.observation.supported_visibility != 'range_only'
                        or actor.observation.range_m <= 0 or actor.observation.delay_frames < 0
                        or not 0 < actor.observation.attention_probability <= 1
                        or actor.feature_spec.max_age_frames < 1):
                    raise ValueError('reactive_yield requires compatible ego observation')
            if kind == 'predictive_ego':
                _validate_predictive_ego(actor, spec)
            cursor=0
            for segment in actor.ego_segments:
                if segment['from_frame']!=cursor or segment['until_frame']<=cursor or not 0<=segment['target_speed_mps']<=m.max_speed_mps:raise ValueError('ego segments: gaps, overlap or invalid speed')
                cursor=segment['until_frame']
            if cursor<spec.scene.timeout_frames+spec.scene.tail_frames:raise ValueError('ego segments do not cover episode budget')

def _validate_simlingo_bridge(actor):
    cfg, obs = actor.behavior, actor.observation
    plan = cfg['planning']
    horizon, stride = plan['horizon_frames'], plan['prediction_stride_frames']
    cap = actor.motion.max_speed_mps
    if (cfg['selection'] not in ('proposal','cv','conditioned') or obs is None or obs.supported_visibility != 'range_only'
            or not 0 < obs.range_m or not 0 < obs.attention_probability <= 1
            or type(obs.delay_frames) is not int or not 0 <= obs.delay_frames <= plan['max_observation_age_frames']
            or type(horizon) is not int or type(stride) is not int or not 0 < stride <= horizon or horizon%stride
            or not 0 < plan['risk_buffer_m']
            or not 0 < cfg['recover_below_mps'] < cfg['recover_speed_mps'] <= cap
            or not 0 < cfg['slow_speed_mps'] <= cap):
        raise ValueError('invalid SimLingo longitudinal bridge configuration')


def load_run_spec(config_path):
    path=Path(config_path)
    raw=path.read_bytes().replace(b'\r\n',b'\n').replace(b'\r',b'\n')
    return load_run_spec_bytes(raw,config_path=path)


def load_run_spec_bytes(raw: bytes, *, config_path: Path):
    """Parse the supplied bytes; config_path is retained as source metadata."""
    if type(raw) is not bytes:raise TypeError('configuration must be bytes')
    path=Path(config_path);raw=json.loads(raw.decode('utf-8'));_finite(raw)
    data=dict(raw.get('baseline_protocol',raw));scene=dict(data['scene']);scene['actors']=tuple(_actor(a) for a in scene['actors'])
    geometry = dict(scene['public_geometry'], road_frame=scene['road_frame'])
    if geometry.get('merge') is not None:
        geometry['merge'] = _typed(MergeGeometry, geometry['merge'], 'scene.public_geometry.merge')
    scene['public_geometry']=_typed(PublicGeometry,geometry,'scene.public_geometry')
    data['scene']=_typed(SceneSpec,scene,'scene');data['clock']=_typed(ClockSpec,data['clock'],'clock')
    resources=dict(data['resources']);resources['_config_path']=str(path.resolve())
    if 'baseline_protocol' in raw:
        resources.update({k:v for k,v in raw.items() if k in ['server','rpc_port','streaming_port','carla_root','carla_python','resources_root','gpu_index','gpu_uuid','client_container']})
    data['resources']=resources
    data['evaluation']=dict(data['evaluation']);data['evaluation'].setdefault('stagnation_distance_m',.05)
    spec=_typed(RunSpec,data,'run');_validate(spec)
    return spec

def _validate_visual_role(actor, spec):
    cfg = actor.behavior.get('visual_model', {})
    if (spec.resources['backend'] != 'carla' or spec.clock.physics_step_ns != 50_000_000
            or 'resources_root' not in spec.resources or actor.kind != 'pedestrian'):
        raise ValueError('visual_role requires a 20 Hz CARLA pedestrian and local model resources')
    if (cfg.get('model') != 'InternVL2-1B'
            or cfg.get('revision') != '0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'):
        raise ValueError('visual_role requires the registered offline model revision')
    period = cfg.get('query_period_frames')
    if (type(period) is not int or period < spec.clock.behavior_period_frames
            or period % spec.clock.behavior_period_frames):
        raise ValueError('visual model query period must follow the behavior clock')
    if (type(cfg.get('max_new_tokens')) is not int or not 8 <= cfg['max_new_tokens'] <= 128
            or not isinstance(cfg.get('instruction'),str) or not cfg['instruction'].strip()):
        raise ValueError('visual model needs bounded output and a role instruction')
    if type(cfg.get('body_geometry',False)) is not bool:
        raise ValueError('visual model body_geometry must be a boolean')
    camera = cfg.get('camera', {})
    if (set(camera) != {'width','height','fov_deg','location_m','rotation_deg'}
            or any(type(camera[k]) is not int or not 64 <= camera[k] <= 1024 for k in ('width','height'))
            or not 30 <= camera['fov_deg'] <= 140
            or len(camera['location_m']) != 3 or len(camera['rotation_deg']) != 3):
        raise ValueError('visual role camera parameters are invalid')
    if not 0 <= actor.observation.delay_frames <= 20:
        raise ValueError('visual role camera cache supports up to one second of observation delay')


def _validate_pure_visual_role(actor,spec):
    cfg=actor.behavior.get('pure_visual_model',{})
    keys={'model','revision','checkpoint_path','camera','query_period_frames','history_frames','stride_frames',
          'attention_lag_frames','max_attention_lag_frames','min_images','max_new_tokens','memory_mode',
          'enabled_actions','side_step_distance_m','side_step_radius_m'}
    if cfg.get('memory_mode')=='m05':keys.add('m05_arm')
    if set(cfg)!=keys or spec.resources['backend']!='carla' or spec.clock.physics_step_ns!=50_000_000 or actor.kind!='pedestrian':
        raise ValueError('pure visual role requires complete configuration and a 20 Hz CARLA pedestrian')
    revisions={'InternVL2-1B':'0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187',
               'InternVL2-2B':'e4f6747bd20f139e637642c6a058c6bd00b36919'}
    if (cfg['model'] not in revisions or cfg['revision']!=revisions[cfg['model']]
            or not isinstance(cfg['checkpoint_path'],str) or Path(cfg['checkpoint_path']).name!=cfg['revision']):
        raise ValueError('pure visual model must use a registered pinned checkpoint')
    period=cfg['query_period_frames'];history=cfg['history_frames'];stride=cfg['stride_frames']
    lag=cfg['attention_lag_frames'];maximum=cfg['max_attention_lag_frames'];minimum=cfg['min_images']
    if (any(type(value) is not int for value in (period,history,stride,lag,maximum,minimum,cfg['max_new_tokens']))
            or period<spec.clock.behavior_period_frames or period%spec.clock.behavior_period_frames
            or not 1<=stride<=history or not 0<=lag<=maximum or not 2<=minimum<=history//stride+1
            or history//stride+1>8 or not 8<=cfg['max_new_tokens']<=128 or actor.observation.delay_frames!=0):
        raise ValueError('pure visual time and cache parameters are inconsistent')
    camera=cfg['camera']
    if (set(camera)!={'width','height','fov_deg','location_m','rotation_deg'}
            or any(type(camera[k]) is not int or not 64<=camera[k]<=1024 for k in ('width','height'))
            or not 30<=camera['fov_deg']<=140 or len(camera['location_m'])!=3 or len(camera['rotation_deg'])!=3):
        raise ValueError('pure visual role camera parameters are invalid')
    actions=cfg['enabled_actions'];allowed={'PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT'}
    if (not isinstance(actions,tuple) or len(actions)!=len(set(actions)) or not set(actions)<=allowed
            or not {'PROCEED','STOP'}<=set(actions) or cfg['memory_mode'] not in ('none','recent','executed','m05')
            or (cfg['memory_mode']=='m05' and cfg['m05_arm'] not in ('A','B','C','D','E','F'))):
        raise ValueError('pure visual actions or memory mode are invalid')
    if any(type(cfg[name]) not in (int,float) or not math.isfinite(cfg[name]) or cfg[name]<=0
           for name in ('side_step_distance_m','side_step_radius_m')) or cfg['side_step_radius_m']>=cfg['side_step_distance_m']:
        raise ValueError('pure visual side-step target geometry is invalid')


def assemble(spec):
    _validate(spec)
    if len(spec.episodes)!=1:raise ValueError('assemble expects a single episode; CLI splits multi-episode runs')
    if 'output' not in spec.resources:raise ValueError('resources.output must be resolved before assembly')
    if spec.resources['backend'] == 'carla':
        resources = dict(spec.resources, episode_seed=spec.episodes[0]['seed'])
        simulator = CarlaAdapter(resources, spec.clock, driver_view=spec.recording.get('driver_view', False))
    else:
        simulator = PointSimulator(spec.clock)
    rng=KeyedRandom(spec.episodes[0]['seed']);participants={}
    for actor in spec.scene.actors:
        executor=MotionExecutor(spec.clock);executor.reset(actor)
        if actor.role=='ego':
            kind = actor.behavior.get('kind', 'fixed')
            provider = {'fixed': FixedEgoProvider, 'reactive_yield': ReactiveEgoProvider, 'predictive_ego': EgoPlanningProvider}
            model_provider = {'simlingo_native':SimLingoEgoProvider,'simlingo_bridge':SimLingoBridgeProvider}.get(kind)
            ego = model_provider(spec.clock, simulator.model_control) if model_provider else provider[kind](spec.clock)
            ego.reset(actor)
            observer = ObservationBuilder(spec.clock, spec.scene.public_geometry) if kind not in ('fixed','simlingo_native') else None
            if observer:observer.reset(actor,rng)
            item=ParticipantComponents(actor,executor,observer=observer,ego=ego)
        elif actor.kind == 'vehicle':
            geometry = spec.scene.public_geometry
            observer = ObservationBuilder(spec.clock, geometry)
            observer.reset(actor, rng)
            policy = MobilMergePolicy(spec.clock)
            policy.reset(actor, rng, None)
            scheduler = IntentScheduler(spec.clock)
            scheduler.reset(BehaviorIntent(actor.actor_id, f'{actor.actor_id}.intent.0', 0, 'WAIT',
                                           actor.task.final_goal.goal_ref, 0., 0), actor.reaction_delay, rng)
            motion = MergeMotionGenerator(spec.clock, geometry.merge)
            motion.reset(actor)
            item = ParticipantComponents(actor, executor, observer=observer, policy=policy, scheduler=scheduler, motion=motion)
        else:
            pure_visual=actor.behavior['kind']=='pure_visual_role'
            observer=None if pure_visual else ObservationBuilder(spec.clock,spec.scene.public_geometry)
            if observer:observer.reset(actor,rng)
            encoder=belief=response=None
            if actor.kind == 'pedestrian' and not pure_visual:
                encoder=FeatureEncoder(spec.clock);belief=BeliefTracker(spec.clock);belief.reset(actor.actor_id,actor.belief)
                response=ResponseModel(spec.clock,actor.response,actor.reaction_delay)
            if actor.behavior['kind'] == 'visual_role':
                policy = VisualRolePolicy(spec.clock, simulator.role_decision)
            elif pure_visual:
                policy = PureVisualRolePolicy(spec.clock,simulator.pure_visual_decision)
            else:
                policy={'rule':RulePolicy,'belief':BeliefPolicy,'ppo':PpoPolicy,'temporal':TemporalPolicy}[actor.behavior['kind']](spec.clock)
            policy.reset(actor,rng,response)
            scheduler=IntentScheduler(spec.clock);scheduler.reset(BehaviorIntent(actor.actor_id,f'{actor.actor_id}.intent.0',0,'WAIT',actor.task.final_goal.goal_ref,0.,0),actor.reaction_delay,rng)
            motion=MotionGenerator(spec.clock);motion.reset(actor)
            item=ParticipantComponents(actor,executor,observer,encoder,belief,policy,scheduler,motion)
        participants[actor.actor_id]=item
    recorder = Recorder(spec.resources['output'])
    evaluator=TaskEvaluator(spec.clock,dict(spec.evaluation,architecture_id=spec.architecture_id));evaluator.reset(spec.scene)
    return EpisodeComponents(simulator,participants,recorder,evaluator)
