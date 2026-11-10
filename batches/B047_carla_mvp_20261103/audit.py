"""Verify physical runs, paired prefixes, and repeated trajectories."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'src'))
from trajectory_game.scenario import clearance_m

BATCH = Path(__file__).resolve().parent
GPU_UUID = 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def error(expected, observed):
    if isinstance(expected, list):
        require(len(expected) == len(observed), 'Control vector dimension')
        return max(error(a, b) for a, b in zip(expected, observed))
    if isinstance(expected, bool):
        return 0. if expected == observed else math.inf
    return abs(expected-observed)


def audit_case(directory, name):
    pilot = read(directory / 'pilot_summary.json')
    require(pilot['status'] == 'passed' and len(pilot['episodes']) == 1, f'{name}: core exit')
    source = pilot['source_manifest']
    for file, digest in source['runtime_source_sha256'].items():
        require(sha(directory / 'source/trajectory_game' / file) == digest, f'{name}: source {file}')
    require(sha(directory / 'source/input_config.json') == source['config_sha256'], f'{name}: input')
    episode = directory / name
    world_info = read(episode / 'carla_world.json')
    summary = read(episode / 'episode_summary.json')
    resolved = read(episode / 'resolved_run_spec.json')
    template = read(BATCH / 'configs/cases' / f'{name}.json')
    frozen = read(directory / 'source/input_config.json')
    require({k: v for k, v in frozen.items() if k != 'resources'}
            == {k: v for k, v in template.items() if k != 'resources'}, f'{name}: frozen case')
    dt = resolved['clock']['physics_step_ns']
    cleanup = summary['artifact_manifest']['cleanup']
    require(summary['fault'] is None and summary['artifact_manifest']['backend'] == 'carla', f'{name}: backend')
    require(not cleanup['errors'] and cleanup['world_ticks_requested'] == 0
            and set(cleanup['owned_actor_ids']) == set(cleanup['destroyed_actor_ids'])
            and len(cleanup['owned_actor_ids']) == 5, f'{name}: actor cleanup')
    native_cleanup = read(episode / 'carla_cleanup.json')
    require(not native_cleanup['remaining_actor_ids'], f'{name}: actor still present')
    require((episode / 'top.mp4').stat().st_size > 1024, f'{name}: missing video')
    states = []
    transitions = []
    events = Counter()
    contact_native_frames = set()
    speed_errors = {}
    commands = 0
    max_readback_error = 0.
    min_clearance = math.inf
    decisions = 0
    pending = []
    episode_trace = hashlib.sha256()
    with (episode / 'steps.jsonl').open(encoding='utf-8') as stream:
        for frame, line in enumerate(stream):
            row = json.loads(line)
            world = row['world_frame']
            require(world['frame'] == frame and world['time_ns'] == frame*dt
                    and world['native_frame'] == world_info['first_native_frame'] + frame,
                    f'{name}: world/camera frame alignment')
            for command in pending:
                key = command['actor_id']
                feedback = world['feedback'][key]
                require(feedback['applied_command_id'] == command['command_id'], f'{name}: command ID')
                actual = feedback['control_readback']
                expected = command['control_values']
                require(actual.keys() == expected.keys(), f'{name}: control fields')
                max_readback_error = max(max_readback_error, *(error(v, actual[k]) for k, v in expected.items()))
                speed_errors.setdefault(key, []).append(abs(feedback['tracking_error']['speed_mps']))
            for observation in row['per_actor_observations'].values():
                if observation is None:
                    continue
                require(observation['observed_frame'] <= observation['available_frame'] <= frame
                        and all(s['observed_frame'] <= observation['observed_frame']
                                and s['available_frame'] <= observation['available_frame']
                                for s in observation['history']), f'{name}: causal observation')
            for active in row['active_intents'].values():
                intent = active['intent']
                if intent['sequence']:
                    require(intent['proposed_frame'] < active['activated_frame'] <= frame, f'{name}: delay')
            pending = row['issued_commands']
            commands += len(pending)
            for command in pending:
                plan = row['plans'][command['actor_id']]
                require(command['issued_frame'] == frame and command['apply_frame'] == frame+1
                        and command['plan_id'] == plan['plan_id']
                        and command['intent_id'] == plan['intent_id'], f'{name}: command provenance')
            if pending:
                require(len(pending) == 2, f'{name}: incomplete control batch')
            actor = world['actors']
            states.append({key: (value['position_sl_m'], math.hypot(*value['velocity_sl_m']))
                           for key, value in actor.items()})
            min_clearance = min(min_clearance, clearance_m(*(a['box_vertices_sl_m'] for a in actor.values())))
            intent = row['active_intents']['ped_01']['intent']
            action = [intent['action'], intent['goal_ref'], intent['desired_speed_mps']]
            if not transitions or transitions[-1][1] != action:
                transitions.append([frame, action])
            decisions += len(row['decisions'])
            for decision in row['decisions'].values():
                response = decision['responses']
                if response is None:
                    continue
                require(response['origin_frame'] == frame, f'{name}: response frame')
                probabilities = Counter()
                for branch in response['branches']:
                    require(branch['trajectory']['start_frame'] == frame, f'{name}: forecast origin')
                    probabilities[branch['candidate_id'], branch['other_actor_id']] += branch['probability']
                require(all(abs(p-1.) < 1e-9 for p in probabilities.values()), f'{name}: branch probabilities')
            for event in world['contact_events']:
                events[event['event_kind']] += 1
                if event['event_kind'] == 'contact':
                    native = event['evidence']['native_frame']
                    require(native == world_info['first_native_frame']+event['frame']
                            and event['frame'] <= frame and native not in contact_native_frames,
                            f'{name}: collision provenance')
                    contact_native_frames.add(native)
            # CARLA's global frame index depends on the case's position in the suite.
            del world['native_frame']
            episode_trace.update(json.dumps(row, separators=(',', ':'), sort_keys=True).encode())
            episode_trace.update(b'\n')
    require(not pending and len(states) == summary['frame_count']
            == summary['artifact_manifest']['steps_rows'], f'{name}: final frame')
    require(max_readback_error <= 1e-5, f'{name}: actual control readback')
    require(sha(episode / 'steps.jsonl') == summary['artifact_manifest']['steps_sha256'],
            f'{name}: trace hash')
    ids = set(world_info['actor_ids'].values())
    native_contacts = {event['native_frame'] for event in native_cleanup['collision_callbacks']
                       if event['other_id'] in ids and event['native_frame'] >= world_info['first_native_frame']}
    require(native_contacts == contact_native_frames, f'{name}: pair contact coverage')
    geometry = template['scene']['public_geometry']
    ego_cross = next((f for f, state in enumerate(states)
                      if state['ego'][0][0] >= geometry['conflict_s_m']), None)
    pedestrian_enter = next((f for f, state in enumerate(states)
                             if state['ped_01'][0][1] <= geometry['ego_lane_lateral_bounds_m'][1]), None)
    starts = next((f for f, action in transitions if action[0] == 'PROCEED'), None)
    moving = next((f for f, state in enumerate(states) if state['ped_01'][1] >= .5), None)
    return {
        'name': name, 'outcome': summary['task_outcome'], 'frames': len(states),
        'goal_events': {k: v['goal_events'] for k, v in summary['participants'].items()},
        'min_clearance_m': min_clearance, 'contact_events': dict(events), 'decisions': decisions,
        'commands': commands, 'runtime_source_sha256': source['runtime_source_sha256'],
        'crossing_frames': {'ego_center_at_conflict': ego_cross, 'pedestrian_center_enters_lane': pedestrian_enter},
        'first_pedestrian_start_to_0p5_mps_s': (moving-starts)*dt/1e9 if starts is not None and moving is not None else None,
        'transitions': transitions, 'max_readback_error': max_readback_error,
        'tracking': {k: {'mean_absolute_error_mps': sum(v)/len(v), 'max_absolute_error_mps': max(v)}
                     for k, v in speed_errors.items()},
        'trace_sha256': summary['artifact_manifest']['steps_sha256'],
        'episode_trace_sha256': episode_trace.hexdigest(),
        'map': world_info['map'], 'client_version': world_info['client_version'],
        'server_version': world_info['server_version'], 'states': states,
    }


def audit_suite(directory, phase):
    require(read(directory / 'status.json')['stage'] == 'passed', f'{phase}: launcher')
    proof = read(directory / 'renderer_gpu_attribution.json')
    require(proof and all(x['gpu_uuid'] == GPU_UUID for x in proof), f'{phase}: GPU attribution')
    require(not read(directory / 'cleanup.log')['remaining'], f'{phase}: renderer cleanup')
    for file, digest in read(directory / 'source_sha256.json').items():
        require(sha(directory / 'source' / file) == digest, f'{phase}: launcher source {file}')
    summary = read(directory / 'pilot_summary.json')
    expected = read(BATCH / 'configs' / f'{phase}.json')['cases']
    require(summary['suite'] == phase and [c['name'] for c in summary['cases']] == expected,
            f'{phase}: case matrix')
    return {name: audit_case(directory / 'core' / name, name) for name in expected}


def compare(a, b, frames=None):
    pairs = list(zip(a['states'], b['states']))[:frames]
    position = max(math.dist(x[k][0], y[k][0]) for x, y in pairs for k in x)
    speed = max(abs(x[k][1]-y[k][1]) for x, y in pairs for k in x)
    return {'max_position_difference_m': position, 'max_speed_difference_mps': speed}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--pilot', required=True, type=Path)
    parser.add_argument('--main', type=Path)
    parser.add_argument('--repeat', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    suites = {phase: audit_suite(getattr(args, phase), phase)
              for phase in ('pilot', 'main', 'repeat') if getattr(args, phase)}
    sources = [r.pop('runtime_source_sha256') for cases in suites.values() for r in cases.values()]
    require(all(s == sources[0] for s in sources), 'Core source changed between audited cases')
    gate = read(BATCH / 'batch.json')['repeat_gate']
    repeats = []
    for name, case in suites.get('repeat', {}).items():
        original = suites['main'][name]
        metric = compare(original, case)
        goal_frames = lambda record: [(k, g['kind'], g['frame'])
                                      for k, events in record['goal_events'].items() for g in events]
        a, b = goal_frames(original), goal_frames(case)
        goals = len(a) == len(b) and all(x[:2] == y[:2] and abs(x[2]-y[2]) <= gate['goal_frame_tolerance']
                                          for x, y in zip(a, b))
        passed = (metric['max_position_difference_m'] <= gate['position_max_m']
                  and metric['max_speed_difference_mps'] <= gate['speed_max_mps']
                  and original['outcome'] == case['outcome'] and goals
                  and abs(original['frames']-case['frames']) <= 1
                  and original['transitions'] == case['transitions'])
        repeats.append(dict(metric, name=name, passed=passed, goals=goals,
                            identical_trace=original['trace_sha256'] == case['trace_sha256'],
                            identical_episode_trace=original['episode_trace_sha256']
                            == case['episode_trace_sha256']))
    pairs = []
    for name, hold in suites.get('main', {}).items():
        if '_hold_' not in name:
            continue
        yielded = suites['main'][name.replace('_hold_', '_yield_')]
        prefix = compare(hold, yielded, 40)
        threshold = read(BATCH / 'batch.json')['paired_prefix_max_m']
        divergence = next((i for i, (x, y) in enumerate(zip(hold['states'], yielded['states']))
                           if math.dist(x['ped_01'][0], y['ped_01'][0]) > .02), None)
        pairs.append(dict(prefix, name=name, passed=prefix['max_position_difference_m'] <= threshold,
                          first_ped_difference_over_2cm_frame=divergence))
    result = {
        'status': 'passed' if all(r['passed'] for r in repeats+pairs) else 'failed',
        'runtime_source_sha256': sources[0],
        'episodes': {phase: [{k: v for k, v in r.items() if k != 'states'} for r in cases.values()]
                     for phase, cases in suites.items()},
        'outcomes': {phase: dict(Counter(r['outcome'] for r in cases.values()))
                     for phase, cases in suites.items()},
        'paired_prefixes': pairs, 'repeats': repeats,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({k: result[k] for k in ('status', 'outcomes', 'paired_prefixes', 'repeats')}))
    return int(result['status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
