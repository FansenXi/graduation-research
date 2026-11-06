"""Score start-frame B064 predictions against fixed CARLA intervention branches."""

import argparse
from collections import Counter
from copy import deepcopy
from dataclasses import fields
import hashlib
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

from client import BATCH, load_scene, make_case, read, write
from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import ActorState, DecisionContext, ExecutionFeedback, Observation, ObservedActor, TaskView
from trajectory_game.ego_planning import compare_predictions
from trajectory_game.scenario import clearance_m

ROOT = BATCH.parents[1]
SOURCES = {
    'crossing_s9203': ('B056_n08_crossing_probe_20261103', 'physical_intervention_v1', 'physical_intervention_v1', 'belief_{action}_s9203'),
    'crossing_s7301': ('B056_n08_crossing_probe_20261103', 'physical_intervention_v1', 'physical_intervention_v1', 'belief_{action}_s7301'),
    'merge_approach7': ('B063_n08_merge_core_20261103', 'merge_boundary_v1', 'physical_boundary_v1', 'approach7_{action}'),
    'merge_approach8': ('B063_n08_merge_core_20261103', 'merge_comparison_v1', 'physical_comparison_v1', 'approach8_{action}'),
}
HORIZONS_S = (1, 3, 6)
ACTIONS = ('hold', 'slow', 'stop')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_trace(path, expected):
    assert digest(path) == expected, path
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line)['world_frame'] for line in stream]


def cases_for(scenario):
    batch_name, run, audit_name, pattern = SOURCES[scenario['name']]
    folder = ROOT/'batches'/batch_name
    audit_path = folder/'results'/f'{audit_name}.json'
    audit = read(audit_path)
    assert audit['backend'] == 'carla'
    assert audit.get('interface_status', audit.get('status')) == 'passed'
    audited_cases = {item['name']: item for item in audit['cases']}
    base = folder/'records/raw'/run
    if scenario['family'] == 'vehicle_merge':
        base /= 'cases'
    return {a: (base/pattern.format(action=a), audited_cases[pattern.format(action=a)])
            for a in ACTIONS}, {'run_id': run, 'audit': audit_path.relative_to(ROOT).as_posix(),
                                'audit_sha256': digest(audit_path)}


def initial_context(prefix, spec, scenario):
    frame = scenario['planning_start_frame']
    actor = next(a for a in spec.scene.actors if a.role == 'ego')
    period, delay = spec.clock.observation_period_frames, actor.observation.delay_frames
    observed_frame = (frame-delay)//period*period
    available_frame = observed_frame+delay
    assert len(prefix) == frame+1 and 0 <= observed_frame <= available_frame <= frame
    assert frame-observed_frame <= actor.behavior['max_observation_age_frames']
    world = prefix[frame]
    past = prefix[observed_frame]
    assert (world['frame'], past['frame']) == (frame, observed_frame)
    other_id = next(name for name in past['actors'] if name != actor.actor_id)
    other = past['actors'][other_id]
    assert other['availability'] == 'live'
    own_past = ActorState(**past['actors'][actor.actor_id])
    assert math.dist(own_past.position_sl_m, other['position_sl_m']) <= actor.observation.range_m
    observation = ObservedActor(**{field.name: other[field.name] for field in fields(ObservedActor) if field.name in other},
                               observed_frame=observed_frame, available_frame=available_frame)
    own_feedback = world['feedback'][actor.actor_id]
    feedback = ExecutionFeedback(**dict(own_feedback, own_state=ActorState(**own_feedback['own_state'])))
    obs = Observation(actor.actor_id, f'offline.obs.{observed_frame}', observed_frame, available_frame,
                      own_past, (observation,), spec.scene.public_geometry)
    task = TaskView(actor.actor_id, actor.task.final_goal, actor.task.temporary_goals)
    context = DecisionContext(actor.actor_id, frame, obs, None, None, task, actor.preferences, feedback, None, None)
    return context, actor, other_id


