"""Trace stationary-lead completion, geometric overlap and low-speed choices."""
from pathlib import Path
import argparse
import hashlib
import json


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def describe(option):
    candidate, cost = option['candidate'], option['cost']
    return {'name': candidate['name'], 'target_speed_mps': candidate['target_speed_mps'],
            'predicted_end_s_m': candidate['states'][-1][0],
            'predicted_end_speed_mps': candidate['states'][-1][1],
            'cost': cost}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    audit = read(args.audit)
    assert audit['checks']['status'] == 'passed' and audit['run_id'] == args.run.name
    episodes = []
    for metric in audit['episodes']:
        folder = args.run / metric['episode_id']
        assert sha(folder / 'steps.jsonl') == metric['steps_sha256']
        assert sha(folder / 'plans.jsonl') == metric['plans_sha256']
        rows, plans = lines(folder / 'steps.jsonl'), lines(folder / 'plans.jsonl')
        initial = read(folder / 'initial_state.json')
        protocol = initial['protocol']
        goal = protocol['ego_goal_s_m']
        overlaps = [row for row in rows if row['footprint_intersection_area_m2'] > 0]
        first_overlap = None
        if overlaps:
            row = overlaps[0]
            first_overlap = {key: row[key] for key in ['step', 'time_s', 'ego_progress_m',
                             'other_progress_m', 'footprint_clearance_m', 'footprint_intersection_area_m2',
                             'ego_control', 'ego_control_at_frame', 'collisions']}
        tail = [row for row in rows if row['time_s'] >= rows[-1]['time_s'] - 4.]
        low = [row for row in tail if 0 < row['ego_target_speed_mps'] < .1]
        final = plans[-1]
        selected = next(o for o in final['options'] if o['candidate']['name'] == final['selected'])
        reaching = [o for o in final['options'] if o['candidate']['states'][-1][0] >= goal]
        best_reaching = min(reaching, key=lambda o: o['cost']['total']) if reaching else None
        final_summary = {'step': final['step'], 'scene': final['scene'], 'selected': describe(selected),
                         'candidate_count': len(final['options']),
                         'goal_reaching_candidates': len(reaching),
                         'best_goal_reaching': describe(best_reaching) if best_reaching else None,
                         'cost_gap_to_best_goal_reaching': best_reaching['cost']['total'] - selected['cost']['total'] if best_reaching else None}
        episodes.append({'factor': metric['factor'], 'status': metric['status'],
                         'ego_goal_time_s': metric['ego_goal_time_s'],
                         'final_progress_m': metric['ego_progress_m'],
                         'remaining_to_goal_m': max(0., goal - metric['ego_progress_m']),
                         'collision_event_detected': metric['collision'],
                         'maximum_overlap_area_m2': metric['peak_footprint_intersection_area_m2'],
                         'overlap_frames': len(overlaps), 'first_overlap': first_overlap,
                         'braking_selected_plans': metric['braking_selected_plans'],
                         'last_four_seconds': {'frames': len(tail), 'positive_target_below_0_1_mps_frames': len(low),
                             'net_progress_m': tail[-1]['ego_progress_m'] - tail[0]['ego_progress_m'],
                             'first_time_s': tail[0]['time_s'], 'last_time_s': tail[-1]['time_s']},
                         'final_plan': final_summary})
    pairs = []
    for pair in audit['pairs']:
        first = pair['first_different_target']
        grouped = {}
        for row in first['same_state_proposal_factor_crossings'] if first else []:
            grouped.setdefault((row['scene_source'], row['proposal_source']), []).append(row['target_mps'])
        witness = pair['first_same_state_factor_effect_on_baseline_trajectory']
        pairs.append({'baseline': pair['baseline'], 'variant': pair['variant'],
                      'first_actual_target_difference_step': first['step'] if first else None,
                      'first_difference_fixed_scene_proposal_factor_changes': sum(abs(v[0] - v[1]) > 1e-8 for v in grouped.values()),
                      'first_factor_sensitive_baseline_step': witness['step'] if witness else None,
                      'first_factor_sensitive_baseline_choices':
                          [{k: c[k] for k in ['factor', 'selected', 'target_mps']} for c in witness['same_state_factor_choices']] if witness else []})
    result = {'status': 'passed', 'run_id': args.run.name, 'audit_sha256': sha(args.audit),
              'analysis_script_sha256': sha(Path(__file__)), 'episodes': episodes, 'paired_witnesses': pairs}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'episodes': len(episodes), 'goal_completed': sum(e['status'] == 'completed' for e in episodes),
                      'geometric_overlap_episodes': sum(e['overlap_frames'] > 0 for e in episodes),
                      'factor_sensitive_pairs': sum(p['first_factor_sensitive_baseline_step'] is not None for p in pairs)}))


if __name__ == '__main__':
    main()
