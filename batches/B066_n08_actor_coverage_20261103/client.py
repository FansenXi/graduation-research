"""Run shared-core vehicle, bicycle, and pedestrian coverage cases."""

import argparse
from copy import deepcopy
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.cli import main as run_core

PI = {'throttle_gain': .55, 'brake_gain': .6, 'maximum_throttle': .7, 'maximum_brake': 1.,
      'integral_gain': .2, 'integral_limit': 3., 'stop_hold_target_limit_mps': .05, 'stop_hold_brake': 1.}


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, value):
    temporary = path.with_suffix(path.suffix+'.tmp')
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    temporary.replace(path)


def cases(protocol, suite):
    for case in protocol['cases']:
        calibration = case['kind'] == 'calibration'
        if suite == 'all' or calibration == (suite == 'calibration'):
            yield case


def steering(wheelbase, max_angle, limit):
    return dict(PI, kind='vehicle_pi_steer', mode='pi_track', steering_gain_per_m=1.15,
                steering_soft_speed_mps=1.4, max_wheel_angle_rad=math.radians(max_angle),
                wheelbase_m=wheelbase, steer_limit=limit)


def actor(actor_id, role, kind, blueprint, position, heading, extent, goal, radius, runout=None):
    task = {'final_goal': {'goal_ref': actor_id+'.final', 'owner_actor_id': actor_id, 'kind': 'final',
                           'region': {'center_sl_m': goal, 'radius_m': radius}},
            'completion_rule': 'inside_goal_and_stopped', 'dwell_frames': 2}
    if runout is not None:
        task.update(completion_rule='past_goal_line', runout_s_m=runout)
    return {'actor_id': actor_id, 'role': role, 'kind': kind, 'blueprint': blueprint,
            'point_half_extent_m': extent,
            'initial_state': {'position_sl_m': position, 'velocity_sl_m': [0., 0.],
                              'body_heading_rad': math.radians(heading)},
            'task': task}


def ego_car(levels, maximum, goal_s, runout=None):
    ego = actor('ego', 'ego', 'vehicle', 'vehicle.lincoln.mkz_2020', [0., 0.], 0., [2.4462, .91835],
                [goal_s, 0.], 1.2 if runout is None else .5, runout)
    ego.update(executor=dict(PI, kind='vehicle_pi', mode='pi_hold'),
               motion={'desired_speed_mps': maximum, 'max_speed_mps': maximum, 'acceleration_limit': 2.,
                       'deceleration_limit': 4., 'heading_rate_limit': .5},
               ego_segments=[{'from_frame': start, 'until_frame': end, 'target_speed_mps': speed}
                             for start, end, speed in levels])
    return ego


def crossing_policy(start, speeds, time_margin, horizon):
    return {
        'behavior': {'kind': 'rule', 'decision_start_frame': start, 'candidate_speeds_mps': speeds,
                     'rule_time_margin_s': time_margin, 'semantic_speed_tolerance_mps': .001},
        'observation': {'range_m': 80., 'delay_frames': 2, 'attention_probability': 1.,
                        'supported_visibility': 'range_only'},
        'feature_spec': {'max_age_frames': 4},
        'reaction_delay': {'kind': 'fixed', 'frames': 5},
        'response': {'horizon_frames': horizon, 'step_frames': 1, 'other_reaction_delay_frames': 6,
                     'yield_deceleration_mps2': 3., 'resume_acceleration_mps2': 1.5, 'max_speed_mps': 6.,
                     'model_version': 'engineering_initial_v1'},
    }


