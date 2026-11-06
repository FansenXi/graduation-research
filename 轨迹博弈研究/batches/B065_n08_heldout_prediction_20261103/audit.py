"""Audit E11 decisions, executed controls, and paired outcomes."""

import argparse
from collections import Counter
from copy import deepcopy
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path
import subprocess
import sys

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'src'))
from client import load_scene, make_case
from trajectory_game.scenario import clearance_m, overlap_area_m2

METHODS = ('cv', 'open_loop', 'conditioned')
ACTIONS = ('hold', 'slow', 'stop')
THRESHOLDS = {'position_m': 0.01, 'speed_mps': 0.01, 'heading_rad': 0.01,
              'control': 1e-5, 'npc_response_m': 0.02}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def frozen_runtime(run):
    dispatch = read(BATCH/'records/dispatch.json')
    commit = dispatch['source_commit']
    require(read(run/'status.json')['stage'] == 'passed', 'physical launcher did not finish')
    require(not read(run/'cleanup.log')['remaining'], 'renderer processes remain')
    proof = read(run/'renderer_gpu_attribution.json')
    require(proof and all(p['gpu_uuid'] == dispatch['physical_gpu_uuid'] for p in proof), 'incorrect renderer GPU')
    sources = read(run/'source_sha256.json')
    for name, expected in sources.items():
        if name.startswith('trajectory_game/'):
            source = ROOT/'src'/name
        elif name == 'run_core.py':
            source = ROOT/'tools'/name
        else:
            source = BATCH/name
        blob = f'{commit}:{source.relative_to(ROOT).as_posix()}'
        frozen = subprocess.check_output(['git', 'show', blob], cwd=ROOT)
        require(digest(run/'source'/name) == expected == sha256(frozen).hexdigest(), f'launcher source differs: {name}')
    return {'source_commit': commit, 'source_files_verified': len(sources), 'gpu_uuid': dispatch['physical_gpu_uuid']}


