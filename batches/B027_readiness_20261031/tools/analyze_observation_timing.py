"""Locate actual motion cues, replanning and closest approaches in the factorial run."""
import argparse
import hashlib
import json
import math
from pathlib import Path


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    args = parser.parse_args(); audit = read(args.audit); assert audit['status'] == 'passed'
    entries = []
    for case in audit['episodes']:
        folder = args.run/case['episode_id']; initial = read(folder/'initial_state.json')
        assert sha(folder/'steps.jsonl') == case['steps_sha256'] and sha(folder/'plans.jsonl') == case['plans_sha256']
        rows = [json.loads(x) for x in (folder/'steps.jsonl').read_text().splitlines()]
        plans = [json.loads(x) for x in (folder/'plans.jsonl').read_text().splitlines()]
        observed = [r for r in rows[140:] if 'executed_snapshot' in r]
        origin = observed[0]['executed_snapshot']['other_lateral_m']; origin_s = observed[0]['executed_snapshot']['other_s_m']; first = plans[0]
        def first_time(predicate):
            return next((r['time_s'] for r in observed if predicate(r)), None)
        initial_option = next(x for x in first['options'] if x['candidate']['name'] == first['selected'])
        changed = [plan for plan in plans[1:] if plan['selected'] != first['selected']]
        braking = next((plan for plan in plans if next(x['candidate']['target_speed_mps'] for x in plan['options'] if x['candidate']['name'] == plan['selected']) < .2), None)
        nearest = min(observed, key=lambda r: r['footprint_clearance_m'])
        entry = {'episode_id': case['episode_id'], 'variant': initial['initial_variant'], 'controller': case['post_handoff_controller'],
                 'method': case['method'], 'NPC_decision_commit_time_s': case['other_start_time_s'],
                 'first_lateral_displacement_over5cm_s': first_time(lambda r: abs(r['executed_snapshot']['other_lateral_m']-origin) > .05),
                 'first_lateral_displacement_over15cm_s': first_time(lambda r: abs(r['executed_snapshot']['other_lateral_m']-origin) > .15),
                 'first_lateral_speed_over0p2mps_s': first_time(lambda r: abs(r['executed_snapshot']['other_v_lateral_mps']) > .2),
                 'first_other_position_change_over15cm_s': first_time(lambda r: math.hypot(r['executed_snapshot']['other_s_m']-origin_s, r['executed_snapshot']['other_lateral_m']-origin) > .15),
                 'first_choice': first['selected'], 'first_target_mps': initial_option['candidate']['target_speed_mps'],
                 'first_changed_plan_time_s': changed[0]['step']*.05 if changed else None,
                 'first_changed_plan': changed[0] if changed else None,
                 'first_braking_plan_time_s': braking['step']*.05 if braking else None,
                 'first_braking_plan': braking,
                 'closest_approach': {'time_s': nearest['time_s'], 'clearance_m': nearest['footprint_clearance_m'],
                                      'ego_s_m': nearest['executed_snapshot']['ego_s_m'], 'ego_speed_mps': nearest['executed_snapshot']['ego_speed_mps'],
                                      'other_s_m': nearest['executed_snapshot']['other_s_m'], 'other_lateral_m': nearest['executed_snapshot']['other_lateral_m']},
                 'outcome': case['status'], 'both_goals_time_s': case['both_goals_time_s']}
        entries.append(entry)
    result = {'status': 'passed', 'audit_sha256': sha(args.audit), 'episodes': entries, 'source_sha256': sha(Path(__file__)),
              'cue_definition': 'Thresholds use measured 2D or lateral displacement since handoff, or measured lateral velocity.'}
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out/'observation_timing.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'episodes': len(entries), 'early_small_CV': [{k: x[k] for k in ['controller', 'NPC_decision_commit_time_s', 'first_other_position_change_over15cm_s', 'first_lateral_displacement_over15cm_s', 'first_lateral_speed_over0p2mps_s', 'first_braking_plan_time_s', 'closest_approach']} for x in entries if x['variant'] == 'early_small' and x['method'] == 'cv']}))


if __name__ == '__main__':
    main()
