"""Validate the slow handoff and compare actual and same-state target effects."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import json
import sys


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parents[1]
    audit_path = args.audit_dir / 'handoff_audit.json'
    audit = read(audit_path)
    assert audit['checks']['status'] == 'passed' and audit['checks']['episodes'] == 3
    assert audit['run_id'] == args.run.name
    manifest = read(batch / 'records/receipts' / args.run.name / 'raw_manifest.json')
    for item in manifest:
        path = args.run / item['path']
        assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256']
    sys.path.insert(0, str(args.run / 'source'))
    from planning import Scene, choose
    from trajectory_game.response_rules import Participant, Observation
    from shapely.geometry import MultiPoint
    import shapely
    by_method = {}
    polygons_checked = 0
    for case in audit['cases']:
        folder = args.run / case['episode_id']
        rows, plans = lines(folder / 'steps.jsonl'), lines(folder / 'plans.jsonl')
        initial = read(folder / 'initial_state.json')
        for row in rows:
            polygons = [MultiPoint([(x, y) for x, y, z in row[role]['bounding_box_world_vertices_m']]).convex_hull
                        for role in ['ego', 'other']]
            assert abs(polygons[0].distance(polygons[1]) - row['footprint_clearance_m']) < 1e-6
            assert abs(polygons[0].intersection(polygons[1]).area - row['footprint_intersection_area_m2']) < 1e-6
            polygons_checked += 1
        changed = before_commit = before_cue = 0
        for plan in plans:
            scene = Scene(**plan['scene'])
            choices = [choose(scene, method, initial['protocol']['planning'], plan['model_proposal_speed_mps'])[0]
                       for method in ['response', 'response_unconditioned']]
            delta = abs(choices[0]['candidate'].target_speed_mps - choices[1]['candidate'].target_speed_mps) > 1e-8
            changed += delta
            before_commit += delta and plan['step'] * .05 < case['NPC_commit_s']
            before_cue += delta and plan['step'] * .05 < case['observable_commit_cue_s']
        metric = {k: case[k] for k in ['method', 'status', 'ego_goal_time_s', 'other_goal_time_s',
                                     'both_goal_time_s', 'NPC_commit_s', 'observable_commit_cue_s',
                                     'min_footprint_clearance_m', 'peak_footprint_intersection_area_m2']}
        metric.update(same_state_target_changes=changed, target_changes_before_commit=before_commit,
                      target_changes_before_cue=before_cue, frames=len(rows), plans=len(plans),
                      steps_sha256=sha(folder / 'steps.jsonl'), plans_sha256=sha(folder / 'plans.jsonl'))
        by_method[case['method']] = {'metric': metric, 'rows': rows, 'plans': plans, 'initial': initial,
                                     'handoff': case['handoff_state']}
    assert set(by_method) == {'cv', 'response', 'response_unconditioned'}
    reference = by_method['response']; step = reference['handoff']['step']
    for entry in by_method.values():
        for a, b in zip(reference['rows'][:step + 1], entry['rows'][:step + 1]):
            for role in ['ego', 'other']:
                assert a[role]['position_m'] == b[role]['position_m']
                assert a[role]['velocity_mps'] == b[role]['velocity_mps']
            if a['step'] < step:
                assert a['ego_control'] == b['ego_control'] and a['other_control'] == b['other_control']
    def query(plan, proposal):
        return [{'method': method, 'selected': selected['candidate'].name,
                 'target_mps': selected['candidate'].target_speed_mps}
                for method in ['response', 'response_unconditioned']
                for selected in [choose(Scene(**plan['scene']), method,
                                        reference['initial']['protocol']['planning'], proposal)[0]]]
    handoff_queries = []
    for source, entry in by_method.items():
        plan = entry['plans'][0]
        assert plan['step'] == step
        handoff_queries.append({'proposal_source': source, 'proposal_mps': plan['model_proposal_speed_mps'],
                                'choices': query(plan, plan['model_proposal_speed_mps'])})
    for proposal in [1.5, 3., 6.]:
        handoff_queries.append({'proposal_source': 'screening_grid', 'proposal_mps': proposal,
                                'choices': query(reference['plans'][0], proposal)})
    gate_checks = []
    for method, entry in by_method.items():
        initial = entry['initial']; first_plan = entry['plans'][0]
        settings = initial['npc_parameters']; protocol = initial['protocol']
        gate_step = round(settings['decision_start_s'] / .05)
        row = entry['rows'][gate_step]
        candidate = next(o['candidate'] for o in first_plan['options'] if o['candidate']['name'] == first_plan['selected'])
        dt = protocol['planning']['dt_s']; elapsed = (gate_step - step) * .05
        lower = int(elapsed / dt); fraction = elapsed / dt - lower
        nominal_s, nominal_v = [candidate['states'][lower][i] * (1 - fraction) +
                                candidate['states'][lower + 1][i] * fraction for i in [0, 1]]
        snapshot = row['executed_snapshot']
        def decide(s, v):
            participant = Participant(initial['family'], initial['condition'], first_plan['scene']['conflict_s_m'], settings)
            return asdict(participant.decide(Observation(row['time_s'], s, v, snapshot['other_s_m'],
                                                        snapshot['other_lateral_m'], snapshot['other_speed_mps'])))
        actual = decide(snapshot['ego_s_m'], snapshot['ego_speed_mps'])
        assert actual == row['npc_decision']
        gate_checks.append({'method': method, 'time_s': row['time_s'],
                            'first_selected_target_mps': candidate['target_speed_mps'],
                            'first_target_held_through_gate': all(abs(r['ego_target_speed_mps'] - candidate['target_speed_mps']) < 1e-8
                                                                 for r in entry['rows'][step:gate_step + 1]),
                            'nominal_candidate_ego_s_m': nominal_s, 'nominal_candidate_ego_speed_mps': nominal_v,
                            'actual_ego_s_m': snapshot['ego_s_m'], 'actual_ego_speed_mps': snapshot['ego_speed_mps'],
                            'nominal_NPC_decision': decide(nominal_s, nominal_v), 'actual_NPC_decision': actual})
    left, right = reference['plans'], by_method['response_unconditioned']['plans']
    first = None
    for a, b in zip(left, right):
        assert a['step'] == b['step']
        def target(plan):
            return next(o['candidate']['target_speed_mps'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])
        if abs(target(a) - target(b)) <= 1e-8:
            continue
        first = {'step': a['step'], 'scenes': {'response': a['scene'], 'response_unconditioned': b['scene']},
                 'crossed_choices': [{'scene_source': name, 'proposal_source': proposal_name,
                                      'proposal_mps': proposal_plan['model_proposal_speed_mps'],
                                      'choices': query(plan, proposal_plan['model_proposal_speed_mps'])}
                                     for name, plan in [('response', a), ('response_unconditioned', b)]
                                     for proposal_name, proposal_plan in [('response', a), ('response_unconditioned', b)]]}
        break
    result = {'status': 'passed', 'run_id': args.run.name, 'all_raw_files_verified': len(manifest),
              'polygon_pairs_recomputed': polygons_checked, 'shapely_version': shapely.__version__,
              'prefix_controls_states_and_handoff_exact_match': True,
              'handoff_executed_snapshot': reference['handoff']['executed_snapshot'],
              'episodes': [e['metric'] for e in by_method.values()], 'handoff_queries': handoff_queries,
              'decision_gate_candidate_and_actual_execution': gate_checks,
              'first_different_actual_target': first, 'audit_sha256': sha(audit_path),
              'analysis_script_sha256': sha(Path(__file__))}
    (args.audit_dir / 'slow_handoff_comparison.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: result[k] for k in ['status', 'all_raw_files_verified', 'polygon_pairs_recomputed',
                                           'prefix_controls_states_and_handoff_exact_match', 'handoff_executed_snapshot']}))


if __name__ == '__main__':
    main()
