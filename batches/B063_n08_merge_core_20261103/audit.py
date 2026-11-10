"""Audit the physical merge probe from frozen inputs and per-frame feedback."""

import argparse
from copy import deepcopy
from hashlib import sha256
from itertools import combinations
import json
import math
from pathlib import Path
import subprocess

from client import BATCH, cases, make_case, read, write
from trajectory_game.scenario import clearance_m, overlap_area_m2


ACTORS = ('ego', 'npc')
ROOT = BATCH.parents[1]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def frozen_runtime(run):
    dispatch = read(BATCH/'records/dispatch.json')
    commit = dispatch.get('run_source_overrides', {}).get(run.name, dispatch['source_commit'])
    require(read(run/'status.json')['stage'] == 'passed', 'physical launcher did not finish')
    require(not read(run/'cleanup.log')['remaining'], 'renderer processes remain')
    proof = read(run/'renderer_gpu_attribution.json')
    require(proof and all(item['gpu_uuid'] == dispatch['physical_gpu_uuid'] for item in proof), 'incorrect renderer GPU')
    sources = read(run/'source_sha256.json')
    for name, expected in sources.items():
        if name.startswith('trajectory_game/'):
            source = ROOT/'src'/name
        elif name == 'run_core.py':
            source = ROOT/'tools'/name
        else:
            source = BATCH/name
        blob = f'{commit}:{source.relative_to(ROOT).as_posix()}'
        archived = subprocess.check_output(['git', 'show', blob], cwd=ROOT)
        require(digest(run/'source'/name) == expected == sha256(archived).hexdigest(), f'launcher source differs: {name}')
    return {'source_commit': commit, 'source_files_verified': len(sources), 'gpu_uuid': dispatch['physical_gpu_uuid']}


def same_controls(left, right, tolerance):
    if left.keys() != right.keys():
        return False
    for key, value in left.items():
        other = right[key]
        if isinstance(value, bool) or isinstance(other, bool):
            if value is not other:
                return False
        elif not math.isclose(value, other, abs_tol=tolerance, rel_tol=0.):
            return False
    return True


def states(row):
    return row['world_frame']['actors']


def speed(state):
    return math.hypot(*state['velocity_sl_m'])


def first_span(rows, criterion, count, start=0):
    streak = 0
    for frame in range(start, len(rows)):
        streak = streak + 1 if criterion(rows[frame]) else 0
        if streak == count:
            return frame - count + 1
    return None


def audit_map(episode, config, protocol):
    if config['resources']['backend'] == 'point':
        return {'status': 'not_applicable_to_point'}
    receipt = read(episode/'carla_world.json')
    map_spec, geometry = protocol['map'], protocol['geometry']
    require(receipt['map'].rsplit('/', 1)[-1] == map_spec['name'], 'map name mismatch')
    origin_error = math.dist(receipt['origin_xyz_m'][:2], map_spec['expected_route_origin_xy_m'])
    yaw_error = abs(math.remainder(math.degrees(receipt['yaw_rad']) - map_spec['expected_route_yaw_deg'], 360.))
    require(origin_error <= map_spec['route_origin_tolerance_m'], 'route origin outside tolerance')
    require(yaw_error <= map_spec['route_yaw_tolerance_deg'], 'route heading outside tolerance')
    expected_blueprints = {a['actor_id']: a['blueprint'] for a in config['scene']['actors']}
    require(receipt['blueprints'] == expected_blueprints, 'spawned blueprints differ from configuration')
    lanes = (geometry['source_lane_center_l_m'], geometry['target_lane_center_l_m'])
    samples = receipt['merge_route']['lane_samples']
    expected = {(s, lane) for s in map_spec['lane_check_s_m'] for lane in lanes}
    actual = {(item['s_m'], item['requested_l_m']) for item in samples}
    require(len(samples) == len(expected) and actual == expected, 'lane center samples incomplete')
    max_error = max(abs(item['lane_center_sl_m'][1] - item['requested_l_m']) for item in samples)
    require(max_error <= map_spec['lane_center_tolerance_m'], 'sampled lane center outside tolerance')
    return {'status': 'verified', 'origin_error_m': origin_error, 'yaw_error_deg': yaw_error,
            'max_lane_center_error_m': max_error, 'first_native_frame': receipt['first_native_frame'],
            'blueprints': receipt['blueprints'], 'lane_samples': samples}


