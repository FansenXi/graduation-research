"""Audit coverage cases from shared-core control and actor feedback."""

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

ROOT = BATCH.parents[1]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def frozen_runtime(run):
    dispatch = read(BATCH/'records/dispatch.json')
    revision = dispatch.get('run_sources', {}).get(run.name, dispatch['source_commit'])
    require(read(run/'status.json')['stage'] == 'passed', 'physical launcher did not pass')
    require(not read(run/'cleanup.log')['remaining'], 'renderer processes remain')
    proof = read(run/'renderer_gpu_attribution.json')
    require(proof and all(item['gpu_uuid'] == dispatch['physical_gpu_uuid'] for item in proof), 'incorrect renderer GPU')
    sources = read(run/'source_sha256.json')
    for name, expected in sources.items():
        path = ROOT/'src'/name if name.startswith('trajectory_game/') else BATCH/name
        if name == 'run_core.py':
            path = ROOT/'tools'/name
        blob = f'{revision}:{path.relative_to(ROOT).as_posix()}'
        committed = subprocess.check_output(['git', 'show', blob], cwd=ROOT)
        require(digest(run/'source'/name) == expected == sha256(committed).hexdigest(), f'frozen source differs: {name}')
    return {'source_commit': revision, 'source_files_verified': len(sources), 'gpu_uuid': dispatch['physical_gpu_uuid']}


