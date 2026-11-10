"""Audit shared controls and physical pairs using the B068 measurement checks."""

from fnmatch import fnmatchcase
from hashlib import sha256
from itertools import combinations
import math
import subprocess

from client import BATCH, read
from trajectory_game.scenario import clearance_m, overlap_area_m2
from trajectory_game.randomness import KeyedRandom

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
    require(record['blueprints'].keys() == specs.keys() and all(
        fnmatchcase(record['blueprints'][key], spec['blueprint']) for key,spec in specs.items()), 'blueprint mismatch')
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


def check_observations(rows, row, frame, specs, rng, bias):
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
            own = obs['own_state']
            require(all(near(own[field], actor_state(world,key)[field], 1e-8) for field in fields),
                    f'{key} own observation detached from measured snapshot {sample}')
            noise = specs[key]['observation']['noise']
            sigmas = [noise.get('position_sigma_m',0.)]*2+[noise.get('speed_sigma_mps',0.)]*2
            for state in others:
                peer = state['actor_id']
                measured = actor_state(world,peer)
                position_error = [a-b for a,b in zip(state['position_sl_m'],measured['position_sl_m'])]
                velocity_error = [a-b for a,b in zip(state['velocity_sl_m'],measured['velocity_sl_m'])]
                actual = position_error+velocity_error
                translated = [[s+position_error[0],l+position_error[1]] for s,l in measured['box_vertices_sl_m']]
                require(near(state['box_vertices_sl_m'],translated,1e-8),f'{key} observed body offset mismatch')
                last = bias.get((key,peer))
                rho = noise.get('correlation',0.)
                if not any(sigmas):
                    require(near(actual,[0.]*4,1e-8),f'{key} observation detached from snapshot {sample}')
                elif last is not None and sample > last[0]:
                    factor = math.sqrt(1.-rho*rho)
                    expected = [rho*prev+sigma*factor*rng.normal(key,sample,'perception.'+peer,i)
                                for i,(prev,sigma) in enumerate(zip(last[1],sigmas))]
                    require(near(actual,expected,1e-8),f'{key} correlated observation differs at {sample}')
                if last is None or sample > last[0]:
                    bias[key,peer] = (sample,actual)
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
    rng, bias = KeyedRandom(config['episodes'][0]['seed']), {}
    for frame, row in enumerate(rows):
        world = row['world_frame']
        require(world['frame'] == row['task_result']['frame'] == frame and world['native_frame'] == native_start+frame
                and world['time_ns'] == frame*step and world['episode_id'] == outcome['episode_id'],
                f'world frame mismatch at {frame}')
        require(world['actors'].keys() == world['feedback'].keys() == specs.keys(), f'actor set mismatch at {frame}')
        require(world['contact_events'] == row['task_result']['contact_events'], f'event receipt mismatch at {frame}')
        check_observations(rows, row, frame, specs, rng, bias)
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


def motion_delta(a, b):
    return math.dist(a['position_sl_m'], b['position_sl_m']), math.dist(a['velocity_sl_m'], b['velocity_sl_m'])


def control_diff(a, b, actor, tolerance):
    return actor in a and actor in b and not near(a[actor]['control_values'], b[actor]['control_values'], tolerance)


def compare_prefix(a, b, end, gates):
    position, velocity, heading, first_control = 0., 0., 0., None
    for frame in range(end):
        x, y = (trace['rows'][frame]['world_frame'] for trace in (a, b))
        for key in sorted(x['actors']):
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