def check_trace(rows, outcome, config, timing, tolerance, map_evidence):
    require(rows and len(rows) == outcome['frame_count'], 'empty trace or unexpected frame count')
    backend = config['resources']['backend']
    manifest = outcome['artifact_manifest']
    require(manifest['backend'] == backend and manifest['steps_rows'] == len(rows), 'trace manifest mismatch')
    require(not manifest['cleanup']['errors'], 'backend cleanup reported errors')
    require(set(manifest['cleanup']['owned_actor_ids']) == set(manifest['cleanup']['destroyed_actor_ids']),
            'backend cleanup did not destroy all owned entities')
    native_origin = map_evidence.get('first_native_frame', rows[0]['world_frame']['native_frame'])
    commands = []
    command_ids = set()
    checked = 0
    for frame, row in enumerate(rows):
        world, result = row['world_frame'], row['task_result']
        require(world['frame'] == result['frame'] == frame, f'formal frame mismatch at {frame}')
        require(world['native_frame'] == native_origin + frame, f'native frame mismatch at {frame}')
        require(world['episode_id'] == outcome['episode_id'], f'episode identity mismatch at {frame}')
        require(world['time_ns'] == frame*timing['physics_step_ns'], f'world clock mismatch at {frame}')
        require(set(world['actors']) == set(world['feedback']) == set(ACTORS), f'actor set mismatch at {frame}')
        require(world['contact_events'] == result['contact_events'], f'contact receipt mismatch at {frame}')
        previous = commands[-1] if commands else {}
        for actor in ACTORS:
            state, feedback = world['actors'][actor], world['feedback'][actor]
            require(state['actor_id'] == feedback['actor_id'] == actor and state['availability'] == 'live',
                    f'{actor} unavailable at {frame}')
            require(feedback['frame'] == frame and feedback['own_state'] == state,
                    f'{actor} feedback frame/state mismatch at {frame}')
            prior = previous.get(actor)
            if prior:
                require(feedback['applied_command_id'] == prior['command_id']
                        and same_controls(feedback['control_readback'], prior['control_values'], tolerance),
                        f'{actor} readback mismatch at {frame}')
                checked += 1
            else:
                require(feedback['applied_command_id'] is None, f'unexpected {actor} readback at {frame}')
        issued = {command['actor_id']: command for command in row['issued_commands']}
        expected = set(ACTORS) if frame < len(rows)-1 else set()
        require(set(issued) == expected and len(issued) == len(row['issued_commands']),
                f'unexpected command count or actor at {frame}')
        for actor, command in issued.items():
            plan = row['plans'][actor]
            apply_frame = frame + timing['control_application_lag_frames']
            require(command['command_id'] not in command_ids, f'duplicate {actor} command ID at {frame}')
            command_ids.add(command['command_id'])
            require(command['issued_frame'] == frame and command['apply_frame'] == apply_frame
                    and command['valid_through_frame'] == apply_frame and command['control_type'] == 'vehicle',
                    f'invalid {actor} control timing at {frame}')
            require(command['plan_id'] == plan['plan_id'] and command['intent_id'] == plan['intent_id']
                    and plan['valid_from_frame'] <= apply_frame <= plan['valid_until_frame'],
                    f'{actor} command detached from valid plan at {frame}')
        commands.append(issued)
    return commands, checked


