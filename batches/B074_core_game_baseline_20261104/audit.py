"""Validate the matched CARLA and point cases and measure their outcomes."""

import argparse
import importlib.util
from itertools import combinations
import json
from pathlib import Path
import sys

from client import BATCH, load_scene, make_case, read, write

B070 = BATCH.parent/'B070_follow_candidates_20261104'
sys.path.insert(0, str(B070))
from coverage_checks import (actor_state, compare_prefix, control_diff, digest, frozen_runtime,
                             motion_delta, physical_metrics, require, speed)


def load_checks(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


planning = load_checks('b070_planning_checks', B070/'audit.py')
B073 = BATCH.parent/'B073_crossing_variation_20261104'
crossing = load_checks('b073_crossing_checks', B073/'audit.py')
measurements = load_checks('b073_measurements', B073/'coverage_checks.py')


def comparison(scene, a, b, protocol):
    first_name, first, first_metric = a
    second_name, second, second_metric = b
    gates = protocol['audit']
    common = min(len(first['rows']), len(second['rows']))
    diff = next((i for i in range(common) if control_diff(first['commands'][i], second['commands'][i],
                                                        'ego', gates['control_tolerance'])), None)
    prefix = compare_prefix(first, second, common if diff is None else diff+1, gates)
    require(prefix['matches'] and (diff is None or diff >= scene['planning_start_frame']),
            f'{first_name}/{second_name}: physical prefix differs')
    if scene.get('screen'):
        require(diff is not None, f'{scene["name"]}: speed intervention did not execute')
    selection = next((i for i in range(common)
                      if first['rows'][i]['ego_evidence'].get('ego', {}).get('selected_action')
                      != second['rows'][i]['ego_evidence'].get('ego', {}).get('selected_action')), None)
    decision = None
    if selection is not None:
        decision = {}
        for name, trace in ((first_name, first), (second_name, second)):
            evidence = trace['rows'][selection]['ego_evidence']['ego']
            forecast = evidence.get('comparisons', {}).get(evidence['method'], {})
            decision[name] = {'action': evidence['selected_action'], 'target_mps': evidence['target_speed_mps'],
                              'candidate_clearance_m': {key: item['pair_clearances_m']
                                                        for key, item in forecast.get('candidates', {}).items()}}
    end = min([common]+[metric['first_risk_frame'] for metric in (first_metric, second_metric)
                        if metric['first_risk_frame'] is not None])
    responses = {}
    if diff is not None:
        for actor in first['rows'][0]['world_frame']['actors']:
            if actor == 'ego':
                continue
            intent = next((i for i in range(diff+1,end) if crossing.action(first['rows'][i], actor)
                           != crossing.action(second['rows'][i], actor)), None)
            motion = next((i for i in range(diff+1,end) if motion_delta(actor_state(first['rows'][i], actor),
                          actor_state(second['rows'][i], actor))[0] > gates['actor_response_m']), None)
            responses[actor] = {'first_different_intent_frame': intent, 'first_different_motion_frame': motion}
    return {'scene': scene['name'], 'cases': [first_name, second_name], 'prefix': prefix,
            'first_different_control_frame': diff, 'risk_window_end_exclusive': end,
            'first_different_selection_frame': selection, 'first_selection_difference': decision,
            'other_responses_before_risk': responses}


def case_metrics(rows, outcome, config, specs, scene, protocol):
    metrics = physical_metrics(rows, outcome, specs, protocol)
    dt = config['clock']['physics_step_ns']/1e9
    end = metrics['goal_frames']['ego']
    epsilon = specs['ego']['motion']['stop_speed_epsilon']
    waiting = sum(speed(actor_state(row, 'ego')) <= epsilon for row in rows[1:end])
    metrics['ego_wait_before_goal_s'] = waiting*dt
    metrics['all_goal_time_s'] = (max(metrics['goal_frames'].values())*dt
                                 if all(f is not None for f in metrics['goal_frames'].values()) else None)
    if scene.get('screen'):
        npc = next(actor for actor in config['scene']['actors'] if actor['role'] == 'npc')
        cross = dict(scene, npc_id=npc['actor_id'], conflict_s_m=config['scene']['public_geometry']['conflict_s_m'])
        profile = crossing.sample_profile(npc, config['episodes'][0]['seed'])
        metrics['crossing'] = crossing.summarize(rows, config, cross, profile)
    else:
        metrics['predictions'] = planning.decision_checks(rows, config, scene, specs['ego'])
        expected = {scene['merger_id']: 'MERGE'}
        if scene['crosser_id'] is not None:
            expected[scene['crosser_id']] = 'PROCEED'
        metrics['first_npc_pass_intent_frames'] = {
            actor: next((i for i, row in enumerate(rows) if crossing.action(row, actor) == action), None)
            for actor, action in expected.items()}
    return metrics


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    pilot = read(run/'pilot_summary.json')
    require(pilot['status'] == 'passed', 'runner did not finish')
    backend = pilot['backend']
    runtime = frozen_runtime(run) if backend == 'carla' else None
    if runtime:
        require(protocol == read(run/'config.json')['baseline_protocol'], 'launcher protocol differs')
    cases, pairs = {}, []
    for scene in protocol['scenarios']:
        template = load_scene(scene)
        matched = []
        arms = protocol['screen_actions'] if scene.get('screen') else protocol['methods']
        for arm in arms:
            name = f"{scene['name']}_{arm}"
            folder = run/'cases'/name
            episode = folder/name
            config_path = folder/'source/input_config.json'
            config = read(config_path)
            resources = {key: val for key, val in config['resources'].items() if key != 'backend'}
            _, expected = make_case(template, scene, protocol, arm, backend, resources)
            require(config == expected, f'{name}: configuration differs')
            receipt = next(item for item in pilot['cases'] if item['name'] == name)
            outcome = read(episode/'episode_summary.json')
            summary_fields = ('episode_id', 'frame_count', 'task_outcome', 'fault', 'participants')
            require(not receipt['fault'] and all(outcome[key] == receipt['result'][key] for key in summary_fields),
                    f'{name}: episode receipt differs')
            trace = episode/'steps.jsonl'
            require(digest(trace) == outcome['artifact_manifest']['steps_sha256'], f'{name}: trace digest differs')
            require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'], f'{name}: input digest differs')
            with trace.open(encoding='utf-8') as stream:
                rows = [json.loads(line) for line in stream]
            specs = {a['actor_id']: a for a in read(episode/'resolved_run_spec.json')['scene']['actors']}
            map_protocol = protocol
            if 'merger' in specs:
                merge = config['scene']['public_geometry']['merge']
                map_protocol = dict(protocol, triad={'merge_source_sl_m': [merge['start_s_m'], merge['source_lane_l_m']],
                                                    'merge_lane_center_l_m': merge['target_lane_l_m']})
            world = measurements.read_map(episode, backend, map_protocol, specs)
            commands, readbacks, _ = measurements.check_trace(rows, outcome, config, specs, protocol, world)
            metrics = case_metrics(rows, outcome, config, specs, scene, protocol)
            cases[name] = dict(metrics, frames=len(rows), readbacks=readbacks)
            matched.append((name, {'rows': rows, 'commands': commands}, metrics))
        pairs.extend(comparison(scene, a, b, protocol) for a, b in combinations(matched, 2))
    require(len(cases) == len(pilot['cases']), 'case count differs')
    return {'status': 'passed', 'backend': backend, 'runtime': runtime, 'cases': cases, 'pairs': pairs}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    result = audit(args.run)
    write(args.out, result)
    print(json.dumps({'status': result['status'], 'cases': len(result['cases']), 'pairs': len(result['pairs'])}))
