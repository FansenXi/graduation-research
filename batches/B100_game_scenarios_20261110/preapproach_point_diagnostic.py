"""Estimate B100 preapproach and branch timing in the CPU point model."""
from __future__ import annotations

import argparse
from dataclasses import replace
from hashlib import sha256
import json
import math
from pathlib import Path
import subprocess
from types import SimpleNamespace

from trajectory_game.configuration import load_run_spec_bytes
from trajectory_game.contracts import ActuatorCommand
from trajectory_game.ego import FixedEgoProvider
from trajectory_game.execution import MotionExecutor
from trajectory_game.point_simulator import PointSimulator


ROOT = Path(__file__).resolve().parents[2]
BATCH = Path(__file__).resolve().parent
CONFIG = ROOT / 'batches/B085_av2_custom_crossings_20261105/configs/physical_cases_v4.json'
CARDS = BATCH / 'results/scenario_cards_v2.json'
SOURCE_FILES = (
    CONFIG, CARDS, Path(__file__).resolve(),
    *(ROOT / ('src/trajectory_game/' + name) for name in (
        'configuration.py', 'contracts.py', 'ego.py', 'execution.py', 'motion.py',
        'point_simulator.py', 'scenario.py')),
)
CONTROL_TOLERANCE = 1e-5
STATE_TOLERANCE = .01
DECREASE_EPSILON_MPS = 1e-9


def _inputs():
    config = json.loads(CONFIG.read_bytes())
    matches = [case for case in config['cases'] if case['case_id'] == 'pedestrian']
    cards = json.loads(CARDS.read_bytes())['cards']
    selected = [card for card in cards if card['card_id'] == 'vehicle_pedestrian:path_entry']
    if len(matches) != 1 or len(selected) != 1:
        raise ValueError('expected one registered point case and development card')
    raw = json.dumps(matches[0]['arms']['hold'], allow_nan=False).encode('utf-8')
    spec = load_run_spec_bytes(raw, config_path=CONFIG)
    card = selected[0]
    if spec.clock.physics_step_ns != 50_000_000 or card['physics_dt_s'] != .05:
        raise ValueError('this diagnostic requires the registered 20 Hz clock')
    return spec, card


def _simulate(spec, card, start_s, *, branch_frame=None, branch_target=None):
    ego = next(a for a in spec.scene.actors if a.role == 'ego')
    pedestrian = next(a for a in spec.scene.actors if a.kind == 'pedestrian')
    ego_card = next(a for a in card['actors'] if a['actor_id'] == 'ego')
    ped_card = next(a for a in card['actors'] if a['actor_id'] == 'pedestrian')
    target = card['source_approach_speed_mps']
    intervention_frames = round(card['release_after_branch_s'] / card['physics_dt_s'])
    end = 200 if branch_frame is None else branch_frame + intervention_frames + 20
    if branch_frame is None:
        segments = ({'from_frame': 0, 'until_frame': end + 1, 'target_speed_mps': target},)
    else:
        segments = (
            {'from_frame': 0, 'until_frame': branch_frame, 'target_speed_mps': target},
            {'from_frame': branch_frame, 'until_frame': branch_frame + intervention_frames,
             'target_speed_mps': branch_target},
            {'from_frame': branch_frame + intervention_frames, 'until_frame': end + 1,
             'target_speed_mps': target},
        )
    initial = replace(ego.initial_state, position_sl_m=(start_s, 0.), velocity_sl_m=(0., 0.),
                      body_heading_rad=ego_card['initial_heading_rad'])
    ego = replace(ego, initial_state=initial, ego_segments=segments,
                  point_half_extent_m=tuple(ego_card['half_extent_m']),
                  task=replace(ego.task, runout_s_m=75.))
    ped_initial = replace(pedestrian.initial_state, position_sl_m=tuple(ped_card['initial_sl_m']),
                          velocity_sl_m=(0., 0.), body_heading_rad=ped_card['initial_heading_rad'])
    pedestrian = replace(pedestrian, initial_state=ped_initial,
                         point_half_extent_m=tuple(ped_card['half_extent_m']))
    scene = replace(spec.scene, actors=(ego, pedestrian), warmup_frames=0)
    simulator = PointSimulator(spec.clock)
    world = simulator.reset(scene)
    provider = FixedEgoProvider(spec.clock)
    provider.reset(ego)
    executor = MotionExecutor(spec.clock)
    executor.reset(ego)
    states, commands, readbacks = [], [], []
    try:
        for frame in range(end + 1):
            state = simulator.states[ego.actor_id]
            states.append({'frame': world.frame, 's_m': state.position_sl_m[0],
                           'speed_mps': math.hypot(*state.velocity_sl_m)})
            readbacks.append(dict(world.feedback[ego.actor_id].control_readback))
            if frame == end:
                break
            context = SimpleNamespace(frame=frame, own_feedback=world.feedback[ego.actor_id],
                                      task=SimpleNamespace(own_task_status='active'))
            plan = provider.command(context).plan
            command = executor.command(plan, world.feedback[ego.actor_id], frame)
            commands.append({'issued_frame': frame, 'apply_frame': command.apply_frame,
                             'reference_speed_mps': command.saturation['reference_speed_mps'],
                             'values': dict(command.control_values)})
            stationary = ActuatorCommand(
                pedestrian.actor_id, f'{pedestrian.actor_id}.control.{frame}', None, None,
                frame, frame + 1, frame + 1, 'walker',
                {'speed_mps': 0., 'heading_rad': ped_initial.body_heading_rad},
                {'reference_speed_mps': 0.})
            simulator.apply_batch((command, stationary))
            world = simulator.tick()
    finally:
        simulator.close()
    return {'states': states, 'commands': commands, 'readbacks': readbacks}