def audit_commit(rows, protocol):
    plans = [(frame, row['plans']['npc']) for frame, row in enumerate(rows)]
    committed = [(frame, plan) for frame, plan in plans if plan['evidence'].get('commit_frame') is not None]
    if not committed:
        require(all(plan['phase'] not in ('MERGE_TRACK', 'MERGE_FOLLOW') for _, plan in plans),
                'merge tracking phase without commitment evidence')
        return None, None
    frame, plan = committed[0]
    proof = plan['evidence']
    obs = rows[frame]['per_actor_observations']['npc']
    active = rows[frame]['active_intents']['npc']
    intent = active['intent']
    proposed, activated = proof['commit_proposed_frame'], proof['commit_activated_frame']
    sampled, available = proof['commit_observed_frame'], proof['commit_available_frame']
    timing, geometry = protocol['clock'], protocol['geometry']
    require(proof['commit_frame'] == frame and proof['guard'] == 'committed' and plan['phase'] == 'MERGE_TRACK',
            'invalid initial commitment phase or guard')
    require(intent['action'] == 'MERGE' and plan['intent_id'] == intent['intent_id']
            and proposed == intent['proposed_frame'] and activated == active['activated_frame'],
            'merge commitment detached from active intent')
    require(activated >= proposed + timing['intent_delay_frames']
            and proposed < sampled and available == sampled + timing['observation_delay_frames']
            and max(activated, available) <= frame and frame-sampled <= timing['max_observation_age_frames'],
            'merge commitment does not use fresh post-proposal feedback')
    require(obs['observation_id'] == proof['commit_observation_id']
            and obs['observed_frame'] == sampled and obs['available_frame'] == available
            and any(item['actor_id'] == 'ego' and item['valid'] for item in obs['observed_actors'])
            and proof['assessment']['safe'], 'commitment missing valid neighbor safety evidence')
    commit_s, commit_l = states(rows[frame])['npc']['position_sl_m']
    require([commit_s, commit_l] == [proof['commit_s_m'], proof['commit_l_m']], 'invalid commitment anchor')
    require(geometry['merge_zone_s_bounds_m'][0]-0.1 <= commit_s <= geometry['latest_commit_s_m']+0.1,
            'commitment outside configured reference zone')
    require(len(committed) == len(rows)-frame, 'merge commitment disappeared from later plans')
    keys = [key for key in proof if key.startswith('commit_')]
    require(all(all(other['evidence'].get(k) == proof[k] for k in keys) for _, other in committed),
            'commitment evidence changed after acceptance')
    follow = next((i for i, other in committed if other['phase'] == 'MERGE_FOLLOW'), None)
    return {key: proof[key] for key in keys}, follow


def physical_events(rows, config, protocol, commit):
    g, cal = protocol['geometry'], protocol['calibration']
    target_l = g['target_lane_center_l_m']
    pass_events, stationary = {}, {}
    expected_goal_events = []
    for actor in config['scene']['actors']:
        key = actor['actor_id']
        task, goal = actor['task'], actor['task']['final_goal']
        line, lane = goal['region']['center_sl_m']
        radius, dwell = goal['region']['radius_m'], task['dwell_frames']

        def past_line(row):
            state = states(row)[key]
            return min(p[0] for p in state['box_vertices_sl_m']) >= line and abs(state['position_sl_m'][1]-lane) <= radius

        first = first_span(rows, past_line, dwell)
        pass_events[key] = None if first is None else first + dwell - 1
        if first is not None:
            expected_goal_events.append((key, goal['goal_ref'], first+dwell-1))
        stationary[key] = sum(speed(states(row)[key]) < cal['stationary_speed_mps'] for row in rows[1:])
    seen_goal_events = [(event['actor_id'], event['goal_ref'], event['frame'])
                        for row in rows for event in row['task_result']['goal_events'] if event['kind'] == 'final']
    require(sorted(seen_goal_events) == sorted(expected_goal_events), 'task pass-through events differ from vehicle feedback')
    both_pass = max(pass_events.values()) if None not in pass_events.values() else None
    first_moving = next((frame for frame, row in enumerate(rows)
                         if any(speed(state) >= cal['stationary_speed_mps'] for state in states(row).values())), None)
    joint_wait = None if first_moving is None else first_span(
        rows, lambda row: all(speed(state) < cal['stationary_speed_mps'] for state in states(row).values()),
        protocol['comparison']['minimum_common_wait_frames'], first_moving+1)
    lane_center = g['source_lane_center_l_m']
    lane_start = commit['commit_l_m'] if commit else lane_center
    lateral_delta = protocol['comparison']['min_npc_position_response_m']
    first_motion = next((i for i, row in enumerate(rows)
                         if states(row)['npc']['position_sl_m'][1] - lane_start > lateral_delta
                         and (commit is None or i > commit['commit_frame'])), None)

    def aligned(row):
        state = states(row)['npc']
        return abs(state['position_sl_m'][1]-target_l) <= cal['lane_alignment_lateral_tolerance_m'] and abs(
            math.degrees(state['body_heading_rad'])) <= cal['lane_alignment_heading_tolerance_deg']

    align = first_span(rows, aligned, cal['lane_alignment_confirmation_frames'],
                       commit['commit_frame']+1 if commit else 0)
    gaps = None
    if align is not None:
        pair = states(rows[align])
        ego_s = [p[0] for p in pair['ego']['box_vertices_sl_m']]
        npc_s = [p[0] for p in pair['npc']['box_vertices_sl_m']]
        ahead, behind = min(npc_s)-max(ego_s), min(ego_s)-max(npc_s)
        order = 'npc_ahead' if ahead > 0 else 'npc_behind' if behind > 0 else 'longitudinal_overlap'
        gaps = {'order': order, 'npc_ahead_gap_m': ahead, 'npc_behind_gap_m': behind}
    milestone = g['historical_npc_alignment_milestone_s_m']
    first_20 = next((i for i, row in enumerate(rows) if states(row)['npc']['position_sl_m'][0] >= milestone), None)
    first_20_aligned = next((i for i in range(align, len(rows)) if aligned(rows[i])
                            and states(rows[i])['npc']['position_sl_m'][0] >= milestone), None) if align is not None else None
    return {'first_lateral_motion_frame': first_motion, 'alignment_first_frame': align,
            'alignment_confirmed_frame': None if align is None else align+cal['lane_alignment_confirmation_frames']-1,
            'alignment_s_m': None if align is None else states(rows[align])['npc']['position_sl_m'][0],
            'order_at_alignment': gaps, 'npc_center_s20_frame': first_20, 'npc_s20_and_aligned_frame': first_20_aligned,
            'first_pass_frames': pass_events, 'both_pass_frame': both_pass, 'stationary_frames': stationary,
            'first_joint_wait_frame': joint_wait}


