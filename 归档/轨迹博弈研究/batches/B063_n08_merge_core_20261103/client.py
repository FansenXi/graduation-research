"""Build and execute the shared two-car calibration and intervention cases."""

import argparse
from copy import deepcopy
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')
    tmp.replace(path)


def cases(protocol, suite):
    if suite in ('all', 'calibration'):
        yield {'name': 'source_stop', 'variant': 'source_stop', 'intervention': None, 'kind': 'calibration'}
        yield {'name': 'free_merge', 'variant': 'free_merge', 'intervention': None, 'kind': 'calibration'}
    if suite in ('all', 'comparison'):
        for variant in protocol['schedule']['variants']:
            for action in protocol['schedule']['target_speeds_mps']:
                yield {'name': f'{variant["id"]}_{action}', 'variant': variant['id'],
                       'intervention': action, 'kind': 'comparison'}


def make_case(protocol, case, backend, resources):
    geometry = protocol['geometry']
    timing = protocol['clock']
    timeout, tail = timing['timeout_frames'], timing['tail_frames']
    schedule = protocol['schedule']
    common = schedule['prefix_target_speed_mps']
    recovery = schedule['recovery_target_speed_mps']
    npc_ready = 0
    if case['kind'] == 'comparison':
        variant = next(v for v in schedule['variants'] if v['id'] == case['variant'])
        branch, restore = variant['branch_frame'], variant['recovery_frame']
        levels = [(0, branch, common), (branch, restore, schedule['target_speeds_mps'][case['intervention']]),
                  (restore, timeout+tail, recovery)]
        npc_ready = variant['npc_ready_frame']
    elif case['name'] == 'source_stop':
        levels = [(0, 150, .75), (150, 300, common), (300, timeout+tail, recovery)]
        npc_ready = timeout+tail
    else:
        levels = [(0, timeout+tail, common)]

    actors = []
    for actor_id, definition in protocol['actors'].items():
        l = geometry['target_lane_center_l_m']
        goal = {'goal_ref': actor_id+'.final', 'owner_actor_id': actor_id, 'kind': 'final',
                'region': {'center_sl_m': [geometry['common_pass_through_s_m'], l],
                           'radius_m': geometry['goal_lateral_tolerance_m']}}
        position = [29., l] if actor_id == 'ego' and case['name'] == 'free_merge' else definition['initial_position_sl_m']
        executor = {k: v for k, v in protocol['controller'].items() if not k.startswith('steering_')}
        executor['kind'] = definition['executor']
        limits = definition['motion']
        motion = {'max_speed_mps': limits['max_speed_mps'], 'desired_speed_mps': limits['max_speed_mps'],
                  'acceleration_limit': limits['acceleration_limit_mps2'],
                  'deceleration_limit': limits['deceleration_limit_mps2'], 'heading_rate_limit': 1.}
        actor = {'actor_id': actor_id, 'role': definition['role'], 'kind': definition['kind'],
                 'blueprint': definition['blueprint'], 'point_half_extent_m': definition['nominal_half_extent_sl_m'],
                 'initial_state': {'position_sl_m': position, 'velocity_sl_m': definition['initial_velocity_sl_mps'],
                                   'body_heading_rad': definition['initial_heading_rad']},
                 'task': {'final_goal': goal, 'completion_rule': 'past_goal_line', 'dwell_frames': 2,
                          'runout_s_m': geometry['route_upper_bound_s_m']},
                 'motion': motion, 'executor': executor}
        if actor_id == 'ego':
            actor['ego_segments'] = [{'from_frame': a, 'until_frame': b, 'target_speed_mps': speed} for a, b, speed in levels]
        else:
            policy = deepcopy(protocol['npc_policy'])
            policy.update(required_neighbor_id=policy['required_observed_actor_ids'][0], decision_start_frame=npc_ready,
                          max_observation_age_frames=timing['max_observation_age_frames'],
                          virtual_stop_s_m=geometry['virtual_stop_s_m'], merge_length_m=geometry['merge_distance_m'],
                          alignment_tolerance_m=protocol['calibration']['lane_alignment_lateral_tolerance_m'],
                          alignment_heading_rad=math.radians(protocol['calibration']['lane_alignment_heading_tolerance_deg']))
            actor.update(behavior={'kind': 'mobil_merge', 'mobil': policy, 'semantic_speed_tolerance_mps': .01},
                         observation={'range_m': timing['npc_observation_range_m'], 'delay_frames': timing['observation_delay_frames']},
                         reaction_delay={'kind': 'fixed', 'frames': timing['intent_delay_frames']})
            executor.update(mode='pi_track', steering_gain_per_m=1.15, steering_soft_speed_mps=1.4,
                            max_wheel_angle_rad=math.radians(protocol['controller']['steering_heading_scale_deg']),
                            wheelbase_m=2.875, steer_limit=protocol['controller']['steering_maximum_normalized'])
        actors.append(actor)

    merge = {'source_lane_l_m': geometry['source_lane_center_l_m'], 'target_lane_l_m': geometry['target_lane_center_l_m'],
             'lane_width_m': geometry['lane_width_m'], 'start_s_m': geometry['merge_zone_s_bounds_m'][0],
             'end_s_m': geometry['merge_reference_end_s_m']}
    scene = {'family': protocol['family'], 'map': protocol['map'], 'road_frame': protocol['map']['road_frame'],
             'public_geometry': {'ego_lane_lateral_bounds_m': geometry['ego_lane_lateral_bounds_m'],
                                 'conflict_s_m': geometry['camera_conflict_s_m'], 'conflict_margin_m': .3, 'merge': merge},
             'actors': actors, 'timeout_frames': timeout, 'tail_frames': tail, 'warmup_frames': timing['warmup_frames']}
    clock = {'physics_step_ns': timing['physics_step_ns'], 'observation_period_frames': 2,
             'behavior_period_frames': timing['npc_decision_interval_frames'], 'motion_period_frames': 10,
             'control_period_frames': 1, 'control_application_lag_frames': timing['control_application_lag_frames']}
    return {'schema_version': 'trajectory_run.v2', 'architecture_id': 'trajectory_game.core.v2.2',
            'carla_quality': protocol['carla_quality'], 'clock': clock, 'scene': scene,
            'episodes': [{'episode_id': case['name'], 'seed': protocol['seed']}],
            'resources': dict(resources, backend=backend), 'recording': {'trace_format': 'jsonl'},
            'evaluation': {'stagnation_window_frames': 40},
            'source_manifest': {'batch': BATCH.name if backend == 'point' else 'B063_n08_merge_core_20261103',
                                'protocol_id': protocol['protocol_id'], 'case': case}}