def bicycle_actors(protocol, case, end):
    data = protocol['bicycle']
    branch, recovery = data['decision_start_frame'], data['ego_recovery_frame']
    calibrated = case['kind'] == 'calibration'
    cruise = data['ego_recovery_speed_mps']
    if calibrated:
        levels = [(0, end, 0.)]
    else:
        levels = [(0, branch, data['ego_prefix_speed_mps']),
                  (branch, recovery, cruise if case['arm'] == 'hold' else 0.),
                  (recovery, end, cruise)]
    conflict = data['conflict_s_m']
    heading = data['calibration_heading_deg'] if calibrated else data['initial_heading_deg']
    bike = actor('bike', 'npc', 'bicycle', data['blueprint'], [conflict, data['start_l_m']], heading,
                 data['body_half_extent_m'], [conflict, data['goal_l_m']], data['goal_radius_m'])
    desired = data['desired_speed_mps']
    bike.update(crossing_policy(0 if calibrated else branch, [1.2, desired, 2.8], 1., 120))
    bike.update(executor=steering(data['wheelbase_m'], data['max_wheel_angle_deg'], data['steer_limit']),
                motion={'desired_speed_mps': desired, 'max_speed_mps': data['max_speed_mps'],
                        'acceleration_limit': data['acceleration_limit'], 'deceleration_limit': data['deceleration_limit'],
                        'heading_rate_limit': 1.5})
    return [ego_car(levels, cruise, 40.), bike]


def triad_actors(protocol, case, backend, end):
    data = protocol['triad']
    branch, recovery = data['ego_prefix_frames'], data['ego_recovery_frame']
    cruise = data['ego_recovery_speed_mps']
    levels = [(0, branch, data['ego_prefix_speed_mps']), (branch, recovery, 0.), (recovery, end, cruise)]
    goal_s, runout = data['pass_through_s_m'], data['runout_s_m']
    ego = ego_car(levels, cruise, goal_s, runout)
    merger = actor('merger', 'npc', 'vehicle', 'vehicle.tesla.model3', data['merge_source_sl_m'], 0.,
                   [2.3959, 1.0817], [goal_s, 0.], .5, runout)
    idm = {'desired_speed_mps': 3., 'acceleration_mps2': 1.5, 'comfortable_braking_mps2': 2.,
           'minimum_gap_m': 1., 'time_headway_s': 1., 'speed_exponent': 4.}
    mobil = {'id': 'idm_mobil_v1', 'style': 'base', 'idm': idm, 'assumed_follower_idm': dict(idm, desired_speed_mps=6.),
             'politeness': .25, 'safe_braking_mps2': 3., 'lane_change_threshold_mps2': .15,
             'reference_maximum_braking_mps2': 6., 'reference_braking_preview_s': .5,
             'required_observed_actor_ids': ['ego'], 'required_neighbor_id': 'ego',
             'decision_start_frame': case['merger_decision_start_frame'], 'max_observation_age_frames': 4,
             'virtual_stop_s_m': data['merge_virtual_stop_s_m'], 'merge_length_m': data['merge_length_m'],
             'alignment_tolerance_m': .4, 'alignment_heading_rad': math.radians(5.)}
    merger.update(behavior={'kind': 'mobil_merge', 'mobil': mobil, 'semantic_speed_tolerance_mps': .01},
                  observation={'range_m': 80., 'delay_frames': 2}, reaction_delay={'kind': 'fixed', 'frames': 2},
                  executor=steering(2.875, 45., .6),
                  motion={'desired_speed_mps': 3., 'max_speed_mps': 3., 'acceleration_limit': 1.5,
                          'deceleration_limit': 6., 'heading_rate_limit': 1.})
    conflict = data['cross_conflict_s_m']
    crosser = actor('crosser', 'npc', 'pedestrian', data['crosser_blueprint'], [conflict, data['crosser_start_l_m']],
                    -90., data['crosser_body_half_extent_m'], [conflict, data['crosser_goal_l_m']], data['crosser_goal_radius_m'])
    desired = data['crosser_desired_speed_mps']
    crosser.update(crossing_policy(data['crosser_decision_start_frame'], [1., desired, 1.6],
                                  data['crosser_rule_time_margin_s'], 160))
    crosser.update(executor={'kind': 'walker'},
                   motion={'desired_speed_mps': desired, 'max_speed_mps': 1.8, 'acceleration_limit': 2.5,
                           'deceleration_limit': 2.5, 'heading_rate_limit': math.pi/2},
                   belief={'hypothesis_names': ['CRUISE', 'YIELD', 'RESUME'], 'initial_probabilities': [.6, .3, .1],
                           'transition_matrix': [[.9, .08, .02], [.05, .9, .05], [.08, .02, .9]],
                           'observation_uncertainty': .2, 'probability_floor': .0001,
                           'model_version': 'engineering_initial_v1'})
    if backend == 'carla':
        crosser['motion']['walker_acceleration_gain'] = .07383385837916129
    actors = [ego, merger, crosser]
    return list(reversed(actors)) if case.get('reverse_actor_order') else actors