def safety_events(rows, outcome):
    contacts, overlaps, minimum = [], [], None
    for frame, row in enumerate(rows):
        pair = states(row)
        boxes = [pair[key]['box_vertices_sl_m'] for key in ACTORS]
        events = row['world_frame']['contact_events']
        for event in events:
            require(set(event['actor_ids']) == set(ACTORS) and event['event_kind'] in ('contact', 'overlap')
                    and 0 <= event['frame'] <= frame, f'invalid safety event at {frame}')
        recorded = [event for event in events if event['event_kind'] == 'overlap']
        area = overlap_area_m2(*boxes)
        require(len(recorded) == int(area > 1e-10), f'overlap evidence mismatch at {frame}')
        if recorded:
            require(recorded[0]['frame'] == frame and math.isclose(area, recorded[0]['evidence']['area_m2'],
                    abs_tol=1e-9, rel_tol=1e-9), f'overlap area mismatch at {frame}')
            overlaps.append({'frame': frame, 'area_m2': area})
        contacts.extend(dict(event, delivered_frame=frame) for event in events if event['event_kind'] == 'contact')
        distance = clearance_m(*boxes)
        if minimum is None or distance < minimum['clearance_m']:
            minimum = {'frame': frame, 'clearance_m': distance}
    require(outcome['artifact_manifest']['contact_events'] == len(contacts)+len(overlaps), 'safety event count mismatch')
    first_contact = min((item['frame'] for item in contacts), default=None)
    first_overlap = overlaps[0]['frame'] if overlaps else None
    first_risk = min((frame for frame in (first_contact, first_overlap) if frame is not None), default=None)
    return {'first_risk_frame': first_risk, 'first_contact_frame': first_contact, 'native_contacts': contacts,
            'first_overlap_frame': first_overlap, 'overlap_frames': len(overlaps),
            'maximum_overlap_m2': max((item['area_m2'] for item in overlaps), default=0.),
            'minimum_clearance': minimum}


def plateau_results(rows, segments, settings):
    results = []
    for segment in segments:
        start = segment['from_frame']+1
        end = start+settings['plateau_settling_window_frames']
        count = settings['plateau_measurement_frames']
        target = segment['target_speed_mps']
        measure = rows[end-count:end] if end <= min(len(rows), segment['until_frame']+1) else []
        errors = [abs(speed(states(row)['ego'])-target) for row in measure]
        mean = sum(errors)/len(errors) if errors else None
        results.append({'target_speed_mps': target, 'mean_abs_speed_error_mps': mean,
                        'measurement_frames': [end-count, end-1], 'measured_frames': len(errors),
                        'pass': mean is not None and mean <= settings['plateau_mean_abs_speed_error_mps']})
    return results