def _speed_window(states, target, tolerance, intervals):
    for end in range(intervals, len(states)):
        window = states[end - intervals:end + 1]
        if all(abs(row['speed_mps'] - target) <= tolerance for row in window):
            return {'first_frame': window[0]['frame'], 'last_frame': window[-1]['frame'],
                    'samples': len(window), 'intervals': intervals,
                    'minimum_speed_mps': min(row['speed_mps'] for row in window),
                    'maximum_speed_mps': max(row['speed_mps'] for row in window),
                    'end_position_s_m': window[-1]['s_m']}
    return None


def _different(left, right):
    if left.keys() != right.keys():
        return True
    for key, a in left.items():
        b = right[key]
        if type(a) is bool or type(b) is bool:
            if type(a) is not type(b) or a != b:
                return True
        elif isinstance(a, (int, float)) and isinstance(b, (int, float)):
            if abs(a - b) > CONTROL_TOLERANCE:
                return True
        elif a != b:
            return True
    return False


def _compare(left, right, branch_frame):
    if left['states'][:branch_frame + 1] != right['states'][:branch_frame + 1]:
        raise ValueError('synthetic branch states differ before the decision')
    if left['commands'][:branch_frame] != right['commands'][:branch_frame]:
        raise ValueError('synthetic branch commands differ before the decision')
    command = next((frame for frame in range(branch_frame, len(left['commands']))
                    if _different(left['commands'][frame]['values'], right['commands'][frame]['values'])), None)
    readback = next((frame for frame in range(branch_frame + 1, len(left['readbacks']))
                     if _different(left['readbacks'][frame], right['readbacks'][frame])), None)
    speed_difference = next((frame for frame in range(branch_frame + 1, len(left['states']))
                             if abs(left['states'][frame]['speed_mps'] - right['states'][frame]['speed_mps'])
                             > STATE_TOLERANCE), None)
    position_difference = next((frame for frame in range(branch_frame + 1, len(left['states']))
                                if abs(left['states'][frame]['s_m'] - right['states'][frame]['s_m'])
                                > STATE_TOLERANCE), None)
    return {'ego_prefix_states_and_commands_equal': True,
            'branch_decision_state': left['states'][branch_frame],
            'first_command_difference_frame': command,
            'first_readback_difference_frame': readback,
            'first_speed_difference_over_0_01_mps_frame': speed_difference,
            'first_longitudinal_position_difference_over_0_01_m_frame': position_difference,
            'left_command': None if command is None else left['commands'][command],
            'right_command': None if command is None else right['commands'][command],
            'left_readback': None if readback is None else left['readbacks'][readback],
            'right_readback': None if readback is None else right['readbacks'][readback]}


