"""Verify recovery controls, common physical prefixes, and archived forecasts."""

import argparse
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path
import subprocess
import sys

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH/'runtime'))

from control_bridge import ControlBridge
from independent_env import IndependentParticipant
from method_loop import geometry, validate
from recovery_policy import METHODS, target_speed


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def read_rows(path):
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def require(condition, label):
    if not condition:
        raise ValueError(label)


def delta(a, b):
    return max(abs(a[k]-b[k]) for k in a)


def compare_states(a, b, frames, limits):
    require(min(len(a), len(b)) >= frames, 'paired record ends before the comparison window')
    position = speed = heading = control = 0.
    for i in range(frames):
        x, y = a[i], b[i]
        for role in ('ego', 'other'):
            own, peer = x['actors'][role], y['actors'][role]
            position = max(position, math.dist(own['position_m'], peer['position_m']))
            speed = max(speed, math.dist(own['velocity_mps'], peer['velocity_mps']))
            heading = max(heading, abs(math.remainder(own['rotation_deg'][2]-peer['rotation_deg'][2], 360.)))
            control = max(control, delta(x[f'{role}_control_at_frame'], y[f'{role}_control_at_frame']))
    matches = (position <= limits['prefix_position_tolerance_m'] and speed <= limits['prefix_speed_tolerance_mps']
               and heading <= .1 and control <= limits['control_tolerance'])
    return {'frames': frames, 'matches': matches, 'max_position_m': position, 'max_speed_mps': speed,
            'max_yaw_deg': heading, 'max_control_delta': control}