def calibration(case, rows, config, protocol, evidence):
    cal, geometry = protocol['calibration'], protocol['geometry']
    npc = [states(row)['npc'] for row in rows]
    safe = evidence['safety']['first_risk_frame'] is None
    checks = {'no_contact_or_overlap': safe, 'frame_zero_settled': evidence['frame_zero_settled']}
    measurements = {}
    if case['name'] == 'source_stop':
        first_move = next((i for i, state in enumerate(npc) if speed(state) >= cal['stationary_speed_mps']), None)
        stopped = None if first_move is None else first_span(
            rows, lambda row: speed(states(row)['npc']) < cal['stationary_speed_mps'],
            cal['stationary_confirmation_frames'], first_move+1)
        front = max(point[0] for state in npc for point in state['box_vertices_sl_m'])
        overshoot = max(0., front-geometry['virtual_stop_s_m'])
        ego = next(actor for actor in config['scene']['actors'] if actor['role'] == 'ego')
        plateaus = plateau_results(rows, ego['ego_segments'], cal)
        checks.update(source_lane_held=evidence['commitment'] is None and evidence['first_lateral_motion_frame'] is None,
                      npc_moved_and_stopped=stopped is not None,
                      npc_front_respects_virtual_line=overshoot <= cal['virtual_stop_front_overshoot_tolerance_m'],
                      ego_speed_plateaus=all(item['pass'] for item in plateaus))
        measurements.update(npc_first_moving_frame=first_move, npc_stationary_first_frame=stopped,
                            npc_max_front_s_m=front, npc_max_stop_line_overshoot_m=overshoot,
                            ego_speed_plateaus=plateaus)
    else:
        confirmation = evidence['alignment_confirmed_frame']
        align_s = None if confirmation is None else npc[confirmation]['position_sl_m'][0]
        peak = max(range(len(npc)), key=lambda frame: npc[frame]['position_sl_m'][1])
        overshoot = max(0., npc[peak]['position_sl_m'][1]-geometry['target_lane_center_l_m'])
        checks.update(merge_committed=evidence['commitment'] is not None,
                      actual_lateral_motion=evidence['first_lateral_motion_frame'] is not None,
                      alignment_before_limit=align_s is not None and align_s <= cal['vehicle_lane_alignment_limit_s_m'],
                      merge_follow_phase=evidence['first_merge_follow_frame'] is not None,
                      lateral_overshoot_within_limit=overshoot <= cal['max_lateral_center_overshoot_m'])
        measurements.update(npc_alignment_confirmation_s_m=align_s, npc_max_lateral_overshoot_m=overshoot,
                            npc_lateral_peak_frame=peak, npc_lateral_peak_s_m=npc[peak]['position_sl_m'][0],
                            npc_lateral_peak_heading_deg=math.degrees(npc[peak]['body_heading_rad']))
        if evidence['commitment'] and confirmation is not None:
            reference_errors = []
            for horizon in (1, 10):
                position_errors, speed_errors = [], []
                for frame in range(evidence['commitment']['commit_frame'], confirmation+1-horizon):
                    sample = next((s for s in rows[frame]['plans']['npc']['samples'] if s['frame'] == frame+horizon), None)
                    if sample is None:
                        continue
                    actual = npc[frame+horizon]
                    position_errors.append(math.dist(sample['position_sl_m'], actual['position_sl_m']))
                    speed_errors.append(abs(sample['speed_mps']-speed(actual)))
                if position_errors:
                    reference_errors.append({'horizon_frames': horizon, 'samples': len(position_errors),
                                             'position_mean_abs_error_m': sum(position_errors)/len(position_errors),
                                             'speed_mean_abs_error_mps': sum(speed_errors)/len(speed_errors)})
            measurements['npc_nominal_reference_tracking'] = reference_errors
    return {'pass': all(checks.values()), 'checks': checks, 'failed_checks': [key for key, value in checks.items() if not value],
            'measurements': measurements, 'warmup_last_five_frames': 'not_recorded',
            'npc_independent_speed_plateaus': 'not_exercised_by_calibration_suite'}