def execute(protocol, out, backend, suite, resources):
    (out/'cases').mkdir()
    completed = []
    for case in cases(protocol, suite):
        config = make_case(protocol, case, backend, resources)
        config_path = out/f'{case["name"]}.json'
        write(config_path, config)
        result_path = out/'cases'/case['name']
        result = run_core(['--config', str(config_path), '--out', str(result_path)])
        summary = read(result_path/'pilot_summary.json')
        completed.append(dict(case, result=summary['episodes'][0] if summary['episodes'] else None))
        write(out/'pilot_summary.json', {'status': 'failed' if result else 'running', 'backend': backend,
                                         'suite': suite, 'cases': completed})
        if result:
            return result
    write(out/'pilot_summary.json', {'status': 'passed', 'backend': backend, 'suite': suite, 'cases': completed})
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--suite', choices=('all', 'calibration', 'comparison'), default='all')
    args = parser.parse_args()
    if args.config:
        launch = read(args.config)
        sys.path.insert(0, launch['carla_python'])
        protocol = launch['baseline_protocol']
        if protocol['clock']['physics_step_ns']/1e9 != launch['simulation_dt_s']:
            raise ValueError('launcher and core step sizes differ')
        resources = {k: launch[k] for k in ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')}
        return execute(protocol, args.out, 'carla', launch.get('suite', 'all'), resources)
    args.out.mkdir(parents=True, exist_ok=False)
    return execute(read(BATCH/'configs/protocol.json'), args.out, 'point', args.suite, {})


if __name__ == '__main__':
    raise SystemExit(main())
