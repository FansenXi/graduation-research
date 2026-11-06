"""Verify temporal decisions and observed opponent responses in CARLA."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.scenario import clearance_m


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def control_error(expected, actual):
    if isinstance(expected, list):
        require(len(expected) == len(actual), 'control vector length')
        return max(control_error(a, b) for a, b in zip(expected, actual))
    return abs(expected-actual)


def check_reactive(row, evidence, settings):
    frame = row['world_frame']['frame']
    obs = row['per_actor_observations']['ego']
    if evidence['reason'] == 'waiting_for_observation':
        require(obs is None and evidence['target_speed_mps'] == 0, 'missing ego observation')
        return
    require(evidence['observation_id'] == obs['observation_id']
            and evidence['observed_frame'] == obs['observed_frame']
            and evidence['available_frame'] == obs['available_frame']
            and obs['observed_frame'] <= obs['available_frame'] <= frame, 'ego observation identity')
    if evidence['reason'] != 'occupied_crossing':
        return
    world = row['world_frame']
    conflict = obs['public_map']['conflict_s_m']
    gap = conflict-max(p[0] for p in world['actors']['ego']['box_vertices_sl_m'])
    lane_lo, lane_hi = obs['public_map']['ego_lane_lateral_bounds_m']
    half_length, margin = settings['crosswalk_half_length_m'], settings['lateral_margin_m']
    occupied = False
    for actor in obs['observed_actors']:
        if actor['valid']:
            s, lateral = zip(*actor['box_vertices_sl_m'])
            occupied = occupied or (max(s) >= conflict-half_length and min(s) <= conflict+half_length
                                    and max(lateral) >= lane_lo-margin and min(lateral) <= lane_hi+margin)
    require(0 < gap <= settings['approach_distance_m'] and occupied
            and evidence['target_speed_mps'] == 0, 'reactive yield trigger')


def audit_case(case, path, protocol, model, model_sha):
    name = case['name']
    episode = path/name
    summary = read(episode/'episode_summary.json')
    require(not summary['fault'], f'{name}: component fault')
    cleanup = summary['artifact_manifest']['cleanup']
    require(not cleanup['errors'] and not cleanup['world_ticks_requested']
            and set(cleanup['owned_actor_ids']) == set(cleanup['destroyed_actor_ids']), f'{name}: cleanup')
    source = read(path/'pilot_summary.json')['source_manifest']
    require(sha(path/'source/input_config.json') == source['config_sha256'], f'{name}: frozen config')
    for module, digest in source['runtime_source_sha256'].items():
        require(sha(path/'source/trajectory_game'/module) == digest, f'{name}: frozen {module}')
    config = read(path/'source/input_config.json')
    require(config['source_manifest']['case'] == case, f'{name}: actual case')
    if case['policy'] == 'temporal':
        asset = config['scene']['actors'][1]['behavior']['policy_model']
        require(hashlib.sha256(asset['asset_json'].encode()).hexdigest() == asset['asset_sha256'] == model_sha,
                f'{name}: model binding')
    dt = config['clock']['physics_step_ns']
    history_lag = math.ceil(250_000_000/dt)
    coordinates, controls = [], []
    contact = Counter()
    replies = {}
    reactions = []
    model_queries = 0
    model_waits_when_gap_safe = 0
    commands = 0
    min_clearance = math.inf
    first_native = None
    previous_phase = None
    previous_intent = None
    turn_frames = 0
    same_intent_turn_completions = 0
    blocked_frames = []
    blocked_replans = []
    with (episode/'steps.jsonl').open(encoding='utf-8') as stream:
        for i, line in enumerate(stream):
            row = json.loads(line)
            world = row['world_frame']
            if first_native is None:
                first_native = world['native_frame']
            require(world['frame'] == i and world['time_ns'] == i*dt
                    and world['native_frame'] == first_native+i, f'{name}: world clock')
            for key, command in replies.items():
                feedback = world['feedback'][key]
                require(feedback['applied_command_id'] == command['command_id'], f'{name}: command ID')
                actual = feedback['control_readback']
                expected = command['control_values']
                require(actual.keys() == expected.keys()
                        and max(control_error(v, actual[k]) for k, v in expected.items()) <= 1e-5,
                        f'{name}: command values')
            replies = {command['actor_id']: command for command in row['issued_commands']}
            commands += len(replies)
            ped_plan = row['plans']['ped_01']
            phase, intent = ped_plan['phase'], ped_plan['intent_id']
            turn_frames += int(phase == 'TURN')
            same_intent_turn_completions += int(previous_phase == 'TURN' and previous_intent == intent
                                                and phase in ('ACCELERATE', 'RETREAT'))
            if phase == 'BLOCKED':
                blocked_frames.append(i)
            if previous_phase == 'BLOCKED' and intent != previous_intent:
                blocked_replans.append({'frame': i, 'phase': phase})
            previous_phase, previous_intent = phase, intent
            for key, command in replies.items():
                plan = row['plans'][key]
                require(command['issued_frame'] == i and command['apply_frame'] == i+1
                        and plan['plan_id'] == command['plan_id'] and plan['intent_id'] == command['intent_id'],
                        f'{name}: plan/command chain')
            ego = row['ego_evidence'].get('ego')
            if ego:
                require(case['intervention'] == 'reactive', f'{name}: unexpected reactive controller')
                check_reactive(row, ego, protocol['reactive_ego']['behavior'])
                if ego['reason'] == 'occupied_crossing':
                    reactions.append(i)
            decision = row['decisions'].get('ped_01')
            if decision and 'proceed_probability' in decision['policy_evidence']:
                evidence = decision['policy_evidence']
                obs = row['per_actor_observations']['ped_01']
                require(case['policy'] == 'temporal' and evidence['asset_sha256'] == model_sha
                        and evidence['observation_id'] == obs['observation_id'], f'{name}: model evidence')
                history_frame = evidence['history_observed_frame']
                if history_frame is not None:
                    require(history_frame <= obs['observed_frame']-history_lag
                            and any(s['observed_frame'] == history_frame and s['available_frame'] <= i
                                    for s in obs['history']), f'{name}: causal history')
                logit = model['bias']+sum(a*b for a, b in zip(model['weights'], evidence['features']))
                probability = 1/(1+math.exp(-max(-60., min(60., logit))))
                require(abs(probability-evidence['proceed_probability']) <= 1e-12, f'{name}: learned inference')
                expected = evidence['gap_safe'] and (evidence['vehicle_released'] or probability >= model['probability_threshold'])
                require((decision['proposed_intent']['action'] == 'PROCEED') == expected, f'{name}: action selection')
                model_queries += 1
                model_waits_when_gap_safe += int(evidence['gap_safe'] and not expected)
            actors = world['actors']
            coordinates.append({key: actor['position_sl_m'] for key, actor in actors.items()})
            controls.append(replies.get('ego', {}).get('control_values'))
            contact.update(event['event_kind'] for event in world['contact_events'])
            min_clearance = min(min_clearance, clearance_m(*(a['box_vertices_sl_m'] for a in actors.values())))
    require(not replies and len(coordinates) == summary['frame_count']
            and sha(episode/'steps.jsonl') == summary['artifact_manifest']['steps_sha256'], f'{name}: complete trace')
    require((case['policy'] == 'temporal') == bool(model_queries), f'{name}: temporal policy not called')
    return dict(case, outcome=summary['task_outcome'], frames=len(coordinates), commands=commands,
                contact_events=dict(contact), min_clearance_m=min_clearance, reactive_yield_frames=len(reactions),
                model_queries=model_queries, learned_waits_with_safe_gap=model_waits_when_gap_safe,
                turn_frames=turn_frames, same_intent_turn_completions=same_intent_turn_completions,
                blocked_frame_count=len(blocked_frames), first_blocked_frame=next(iter(blocked_frames), None),
                blocked_replans=blocked_replans,
                goals={k: v['goal_events'] for k, v in summary['participants'].items()},
                coordinates=coordinates, controls=controls, reactions=reactions)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    original = read(BATCH/'configs/physical.json')
    protocol = read(args.run/'config.json')['baseline_protocol']
    require({case['name']: case for case in protocol['cases']} == {case['name']: case for case in original['cases']}
            and {k: v for k, v in protocol.items() if k != 'cases'} == {k: v for k, v in original.items() if k != 'cases'},
            'recovery protocol must preserve the original matrix')
    model_file = BATCH/'models/temporal.json'
    model = read(model_file)
    model_sha = sha(model_file)
    training = read(BATCH/'records/training_inputs.json')
    require(sha(BATCH/'records/training_inputs.json') == model['training_inputs_sha256'], 'model training provenance')
    fit_seeds = {item['seed'] for item in training['fit']+training['development']}
    require({case['seed'] for case in protocol['cases']} == set(training['held_out_closed_loop_seeds'])
            and fit_seeds.isdisjoint(training['held_out_closed_loop_seeds']), 'held-out seed isolation')
    proof = read(args.run/'renderer_gpu_attribution.json')
    require(proof and all(r['gpu_uuid'] == read(BATCH/'batch.json')['physical_gpu_uuid'] for r in proof), 'GPU attribution')
    require(read(args.run/'status.json')['stage'] == 'passed'
            and not read(args.run/'cleanup.log')['remaining'], 'launcher or renderer cleanup')
    source_commit = read(BATCH/'records/dispatch.json')['source_commit']
    frozen_sources = read(args.run/'source_sha256.json')
    for name, digest in frozen_sources.items():
        require(sha(args.run/'source'/name) == digest, f'launcher source {name}')
        local = BATCH/name
        if name.startswith('trajectory_game/'):
            local = ROOT/'src'/name
        if name == 'run_core.py':
            local = ROOT/'tools'/name
        revision = f'{source_commit}:{local.relative_to(ROOT).as_posix()}'
        content = subprocess.check_output(['git', 'show', revision], cwd=ROOT)
        require(hashlib.sha256(content).hexdigest() == digest, f'committed source {name}')
    actual = read(args.run/'pilot_summary.json')['cases']
    require([item['name'] for item in actual] == [case['name'] for case in protocol['cases']], 'case matrix')
    cases = [audit_case(c, args.run/'core'/c['name'], protocol, model, model_sha) for c in protocol['cases']]
    pairs = []
    by_name = {case['name']: case for case in cases}
    for fixed in (case for case in cases if case['intervention'] == 'hold'):
        reactive = by_name[fixed['name'].replace('_hold_', '_reactive_')]
        first = next((i for i, (a, b) in enumerate(zip(fixed['controls'], reactive['controls']))
                      if a != b and a is not None and b is not None), None)
        if first is not None:
            common = zip(fixed['coordinates'][:first+1], reactive['coordinates'][:first+1])
            deviation = max(math.dist(a[k], b[k]) for a, b in common for k in a)
            require(deviation <= .01, f'{fixed["name"]}: paired prefix')
        else:
            deviation = None
        observed_difference = next((i for i in reactive['reactions'] if i < len(fixed['controls'])
                                    and fixed['controls'][i] is not None and reactive['controls'][i] is not None
                                    and fixed['controls'][i] != reactive['controls'][i]), None)
        pairs.append({'policy': fixed['policy'], 'seed': fixed['seed'], 'first_ego_command_difference_frame': first,
                      'prefix_max_m': deviation, 'observed_yield_frames': reactive['reactive_yield_frames'],
                      'first_yield_command_difference_frame': observed_difference})
    require(any(p['first_yield_command_difference_frame'] is not None for p in pairs),
            'held-out opponent did not react')
    temporal_rule_comparisons = []
    for temporal in (case for case in cases if case['policy'] == 'temporal'):
        rule = by_name[temporal['name'].replace('temporal_', 'rule_', 1)]
        common = zip(temporal['coordinates'], rule['coordinates'])
        deviation = max(math.dist(a[k], b[k]) for a, b in common for k in a)
        temporal_rule_comparisons.append({'seed': temporal['seed'], 'intervention': temporal['intervention'],
                                          'common_frames': min(temporal['frames'], rule['frames']),
                                          'max_position_difference_m': deviation})
    result = {'status': 'passed', 'cases': [{k: v for k, v in r.items() if k not in ('coordinates', 'controls', 'reactions')}
                                           for r in cases],
              'pairs': pairs, 'temporal_rule_comparisons': temporal_rule_comparisons,
              'source_commit': source_commit, 'frozen_sources_verified': len(frozen_sources),
              'outcomes': dict(Counter(r['outcome'] for r in cases)), 'model_sha256': model_sha}
    args.out.write_text(json.dumps(result, indent=2)+'\n', encoding='utf-8')
    print(json.dumps({'status': result['status'], 'outcomes': result['outcomes'], 'pairs': pairs}))


if __name__ == '__main__':
    main()