def audit_case(run, case, protocol, backend):
    name = case['name']
    case_dir = run/'cases'/name
    episode = case_dir/name
    config_path = case_dir/'source/input_config.json'
    config = read(config_path)
    require(config == make_case(protocol, {k: case[k] for k in ('name', 'variant', 'intervention', 'kind')},
                                backend, config['resources']), 'input configuration differs from protocol')
    outcome = read(episode/'episode_summary.json')
    result = case['result']
    for key in ('episode_id', 'frame_count', 'task_outcome', 'fault'):
        require(result[key] == outcome[key], f'pilot {key} differs from episode receipt')
    require(outcome['episode_id'] == name, 'episode receipt has wrong identity')
    evidence = {'name': name, 'variant': case['variant'], 'intervention': case['intervention'], 'kind': case['kind'],
                'outcome': outcome['task_outcome'], 'fault': outcome['fault'], 'frame_count': outcome['frame_count']}
    if outcome['fault']:
        return evidence, None
    manifest = read(episode/'source_manifest.json')
    require(manifest['config_sha256'] == digest(config_path), 'frozen input digest mismatch')
    for module, expected in manifest['runtime_source_sha256'].items():
        require(digest(case_dir/'source/trajectory_game'/module) == expected, f'case source differs: {module}')
    step_path = episode/'steps.jsonl'
    step_digest = digest(step_path)
    require(step_digest == outcome['artifact_manifest']['steps_sha256'], 'step trace digest mismatch')
    rows = [json.loads(line) for line in step_path.read_text(encoding='utf-8').splitlines()]
    map_evidence = audit_map(episode, config, protocol)
    tol = protocol['comparison']['max_prefix_control_difference']
    commands, checked = check_trace(rows, outcome, config, protocol['clock'], tol, map_evidence)
    initial_speeds = {actor: speed(state) for actor, state in states(rows[0]).items()}
    initial_positions = {actor: state['position_sl_m'] for actor, state in states(rows[0]).items()}
    commitment, follow = audit_commit(rows, protocol)
    if commitment is not None:
        actor = next(a for a in config['scene']['actors'] if a['role'] == 'npc')
        ready = actor['behavior']['mobil']['decision_start_frame']
        require(commitment['commit_proposed_frame'] >= ready, 'merge intent proposed before readiness')
    motion = physical_events(rows, config, protocol, commitment)
    evidence.update(map=map_evidence, steps_sha256=step_digest, control_readbacks_checked=checked,
                    commitment=commitment, first_merge_follow_frame=follow, **motion,
                    initial_speeds_mps=initial_speeds, initial_positions_sl_m=initial_positions,
                    frame_zero_settled=max(initial_speeds.values()) <= protocol['calibration']['warmup_max_speed_mps'],
                    safety=safety_events(rows, outcome))
    if case['kind'] == 'calibration':
        evidence['calibration'] = calibration(case, rows, config, protocol, evidence)
    else:
        variant = next(item for item in protocol['schedule']['variants'] if item['id'] == case['variant'])
        branch, recovery = variant['branch_frame'], variant['recovery_frame']
        evidence['branch_state'] = states(rows[branch]) if branch < len(rows) else None
        evidence['release_state'] = states(rows[recovery]) if recovery < len(rows) else None
        release_speed = speed(evidence['release_state']['ego']) if evidence['release_state'] else None
        recovered = None if release_speed is None else first_span(
            rows, lambda row: speed(states(row)['ego']) > release_speed+protocol['comparison']['stationary_speed_mps'],
            1, recovery+1)
        evidence['first_recovery_speedup_frame'] = recovered
        if case['intervention'] == 'stop':
            cal = protocol['calibration']
            stopped = first_span(rows[:recovery+1], lambda row: speed(states(row)['ego']) < cal['stationary_speed_mps'],
                                 cal['stationary_confirmation_frames'], branch+1)
            evidence['ego_stop'] = {'first_stationary_frame': stopped,
                                    'frames_after_zero_request': None if stopped is None else stopped-branch,
                                    'pass': stopped is not None and stopped-branch <= cal['max_frames_to_stop_after_zero_request']}
    return evidence, (rows, commands)


def delivered_ego(row):
    observation = row['per_actor_observations']['npc']
    return next((actor for actor in observation['observed_actors'] if actor['actor_id'] == 'ego' and actor['valid']),
                None) if observation else None