def audit_case(folder, summary, p, reference):
    require(summary == read(folder/'summary.json'), f'episode summary differs: {folder.name}')
    require(summary['status'] in ('completed', 'timeout', 'collision', 'offroute'), f'component fault: {folder.name}')
    require(read(folder/'cleanup_receipt.json')['status'] == read(folder/'camera_cleanup.json')['status'] == 'passed',
            f'episode cleanup failed: {folder.name}')
    initial = read(folder/'initial_state.json')
    origin, yaw = initial['route_start'], initial['road_yaw_deg']
    rows = read_rows(folder/'steps.jsonl')
    require(len(rows) == summary['steps'], f'row count differs: {folder.name}')
    recovery = p['recovery']
    method = summary['method']
    bridge = ControlBridge(p, .05, 'pi_hold')
    npc = IndependentParticipant(p, summary['seed'], p['npc_styles'][0])
    minimum = None
    first_contact = first_overlap = None
    readbacks = sensors = 0
    for step, row in enumerate(rows):
        require(row['step'] == step and row['frame'] == rows[0]['frame']+step == row['world_snapshot_frame'],
                f'frame clock differs at {step}: {method}')
        shape = geometry(row['actors'])
        if shape is not None:
            clearance = shape['clearance_m']
            require(abs(clearance-row['footprint_clearance_m']) <= 1e-7 and
                    abs(shape['intersection_area_m2']-row['footprint_intersection_area_m2']) <= 1e-7,
                    f'body geometry differs at {step}: {method}')
            minimum = clearance if minimum is None else min(minimum, clearance)
            if first_overlap is None and shape['intersection_area_m2'] > 0.:
                first_overlap = step
        if first_contact is None and any(row['collisions'].values()):
            first_contact = step
        if step and 'applied_controls' in row:
            for role in ('ego', 'other'):
                applied = row['applied_controls'][role]
                require(delta(rows[step-1][f'{role}_control'], applied) <= recovery['control_tolerance'],
                        f'{role} readback differs at {step}: {method}')
                readbacks += 1
        if row.get('terminal_without_actions'):
            require(step == len(rows)-1, f'non-final terminal record: {method}')
            continue
        require(row['action_applies_from_frame'] == row['frame']+1 and row['control_delivery']['status'] == 'passed',
                f'control delivery differs at {step}: {method}')
        camera = row['camera_metadata']['rgb']
        require(camera['frame'] == row['frame'] and abs(camera['timestamp']-row['world_elapsed_seconds']) <= 1e-6,
                f'RGB capture does not match the world: {method}')
        sensors += 1
        x = row['executed_snapshot']
        requested, source, front = target_speed(method, step, bridge.handoff, p, reference, row['actors'], origin, yaw)
        target, command, _ = bridge.advance(step, x['ego_speed_mps'], requested, x['ego_s_m'], x['ego_lateral_m'],
                                            row['actors']['ego']['rotation_deg'][2], yaw, row['goal_brake_reason'])
        _, other_control, _ = npc.advance(step, row['actors'], origin, yaw)
        require(requested == row['requested_target_speed_mps'] and source == row['target_source'] and front == row['recovery_leader']
                and target == row['ego_target_speed_mps'] and delta(command, row['ego_control']) <= 1e-10
                and delta(other_control, row['other_control']) <= 1e-10, f'recovery control does not recompute: {method} {step}')
    require(abs(minimum-summary['min_footprint_clearance_m']) <= 1e-7 and first_overlap == summary['first_footprint_overlap_step']
            and (first_contact is not None) == summary['collision'], f'safety summary differs: {method}')
    branch = recovery['branch_frame']
    end = branch+recovery['window_frames']
    branch_rows = rows[branch:end+1]
    require(branch_rows, f'run ends before the branch: {method}')
    results = {'method': method, 'status': summary['status'], 'frames': len(rows), 'readbacks': readbacks,
               'camera_frames': sensors, 'min_clearance_m': minimum, 'first_contact_frame': first_contact,
               'first_overlap_frame': first_overlap, 'ego_goal_time_s': summary['ego_goal_time_s'],
               'other_goal_time_s': summary['other_goal_time_s'], 'both_goals_time_s': summary['both_goals_time_s'],
               'branch_command': rows[branch]['ego_control'], 'branch_next_readback': rows[branch+1]['ego_control_at_frame'],
               'branch_target_speed_mps': rows[branch]['ego_target_speed_mps'],
               'window_min_clearance_m': min(row['footprint_clearance_m'] for row in branch_rows if 'footprint_clearance_m' in row),
               'window_ego_speed_max_mps': max(row['ego_speed_mps'] for row in branch_rows if 'ego_speed_mps' in row),
               'window_observed_end_frame': branch_rows[-1]['step'], 'steps_sha256': digest(folder/'steps.jsonl')}
    if method in recovery['fixed_targets_mps']:
        option = next(x for x in reference['branch_plan']['options'] if x['candidate']['name'] == method)
        samples = [row for row in branch_rows[::4] if 'executed_snapshot' in row]
        ego = option['candidate']['states'][:len(samples)]
        errors = [abs(row['ego_progress_m']-state[0]) for row, state in zip(samples, ego)]
        results['forecast_comparison'] = {
            'matched_samples': len(samples), 'ego_longitudinal_mean_error_m': sum(errors)/len(errors),
            'ego_longitudinal_final_error_m': errors[-1],
            'ego_predicted_speed_at_last_sample_mps': ego[-1][1], 'ego_actual_speed_at_last_sample_mps': samples[-1]['ego_speed_mps'],
            'other_hypotheses': [{
                'hypothesis': forecast['hypothesis'], 'predicted_overlap_exposure_s': cost['collision_exposure_s'],
                'longitudinal_final_error_m': abs(samples[-1]['other_progress_m']-forecast['states'][len(samples)-1][0])}
                for forecast, cost in zip(option['forecasts'], option['cost']['hypotheses'])]}
    return results, rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    run = args.run
    launch = read(run/'config.json')
    dispatch = read(BATCH/'records/dispatch.json')
    p = launch['baseline_protocol']
    require(read(run/'status.json')['stage'] == 'passed' and p == read(BATCH/'configs/protocol.json'), 'launcher or protocol mismatch')
    proof = read(run/'renderer_gpu_attribution.json')
    require(proof and all(item['gpu_uuid'] == dispatch['physical_gpu_uuid'] for item in proof), 'renderer GPU attribution differs')
    require(not launch['capture_inference_gpu'] and not read(run/'runtime_versions.json')['model_inference'], 'unexpected model inference')
    snapshots = read(run/'source_sha256.json')
    for name, expected in snapshots.items():
        path = BATCH/name
        if not path.is_file():
            path = BATCH/'runtime'/name
        blob = f"{dispatch['source_commit']}:{path.relative_to(ROOT).as_posix()}"
        committed = subprocess.check_output(['git','show',blob], cwd=ROOT)
        require(digest(run/'source'/name) == expected == sha256(committed).hexdigest(), f'frozen source differs: {name}')
    reference = validate(p, launch['simulation_dt_s'], run/'source/configs/reference.json')
    source_run = ROOT/'batches/B067_n08_simlingo_auxiliary_20261103/records/raw'/reference['run_id']/reference['episode_id']
    original = source_run/'steps.jsonl'
    require(digest(original) == reference['steps_sha256'], 'historical B067 trace differs')
    historical = read_rows(original)
    effective = {**p, **{k: v for k, v in p['initial_variants'][0].items() if k != 'id'}}
    episodes = read(run/'pilot_summary.json')['episodes']
    require([x['method'] for x in episodes] == list(METHODS), 'four registered groups required')
    cases, traces = {}, {}
    for summary in episodes:
        method = summary['method']
        cases[method], traces[method] = audit_case(run/summary['episode_id'], summary, effective, reference)
    limits = p['recovery']
    replay = compare_states(historical, traces['replay'], len(historical), limits)
    require(replay['matches'] and len(historical) == len(traces['replay']), 'historical replay did not reproduce')
    pairs = []
    for a, b in combinations(METHODS, 2):
        comparison = compare_states(traces[a], traces[b], limits['branch_frame']+1, limits)
        require(comparison['matches'], f'common physical prefix differs: {a}/{b}')
        first = next((i for i, (x, y) in enumerate(zip(traces[a], traces[b]))
                      if x.get('ego_control') is not None and y.get('ego_control') is not None
                      and delta(x['ego_control'], y['ego_control']) > limits['control_tolerance']), None)
        require(first is None or first >= limits['branch_frame'], f'control differs before intervention: {a}/{b}')
        pairs.append(dict(methods=[a,b], prefix=comparison, first_control_difference_frame=first))
    result = {'status': 'passed', 'run_id': run.name, 'source_files_verified': len(snapshots),
              'historical_replay': replay, 'registered_window': limits, 'cases': cases, 'pairs': pairs}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print(json.dumps({k:v['status'] for k,v in cases.items()}))


if __name__ == '__main__':
    main()