def near(a, b, tolerance):
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(near(a[k], b[k], tolerance) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(near(x, y, tolerance) for x, y in zip(a, b))
    if type(a) in (int, float) and type(b) in (int, float):
        return math.isclose(a, b, abs_tol=tolerance, rel_tol=0.)
    return a == b


def actor_state(row, actor):
    return row['world_frame']['actors'][actor]


def speed(state):
    return math.hypot(*state['velocity_sl_m'])


def read_map(episode, backend, protocol, specs):
    if backend == 'point':
        return {'status': 'point_reference'}
    record = read(episode/'carla_world.json')
    expected = protocol['map']
    require(record['map'].rsplit('/', 1)[-1] == expected['name'], 'map name mismatch')
    require(math.dist(record['origin_xyz_m'][:2], expected['expected_route_origin_xy_m']) <= expected['route_origin_tolerance_m'],
            'route origin outside tolerance')
    yaw_error = abs(math.remainder(math.degrees(record['yaw_rad'])-expected['expected_route_yaw_deg'], 360.))
    require(yaw_error <= expected['route_yaw_tolerance_deg'], 'route heading outside tolerance')
    require(record['blueprints'] == {key: spec['blueprint'] for key, spec in specs.items()}, 'blueprint mismatch')
    merge_route = record.get('merge_route')
    if 'merger' in specs:
        lanes = (protocol['triad']['merge_source_sl_m'][1], protocol['triad']['merge_lane_center_l_m'])
        required_samples = {(s, lane) for s in expected['lane_check_s_m'] for lane in lanes}
        samples = merge_route['lane_samples']
        require(len(samples) == len(required_samples)
                and {(sample['s_m'], sample['requested_l_m']) for sample in samples} == required_samples,
                'triad route lane samples incomplete')
        require(all(abs(sample['lane_center_sl_m'][1]-sample['requested_l_m']) <= expected['lane_center_tolerance_m']
                    for sample in samples), 'triad lane center outside tolerance')
    return {'status': 'verified', 'first_native_frame': record['first_native_frame'],
            'blueprints': record['blueprints'], 'merge_route': merge_route}


def check_observations(rows, row, frame, specs):
    obs_records = row['per_actor_observations']
    require(obs_records.keys() == specs.keys(), f'observation role set mismatch at {frame}')
    for key, obs in obs_records.items():
        if obs is None:
            continue
        sample, delivery = obs['observed_frame'], obs['available_frame']
        require(obs['actor_id'] == key and sample <= delivery <= frame, f'noncausal observation for {key} at {frame}')
        require(delivery-sample == specs[key]['observation']['delay_frames'], f'{key} observation latency mismatch at {frame}')
        others = obs['observed_actors']
        peer_ids = [actor['actor_id'] for actor in others]
        require(len(peer_ids) == len(set(peer_ids)) and key not in peer_ids and set(peer_ids) <= specs.keys(),
                f'invalid observation role for {key} at {frame}')
        if key in ('crosser', 'bike'):
            require(set(peer_ids) == specs.keys()-{key} and all(actor['valid'] for actor in others),
                    f'{key} lacks a configured peer at {frame}')
        require(all(actor['observed_frame'] == sample and actor['available_frame'] == delivery for actor in others),
                f'{key} peers come from different snapshots at {frame}')
        if sample >= 0:
            world = rows[sample]
            fields = ('position_sl_m', 'velocity_sl_m', 'box_vertices_sl_m')
            for state in (obs['own_state'], *others):
                measured = actor_state(world, state['actor_id'])
                require(all(near(state[field], measured[field], 1e-8) for field in fields),
                        f'{key} observation detached from measured snapshot {sample}')
        for history in obs['history']:
            require(history['observed_frame'] <= history['available_frame'] <= delivery
                    and history['observed_frame'] <= sample, f'{key} uses future observation history at {frame}')


def check_trace(rows, outcome, config, specs, protocol, world_receipt):
    manifest = outcome['artifact_manifest']
    require(rows and len(rows) == outcome['frame_count'] == manifest['steps_rows'], 'trace length mismatch')
    require(manifest['backend'] == config['resources']['backend'], 'backend mismatch')
    cleanup = manifest['cleanup']
    require(not cleanup['errors'] and set(cleanup['owned_actor_ids']) == set(cleanup['destroyed_actor_ids']),
            'cleanup errors or live owned actors')
    native_start = world_receipt.get('first_native_frame', rows[0]['world_frame']['native_frame'])
    step = protocol['clock']['physics_step_ns']
    tolerance = protocol['audit']['control_tolerance']
    commands, issued_ids, orders = [], set(), set()
    for frame, row in enumerate(rows):
        world = row['world_frame']
        require(world['frame'] == row['task_result']['frame'] == frame and world['native_frame'] == native_start+frame
                and world['time_ns'] == frame*step and world['episode_id'] == outcome['episode_id'],
                f'world frame mismatch at {frame}')
        require(world['actors'].keys() == world['feedback'].keys() == specs.keys(), f'actor set mismatch at {frame}')
        require(world['contact_events'] == row['task_result']['contact_events'], f'event receipt mismatch at {frame}')
        check_observations(rows, row, frame, specs)
        previous = commands[-1] if commands else {}
        for key, state in world['actors'].items():
            feedback = world['feedback'][key]
            require(state['actor_id'] == feedback['actor_id'] == key and state['availability'] == 'live'
                    and feedback['own_state'] == state and feedback['frame'] == frame,
                    f'{key} feedback state mismatch at {frame}')
            if key in previous:
                old = previous[key]
                require(feedback['applied_command_id'] == old['command_id']
                        and near(feedback['control_readback'], old['control_values'], tolerance),
                        f'{key} next-frame control readback mismatch at {frame}')
            else:
                require(feedback['applied_command_id'] is None, f'unexpected {key} applied command at {frame}')
        entries = row['issued_commands']
        current = {cmd['actor_id']: cmd for cmd in entries}
        expected = set(specs) if frame+1 < len(rows) else set()
        require(current.keys() == expected and len(current) == len(entries), f'command batch mismatch at {frame}')
        if current:
            orders.add(tuple(current))
        for key, cmd in current.items():
            plan = row['plans'][key]
            control_type = 'walker' if specs[key]['kind'] == 'pedestrian' else 'vehicle'
            require(cmd['command_id'] not in issued_ids and cmd['control_type'] == control_type
                    and cmd['issued_frame'] == frame and cmd['apply_frame'] == cmd['valid_through_frame'] == frame+1
                    and cmd['plan_id'] == plan['plan_id'] and cmd['intent_id'] == plan['intent_id']
                    and plan['valid_from_frame'] <= frame+1 <= plan['valid_until_frame'],
                    f'{key} command timing, kind or plan mismatch at {frame}')
            samples = [sample for sample in plan['samples'] if sample['frame'] == frame+1]
            require(len(samples) == 1 and near(samples[0]['speed_mps'], cmd['saturation']['reference_speed_mps'], 1e-9),
                    f'{key} next-frame reference mismatch at {frame}')
            issued_ids.add(cmd['command_id'])
        commands.append(current)
    return commands, len(issued_ids), [list(order) for order in sorted(orders)]


def physical_metrics(rows, outcome, specs, protocol):
    pairs = list(combinations(sorted(specs), 2))
    safety = {pair: {'actors': list(pair), 'minimum_clearance': None, 'overlap_frames': 0,
                     'first_overlap_frame': None, 'maximum_overlap_m2': 0., 'native_contacts': []} for pair in pairs}
    goals, counts, waiting = {}, dict.fromkeys(specs, 0), dict.fromkeys(specs, 0)
    contact_count = 0
    for frame, row in enumerate(rows):
        world = row['world_frame']
        events = world['contact_events']
        require(all(tuple(sorted(event['actor_ids'])) in safety and event['event_kind'] in ('contact', 'overlap')
                    and 0 <= event['frame'] <= frame for event in events), f'invalid actor pair event at {frame}')
        contact_count += len(events)
        for pair, entry in safety.items():
            boxes = [world['actors'][key]['box_vertices_sl_m'] for key in pair]
            area = overlap_area_m2(*boxes)
            clear = clearance_m(*boxes)
            minimum = entry['minimum_clearance']
            if minimum is None or clear < minimum['clearance_m']:
                entry['minimum_clearance'] = {'frame': frame, 'clearance_m': clear}
            same_pair = [event for event in events if tuple(sorted(event['actor_ids'])) == pair]
            overlaps = [event for event in same_pair if event['event_kind'] == 'overlap']
            require(len(overlaps) == int(area > 1e-10), f'{pair} overlap count differs from feedback at {frame}')
            if overlaps:
                require(overlaps[0]['frame'] == frame and near(overlaps[0]['evidence']['area_m2'], area, 1e-9),
                        f'{pair} overlap area mismatch at {frame}')
                entry['overlap_frames'] += 1
                entry['maximum_overlap_m2'] = max(entry['maximum_overlap_m2'], area)
                if entry['first_overlap_frame'] is None:
                    entry['first_overlap_frame'] = frame
            entry['native_contacts'].extend(dict(event, delivered_frame=frame)
                                             for event in same_pair if event['event_kind'] == 'contact')
        final_events = {event['actor_id']: event for event in row['task_result']['goal_events'] if event['kind'] == 'final'}
        for key, spec in specs.items():
            state = world['actors'][key]
            stopped = speed(state) <= spec['motion']['stop_speed_epsilon']
            waiting[key] += int(frame > 0 and stopped)
            task = spec['task']
            region = task['final_goal']['region']
            center, radius = region['center_sl_m'], region['radius_m']
            if task['completion_rule'] == 'past_goal_line':
                reached = min(p[0] for p in state['box_vertices_sl_m']) >= center[0] and abs(state['position_sl_m'][1]-center[1]) <= radius
            else:
                reached = stopped and math.dist(state['position_sl_m'], center) <= radius
            counts[key] = counts[key]+1 if reached else 0
            new = key not in goals and counts[key] >= task['dwell_frames']
            require(new == (key in final_events), f'{key} completion event differs from feedback at {frame}')
            if new:
                require(final_events[key]['frame'] == frame and final_events[key]['goal_ref'] == task['final_goal']['goal_ref'],
                        f'{key} goal receipt mismatch at {frame}')
                goals[key] = frame
    require(contact_count == outcome['artifact_manifest']['contact_events'], 'contact/overlap receipt count mismatch')
    require(rows[-1]['task_result']['termination_reason'] == outcome['task_outcome'], 'final outcome receipt mismatch')
    step = protocol['clock']['physics_step_ns']/1e9
    wait_seconds = {key: value*step for key, value in waiting.items()}
    for key, participant in outcome['participants'].items():
        require(participant['complete'] == (key in goals) and near(wait_seconds[key], participant['waiting_s'], 1e-9),
                f'{key} completion/waiting summary mismatch')
    all_risks = []
    for entry in safety.values():
        entry['first_contact_frame'] = min((event['frame'] for event in entry['native_contacts']), default=None)
        all_risks.extend(frame for frame in (entry['first_contact_frame'], entry['first_overlap_frame']) if frame is not None)
    return {'task_outcome': outcome['task_outcome'], 'first_risk_frame': min(all_risks, default=None),
            'pairs': list(safety.values()), 'goal_frames': {key: goals.get(key) for key in specs},
            'waiting_s': wait_seconds}


def decision_action(row, actor):
    decision = row['decisions'].get(actor)
    return decision['proposed_intent']['action'] if decision else None


def audit_decisions(rows, specs):
    evidence = {}
    for key, spec in specs.items():
        if spec['role'] == 'ego':
            continue
        behavior = spec['behavior']
        start = behavior.get('decision_start_frame', behavior.get('mobil', {}).get('decision_start_frame', 0))
        intended = 'MERGE' if key == 'merger' else 'PROCEED'
        first = next((frame for frame, row in enumerate(rows) if decision_action(row, key) == intended), None)
        require(first is None or first >= start, f'{key} advanced before its readiness gate')
        evidence[key] = {'ready_frame': start, 'first_proceed_proposal_frame': first}
    if 'merger' in specs:
        commit = next(((frame, row['plans']['merger']) for frame, row in enumerate(rows)
                       if row['plans']['merger']['evidence'].get('commit_frame') is not None), None)
        if commit:
            frame, plan = commit
            proof = plan['evidence']
            active = rows[frame]['active_intents']['merger']
            obs = rows[frame]['per_actor_observations']['merger']
            proposed, sampled, delivered = (proof[key] for key in ('commit_proposed_frame',
                                                                   'commit_observed_frame', 'commit_available_frame'))
            require(proof['commit_frame'] == frame and proof['guard'] == 'committed' and plan['phase'] == 'MERGE_TRACK'
                    and proposed == active['intent']['proposed_frame'] and active['intent']['action'] == 'MERGE'
                    and proof['commit_activated_frame'] == active['activated_frame'] <= frame
                    and proposed < sampled <= delivered <= frame,
                    'merger commitment does not use an active intent and post-proposal observation')
            require(obs['observation_id'] == proof['commit_observation_id']
                    and (sampled, delivered) == (obs['observed_frame'], obs['available_frame'])
                    and proof['assessment']['safe'], 'merger commitment lacks delivered safety evidence')
            evidence['merger']['commitment'] = {key: value for key, value in proof.items() if key.startswith('commit_')}
        else:
            evidence['merger']['commitment'] = None
    return evidence


def audit_bicycle(rows, spec, protocol, metrics):
    gates = protocol['audit']
    position = spec['initial_state']['position_sl_m']
    goal = spec['task']['final_goal']['region']
    states = [actor_state(row, 'bike') for row in rows]
    velocities = [speed(state) for state in states]
    steering = [row['world_frame']['feedback']['bike']['control_readback'].get('steer', 0.) for row in rows]
    motion = next((frame for frame, value in enumerate(velocities)
                   if value >= gates['bicycle_min_moving_speed_mps']), None)
    facing = next((frame for frame, state in enumerate(states)
                   if velocities[frame] >= gates['bicycle_min_moving_speed_mps']
                   and abs(math.degrees(math.remainder(state['body_heading_rad']+math.pi/2, 2*math.pi)))
                   <= gates['bicycle_heading_tolerance_deg']), None)
    drift = max(abs(state['position_sl_m'][0]-position[0]) for state in states)
    stationary = next((i for i in range((motion if motion is not None else len(rows))+1, len(rows))
                       if i+gates['bicycle_stop_confirmation_frames'] <= len(rows)
                       and all(velocities[j] <= spec['motion']['stop_speed_epsilon']
                               and math.dist(states[j]['position_sl_m'], goal['center_sl_m']) <= goal['radius_m']
                               for j in range(i, i+gates['bicycle_stop_confirmation_frames']))), None)
    initial_heading_error = math.degrees(math.remainder(states[0]['body_heading_rad']+math.pi/2, 2*math.pi))
    result = {'initial_still': max(speed(state) for state in rows[0]['world_frame']['actors'].values()) <= .05,
              'moves_and_aligns': motion is not None and facing is not None,
              'steering_observed': min(steering) <= -gates['bicycle_min_steer'],
              'speed_within_limit': max(velocities) <= gates['bicycle_calibration_max_speed_mps'],
              'crossing_line_held': drift <= gates['bicycle_max_longitudinal_drift_m'],
              'stopped_at_goal': stationary is not None and metrics['goal_frames']['bike'] is not None,
              'no_contact_or_overlap': metrics['first_risk_frame'] is None}
    return {'passed': all(result.values()), 'checks': result, 'first_moving_frame': motion,
            'first_aligned_moving_frame': facing, 'stationary_goal_start_frame': stationary,
            'initial_heading_error_deg': initial_heading_error,
            'maximum_speed_mps': max(velocities), 'maximum_longitudinal_drift_m': drift,
            'steer_min': min(steering), 'steer_max': max(steering),
            'final_position_sl_m': states[-1]['position_sl_m']}


def audit_case(run, case, backend, protocol):
    name = case['name']
    folder = run/'cases'/name
    episode = folder/name
    source = folder/'source/input_config.json'
    config = read(source)
    registered = next(item for item in protocol['cases'] if item['name'] == name)
    require(config == make_case(protocol, registered, backend, config['resources']), 'frozen input differs from protocol')
    require(case['actor_order'] == config['source_manifest']['actor_order'], 'configured actor order mismatch')
    outcome = read(episode/'episode_summary.json')
    require(outcome['episode_id'] == name and all(outcome[k] == case['result'][k] for k in
                                                 ('episode_id', 'frame_count', 'task_outcome', 'fault')),
            'case outcome differs from pilot receipt')
    output = dict(registered, actor_order=case['actor_order'], frame_count=outcome['frame_count'], fault=outcome['fault'])
    if outcome['fault']:
        return output, None
    manifest = read(episode/'source_manifest.json')
    require(manifest['config_sha256'] == digest(source), 'frozen input digest mismatch')
    for module, expected in manifest['runtime_source_sha256'].items():
        require(digest(folder/'source/trajectory_game'/module) == expected, f'case source differs: {module}')
    specs = {actor['actor_id']: actor for actor in read(episode/'resolved_run_spec.json')['scene']['actors']}
    step_path = episode/'steps.jsonl'
    steps_hash = digest(step_path)
    require(steps_hash == outcome['artifact_manifest']['steps_sha256'], 'trace digest mismatch')
    rows = [json.loads(line) for line in step_path.read_text(encoding='utf-8').splitlines()]
    world = read_map(episode, backend, protocol, specs)
    commands, count, orders = check_trace(rows, outcome, config, specs, protocol, world)
    metrics = physical_metrics(rows, outcome, specs, protocol)
    output.update(world=world, steps_sha256=steps_hash, readbacks_checked=count, issued_actor_orders=orders,
                  metrics=metrics, decisions=audit_decisions(rows, specs),
                  initial_positions_sl_m={key: actor_state(rows[0], key)['position_sl_m'] for key in specs})
    if registered['kind'] == 'calibration':
        output['calibration'] = audit_bicycle(rows, specs['bike'], protocol, metrics)
    return output, {'rows': rows, 'commands': commands, 'config': config}


def comparable_config(config, intervention=None):
    result = deepcopy(config)
    result.pop('source_manifest')
    result['episodes'][0].pop('episode_id')
    actors = sorted(result['scene']['actors'], key=lambda actor: actor['actor_id'])
    result['scene']['actors'] = actors
    if intervention == 'ego':
        next(actor for actor in actors if actor['actor_id'] == 'ego')['ego_segments'][1].pop('target_speed_mps')
    if intervention == 'merger':
        next(actor for actor in actors if actor['actor_id'] == 'merger')['behavior']['mobil'].pop('decision_start_frame')
    return result


def motion_delta(a, b):
    return math.dist(a['position_sl_m'], b['position_sl_m']), math.dist(a['velocity_sl_m'], b['velocity_sl_m'])


def control_diff(a, b, actor, tolerance):
    return actor in a and actor in b and not near(a[actor]['control_values'], b[actor]['control_values'], tolerance)


def compare_prefix(a, b, end, gates, only_actor=None):
    position, velocity, heading, first_control = 0., 0., 0., None
    for frame in range(end):
        x, y = (trace['rows'][frame]['world_frame'] for trace in (a, b))
        keys = [only_actor] if only_actor else sorted(x['actors'])
        for key in keys:
            own, other = x['actors'][key], y['actors'][key]
            distance, speed_delta = motion_delta(own, other)
            position, velocity = max(position, distance), max(velocity, speed_delta)
            heading = max(heading, abs(math.remainder(own['body_heading_rad']-other['body_heading_rad'], 2*math.pi)))
            if first_control is None and not near(x['feedback'][key]['control_readback'],
                                                  y['feedback'][key]['control_readback'], gates['control_tolerance']):
                first_control = frame
    matched = (first_control is None and position <= gates['prefix_position_m'] and velocity <= gates['prefix_speed_mps']
               and heading <= gates['prefix_heading_rad'])
    return {'matches': matched, 'frames': end, 'position_max_m': position, 'velocity_max_mps': velocity,
            'heading_max_rad': heading, 'first_readback_difference_frame': first_control}


def peer_observation(row, observer, peer):
    obs = row['per_actor_observations'][observer]
    return next((actor for actor in obs['observed_actors'] if actor['actor_id'] == peer and actor['valid']),
                None) if obs else None


def compare_intervention(results, data, protocol, names, source, target):
    left, right = (results[name] for name in names)
    a, b = (data[name] for name in names)
    require(comparable_config(a['config'], source) == comparable_config(b['config'], source),
            f'{source} pair differs outside registered intervention')
    gates = protocol['audit']
    tolerance = gates['control_tolerance']
    common = min(len(a['rows']), len(b['rows']))
    risks = [case['metrics']['first_risk_frame'] for case in (left, right) if case['metrics']['first_risk_frame'] is not None]
    risk_end = min([common, *risks])
    branch = next((frame for frame in range(common) if control_diff(a['commands'][frame], b['commands'][frame],
                                                                    source, tolerance)), None)
    prefix = compare_prefix(a, b, common if branch is None else branch+1, gates)
    require(prefix['matches'], f'{source} pair has no matched initial control/state prefix')
    ready = (protocol['bicycle']['decision_start_frame'] if source == 'ego'
             else left['merger_decision_start_frame'])
    require(branch is None or branch >= ready, f'{source} control differs before intervention gate')
    first_sample = first_cmd = first_move = first_intent = None
    for frame in range(branch+1 if branch is not None else risk_end, risk_end):
        row_a, row_b = a['rows'][frame], b['rows'][frame]
        sample_a, sample_b = peer_observation(row_a, target, source), peer_observation(row_b, target, source)
        if first_sample is None and sample_a and sample_b and sample_a['observed_frame'] == sample_b['observed_frame']:
            distance, velocity = motion_delta(sample_a, sample_b)
            if distance > gates['prefix_position_m'] or velocity > gates['prefix_speed_mps']:
                first_sample = {'frame': frame, 'sample_frame': sample_a['observed_frame']}
        if first_cmd is None and control_diff(a['commands'][frame], b['commands'][frame], target, tolerance):
            first_cmd = frame
        actions = [decision_action(row, target) for row in (row_a, row_b)]
        if first_intent is None and all(action is not None for action in actions) and actions[0] != actions[1]:
            first_intent = {'frame': frame, 'actions': actions}
        distance, _ = motion_delta(actor_state(row_a, target), actor_state(row_b, target))
        if first_move is None and distance > gates['actor_response_m']:
            first_move = {'frame': frame, 'distance_m': distance}
    unchanged_ego = None
    if source == 'merger':
        unchanged_ego = compare_prefix(a, b, first_move['frame']+1 if first_move else risk_end, gates, 'ego')
    response = (first_sample is not None and first_move is not None and first_sample['frame'] <= first_move['frame']
                and (unchanged_ego is None or unchanged_ego['matches']))
    return {'cases': names, 'intervened_actor': source, 'responding_actor': target, 'prefix': prefix,
            'first_source_control_difference_frame': branch, 'first_source_readback_difference_frame': None if branch is None else branch+1,
            'common_pre_risk_end_exclusive': risk_end, 'first_peer_observation_difference': first_sample,
            'first_response_decision_difference': first_intent, 'first_response_control_difference_frame': first_cmd,
            'first_response_position_difference': first_move, 'unchanged_ego_during_peer_response': unchanged_ego,
            'observed_pre_risk_response': response,
            'response_has_control_chain': response and first_cmd is not None and first_sample['frame'] <= first_cmd < first_move['frame']}


def compare_permutation(results, data, protocol):
    names = ['triad_early', 'triad_early_reversed']
    left, right = (results[name] for name in names)
    a, b = (data[name] for name in names)
    require(comparable_config(a['config']) == comparable_config(b['config']), 'order probe differs in more than actor order')
    expected = list(reversed(left['actor_order']))
    order_changed = (right['actor_order'] == expected and left['issued_actor_orders'] == [left['actor_order']]
                     and right['issued_actor_orders'] == [expected])
    common = min(len(a['rows']), len(b['rows']))
    prefix = compare_prefix(a, b, common, protocol['audit'])
    decisions_match = all(near(row['decisions'], other['decisions'], 1e-8)
                          for row, other in zip(a['rows'], b['rows']))
    same_result = (len(a['rows']) == len(b['rows']) and left['metrics']['task_outcome'] == right['metrics']['task_outcome']
                   and left['metrics']['goal_frames'] == right['metrics']['goal_frames'])
    return {'cases': names, 'reversed_order_exercised': order_changed, 'trajectory_comparison': prefix,
            'decisions_match': decisions_match, 'same_task_result': same_result,
            'passed': order_changed and prefix['matches'] and decisions_match and same_result}


def audit(run):
    launch = run/'config.json'
    protocol = read(launch)['baseline_protocol'] if launch.is_file() else read(BATCH/'configs/protocol.json')
    pilot = read(run/'pilot_summary.json')
    backend, suite = pilot['backend'], pilot['suite']
    require(backend in ('carla', 'point') and suite in ('all', 'calibration', 'comparison'), 'unknown backend or suite')
    physical = frozen_runtime(run) if backend == 'carla' and pilot['status'] == 'passed' else None
    expected = {item['name']: item for item in cases(protocol, suite)}
    seen, results, data, failures = set(), {}, {}, []
    for case in pilot['cases']:
        name = case['name']
        if name in seen or name not in expected or any(case.get(k) != v for k, v in expected[name].items()):
            failures.append({'case': name, 'message': 'unexpected or duplicate case'})
            continue
        seen.add(name)
        try:
            result, trace = audit_case(run, case, backend, protocol)
            results[name] = result
            if result['fault']:
                failures.append({'case': name, 'component_fault': result['fault']})
            else:
                data[name] = trace
        except (OSError, ValueError, TypeError, KeyError, IndexError, StopIteration) as error:
            failures.append({'case': name, 'message': str(error), 'component_fault': case.get('fault')})
    if seen != expected.keys():
        failures.append({'message': 'incomplete case grid', 'missing': sorted(expected.keys()-seen)})
    if pilot['status'] != 'passed':
        failures.append({'message': f'launcher status {pilot["status"]}'})
    comparisons = []
    for names, source, target in ((['bike_hold', 'bike_yield'], 'ego', 'bike'),
                                  (['triad_early', 'triad_late'], 'merger', 'crosser')):
        if all(name in data for name in names):
            try:
                comparisons.append(compare_intervention(results, data, protocol, names, source, target))
            except ValueError as error:
                failures.append({'cases': names, 'message': str(error)})
    permutation = None
    if {'triad_early', 'triad_early_reversed'} <= data.keys():
        try:
            permutation = compare_permutation(results, data, protocol)
            if not permutation['passed']:
                failures.append({'cases': permutation['cases'], 'message': 'actor-order invariance failed'})
        except ValueError as error:
            failures.append({'message': str(error)})
    return {'schema': 'n08.actor_coverage_audit.v1', 'protocol_id': protocol['protocol_id'], 'suite': suite,
            'physical_runtime': physical,
            'backend': backend, 'evidence_scope': 'physical_carla' if backend == 'carla' else 'point_reference',
            'interface_status': 'failed' if failures else 'passed', 'interface_failures': failures,
            'cases': list(results.values()), 'comparisons': comparisons, 'actor_order_permutation': permutation}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    result = audit(args.run)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    write(args.out, result)
    return int(result['interface_status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