def compare_pair(left, right, data, variant, protocol):
    first, first_commands = data[left['name']]
    second, second_commands = data[right['name']]
    thresholds = protocol['comparison']
    branch = variant['branch_frame']
    end = min(len(first), len(second), *(item['safety']['first_risk_frame'] for item in (left, right)
                                           if item['safety']['first_risk_frame'] is not None))
    position_max, speed_max = 0., 0.
    prefix_controls = True
    prefix_end = min(len(first), len(second), branch+1)
    for a, b in zip(first[:prefix_end], second[:prefix_end]):
        for actor in ACTORS:
            own, other = states(a)[actor], states(b)[actor]
            position_max = max(position_max, math.dist(own['position_sl_m'], other['position_sl_m']))
            speed_max = max(speed_max, abs(speed(own)-speed(other)))
            x = a['world_frame']['feedback'][actor]['control_readback']
            y = b['world_frame']['feedback'][actor]['control_readback']
            prefix_controls = prefix_controls and same_controls(x, y, thresholds['max_prefix_control_difference'])
    prefix_match = (prefix_end == branch+1 and prefix_controls
                    and position_max <= thresholds['max_prefix_position_difference_m']
                    and speed_max <= thresholds['max_prefix_speed_difference_mps'])
    control_difference, ego_response, delivered, npc_response = None, None, None, None
    npc_control_difference, npc_phase_difference, npc_decision_difference = None, None, None
    for frame in range(branch, end):
        x, y = first_commands[frame].get('ego'), second_commands[frame].get('ego')
        if control_difference is None and x and y and not same_controls(
                x['control_values'], y['control_values'], thresholds['max_prefix_control_difference']):
            control_difference = frame
        if control_difference is None or frame <= control_difference:
            continue
        a, b = first[frame], second[frame]
        own, other = states(a), states(b)
        if ego_response is None and (abs(speed(own['ego'])-speed(other['ego'])) > thresholds['max_prefix_speed_difference_mps']
                                     or math.dist(own['ego']['position_sl_m'], other['ego']['position_sl_m'])
                                     > thresholds['max_prefix_position_difference_m']):
            ego_response = frame
        obs_a, obs_b = delivered_ego(a), delivered_ego(b)
        if delivered is None and obs_a and obs_b and (abs(speed(obs_a)-speed(obs_b)) > thresholds['max_prefix_speed_difference_mps']
                or math.dist(obs_a['position_sl_m'], obs_b['position_sl_m']) > thresholds['max_prefix_position_difference_m']):
            delivered = frame
        if delivered is not None:
            npc_a, npc_b = first_commands[frame].get('npc'), second_commands[frame].get('npc')
            if npc_control_difference is None and npc_a and npc_b and not same_controls(
                    npc_a['control_values'], npc_b['control_values'], thresholds['max_prefix_control_difference']):
                npc_control_difference = frame
            if npc_phase_difference is None and a['plans']['npc']['phase'] != b['plans']['npc']['phase']:
                npc_phase_difference = frame
            decision_a, decision_b = a['decisions'].get('npc'), b['decisions'].get('npc')
            if npc_decision_difference is None and decision_a and decision_b and (
                    decision_a['proposed_intent']['action'] != decision_b['proposed_intent']['action']):
                npc_decision_difference = frame
        distance = math.dist(own['npc']['position_sl_m'], other['npc']['position_sl_m'])
        if npc_response is None and distance > thresholds['min_npc_position_response_m']:
            npc_response = {'frame': frame, 'distance_m': distance}
    event_differences = {}
    for key in ('first_lateral_motion_frame', 'alignment_confirmed_frame'):
        observed = [item[key] for item in (left, right)]
        eligible = [frame if frame is not None and delivered is not None and delivered <= frame < end else None
                    for frame in observed]
        if eligible[0] != eligible[1]:
            event_differences[key] = eligible
    if delivered is not None and all(item['alignment_confirmed_frame'] is not None
                                     and delivered <= item['alignment_confirmed_frame'] < end for item in (left, right)):
        order = [item['order_at_alignment']['order'] for item in (left, right)]
        if order[0] != order[1]:
            event_differences['order_at_alignment'] = order
    position_response = npc_response is not None and delivered is not None and npc_response['frame'] >= delivered
    return {'variant': variant['id'], 'arms': [left['intervention'], right['intervention']],
            'prefix_match': prefix_match, 'prefix_position_max_m': position_max, 'prefix_speed_max_mps': speed_max,
            'prefix_control_match': prefix_controls, 'first_ego_command_difference_frame': control_difference,
            'first_ego_readback_difference_frame': None if control_difference is None else control_difference+1,
            'first_ego_state_difference_frame': ego_response, 'first_delivered_ego_difference_frame': delivered,
            'first_npc_command_difference_frame': npc_control_difference,
            'first_npc_motion_phase_difference_frame': npc_phase_difference,
            'first_npc_decision_action_difference_frame': npc_decision_difference,
            'npc_motion_event_differences': event_differences,
            'first_npc_position_response': npc_response, 'common_pre_risk_end_exclusive': end,
            'paired_response': prefix_match and ego_response is not None and (position_response or bool(event_differences))}


