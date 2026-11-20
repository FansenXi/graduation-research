"""Build and check hold/slow pairs with the existing crossing runtime."""

import argparse
from copy import deepcopy
from hashlib import sha256
import json
from math import ceil, hypot
from pathlib import Path
import sys

from acquire import BATCH, read_json, write_json

ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT / 'src'))

from trajectory_game.cli import main as run_core
from trajectory_game.scenario import clearance_m


def scene_kind(candidate):
    return 'bicycle' if candidate['npc_type'] == 'cyclist' else 'pedestrian'


def select_cases(candidates, protocol):
    width, tolerance = protocol['carla_lane_width_m'], protocol['carla_lane_width_tolerance_m']

    def order(candidate):
        lane = candidate['map']['lane']
        return (not lane or abs(lane['width_at_conflict_m'] - width) > tolerance,
                candidate['ego_track_id'] != 'AV', abs(candidate['estimated_npc_minus_ego_s']),
                candidate['scenario_id'], candidate['npc_track_id'])

    selected, used = [], set()
    for kind in ('pedestrian', 'cyclist'):
        count = 0
        for candidate in sorted(candidates, key=order):
            if candidate['npc_type'] != kind or candidate['scenario_id'] in used:
                continue
            selected.append(candidate)
            used.add(candidate['scenario_id'])
            count += 1
            if count == protocol['pair_target_count_per_type']:
                break
    return selected


def make_pair(candidate, protocol, case_id):
    kind = scene_kind(candidate)
    template = ROOT / 'batches' / protocol['carla_template_batch'] / 'configs' / 'scenes' / f'{kind}.json'
    template_bytes = template.read_bytes()
    common = json.loads(template_bytes)
    scene = common['scene']
    ego, npc = scene['actors']
    ego_s, ego_l = candidate['ego_position_sl_m']
    conflict = max(protocol['carla_conflict_s_m'], ceil(1.0 - ego_s))
    speed, ego_vl = candidate['ego_velocity_sl_mps']
    npc_s, npc_l = candidate['npc_position_sl_m']
    npc_vs, npc_vl = candidate['npc_velocity_sl_mps']
    mirror = npc_l < 0
    if mirror:
        npc_l, npc_vl = -npc_l, -npc_vl
    npc_start = [round(conflict + npc_s, 4), npc_l]
    scene['public_geometry']['conflict_s_m'] = conflict
    scene['warmup_frames'] = 0
    scene['timeout_frames'] = 400
    scene['tail_frames'] = 20
    ego['initial_state'].update(position_sl_m=[round(conflict + ego_s, 4), 0.0],
                                velocity_sl_m=[speed, 0.0])
    ego['task'].update(completion_rule='past_goal_line', runout_s_m=max(45.0, conflict + 15))
    ego['task']['final_goal']['region']['center_sl_m'] = [conflict + 10, 0.0]
    ego['motion'].update(desired_speed_mps=speed, max_speed_mps=max(speed, ego['motion']['max_speed_mps']))
    ego['executor']['maximum_target_mps'] = max(speed, ego['executor'].get('maximum_target_mps', 6.0))
    npc_heading = candidate['npc_motion_heading_rad']
    npc['initial_state'].update(position_sl_m=npc_start, velocity_sl_m=[npc_vs, npc_vl],
                                body_heading_rad=-npc_heading if mirror else npc_heading)
    goal = npc['task']['final_goal']['region']['center_sl_m']
    goal[0] = round(conflict + goal[1] * npc_s / npc_l, 4)
    for temporary in npc['task'].get('temporary_goals', []):
        temporary['region']['center_sl_m'] = npc_start
    npc['behavior']['decision_start_frame'] = 0
    npc_speed = min(npc['motion']['max_speed_mps'], max(0.55, candidate['npc_typical_motion_speed_mps']))
    npc['motion']['desired_speed_mps'] = npc_speed
    npc['motion'].pop('walker_acceleration_gain', None)
    npc['behavior']['candidate_speeds_mps'] = [npc_speed]
    common['resources'] = {'backend': 'point'}
    common['source_manifest'] = {
        'batch': BATCH.name, 'source_scenario_id': candidate['scenario_id'],
        'source_ego_track_id': candidate['ego_track_id'], 'source_npc_track_id': candidate['npc_track_id'],
        'source_frame': candidate['source_frame'], 'template_sha256': sha256(template_bytes).hexdigest(),
        'transfer': {'mirrored_lateral': mirror, 'ego_lateral_position_removed_m': ego_l,
                     'ego_lateral_speed_removed_mps': ego_vl, 'npc_goal_sl_m': goal,
                     'npc_reference_speed_mps': npc_speed},
    }
    step = common['clock']['physics_step_ns'] / 1e9
    restore = round(protocol['pair_window_s'] / step)
    budget = scene['timeout_frames'] + scene['tail_frames']
    seed = int(sha256(candidate['scenario_id'].encode()).hexdigest()[:8], 16) % (2**31)
    pair = {}
    for arm, target in [('hold', speed), ('slow', speed * protocol['pair_yield_speed_fraction'])]:
        cfg = deepcopy(common)
        cfg['scene']['actors'][0]['ego_segments'] = [
            {'from_frame': 0, 'until_frame': restore, 'target_speed_mps': round(target, 4)},
            {'from_frame': restore, 'until_frame': budget, 'target_speed_mps': speed},
        ]
        cfg['episodes'] = [{'episode_id': f'{case_id}_{arm}', 'seed': seed}]
        pair[arm] = cfg
    return pair