def close(a, b, tolerance=THRESHOLDS['control']):
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(close(a[k], b[k], tolerance) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(close(x, y, tolerance) for x, y in zip(a, b))
    if type(a) in (int, float) and type(b) in (int, float):
        return math.isclose(a, b, rel_tol=0., abs_tol=tolerance)
    return a == b


def actors(row):
    return row['world_frame']['actors']


def speed(state):
    return math.hypot(*state['velocity_sl_m'])


def checked_trace(rows, outcome, config, actor_specs):
    manifest = outcome['artifact_manifest']
    require(rows and len(rows) == outcome['frame_count'] == manifest['steps_rows'], 'trace length mismatch')
    require(manifest['backend'] == config['resources']['backend'], 'backend differs from frozen input')
    require(not manifest['cleanup']['errors']
            and set(manifest['cleanup']['owned_actor_ids']) == set(manifest['cleanup']['destroyed_actor_ids']),
            'cleanup receipt contains errors or unreleased actors')
    dt = config['clock']['physics_step_ns']
    lag = config['clock']['control_application_lag_frames']
    require(lag == 1, 'unexpected control application lag')
    native_start = rows[0]['world_frame']['native_frame']
    commands, command_ids = [], set()
    for frame, row in enumerate(rows):
        world, task = row['world_frame'], row['task_result']
        require(world['frame'] == task['frame'] == frame and world['native_frame'] == native_start+frame
                and world['time_ns'] == frame*dt and world['episode_id'] == outcome['episode_id'],
                f'frame, clock or episode mismatch at {frame}')
        require(world['actors'].keys() == world['feedback'].keys() == actor_specs.keys(),
                f'missing or extra actor at {frame}')
        require(world['contact_events'] == task['contact_events'], f'event receipt mismatch at {frame}')
        previous = commands[-1] if commands else {}
        for key, actor in world['actors'].items():
            feedback = world['feedback'][key]
            require(feedback['actor_id'] == actor['actor_id'] == key and actor['availability'] == 'live'
                    and feedback['frame'] == frame and feedback['own_state'] == actor,
                    f'{key} feedback mismatch at {frame}')
            command = previous.get(key)
            if command:
                require(feedback['applied_command_id'] == command['command_id']
                        and close(feedback['control_readback'], command['control_values']),
                        f'{key} control readback mismatch at {frame}')
            else:
                require(feedback['applied_command_id'] is None, f'unexpected {key} readback at {frame}')
        issued = {command['actor_id']: command for command in row['issued_commands']}
        expected = set(actor_specs) if frame < len(rows)-1 else set()
        require(set(issued) == expected and len(issued) == len(row['issued_commands']),
                f'command batch mismatch at {frame}')
        for key, command in issued.items():
            require(command['command_id'] not in command_ids, f'duplicate command ID at {frame}')
            command_ids.add(command['command_id'])
            plan = row['plans'][key]
            expected_control = 'vehicle' if actor_specs[key]['kind'] == 'vehicle' else 'walker'
            require(command['issued_frame'] == frame and command['apply_frame'] == command['valid_through_frame'] == frame+lag
                    and command['control_type'] == expected_control, f'{key} command timing or kind mismatch at {frame}')
            require(command['plan_id'] == plan['plan_id'] and command['intent_id'] == plan['intent_id']
                    and plan['valid_from_frame'] <= frame+lag <= plan['valid_until_frame'],
                    f'{key} command detached from its plan at {frame}')
            samples = [sample for sample in plan['samples'] if sample['frame'] == frame+lag]
            require(len(samples) == 1 and close(samples[0]['speed_mps'], command['saturation']['reference_speed_mps'], 1e-9),
                    f'{key} executor reference mismatch at {frame}')
        commands.append(issued)
    return commands, len(command_ids)


def task_outcomes(rows, outcome, config, actor_specs):
    contacts, overlaps, minimum = [], [], None
    first_goals = {}
    wait_counts = dict.fromkeys(actor_specs, 0)
    dwell = dict.fromkeys(actor_specs, 0)
    dt = config['clock']['physics_step_ns']/1e9
    for frame, row in enumerate(rows):
        current = actors(row)
        boxes = [actor['box_vertices_sl_m'] for actor in current.values()]
        events = row['world_frame']['contact_events']
        for event in events:
            require(set(event['actor_ids']) == set(current) and event['event_kind'] in ('contact', 'overlap')
                    and 0 <= event['frame'] <= frame, f'invalid safety event at {frame}')
        recorded = [event for event in events if event['event_kind'] == 'overlap']
        area = overlap_area_m2(*boxes)
        require(len(recorded) == int(area > 1e-10), f'overlap count differs from feedback at {frame}')
        if recorded:
            require(recorded[0]['frame'] == frame and close(recorded[0]['evidence']['area_m2'], area, 1e-9),
                    f'overlap area differs from feedback at {frame}')
            overlaps.append({'frame': frame, 'area_m2': area})
        contacts.extend(dict(event, delivered_frame=frame) for event in events if event['event_kind'] == 'contact')
        distance = clearance_m(*boxes)
        if minimum is None or distance < minimum['clearance_m']:
            minimum = {'frame': frame, 'clearance_m': distance}
        goals = {event['actor_id']: event for event in row['task_result']['goal_events'] if event['kind'] == 'final'}
        for key, state in current.items():
            spec = actor_specs[key]
            stop_epsilon = spec['motion']['stop_speed_epsilon']
            is_stopped = speed(state) <= stop_epsilon
            wait_counts[key] += int(frame > 0 and is_stopped)
            task = spec['task']
            goal = task['final_goal']
            center = goal['region']['center_sl_m']
            radius = goal['region']['radius_m']
            if task['completion_rule'] == 'past_goal_line':
                reached = min(p[0] for p in state['box_vertices_sl_m']) >= center[0] and abs(state['position_sl_m'][1]-center[1]) <= radius
            else:
                require(task['completion_rule'] == 'inside_goal_and_stopped', f'unknown {key} completion rule')
                reached = math.dist(state['position_sl_m'], center) <= radius and is_stopped
            dwell[key] = dwell[key]+1 if reached else 0
            new = key not in first_goals and dwell[key] >= task['dwell_frames']
            require(new == (key in goals), f'{key} completion event differs from feedback at {frame}')
            if new:
                require(goals[key]['frame'] == frame and goals[key]['goal_ref'] == goal['goal_ref'],
                        f'invalid {key} goal receipt at {frame}')
                first_goals[key] = frame
    require(outcome['artifact_manifest']['contact_events'] == len(contacts)+len(overlaps), 'safety event count mismatch')
    require(outcome['task_outcome'] == rows[-1]['task_result']['termination_reason'], 'final task outcome mismatch')
    waits = {key: count*dt for key, count in wait_counts.items()}
    for key, item in outcome['participants'].items():
        require(item['complete'] == (key in first_goals) and close(item['waiting_s'], waits[key], 1e-9),
                f'{key} completion or waiting receipt mismatch')
    first_contact = min((event['frame'] for event in contacts), default=None)
    first_overlap = overlaps[0]['frame'] if overlaps else None
    first_risk = min((frame for frame in (first_contact, first_overlap) if frame is not None), default=None)
    return {'task_outcome': outcome['task_outcome'], 'completed_actors': sorted(first_goals),
            'joint_complete_frame': max(first_goals.values()) if len(first_goals) == len(actor_specs) else None,
            'goal_frames': {key: first_goals.get(key) for key in actor_specs}, 'waiting_s': waits,
            'first_contact_frame': first_contact, 'first_overlap_frame': first_overlap, 'first_risk_frame': first_risk,
            'native_contacts': contacts, 'overlap_frames': len(overlaps),
            'maximum_overlap_m2': max((item['area_m2'] for item in overlaps), default=0.), 'minimum_clearance': minimum}


def method_ranking(method, frame, buffer_m):
    scores = method['candidates']
    require(set(scores) == set(ACTIONS), f'candidate set changed at {frame}')
    for action, score in scores.items():
        require(type(score['feasible']) is bool and math.isfinite(score['minimum_clearance_m'])
                and score['minimum_clearance_m'] >= 0, f'invalid clearance or feasibility for {action} at {frame}')
        require(score['feasible'] == (score['minimum_clearance_m'] >= buffer_m),
                f'feasibility does not match clearance for {action} at {frame}')
        costs = score['costs']
        require(costs and all(math.isfinite(value) for value in costs.values())
                and close(sum(costs.values()), score['total_cost'], 1e-8), f'cost mismatch for {action} at {frame}')
    ranked = sorted(ACTIONS, key=lambda action: (not scores[action]['feasible'], scores[action]['total_cost'],
                                                 ACTIONS.index(action)))
    fallback = None if scores[ranked[0]]['feasible'] else 'no_feasible_candidate'
    chosen = ranked[0] if fallback is None else 'stop'
    require(method['ranked_actions'] == ranked and method['selected_action'] == chosen and method['fallback'] == fallback,
            f'ranking, fallback or selection mismatch at {frame}')
    return ranked, chosen


def matched_predictions(comparisons, behavior, frame, ego_position=None, opponent_position=None):
    paths = {}
    for name in METHODS:
        for action in ACTIONS:
            candidate = comparisons[name]['candidates'][action]
            samples = candidate['prediction']
            offsets = [sample['offset_frames'] for sample in samples]
            require(offsets and offsets[0] == 0 and offsets[-1] == behavior['horizon_frames']
                    and all(a < b for a, b in zip(offsets, offsets[1:])),
                    f'invalid prediction time grid for {name}/{action} at {frame}')
            own = [sample['ego_sl_m'] for sample in samples]
            other = [sample['other_sl_m'] for sample in samples]
            require(own[-1] == candidate['ego_end_sl_m'] and other[-1] == candidate['other_end_sl_m'],
                    f'prediction endpoint differs from score for {name}/{action} at {frame}')
            paths[name, action] = (offsets, own, other)
    for action in ACTIONS:
        cv, open_loop, conditioned = (paths[name, action] for name in METHODS)
        require(cv[:2] == open_loop[:2] == conditioned[:2], f'ego candidate changed by method at {frame}')
        require(cv[2] == paths['cv', 'hold'][2]
                and open_loop[2] == paths['conditioned', 'hold'][2],
                f'ordinary prediction changed across actions at {frame}')
    starts = [(own[0], other[0]) for _, own, other in paths.values()]
    require(all(state == starts[0] for state in starts), f'prediction paths use different initial states at {frame}')
    if ego_position is not None and opponent_position is not None:
        own_start, other_start = starts[0]
        require(close(own_start, ego_position, 1e-9) and close(other_start, opponent_position, 1e-9),
                f'prediction initial state differs from its measured and delivered inputs at {frame}')


def observation_timing(obs, frame, actor):
    require(obs['actor_id'] == actor and obs['observed_frame'] <= obs['available_frame'] <= frame,
            f'{actor} observation timing mismatch at {frame}')
    for sample in obs['history']:
        require(sample['observed_frame'] <= sample['available_frame'] <= obs['available_frame']
                and sample['observed_frame'] <= obs['observed_frame'],
                f'{actor} history uses unavailable input at {frame}')


def prediction_evidence(rows, commands, ego_id, method, ego_spec, clock):
    behavior = ego_spec['behavior']
    decision = None
    receipts = {}
    shadow = {pair: {'first_score_difference': None, 'first_ranking_difference': None, 'first_choice_difference': None}
              for pair in combinations(METHODS, 2)}
    reasons = Counter()
    planning_frames = []
    for frame, row in enumerate(rows):
        for actor, obs in row['per_actor_observations'].items():
            if obs:
                observation_timing(obs, frame, actor)
                if actor == ego_id:
                    receipts[(obs['observed_frame'], obs['available_frame'])] = obs['observation_id']
        if ego_id not in commands[frame]:
            continue
        evidence = row['ego_evidence'][ego_id]
        require(evidence['kind'] == 'predictive_ego' and evidence['method'] == method, f'wrong ego provider at {frame}')
        reason = evidence['reason']
        require(reason in ('planned', 'carry', 'prefix', 'observation_unavailable', 'task_terminal'),
                f'unknown prediction evidence reason at {frame}')
        reasons[reason] += 1
        observed, available = evidence.get('observed_frame'), evidence.get('available_frame')
        if observed is not None or available is not None:
            require(type(observed) is int and type(available) is int and observed <= available <= frame,
                    f'ego used unavailable observation at {frame}')
            key = (observed, available)
            require(key in receipts and evidence.get('observation_id', receipts.get(key)) == receipts[key],
                    f'ego observation receipt not in delivered history at {frame}')
        target = evidence['target_speed_mps']
        require(math.isfinite(target) and target >= 0, f'invalid ego target at {frame}')
        comparisons = evidence.get('comparisons')
        obs = row['per_actor_observations'][ego_id]
        valid_actors = [actor for actor in obs['observed_actors'] if actor['valid']] if obs else []
        valid_observation = (obs and frame-obs['observed_frame'] <= behavior['max_observation_age_frames']
                             and len(valid_actors) == 1)
        if reason in ('planned', 'carry'):
            require(frame >= behavior['planning_start_frame'], f'planning during frozen prefix at {frame}')
            due = (frame-behavior['planning_start_frame']) % clock['behavior_period_frames'] == 0
            require((reason == 'planned') == due, f'ego decision cadence differs at {frame}')
            require(valid_observation and (observed, available, evidence['observation_id'])
                    == (obs['observed_frame'], obs['available_frame'], obs['observation_id'])
                    and available-observed == ego_spec['observation']['delay_frames'],
                    f'ego decision detached from latest causally delivered observation at {frame}')
            action = evidence['selected_action']
            phase = int(frame >= behavior['recovery_frame'])
            own_position = actors(row)[ego_id]['position_sl_m']
            task = ego_spec['task']
            endpoint = task['runout_s_m'] or task['final_goal']['region']['center_sl_m'][0]
            expected_target = 0. if own_position[0] >= endpoint else behavior['target_speeds_mps'][action][phase]
            require(target == expected_target, f'ego action target mismatch at {frame}')
        elif reason == 'prefix':
            speeds = [segment['target_speed_mps'] for segment in ego_spec['ego_segments']
                      if segment['from_frame'] <= frame < segment['until_frame']]
            require(frame < behavior['planning_start_frame'] and speeds == [target], f'ego prefix target mismatch at {frame}')
        if reason == 'planned':
            require(evidence['decision_frame'] == frame, f'invalid ego decision frame at {frame}')
            require(set(comparisons) == set(METHODS), f'shadow methods incomplete at {frame}')
            ranks = {name: method_ranking(comparisons[name], frame, behavior['risk_buffer_m']) for name in METHODS}
            age_s = (frame-observed)*clock['physics_step_ns']/1e9
            opponent = valid_actors[0]
            opponent_position = [p+v*age_s for p, v in zip(opponent['position_sl_m'], opponent['velocity_sl_m'])]
            matched_predictions(comparisons, behavior, frame, own_position, opponent_position)
            action = evidence['selected_action']
            require(action == ranks[method][1], f'executed action differs from {method} score at {frame}')
            decision = (frame, action)
            planning_frames.append(frame)
            for pair, witnesses in shadow.items():
                a, b = pair
                rank_a, choice_a = ranks[a]
                rank_b, choice_b = ranks[b]
                score_a, score_b = (comparisons[name]['candidates'] for name in pair)
                score_differs = any(not close(score_a[act]['total_cost'], score_b[act]['total_cost'], 1e-8)
                                    or not close(score_a[act]['minimum_clearance_m'], score_b[act]['minimum_clearance_m'], 1e-8)
                                    or score_a[act]['feasible'] != score_b[act]['feasible'] for act in ACTIONS)
                witness = {'frame': frame, 'observed_frame': observed, 'available_frame': available,
                           'observation_id': evidence['observation_id'], 'ranking': {a: rank_a, b: rank_b},
                           'choices': {a: choice_a, b: choice_b},
                           'scores': {name: {act: {'total_cost': score['total_cost'],
                                                  'feasible': score['feasible'],
                                                  'minimum_clearance_m': score['minimum_clearance_m']}
                                             for act, score in comparisons[name]['candidates'].items()} for name in pair}}
                if score_differs and witnesses['first_score_difference'] is None:
                    witnesses['first_score_difference'] = witness
                if rank_a != rank_b and witnesses['first_ranking_difference'] is None:
                    witnesses['first_ranking_difference'] = witness
                if choice_a != choice_b and witnesses['first_choice_difference'] is None:
                    witnesses['first_choice_difference'] = witness
        else:
            require(not comparisons, f'shadow scores on non-planning frame {frame}')
            if reason == 'carry':
                require((evidence['decision_frame'], evidence['selected_action']) == (decision or (None, 'stop')),
                        f'carried action detached from prior decision at {frame}')
            if reason in ('task_terminal', 'observation_unavailable'):
                require(target == 0., f'{reason} did not request a stop at {frame}')
            if reason == 'observation_unavailable':
                require(not valid_observation and evidence['selected_action'] == 'stop',
                        f'unavailable-observation fallback with valid input or moving action at {frame}')
                decision = (evidence['decision_frame'], 'stop')
    return {'reason_counts': dict(reasons), 'planning_frames': planning_frames,
            'shadow_method_pairs': [dict(witnesses, methods=list(pair)) for pair, witnesses in shadow.items()]}


def invariant_config(config):
    shared = deepcopy(config)
    shared.pop('source_manifest', None)
    for episode in shared['episodes']:
        episode.pop('episode_id', None)
    for actor in shared['scene']['actors']:
        if actor['role'] == 'ego':
            actor['behavior'].pop('method')
    shared.get('resources', {}).pop('output', None)
    return shared


def audit_case(run, case, backend, protocol, scenario, template):
    name = case['name']
    case_dir = run/'cases'/name
    episode = case_dir/name
    config_path = case_dir/'source/input_config.json'
    config = read(config_path)
    outcome = read(episode/'episode_summary.json')
    result = case['result']
    expected_name, expected_config = make_case(template, scenario, protocol, case['method'], backend, config['resources'])
    require(expected_name == name and config == expected_config, 'frozen input differs from registered case')
    require(outcome['episode_id'] == name and len(config['episodes']) == 1
            and config['episodes'][0]['episode_id'] == name, 'episode identity differs from frozen input')
    require(config['resources']['backend'] == backend, 'mixed evidence backends')
    require(all(outcome[key] == result[key] for key in ('episode_id', 'task_outcome', 'fault', 'frame_count')),
            'pilot case differs from episode receipt')
    actor_specs = {actor['actor_id']: actor for actor in read(episode/'resolved_run_spec.json')['scene']['actors']}
    ego_id, npc_id = (next(actor['actor_id'] for actor in actor_specs.values() if actor['role'] == role)
                      for role in ('ego', 'npc'))
    behavior = actor_specs[ego_id]['behavior']
    require(len(actor_specs) == 2 and behavior['method'] == case['method'], 'unexpected actors or prediction method')
    output = {key: case[key] for key in ('name', 'scenario', 'family', 'method')}
    output.update(fault=outcome['fault'], frame_count=outcome['frame_count'])
    if outcome['fault']:
        return output, None
    manifest = read(episode/'source_manifest.json')
    require(manifest['config_sha256'] == digest(config_path), 'frozen input digest mismatch')
    for module, expected in manifest['runtime_source_sha256'].items():
        require(digest(case_dir/'source/trajectory_game'/module) == expected, f'case source differs: {module}')
    trace_path = episode/'steps.jsonl'
    trace_hash = digest(trace_path)
    require(trace_hash == outcome['artifact_manifest']['steps_sha256'], 'frozen trace digest mismatch')
    rows = [json.loads(line) for line in trace_path.read_text(encoding='utf-8').splitlines()]
    commands, checked = checked_trace(rows, outcome, config, actor_specs)
    output.update(trace_sha256=trace_hash, readbacks_checked=checked, initial_states=actors(rows[0]),
                  outcomes=task_outcomes(rows, outcome, config, actor_specs),
                  prediction=prediction_evidence(rows, commands, ego_id, case['method'], actor_specs[ego_id], config['clock']))
    paired = []
    for row in rows:
        obs = row['per_actor_observations'][npc_id]
        evidence = row['ego_evidence'].get(ego_id, {})
        paired.append({'world_frame': row['world_frame'],
                       'per_actor_observations': {npc_id: {'observed_actors': obs['observed_actors']} if obs else None},
                       'ego_evidence': {ego_id: {k: evidence[k] for k in ('selected_action', 'decision_frame', 'target_speed_mps')
                                                if k in evidence}}})
    return output, {'rows': paired, 'commands': commands, 'config': invariant_config(config),
                    'ego_id': ego_id, 'npc_id': npc_id}


def delivered_ego(row, npc_id, ego_id):
    obs = row['per_actor_observations'][npc_id]
    return next((state for state in obs['observed_actors'] if state['actor_id'] == ego_id and state['valid']),
                None) if obs else None


def motion_difference(a, b):
    return (math.dist(a['position_sl_m'], b['position_sl_m']) > THRESHOLDS['position_m']
            or math.dist(a['velocity_sl_m'], b['velocity_sl_m']) > THRESHOLDS['speed_mps'])


def command_difference(first, second, actor):
    return actor in first and actor in second and not close(first[actor]['control_values'], second[actor]['control_values'])


def prefix_errors(rows_a, rows_b, end):
    max_position, max_velocity, max_heading = 0., 0., 0.
    control_mismatch = None
    for frame in range(end):
        a, b = rows_a[frame]['world_frame'], rows_b[frame]['world_frame']
        for key, own in a['actors'].items():
            other = b['actors'][key]
            max_position = max(max_position, math.dist(own['position_sl_m'], other['position_sl_m']))
            max_velocity = max(max_velocity, math.dist(own['velocity_sl_m'], other['velocity_sl_m']))
            yaw = abs(math.remainder(own['body_heading_rad']-other['body_heading_rad'], 2*math.pi))
            max_heading = max(max_heading, yaw)
            if control_mismatch is None and not close(a['feedback'][key]['control_readback'], b['feedback'][key]['control_readback']):
                control_mismatch = frame
    return {'frame_count': end, 'position_max_m': max_position, 'velocity_max_mps': max_velocity, 'heading_max_rad': max_heading,
            'first_readback_mismatch_frame': control_mismatch,
            'matches': control_mismatch is None and max_position <= THRESHOLDS['position_m']
            and max_velocity <= THRESHOLDS['speed_mps'] and max_heading <= THRESHOLDS['heading_rad']}


def paired_response(a, b, start, end):
    ego_id, npc_id = a['ego_id'], a['npc_id']
    effect = {'first_ego_motion_difference_frame': None, 'first_delivered_ego_difference': None,
              'first_npc_control_difference_frame': None, 'first_npc_control_difference_after_delivery_frame': None,
              'first_npc_position_difference': None}
    if start is None:
        return effect
    for frame in range(start+1, end):
        row_a, row_b = a['rows'][frame], b['rows'][frame]
        world_a, world_b = actors(row_a), actors(row_b)
        if effect['first_ego_motion_difference_frame'] is None and motion_difference(world_a[ego_id], world_b[ego_id]):
            effect['first_ego_motion_difference_frame'] = frame
        ego_a, ego_b = delivered_ego(row_a, npc_id, ego_id), delivered_ego(row_b, npc_id, ego_id)
        if effect['first_delivered_ego_difference'] is None and ego_a and ego_b and (
                ego_a['observed_frame'] == ego_b['observed_frame'] and motion_difference(ego_a, ego_b)):
            effect['first_delivered_ego_difference'] = {'frame': frame, 'observed_frame': ego_a['observed_frame']}
        if command_difference(a['commands'][frame], b['commands'][frame], npc_id):
            if effect['first_npc_control_difference_frame'] is None:
                effect['first_npc_control_difference_frame'] = frame
            if effect['first_delivered_ego_difference'] is not None and effect['first_npc_control_difference_after_delivery_frame'] is None:
                effect['first_npc_control_difference_after_delivery_frame'] = frame
        distance = math.dist(world_a[npc_id]['position_sl_m'], world_b[npc_id]['position_sl_m'])
        if effect['first_npc_position_difference'] is None and distance > THRESHOLDS['npc_response_m']:
            effect['first_npc_position_difference'] = {'frame': frame, 'distance_m': distance}
    return effect


def compare_cases(left, right, a, b, scenario):
    require(a['config'] == b['config'] and a['ego_id'] == b['ego_id'] and a['npc_id'] == b['npc_id'],
            'paired methods have different scene, seed, clock, or resources')
    common = min(len(a['rows']), len(b['rows']))
    first = next((frame for frame in range(common)
                  if command_difference(a['commands'][frame], b['commands'][frame], a['ego_id'])), None)
    boundary = min(common, first+1) if first is not None else common
    prefix = prefix_errors(a['rows'], b['rows'], boundary)
    require(prefix['matches'], 'common state/control prefix differs before first ego command difference')
    require(first is None or first >= scenario['planning_start_frame'], 'ego controls diverged during fixed approach')
    plans = (left['prediction']['planning_frames'], right['prediction']['planning_frames'])
    require([frame for frame in plans[0] if frame < boundary] == [frame for frame in plans[1] if frame < boundary],
            'planning time differs inside common prefix')
    outcome_a, outcome_b = left['outcomes'], right['outcomes']
    risk_frames = [outcome['first_risk_frame'] for outcome in (outcome_a, outcome_b)
                   if outcome['first_risk_frame'] is not None]
    risk_end = min([common, *risk_frames])
    effects = paired_response(a, b, first, risk_end)
    delivered = effects['first_delivered_ego_difference']
    response = effects['first_npc_position_difference']
    verified_response = delivered is not None and response is not None and delivered['frame'] <= response['frame']
    npc_command = effects['first_npc_control_difference_after_delivery_frame']
    pair_methods = [left['method'], right['method']]
    same_state = {}
    for case in (left, right):
        witness = next(item for item in case['prediction']['shadow_method_pairs'] if item['methods'] == pair_methods)
        same_state[case['method']] = {key: value for key, value in witness.items()
                                     if key != 'methods' and value is not None and value['frame'] < boundary}
    first_readbacks = None
    if first is not None:
        actor = a['ego_id']
        first_readbacks = {}
        for case, trace in ((left, a), (right, b)):
            command = trace['commands'][first][actor]
            feedback = trace['rows'][first+1]['world_frame']['feedback'][actor]
            evidence = trace['rows'][first]['ego_evidence'][actor]
            first_readbacks[case['method']] = {
                'command_id': command['command_id'], 'plan_id': command['plan_id'],
                'values': feedback['control_readback'], 'action': evidence.get('selected_action'),
                'decision_frame': evidence.get('decision_frame'), 'target_speed_mps': evidence.get('target_speed_mps'),
                'reference_speed_mps': command['saturation']['reference_speed_mps']}
    waits = {key: outcome_b['waiting_s'][key]-value for key, value in outcome_a['waiting_s'].items()}
    complete_a, complete_b = outcome_a['joint_complete_frame'], outcome_b['joint_complete_frame']
    delta_goal = None if complete_a is None or complete_b is None else complete_b-complete_a
    return {'scenario': scenario['name'], 'family': scenario['family'], 'methods': pair_methods,
            'prefix': prefix, 'equal_trace_length': len(a['rows']) == len(b['rows']),
            'shared_prefix_shadow_differences': same_state,
            'first_ego_command_difference_frame': first,
            'first_ego_readback_difference_frame': None if first is None else first+1,
            'first_ego_different_controls': first_readbacks, 'common_pre_risk_end_exclusive': risk_end,
            'verified_pre_risk_npc_response': verified_response, 'response': effects,
            'npc_response_has_control_chain': verified_response and npc_command is not None and npc_command < response['frame'],
            'outcome_pair': [outcome_a['task_outcome'], outcome_b['task_outcome']],
            'native_contact_pair': [outcome_a['first_contact_frame'], outcome_b['first_contact_frame']],
            'overlap_pair': [outcome_a['first_overlap_frame'], outcome_b['first_overlap_frame']],
            'right_minus_left_waiting_s': waits, 'right_minus_left_joint_complete_frames': delta_goal,
            'right_minus_left_minimum_clearance_m': outcome_b['minimum_clearance']['clearance_m']
            - outcome_a['minimum_clearance']['clearance_m']}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    lineage = read(BATCH/'configs/lineage.json')
    pilot = read(run/'pilot_summary.json')
    backend = pilot['backend']
    require(backend in ('point', 'carla'), 'unknown backend')
    physical = frozen_runtime(run) if backend == 'carla' and pilot['status'] == 'passed' else None
    require(tuple(protocol['methods']) == METHODS, 'unexpected registered method order')
    scenarios = {scene['name']: scene for scene in protocol['scenarios']}
    require(sorted(Counter(scene['family'] for scene in scenarios.values()).values()) == [2, 2],
            'expected two scenarios in each family')
    templates = {name: load_scene(scene, lineage) for name, scene in scenarios.items()}
    expected = {(name, method) for name in scenarios for method in METHODS}
    seen, results, data, failures = set(), {}, {}, []
    for case in pilot['cases']:
        name = case['name']
        key = (case['scenario'], case['method'])
        if key not in expected or key in seen or case['family'] != scenarios[key[0]]['family']:
            failures.append({'case': name, 'message': 'unregistered or duplicate case'})
            continue
        seen.add(key)
        try:
            result, trace = audit_case(run, case, backend, protocol, scenarios[key[0]], templates[key[0]])
            results[key] = result
            if result['fault']:
                failures.append({'case': name, 'component_fault': result['fault']})
            else:
                data[key] = trace
        except (OSError, ValueError, KeyError, TypeError, IndexError, StopIteration) as error:
            failures.append({'case': name, 'message': str(error), 'component_fault': case.get('fault')})
    if seen != expected:
        failures.append({'message': 'incomplete scenario-method matrix', 'missing': sorted(expected-seen)})
    if pilot['status'] != 'passed':
        failures.append({'message': f'launcher status {pilot["status"]}'})
    pairs = []
    for scenario in scenarios.values():
        keys = [(scenario['name'], method) for method in METHODS if (scenario['name'], method) in data]
        for a, b in combinations(keys, 2):
            try:
                pairs.append(compare_cases(results[a], results[b], data[a], data[b], scenario))
            except (ValueError, KeyError, TypeError, IndexError) as error:
                failures.append({'scenario': scenario['name'], 'methods': [a[1], b[1]], 'message': str(error)})
    return {'schema': 'n08.ego_prediction_audit.v1', 'protocol_id': protocol['protocol_id'], 'backend': backend,
            'physical_runtime': physical,
            'evidence_scope': 'physical_carla' if backend == 'carla' else 'point_reference',
            'interface_status': 'failed' if failures else 'passed', 'interface_failures': failures,
            'thresholds': THRESHOLDS, 'cases': list(results.values()), 'pairs': pairs,
            'case_counts': {method: dict(Counter(item['outcomes']['task_outcome'] for item in results.values()
                                                if item['method'] == method and 'outcomes' in item)) for method in METHODS},
            'shared_prefix_shadow_difference_counts': {
                name: sum(any(name in witness for witness in pair['shared_prefix_shadow_differences'].values()) for pair in pairs)
                for name in ('first_score_difference', 'first_ranking_difference', 'first_choice_difference')},
            'pairs_with_control_difference': sum(pair['first_ego_command_difference_frame'] is not None for pair in pairs),
            'pairs_with_pre_risk_npc_response': sum(pair['verified_pre_risk_npc_response'] for pair in pairs)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    result = audit(args.run)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.out.with_suffix(args.out.suffix+'.tmp')
    temporary.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False)+'\n', encoding='utf-8')
    temporary.replace(args.out)
    return int(result['interface_status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