def audit(run):
    pilot = read(run/'pilot_summary.json')
    launch = read(run/'config.json') if (run/'config.json').is_file() else {}
    protocol = launch.get('baseline_protocol') or read(BATCH/'configs/protocol.json')
    require(pilot['suite'] in ('all', 'calibration', 'comparison'), 'unknown pilot suite')
    require(pilot['backend'] in ('point', 'carla'), 'unknown pilot backend')
    physical = frozen_runtime(run) if pilot['backend'] == 'carla' and pilot['status'] == 'passed' else None
    expected = {item['name']: item for item in cases(protocol, pilot['suite'])}
    checks, data, failures, seen = [], {}, [], set()
    for case in pilot['cases']:
        name = case['name']
        if name in seen or name not in expected or any(case.get(k) != v for k, v in expected[name].items()):
            failures.append({'case': name, 'message': 'unexpected or duplicate case identity'})
            continue
        seen.add(name)
        try:
            result, trace = audit_case(run, case, protocol, pilot['backend'])
            checks.append(result)
            if result['fault']:
                failures.append({'case': name, 'component_fault': result['fault']})
            else:
                data[name] = trace
        except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
            failures.append({'case': name, 'message': str(error)})
    if seen != expected.keys():
        failures.append({'message': 'incomplete case matrix', 'missing': sorted(expected.keys()-seen)})
    if pilot['status'] != 'passed':
        failures.append({'message': f'launcher status {pilot["status"]}'})
    pairs, screening = [], []
    for variant in protocol['schedule']['variants']:
        if pilot['suite'] == 'calibration':
            break
        arms = [item for item in checks if item['variant'] == variant['id'] and item['name'] in data]
        variant_pairs = [compare_pair(a, b, data, variant, protocol) for a, b in combinations(arms, 2)]
        pairs.extend(variant_pairs)
        for pair in variant_pairs:
            if not pair['prefix_match']:
                failures.append({'variant': variant['id'], 'arms': pair['arms'], 'message': 'common prefix mismatch'})
        safe = [item['intervention'] for item in arms if item['safety']['first_risk_frame'] is None
                and item['both_pass_frame'] is not None and item['alignment_confirmed_frame'] is not None]
        screening.append({'variant': variant['id'], 'safe_pass_arms': safe,
                          'observed_response': any(pair['paired_response'] for pair in variant_pairs),
                          'stop_executed': any(item.get('ego_stop', {}).get('pass', False) for item in arms)})
    calibration_results = [item['calibration'] for item in checks if 'calibration' in item]
    calibration_pass = all(item['pass'] for item in calibration_results) and len(calibration_results) == 2
    screening_pass = all(item['safe_pass_arms'] and item['observed_response'] and item['stop_executed'] for item in screening)
    physical_trace = pilot['backend'] == 'carla' and not failures
    checks_pass = (pilot['suite'] == 'comparison' or calibration_pass) and (pilot['suite'] == 'calibration' or screening_pass)
    return {'schema': 'n08.merge_physical_audit.v1', 'protocol_id': protocol['protocol_id'],
            'backend': pilot['backend'], 'suite': pilot['suite'],
            'physical_runtime': physical,
            'interface_status': 'failed' if failures else 'passed', 'interface_failures': failures,
            'calibration_pass': calibration_pass if pilot['suite'] != 'comparison' else None,
            'screening_pass': screening_pass if pilot['suite'] != 'calibration' else None,
            'physical_acceptance_eligible': physical_trace,
            'physical_acceptance_pass': checks_pass if physical_trace else None,
            'cases': checks, 'pairs': pairs, 'screening': screening}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    evidence = audit(args.run)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    write(args.out, evidence)
    return int(evidence['interface_status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