def steps(path):
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def passing_time(frames, actor, axis, boundary, direction, dt):
    for a, b in zip(frames, frames[1:]):
        pa, pb = (row['world_frame']['actors'][actor]['position_sl_m'][axis] for row in (a, b))
        if direction * (pa - boundary) < 0 <= direction * (pb - boundary):
            return round((a['world_frame']['frame'] + (boundary - pa) / (pb - pa)) * dt, 3)
    return None


def summarize(trace, summary, config):
    actors = config['scene']['actors']
    npc_id = actors[1]['actor_id']
    dt = config['clock']['physics_step_ns'] / 1e9
    ego_cross = passing_time(trace, 'ego', 0, config['scene']['public_geometry']['conflict_s_m'], 1, dt)
    npc_cross = passing_time(trace, npc_id, 1, 0, -1, dt)
    first = None if ego_cross is None or npc_cross is None else 'ego' if ego_cross < npc_cross else npc_id
    minimum = min(clearance_m(row['world_frame']['actors']['ego']['box_vertices_sl_m'],
                              row['world_frame']['actors'][npc_id]['box_vertices_sl_m']) for row in trace)
    return {'ego_cross_s': ego_cross, 'npc_cross_s': npc_cross, 'first_center_pass': first,
            'min_box_clearance_m': round(minimum, 4), 'task_outcome': summary['task_outcome'],
            'contact_events': summary['artifact_manifest']['contact_events'],
            'frames': summary['frame_count'], 'fault': summary['fault']}


def control_values(row):
    return next(command['control_values'] for command in row['issued_commands'] if command['actor_id'] == 'ego')


def run_pair(pair, output):
    results, traces = {}, {}
    for arm, cfg in pair.items():
        episode = cfg['episodes'][0]['episode_id']
        config, run = output / f'{episode}.json', output / episode
        write_json(config, cfg)
        if run_core(['--config', str(config), '--out', str(run)]):
            raise RuntimeError(f'Shared point runtime failed for {episode}')
        trace = steps(run / episode / 'steps.jsonl')
        traces[arm] = trace
        results[arm] = summarize(trace, read_json(run / episode / 'episode_summary.json'), cfg)
    hold, slow = traces['hold'], traces['slow']
    if hold[0]['world_frame']['actors'] != slow[0]['world_frame']['actors']:
        raise ValueError('Pair initial states differ')
    first_command_diff = next(i for i, (a, b) in enumerate(zip(hold, slow))
                              if control_values(a) != control_values(b))
    npc = pair['hold']['scene']['actors'][1]['actor_id']
    window = pair['hold']['scene']['actors'][0]['ego_segments'][0]['until_frame']
    response = max(hypot(*(x-y for x, y in zip(a['world_frame']['actors'][npc]['position_sl_m'],
                                               b['world_frame']['actors'][npc]['position_sl_m'])))
                   for a, b in zip(hold[:window+1], slow[:window+1]))
    a, b = results['hold']['first_center_pass'], results['slow']['first_center_pass']
    return {'arms': results, 'same_initial_states': True, 'first_ego_command_difference_frame': first_command_diff,
            'npc_max_position_delta_in_action_window_m': round(response, 4),
            'center_pass_order_changed': a is not None and b is not None and a != b}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--protocol', type=Path, default=BATCH / 'configs/protocol.json')
    parser.add_argument('--screen', type=Path, required=True)
    parser.add_argument('--run-dir', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    protocol, screened = read_json(args.protocol), read_json(args.screen)
    if screened['protocol_sha256'] != sha256(args.protocol.read_bytes()).hexdigest() or args.out.exists():
        parser.error('Require a matching screening result and a new summary path')
    selected = select_cases(screened['candidates'], protocol)
    if not selected:
        parser.error('No candidates fit the shared crossing template')
    args.run_dir.mkdir(parents=True, exist_ok=False)
    results = []
    for number, candidate in enumerate(selected, start=1):
        case_id = f'{scene_kind(candidate)}_{number:02}'
        pair = make_pair(candidate, protocol, case_id)
        metrics = run_pair(pair, args.run_dir)
        results.append(dict(metrics, case_id=case_id, source=candidate,
                            transfer=pair['hold']['source_manifest']['transfer']))
    write_json(args.out, {'backend': 'point', 'screen_sha256': sha256(args.screen.read_bytes()).hexdigest(),
                          'cases': results, 'episodes': 2 * len(results)})


if __name__ == '__main__':
    main()