def observed_branch(worlds, summary, start, own_id, other_id, dt):
    first_event = next((w['frame'] for w in worlds[start:] if w['contact_events']), None)
    goal_frames = {}
    for name, actor in summary['participants'].items():
        goal_frames[name] = next((event['frame'] for event in actor['goal_events'] if event['kind'] == 'final'), None)
    joint_frame = max(goal_frames.values()) if all(v is not None for v in goal_frames.values()) else None
    return {
        'task_outcome': summary['task_outcome'], 'frame_count': summary['frame_count'],
        'contact_events': dict(Counter(e['event_kind'] for w in worlds for e in w['contact_events'])),
        'first_contact_event_frame_after_start': first_event, 'goal_frames': goal_frames,
        'joint_goal_time_from_start_s': None if joint_frame is None else (joint_frame-start)*dt,
        'minimum_clearance_from_start_m': min(clearance_m(w['actors'][own_id]['box_vertices_sl_m'],
                                                        w['actors'][other_id]['box_vertices_sl_m']) for w in worlds[start:]),
        'last_frame_before_contact_or_end': len(worlds)-1 if first_event is None else first_event-1,
    }


def horizon_errors(candidate, worlds, start, last, other_id, dt):
    predictions = {x['offset_frames']: x['other_sl_m'] for x in candidate['prediction']}
    errors = {}
    for horizon in HORIZONS_S:
        offset = round(horizon/dt)
        target_frame = start+offset
        if target_frame > last:
            errors[str(horizon)] = {'available_before_first_contact_or_end': False}
            continue
        assert offset in predictions, 'comparison horizon is not a published sample'
        actual = worlds[target_frame]['actors'][other_id]['position_sl_m']
        predicted = predictions[offset]
        distances = [math.dist(p, worlds[start+k]['actors'][other_id]['position_sl_m'])
                     for k, p in predictions.items() if 0 < k <= offset]
        errors[str(horizon)] = {'available_before_first_contact_or_end': True,
                                'other_fde_m': math.dist(predicted, actual),
                                'other_ade_on_published_samples_m': sum(distances)/len(distances),
                                'published_samples': len(distances), 'predicted_other_sl_m': predicted,
                                'observed_other_sl_m': actual}
    return errors


def scenario_comparison(scenario, protocol, lineage, temp):
    cases, source = cases_for(scenario)
    source_config = read(cases['hold'][0]/'source/input_config.json')
    template = load_scene(scenario, lineage)
    _, config = make_case(template, scenario, protocol, 'cv', 'carla', source_config['resources'])
    start = scenario['planning_start_frame']
    config_path = temp/f'{scenario["name"]}.json'
    write(config_path, config)
    spec = load_run_spec(config_path)
    traces, summaries = {}, {}
    for action, (case_path, receipt) in cases.items():
        name = receipt['name']
        episode_path = case_path/name
        case_config = read(case_path/'source/input_config.json')
        ego_config = next(a for a in case_config['scene']['actors'] if a['role'] == 'ego')
        branch, restore = (next(s for s in ego_config['ego_segments'] if s['from_frame'] == f)
                           for f in (start, scenario['recovery_frame']))
        assert branch['target_speed_mps'] == protocol['target_speeds_mps'][scenario['family']][action][0]
        assert restore['target_speed_mps'] == protocol['target_speeds_mps'][scenario['family']]['hold'][1]
        trace = read_trace(episode_path/'steps.jsonl', receipt['steps_sha256'])
        summary = read(episode_path/'episode_summary.json')
        assert not summary['fault']
        assert summary['artifact_manifest']['steps_sha256'] == receipt['steps_sha256']
        assert len(trace) == summary['frame_count'] == receipt.get('frames', receipt.get('frame_count'))
        assert summary['task_outcome'] == receipt.get('task_outcome', receipt.get('outcome'))
        assert all(w['frame'] == i for i, w in enumerate(trace))
        traces[action], summaries[action] = trace, summary
    common = traces['hold'][:start+1]
    prefix_position_gap = max(math.dist(world['actors'][actor]['position_sl_m'], other['actors'][actor]['position_sl_m'])
                              for trace in traces.values() for world, other in zip(common, trace)
                              for actor in world['actors'])
    assert prefix_position_gap <= .01
    context, actor, other_id = initial_context(common, spec, scenario)
    predictions = compare_predictions(context, actor, spec.clock)
    dt = spec.clock.physics_step_ns/1e9
    observed = {a: observed_branch(traces[a], summaries[a], start, actor.actor_id, other_id, dt) for a in ACTIONS}
    actual_completed = sorted((a for a in ACTIONS if observed[a]['task_outcome'] == 'complete'
                               and not observed[a]['contact_events']),
                              key=lambda a: observed[a]['joint_goal_time_from_start_s'])
    comparisons = {}
    for method, value in predictions.items():
        selected = value['selected_action']
        comparisons[method] = {
            'selected_action': selected, 'ranked_actions': value['ranked_actions'], 'fallback': value['fallback'],
            'selected_observed_outcome': observed[selected]['task_outcome'],
            'selected_observed_joint_goal_time_s': observed[selected]['joint_goal_time_from_start_s'],
            'selected_matches_fastest_completed_branch': bool(actual_completed and selected == actual_completed[0]),
            'candidates': {a: dict(value['candidates'][a], horizons=horizon_errors(
                value['candidates'][a], traces[a], start, observed[a]['last_frame_before_contact_or_end'], other_id, dt))
                           for a in ACTIONS},
        }
    return {'scenario': scenario['name'], 'family': scenario['family'], 'source': source,
            'planning_start_frame': start, 'observed_frame': context.observation.observed_frame,
            'available_frame': context.observation.available_frame, 'common_prefix_max_position_difference_m': prefix_position_gap,
            'branches': {a: dict(observed[a], source_steps_sha256=cases[a][1]['steps_sha256']) for a in ACTIONS},
            'observed_complete_no_contact_order_by_joint_goal_time': actual_completed, 'methods': comparisons}


