"""Exercise action interventions in the shared crossing runner on CPU."""

import argparse
from copy import deepcopy
import hashlib
from itertools import combinations
import json
import math
from pathlib import Path
import re
import sys

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.cli import main as run_core


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, data):
    path.write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')


def make_case(base, protocol, policy, seed, branch_frame, intervention, backend):
    config = deepcopy(base)
    name = f'{policy}_{intervention}_s{seed}'
    ego, ped = config['scene']['actors']
    end_frame = branch_frame+protocol['duration_frames']
    finish = config['scene']['timeout_frames']+config['scene']['tail_frames']
    ego['ego_segments'] = [
        {'from_frame': start, 'until_frame': end, 'target_speed_mps': speed}
        for start, end, speed in ((0, 40, 3.), (40, branch_frame, 4.5),
                                  (branch_frame, end_frame, protocol['speed_mps'][intervention]),
                                  (end_frame, finish, 4.5))
    ]
    ped['behavior']['kind'] = policy
    if backend == 'point':
        ped['motion'].pop('walker_acceleration_gain', None)
    config['episodes'] = [{'episode_id': name, 'seed': seed}]
    config['resources']['backend'] = backend
    config['source_manifest'] = {'batch': protocol['id'], 'source_config': protocol['source_config'],
                                 'policy': policy, 'intervention': intervention, 'branch_frame': branch_frame}
    return name, config


def read_steps(path):
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def position(row, actor):
    return row['world_frame']['actors'][actor]['position_sl_m']


def issued(row, actor):
    return next(c for c in row['issued_commands'] if c['actor_id'] == actor)


def decision(row):
    proposed = row['decisions'].get('ped_01', {}).get('proposed_intent')
    return None if proposed is None else (proposed['action'], proposed['goal_ref'], proposed['desired_speed_mps'])


def control_equal(left, right, tolerance):
    return left.keys() == right.keys() and all(abs(left[k]-right[k]) <= tolerance for k in left)


def pair(left, right, branch_frame, backend):
    common = list(zip(left, right))
    assert len(common) > branch_frame+1
    control_tolerance = 1e-5 if backend == 'carla' else 0.
    command_frame = next(i for i, (a, b) in enumerate(common[:-1])
                         if a['issued_commands'] and b['issued_commands']
                         and not control_equal(issued(a, 'ego')['control_values'],
                                               issued(b, 'ego')['control_values'], control_tolerance))
    assert command_frame >= branch_frame
    prefix = max(math.dist(position(a, actor), position(b, actor))
                 for a, b in common[:command_frame+1] for actor in ('ego', 'ped_01'))
    assert prefix <= (.01 if backend == 'carla' else 0.)
    for trace in (left, right):
        command = issued(trace[command_frame], 'ego')
        feedback = trace[command_frame+1]['world_frame']['feedback']['ego']
        assert feedback['applied_command_id'] == command['command_id']
        assert control_equal(feedback['control_readback'], command['control_values'], control_tolerance)
    decision_frame = next((i for i, (a, b) in enumerate(common) if decision(a) != decision(b)), None)
    response_frame = next((i for i, (a, b) in enumerate(common)
                           if math.dist(position(a, 'ped_01'), position(b, 'ped_01')) > .01), None)
    assert all(i is None or i >= command_frame+1 for i in (decision_frame, response_frame))
    return {'branch_frame': branch_frame, 'first_ego_command_difference_frame': command_frame,
            'first_ego_applied_difference_frame': command_frame+1,
            'common_prefix_max_position_difference_m': prefix,
            'first_pedestrian_decision_difference_frame': decision_frame,
            'first_pedestrian_position_difference_gt_1cm_frame': response_frame}


def execute(source, protocol, run, backend, resource_overrides=None):
    base = read(source)
    cases, pairs = [], []
    for seed_text, branch in protocol['intervention_frames_by_seed'].items():
        seed = int(seed_text)
        for policy in protocol['pedestrian_policies']:
            traces = {}
            for intervention in protocol['speed_mps']:
                name, config = make_case(base, protocol, policy, seed, branch, intervention, backend)
                config['resources'].update(resource_overrides or {})
                config_path = run/f'{name}.json'
                write(config_path, config)
                out = run/name
                if run_core(['--config', str(config_path), '--out', str(out)]):
                    raise RuntimeError(f'{name}: runner failed')
                episode = read(out/name/'episode_summary.json')
                steps = out/name/'steps.jsonl'
                trace = read_steps(steps)
                digest = hashlib.sha256(steps.read_bytes()).hexdigest()
                assert digest == episode['artifact_manifest']['steps_sha256']
                assert len(trace) == episode['frame_count']
                traces[intervention] = trace
                cases.append({'name': name, 'task_outcome': episode['task_outcome'],
                              'frames': episode['frame_count'],
                              'contact_events': episode['artifact_manifest']['contact_events'],
                              'steps_sha256': digest})
                write(run/'completed_cases.json', cases)
            for left, right in combinations(traces, 2):
                pairs.append(dict(pair(traces[left], traces[right], branch, backend), seed=seed, policy=policy,
                                  interventions=[left, right]))
    return {'status': 'passed', 'run_id': run.name, 'backend': backend,
            'base_config_sha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'cases': cases, 'pairs': pairs}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_]+', args.run_id):
        parser.error('run-id must contain only letters, digits and underscores')
    protocol = read(BATCH/'batch.json')
    source = ROOT/protocol['source_config']
    run = BATCH/'runs'/args.run_id
    run.mkdir(parents=True, exist_ok=False)
    result = execute(source, protocol, run, 'point')
    (BATCH/'results').mkdir(exist_ok=True)
    write(BATCH/'results'/f'{args.run_id}.json', result)


if __name__ == '__main__':
    main()
