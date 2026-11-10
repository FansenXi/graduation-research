"""Summarize audited method and private-style pairs without pooling their causes."""
from pathlib import Path
import argparse
import hashlib
import itertools
import json
import math
import sys

BATCH = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def difference(a, b):
    return None if a is None or b is None else a - b


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    args = parser.parse_args()
    from shapely.geometry import MultiPoint
    import shapely
    audit_path = args.audit_dir / 'handoff_audit.json'
    audit = read(audit_path)
    assert audit['run_id'] == args.run.name and audit['checks']['status'] == 'passed'
    assert read(args.run / 'status.json')['stage'] == 'passed'
    protocol = read(args.run / 'config.json')['baseline_protocol']
    assert protocol['expected_episodes'] == 18 and audit['checks']['episodes'] == 18
    assert protocol['methods'] == ['cv', 'response', 'response_unconditioned']
    assert [v['id'] for v in protocol['initial_variants']] == ['short_gap', 'long_gap']
    receipt_path = BATCH / 'records/receipts' / args.run.name / 'raw_manifest.json'
    manifest = read(receipt_path)
    for item in manifest:
        path = args.run / item['path']
        assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256']
    sys.path.insert(0, str(args.run / 'source'))
    from planning import Scene, choose
    cases = []
    groups = {}
    traces = {}
    polygon_pairs = 0
    maximum_geometry_error = 0.
    for proof in audit['cases']:
        folder = args.run / proof['episode_id']
        summary = read(folder / 'summary.json')
        initial = read(folder / 'initial_state.json')
        effective = initial['protocol']
        trace = []
        for line in (folder / 'steps.jsonl').read_text('utf-8').splitlines():
            row = json.loads(line)
            polygons = [MultiPoint([(x, y) for x, y, z in row[role]['bounding_box_world_vertices_m']]).convex_hull for role in ['ego', 'other']]
            assert all(p.area > 1e-9 for p in polygons)
            measurements = [float(polygons[0].distance(polygons[1])), float(polygons[0].intersection(polygons[1]).area)]
            errors = [abs(a - b) for a, b in zip(measurements, [row['footprint_clearance_m'], row['footprint_intersection_area_m2']])]
            maximum_geometry_error = max(maximum_geometry_error, *errors)
            assert max(errors) < 1e-6
            polygon_pairs += 1
            trace.append({'time_s': row['time_s'], 'ego_position': row['ego']['position_m'],
                          'NPC_position': row['other']['position_m'], 'NPC_velocity': row['other']['velocity_mps'],
                          'ego_control': row['ego_control']})
        changed = early = predecision = 0
        for line in (folder / 'plans.jsonl').read_text('utf-8').splitlines():
            plan = json.loads(line)
            scene = Scene(**plan['scene'])
            conditioned, _ = choose(scene, 'response', effective['planning'], plan['model_proposal_speed_mps'])
            unconditioned, _ = choose(scene, 'response_unconditioned', effective['planning'], plan['model_proposal_speed_mps'])
            changes_target = abs(conditioned['candidate'].target_speed_mps - unconditioned['candidate'].target_speed_mps) > 1e-8
            time_s = plan['step'] * .05
            changed += changes_target
            early += changes_target and (proof['observable_commit_cue_s'] is None or time_s < proof['observable_commit_cue_s'])
            predecision += changes_target and (proof['NPC_commit_s'] is None or time_s < proof['NPC_commit_s'])
        entry = {k: summary[k] for k in ['episode_id', 'family', 'seed', 'initial_variant', 'method', 'status', 'collision',
                 'ego_goal_time_s', 'other_goal_time_s', 'other_start_time_s', 'both_goals_time_s',
                 'ego_progress_m', 'min_footprint_clearance_m', 'peak_footprint_intersection_area_m2', 'plan_count']}
        entry.update(same_state_conditioning_target_changes=changed, target_changes_before_observable_cue=early,
                     target_changes_before_actual_NPC_commit=predecision,
                     candidate_dependent_plans_before_observable_cue=proof['candidate_dependent_plans_before_observable_cue'],
                     private_settings=initial['npc_parameters'], steps_sha256=sha(folder / 'steps.jsonl'))
        key = (entry['family'], entry['initial_variant'], entry['method'])
        assert key not in groups
        groups[key] = entry
        traces[key] = trace
        cases.append(entry)
    methods = []
    for family, style in itertools.product(protocol['families'], ['short_gap', 'long_gap']):
        cv, r, u = [groups[(family, style, m)] for m in protocol['methods']]
        methods.append({'family': family, 'style': style,
                        'all_goal_times_s': {e['method']: e['both_goals_time_s'] for e in [cv, r, u]},
                        'response_minus_cv_s': difference(r['both_goals_time_s'], cv['both_goals_time_s']),
                        'response_minus_unconditioned_s': difference(r['both_goals_time_s'], u['both_goals_time_s']),
                        'response_minus_unconditioned_NPC_start_s': difference(r['other_start_time_s'], u['other_start_time_s'])})
    styles = []
    for family, method in itertools.product(protocol['families'], protocol['methods']):
        short, long = [groups[(family, s, method)] for s in ['short_gap', 'long_gap']]
        changed_fields = {k: [short['private_settings'][k], long['private_settings'][k]] for k in short['private_settings']
                          if short['private_settings'][k] != long['private_settings'][k]}
        assert set(changed_fields) == {'time_margin_s', 'merge_time_s'}
        ta, tb = [traces[(family, s, method)] for s in ['short_gap', 'long_gap']]
        common_frames = list(zip(ta, tb))
        assert all(a['time_s'] == b['time_s'] for a, b in common_frames)
        position_errors = [math.dist(a['NPC_position'], b['NPC_position']) for a, b in common_frames]
        velocity_errors = [math.dist(a['NPC_velocity'], b['NPC_velocity']) for a, b in common_frames]
        first_NPC = next((a['time_s'] for (a, b), error in zip(common_frames, position_errors) if error > 1e-4), None)
        first_ego = next((a['time_s'] for a, b in common_frames if math.dist(a['ego_position'], b['ego_position']) > 1e-4), None)
        first_command = next((a['time_s'] for a, b in common_frames if any(abs(a['ego_control'][k] - b['ego_control'][k]) > 1e-6 for k in a['ego_control'])), None)
        styles.append({'family': family, 'method': method, 'changed_private_fields': changed_fields,
                       'common_frames': len(common_frames), 'NPC_position_RMSE_m': math.sqrt(sum(v*v for v in position_errors) / len(position_errors)),
                       'NPC_velocity_RMSE_mps': math.sqrt(sum(v*v for v in velocity_errors) / len(velocity_errors)),
                       'first_NPC_position_difference_s': first_NPC, 'first_ego_position_difference_s': first_ego,
                       'first_ego_command_difference_s': first_command,
                       'long_minus_short_NPC_start_s': difference(long['other_start_time_s'], short['other_start_time_s']),
                       'long_minus_short_NPC_goal_s': difference(long['other_goal_time_s'], short['other_goal_time_s']),
                       'long_minus_short_ego_goal_s': difference(long['ego_goal_time_s'], short['ego_goal_time_s']),
                       'long_minus_short_both_goals_s': difference(long['both_goals_time_s'], short['both_goals_time_s'])})
    result = {'run_id': args.run.name, 'checks': {'status': 'passed', 'episodes': len(cases),
              'all_raw_files_verified': len(manifest), 'method_groups': len(methods), 'private_style_pairs': len(styles),
              'completed_episodes': sum(c['status'] == 'completed' for c in cases), 'collision_episodes': sum(c['collision'] for c in cases)},
              'cases': cases, 'method_comparisons': methods, 'style_comparisons': styles,
              'style_definition': 'Vehicle acceptance margin and merge duration change together; crossing actors use the margin field.',
              'handoff_audit_sha256': sha(audit_path), 'raw_manifest_sha256': sha(receipt_path),
              'geometry_verification': {'actual_polygon_pairs': polygon_pairs, 'maximum_error_m_or_m2': maximum_geometry_error,
                                        'shapely_version': shapely.__version__, 'GEOS': shapely.geos_version_string},
              'frozen_planning_sha256': sha(args.run / 'source/planning.py'), 'analysis_script_sha256': sha(Path(__file__))}
    (args.audit_dir / 'heldout_comparison.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result['checks']))


if __name__ == '__main__':
    main()