def aggregate(scenarios, methods):
    families = sorted({row['family'] for row in scenarios})
    out = {}
    for family in families:
        matches = [row for row in scenarios if row['family'] == family]
        out[family] = {}
        for method in methods:
            result = {}
            for horizon in map(str, HORIZONS_S):
                rows = [candidate['horizons'][horizon] for row in matches
                        for candidate in row['methods'][method]['candidates'].values()]
                eligible = [r for r in rows if r['available_before_first_contact_or_end']]
                result[horizon] = {'available_branches': len(eligible), 'total_branches': len(rows),
                                   'mean_other_fde_m': sum(r['other_fde_m'] for r in eligible)/len(eligible) if eligible else None,
                                   'mean_other_ade_m': sum(r['other_ade_on_published_samples_m'] for r in eligible)/len(eligible) if eligible else None}
            out[family][method] = result
    return out


def horizon_sensitivity(protocol, lineage):
    scenarios = [s for s in protocol['scenarios'] if s['name'] in ('crossing_s9203', 'merge_approach7')]
    checks = []
    with TemporaryDirectory(prefix='b064_horizon_') as temp:
        for horizon in (120, 180, 240, 300):
            config = deepcopy(protocol)
            config['ego_planning']['horizon_frames'] = horizon
            for scenario in scenarios:
                result = scenario_comparison(scenario, config, lineage, Path(temp))
                checks.append({'scenario': scenario['name'], 'horizon_frames': horizon, 'horizon_s': horizon*.05,
                               'methods': {method: {'selected_action': value['selected_action'],
                                                    'minimum_clearance_m': {a: c['minimum_clearance_m'] for a, c in value['candidates'].items()}}
                                           for method, value in result['methods'].items()}})
    return {'status': 'passed', 'scope': 'post-hoc start-frame sensitivity on frozen historical branches',
            'forecast_source_sha256': digest(ROOT/'src/trajectory_game/ego_planning.py'), 'checks': checks}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--horizon-sweep', action='store_true')
    args = parser.parse_args()
    protocol = read(BATCH/'configs/protocol.json')
    lineage = read(BATCH/'configs/lineage.json')
    if args.horizon_sweep:
        result = horizon_sensitivity(protocol, lineage)
        if args.out:
            write(args.out, result)
        else:
            print(json.dumps(result, indent=2))
        return
    with TemporaryDirectory(prefix='b064_offline_config_') as temp:
        scenarios = [scenario_comparison(sc, protocol, lineage, Path(temp)) for sc in protocol['scenarios']]
    result = {'status': 'passed', 'new_carla_runs': 0,
              'forecast_source_sha256': digest(ROOT/'src/trajectory_game/ego_planning.py'),
              'protocol_sha256': digest(BATCH/'configs/protocol.json'),
              'observation': 'Reconstructed from the observed actor at the latest capture that could be delivered by the branch frame; two-frame delivery delay, original capture cadence, no noise.',
              'scope': 'A single causal decision at the fixed-action branch point. Actual future positions and outcomes are evaluation only. The six-second forecast ends before full task completion in these branches and does not represent rolling B064 outcomes.',
              'scenarios': scenarios, 'aggregate_by_family': aggregate(scenarios, protocol['methods'])}
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        write(args.out, result)
    else:
        print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
