"""Audit physical goals, all candidate scores and the two factorial comparisons."""
from dataclasses import asdict
from pathlib import Path
import argparse
import hashlib
import importlib.util
import itertools
import json
import math
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    common = load('heading_braking_common', BATCH / 'tools/common_method_audit.py')
    common.main()
    sys.path[:0] = [str(ROOT / 'tools'), str(args.run / 'source')]
    from verify_numbers import assert_payload
    from audit_safety_records import audit_run
    from shapely.geometry import MultiPoint
    import shapely
    audit_run(args.run, args.out)
    history_auditor = load('heading_braking_history_auditor', ROOT / 'batches/B004_latency_20261030/tools/analyze_latency.py')
    history = load('heading_braking_frozen_history', args.run / 'source/history.py')
    rules = load('heading_braking_frozen_rules', args.run / 'source/trajectory_game/response_rules.py')
    planner = load('heading_braking_frozen_planner', args.run / 'source/planning.py')
    goals = load('heading_braking_frozen_goals', args.run / 'source/goals.py')
    protocol = read(args.run / 'config.json')['baseline_protocol']
    metrics = {e['episode_id']: e for e in read(args.out / 'method_summary.json')['episodes']}
    factors = {v['id']: v['planning'] for v in protocol['initial_variants']}
    assert set(factors) == {'legacy_constant', 'legacy_braking', 'stable_constant', 'stable_braking'}
    common_config = [{k: v for k, v in c.items() if k not in ['heading_displacement_threshold_m', 'candidate_library']} for c in factors.values()]
    assert all(v == common_config[0] for v in common_config)
    entries = {}
    frames = decisions = geometries = 0
    for episode in read(args.run / 'pilot_summary.json')['episodes']:
        folder = args.run / episode['episode_id']
        initial = read(folder / 'initial_state.json')
        effective = initial['protocol']
        factor = initial['initial_variant']
        assert effective['planning'] == factors[factor] and episode['method'] == 'response_observed'
        verified = history_auditor.audit_episode(folder, episode, history, rules, planner, assert_payload)
        rows = [json.loads(v) for v in (folder / 'steps.jsonl').read_text('utf-8').splitlines()]
        plans = [json.loads(v) for v in (folder / 'plans.jsonl').read_text('utf-8').splitlines()]
        goal = goals.Checkpoint(goals.GoalSpec(effective['ego_goal_mode'], effective['ego_goal_s_m'], effective['ego_exit_s_m'], effective['post_completion_sim_s']))
        other_goal = None
        for row in rows:
            done = row['other_progress_m'] >= effective['other_goal_s_m'] and abs(row['other_lateral_m']) < .5
            if done and other_goal is None:
                other_goal = row['time_s']
            goal.update(row['time_s'], row['ego_progress_m'], other_goal)
            assert_payload(goal.both_goals_time_s, row['both_goals_time_s'])
            assert_payload(goal.exit_reached_time_s, row['ego_exit_time_s'])
            assert_payload(goal.safety_observation_s(), row['post_completion_observed_s'])
            assert row['goal_brake_reason'] == goal.brake_reason()
            polygons = [MultiPoint([(x, y) for x, y, z in row[role]['bounding_box_world_vertices_m']]).convex_hull for role in ['ego', 'other']]
            assert_payload(float(polygons[0].distance(polygons[1])), row['footprint_clearance_m'])
            assert_payload(float(polygons[0].intersection(polygons[1]).area), row['footprint_intersection_area_m2'])
            geometries += 1
        assert_payload(goal.ego_goal_time_s, episode['ego_goal_time_s'])
        assert_payload(other_goal, episode['other_goal_time_s'])
        assert_payload(goal.both_goals_time_s, episode['both_goals_time_s'])
        assert_payload(goal.safety_observation_s(), episode['post_completion_observed_s'])
        if episode['status'] == 'completed':
            assert goal.ready() and not episode['collision']
        cleanup = read(folder / 'cleanup_receipt.json')
        assert cleanup == episode['resource_cleanup'] and cleanup['status'] == 'passed'
        assert cleanup['requested_world_tick'] is False and not cleanup['errors']
        assert {initial['ego']['id'], initial['other']['id']} <= set(cleanup['owned_actor_ids'])
        assert set(v['requested_actor_id'] for v in cleanup['responses']) | set(cleanup['already_absent_actor_ids']) == set(cleanup['owned_actor_ids'])
        expected_options = 4 if factors[factor]['candidate_library'] == 'constant' else 84
        assert all(len(p['options']) == expected_options for p in plans)
        frames += len(rows)
        decisions += len(plans)
        metric = {**metrics[episode['episode_id']], **verified, 'factor': factor,
                  'both_goals_time_s': goal.both_goals_time_s, 'safety_observation_s': goal.safety_observation_s(),
                  'steps_sha256': sha(folder / 'steps.jsonl'), 'plans_sha256': sha(folder / 'plans.jsonl'),
                  'braking_selected_plans': sum(p['selected'].startswith('advance') for p in plans)}
        entries[factor] = {'initial': initial, 'rows': rows, 'plans': plans, 'metric': metric}
    assert set(entries) == set(factors)
    pairs = []
    for a, b, changed in [('legacy_constant', 'stable_constant', 'heading'),
                           ('legacy_braking', 'stable_braking', 'heading'),
                           ('legacy_constant', 'legacy_braking', 'library'),
                           ('stable_constant', 'stable_braking', 'library')]:
        left, right = entries[a], entries[b]
        ia, ib = left['initial'], right['initial']
        assert ia['npc_parameters'] == ib['npc_parameters'] and ia['route_start'] == ib['route_start']
        assert {k: v for k, v in ia['protocol'].items() if k != 'planning'} == {k: v for k, v in ib['protocol'].items() if k != 'planning'}
        field = 'heading_displacement_threshold_m' if changed == 'heading' else 'candidate_library'
        assert {k: v for k, v in factors[a].items() if k != field} == {k: v for k, v in factors[b].items() if k != field}
        for role in ['ego', 'other']:
            assert math.dist(ia[role]['position_m'], ib[role]['position_m']) < .01
            assert math.dist(ia[role]['velocity_mps'], ib[role]['velocity_mps']) < .01
        first = None
        first_factor_effect = None
        for pa, pb in zip(left['plans'], right['plans']):
            assert pa['step'] == pb['step']
            if first_factor_effect is None:
                scene = planner.Scene(**pa['scene'])
                alternatives = []
                for method_factor in [a, b]:
                    selected, _ = planner.choose(scene, 'response_observed', factors[method_factor], pa['model_proposal_speed_mps'])
                    alternatives.append({'factor': method_factor, 'selected': selected['candidate'].name,
                                         'target_mps': selected['candidate'].target_speed_mps, 'cost': selected['cost']})
                if abs(alternatives[0]['target_mps'] - alternatives[1]['target_mps']) > 1e-8:
                    first_factor_effect = {'step': pa['step'], 'reference_trajectory': a, 'scene': pa['scene'],
                                           'model_proposal_speed_mps': pa['model_proposal_speed_mps'],
                                           'same_state_factor_choices': alternatives}
            ca = next(o['candidate'] for o in pa['options'] if o['candidate']['name'] == pa['selected'])
            cb = next(o['candidate'] for o in pb['options'] if o['candidate']['name'] == pb['selected'])
            if first is not None or abs(ca['target_speed_mps'] - cb['target_speed_mps']) < 1e-8:
                if first is not None and first_factor_effect is not None:
                    break
                continue
            crossings = []
            for scene_source, plan in [(a, pa), (b, pb)]:
                scene = planner.Scene(**plan['scene'])
                for proposal_source, proposal in [(a, pa['model_proposal_speed_mps']), (b, pb['model_proposal_speed_mps'])]:
                    for method_factor in [a, b]:
                        selected, _ = planner.choose(scene, 'response_observed', factors[method_factor], proposal)
                        crossings.append({'scene_source': scene_source, 'proposal_source': proposal_source,
                                          'factor': method_factor, 'selected': selected['candidate'].name,
                                          'target_mps': selected['candidate'].target_speed_mps, 'cost': selected['cost']})
            first = {'step': pa['step'], 'scene_left': pa['scene'], 'scene_right': pb['scene'],
                     'proposal_left_mps': pa['model_proposal_speed_mps'], 'proposal_right_mps': pb['model_proposal_speed_mps'],
                     'same_state_proposal_factor_crossings': crossings}
            if first_factor_effect is not None:
                break
        x, y = left['metric'], right['metric']
        pairs.append({'baseline': a, 'variant': b, 'changed_factor': changed,
                      'both_goal_time_difference_s': y['both_goals_time_s'] - x['both_goals_time_s'] if x['status'] == y['status'] == 'completed' else None,
                      'final_progress_difference_m': y['ego_progress_m'] - x['ego_progress_m'],
                      'first_different_target': first,
                      'first_same_state_factor_effect_on_baseline_trajectory': first_factor_effect})
    result = {'run_id': args.run.name, 'checks': {'status': 'passed', 'episodes': len(entries), 'frames': frames,
               'all_candidates_reconstructed': decisions, 'actual_polygon_pairs_recomputed': geometries,
               'single_factor_pairs': len(pairs), 'actual_control_readbacks': 'passed', 'goals_and_complete_safety_tail': 'passed',
               'bounded_cleanup_without_world_tick': 'passed'}, 'episodes': [v['metric'] for v in entries.values()], 'pairs': pairs,
              'analysis_script_sha256': sha(Path(__file__)), 'common_auditor_sha256': sha(BATCH / 'tools/common_method_audit.py'),
              'history_auditor_sha256': sha(ROOT / 'batches/B004_latency_20261030/tools/analyze_latency.py'), 'shapely_version': shapely.__version__}
    (args.out / 'factorial_comparison.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result['checks']))


if __name__ == '__main__':
    main()