def make_case(protocol, case, backend, resources):
    timing = protocol['timing']
    family = case['family']
    bicycle = family == 'bicycle_cross'
    timeout = timing['bicycle_timeout_frames'] if bicycle else timing['triad_timeout_frames']
    end = timeout+timing['tail_frames']
    actors = bicycle_actors(protocol, case, end) if bicycle else triad_actors(protocol, case, backend, end)
    conflict = protocol['bicycle']['conflict_s_m'] if bicycle else protocol['triad']['cross_conflict_s_m']
    geometry = {'ego_lane_lateral_bounds_m': [-1.75, 1.75], 'conflict_s_m': conflict, 'conflict_margin_m': .35}
    if not bicycle:
        data = protocol['triad']
        start, end_s = data['merge_reference_s_bounds_m']
        geometry['merge'] = {'source_lane_l_m': data['merge_source_sl_m'][1], 'target_lane_l_m': data['merge_lane_center_l_m'],
                             'lane_width_m': data['merge_lane_width_m'], 'start_s_m': start, 'end_s_m': end_s}
    map_spec = protocol['map']
    return {'schema_version': 'trajectory_run.v2', 'architecture_id': protocol['architecture_id'],
            'carla_quality': protocol['carla_quality'], 'clock': protocol['clock'],
            'scene': {'family': family, 'map': map_spec, 'road_frame': map_spec['road_frame'], 'public_geometry': geometry,
                      'actors': actors, 'timeout_frames': timeout, 'tail_frames': timing['tail_frames'],
                      'warmup_frames': timing['warmup_frames']},
            'episodes': [{'episode_id': case['name'], 'seed': case['seed']}],
            'resources': dict(resources, backend=backend), 'recording': {'trace_format': 'jsonl'},
            'evaluation': {'stagnation_window_frames': 40},
            'source_manifest': {'batch': 'B066_n08_actor_coverage_20261103',
                                'protocol_id': protocol['protocol_id'], 'case': deepcopy(case),
                                'actor_order': [item['actor_id'] for item in actors]}}


def execute(protocol, out, backend, suite, resources):
    (out/'cases').mkdir()
    pilot = {'status': 'running', 'backend': backend, 'suite': suite, 'cases': []}
    for case in cases(protocol, suite):
        config = make_case(protocol, case, backend, resources)
        name = case['name']
        config_path = out/f'{name}.json'
        write(config_path, config)
        case_dir = out/'cases'/name
        code = run_core(['--config', str(config_path), '--out', str(case_dir)])
        result = read(case_dir/'pilot_summary.json')
        pilot['cases'].append(dict(case, actor_order=config['source_manifest']['actor_order'],
                                   result=result['episodes'][0] if result['episodes'] else None, fault=result['fault']))
        pilot['status'] = 'failed' if code else 'running'
        write(out/'pilot_summary.json', pilot)
        if code:
            return code
    pilot['status'] = 'passed'
    write(out/'pilot_summary.json', pilot)
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--suite', choices=('all', 'calibration', 'comparison'), default='all')
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    if args.config is None:
        args.out.mkdir(parents=True, exist_ok=False)
        return execute(protocol, args.out, 'point', args.suite, {})
    launch = read(args.config)
    if launch['baseline_protocol'] != protocol or protocol['clock']['physics_step_ns']/1e9 != launch['simulation_dt_s']:
        raise ValueError('launcher protocol or physics step differs from the frozen protocol')
    sys.path.insert(0, launch['carla_python'])
    resources = {key: launch[key] for key in ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')}
    args.out.mkdir(parents=True, exist_ok=True)
    return execute(protocol, args.out, 'carla', launch.get('suite', args.suite), resources)


if __name__ == '__main__':
    raise SystemExit(main())