def evaluate_preapproach():
    spec, card = _inputs()
    ego = next(actor for actor in card['actors'] if actor['actor_id'] == 'ego')
    target = card['source_approach_speed_mps']
    nominal_start, nominal_branch = ego['initial_sl_m'][0], ego['branch_reference_sl_m'][0]
    baseline = _simulate(spec, card, nominal_start)
    crossing = next((row for row in baseline['states'] if row['s_m'] >= nominal_branch), None)
    intervals = round(.5 / card['physics_dt_s'])
    window = _speed_window(baseline['states'], target, .2, intervals)
    if window is None:
        raise ValueError('point run did not reach the preapproach speed window')
    start_candidate = nominal_branch - (window['end_position_s_m'] - nominal_start)
    branch_frame = window['last_frame']
    arms = {name: _simulate(spec, card, start_candidate, branch_frame=branch_frame, branch_target=speed)
            for name, speed in (('hold', target), ('slow', 1.5), ('stop', 0.))}
    release_frame = branch_frame + round(card['release_after_branch_s'] / card['physics_dt_s'])
    candidate_window = _speed_window(arms['hold']['states'], target, .2, intervals)
    if (candidate_window is None or candidate_window['last_frame'] != branch_frame
            or not math.isclose(candidate_window['end_position_s_m'], nominal_branch, abs_tol=1e-7)):
        raise ValueError('derived point-model start candidate did not reproduce the window')
    speed_observations = {}
    for name, run in arms.items():
        states = run['states']
        first_decrease = next((frame for frame in range(branch_frame + 1, len(states))
                               if states[frame]['speed_mps'] < states[frame - 1]['speed_mps']
                               - DECREASE_EPSILON_MPS), None)
        speed_observations[name] = {'branch_frame': states[branch_frame],
                                    'next_frame': states[branch_frame + 1],
                                    'first_observed_decrease_frame': first_decrease}
    return {
        'schema_version': 'b100.preapproach_point_diagnostic.v1',
        'scope': 'synthetic point model, fixed ego and stationary pedestrian; no CARLA or model inference',
        'card_id': card['card_id'], 'target_speed_mps': target, 'physics_step_s': card['physics_dt_s'],
        'nominal_start_s_m': nominal_start, 'nominal_branch_s_m': nominal_branch,
        'nominal_frame_20': baseline['states'][card['common_prefix_frames']],
        'nominal_branch_position_crossing': crossing, 'nominal_first_speed_window': window,
        'point_start_candidate_s_m': start_candidate, 'point_branch_frame': branch_frame,
        'candidate_speed_window': candidate_window, 'control_tolerance': CONTROL_TOLERANCE,
        'state_difference_tolerance': STATE_TOLERANCE, 'speed_decrease_epsilon_mps': DECREASE_EPSILON_MPS,
        'arm_speed_observations': speed_observations,
        'intervention_command_frames': release_frame - branch_frame, 'release_frame': release_frame,
        'release_observations': {name: {'state': run['states'][release_frame],
                                        'command': run['commands'][release_frame]}
                                 for name, run in arms.items()},
        'pairwise': {f'{left}_vs_{right}': _compare(arms[left], arms[right], branch_frame)
                     for left, right in (('hold', 'slow'), ('hold', 'stop'), ('slow', 'stop'))},
        'physical_samples': 0, 'gpu_runs': 0, 'training_runs': 0,
        'source_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'source_sha256': {str(path.relative_to(ROOT)).replace('\\', '/'): sha256(path.read_bytes()).hexdigest()
                          for path in SOURCE_FILES},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    target = args.out.resolve()
    if target.parent != (BATCH / 'results').resolve() or target.exists():
        raise ValueError('output must be a new file in B100 results')
    result = evaluate_preapproach()
    with target.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write('\n')
    print(json.dumps({'result': str(target), 'window': result['candidate_speed_window'],
                      'pairwise': {key: [value['first_command_difference_frame'],
                                         value['first_readback_difference_frame']]
                                   for key, value in result['pairwise'].items()}}, ensure_ascii=False))


if __name__ == '__main__':
    main()
