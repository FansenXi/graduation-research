"""Verify the N08 case catalog against the local archived evidence."""
import argparse
import hashlib
import json
import math
from pathlib import Path

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
PEDESTRIAN = ROOT / 'batches/B052_n07_temporal_holdout_20261103'
MERGE = ROOT / 'batches/B034_independent_response_20261031'
MERGE_VALUE = ROOT / 'batches/B038_action_value_20261101'
BICYCLE = ROOT / 'batches/B039_stochastic_vru_20261102'
PEER = ROOT / 'batches/B011_peer_20261031'


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def command(row, actor):
    return next(c for c in row['issued_commands'] if c['actor_id'] == actor)


def crossing_evidence(thresholds):
    acceptance = load(PEDESTRIAN / 'results/acceptance.json')
    assert acceptance['status'] == 'passed'
    cases = {case['name']: case for case in acceptance['cases']}
    pairs = {(pair['policy'], pair['seed']): pair for pair in acceptance['pairs']}
    positive = pairs['belief', 7301]
    negative = pairs['rule', 9203]
    assert positive['first_ego_command_difference_frame'] == 63
    assert positive['first_yield_command_difference_frame'] == 63
    assert negative['first_ego_command_difference_frame'] is None
    assert negative['observed_yield_frames'] == 0
    assert pairs['belief', 9203]['first_ego_command_difference_frame'] == 82
    run = 'n07_temporal_holdout_v3'
    manifest = {item['path']: item for item in load(PEDESTRIAN / f'records/receipts/{run}/raw_manifest.json')}
    raw_hashes = {}

    def trace(case_name):
        relative = f'core/{case_name}/{case_name}/steps.jsonl'
        path = PEDESTRIAN / f'records/raw/{run}' / relative
        actual_digest = digest(path)
        assert path.stat().st_size == manifest[relative]['bytes']
        assert actual_digest == manifest[relative]['sha256']
        raw_hashes[case_name] = actual_digest
        with path.open(encoding='utf-8') as stream:
            rows = [json.loads(line) for line in stream]
        assert len(rows) == cases[case_name]['frames']
        assert all(r['world_frame']['frame'] == i for i, r in enumerate(rows))
        assert not cases[case_name]['contact_events']
        return rows

    names = ('belief_hold_s7301', 'belief_reactive_s7301')
    hold, reactive = [trace(case) for case in names]
    frame = positive['first_ego_command_difference_frame']
    assert all(a['world_frame']['actors'] == b['world_frame']['actors']
               for a, b in zip(hold[:frame+1], reactive[:frame+1]))
    assert all(command(a, 'ego')['control_values'] == command(b, 'ego')['control_values']
               for a, b in zip(hold[:frame], reactive[:frame]))
    for rows in (hold, reactive):
        issued = command(rows[frame], 'ego')
        readback = rows[frame+1]['world_frame']['feedback']['ego']
        assert issued['apply_frame'] == frame+1 and readback['applied_command_id'] == issued['command_id']
        assert abs(issued['control_values']['throttle']-readback['control_readback']['throttle']) <= thresholds['prefix_control_abs']
    first_response = next(i for i, (a, b) in enumerate(zip(hold, reactive))
                          if math.dist(a['world_frame']['actors']['ped_01']['position_sl_m'],
                                       b['world_frame']['actors']['ped_01']['position_sl_m'])
                          > thresholds['npc_position_change_m'])
    assert first_response > frame + 1
    assert [cases[name]['outcome'] for name in names] == ['complete', 'timeout']
    tail = 0
    for row in reversed(reactive[:-1]):
        actors = row['world_frame']['actors'].values()
        if (row['plans']['ped_01']['phase'] != 'DWELL'
                or row['ego_evidence'].get('ego', {}).get('reason') != 'occupied_crossing'
                or any(math.hypot(*actor['velocity_sl_m']) > thresholds['joint_stationary_speed_mps']
                       for actor in actors)):
            break
        tail += 1
    assert tail >= thresholds['joint_stationary_frames']
    return {
        'run': run, 'cases': list(names), 'steps_sha256': raw_hashes,
        'first_ego_control_frame': frame, 'first_applied_ego_control_frame': frame+1,
        'first_pedestrian_position_difference_over_threshold_frame': first_response,
        'last_joint_wait_frames': tail,
        'pedestrian_blocked_frame': cases[names[1]]['first_blocked_frame'],
        'pedestrian_replans': cases[names[1]]['blocked_replans'],
        'outcomes': [cases[name]['outcome'] for name in names],
        'inactive_trigger_negative_control': negative,
    }


def merge_evidence():
    comparison = load(MERGE / 'results/response6_comparison_v1/independent_comparison.json')
    physical = load(MERGE / 'results/response6_audit_v2/independent_game_audit.json')
    modes = load(MERGE / 'results/merge_modes_v1/merge_modes.json')
    ranking = load(MERGE_VALUE / 'results/action24_value_v1/action_values.json')
    assert {d['status'] for d in (comparison, physical, modes, ranking)} == {'passed'}
    assert comparison['audit_sha256'] == digest(MERGE / 'results/response6_audit_v2/independent_game_audit.json')
    mode_by_case = {case['episode_id']: case['mode_when_aligned'] for case in modes['cases']}
    results = []
    for pair in comparison['paired_comparisons']:
        assert pair['first_target_difference']['left_target_mps'] == 1.5
        assert pair['first_target_difference']['right_target_mps'] == 0
        assert all(value == 0 for key, value in pair['prefix'].items() if key.startswith('maximum_'))
        response = pair['response']
        assert response['interval_start_s'] < response['first_NPC_position_difference_s'] <= response['interval_end_s']
        results.append({
            'variant': pair['variant'], 'seed': pair['seed'],
            'cases': [pair['left_episode'], pair['right_episode']],
            'first_target_difference_s': pair['first_target_difference']['time_s'],
            'first_npc_position_difference_s': response['first_NPC_position_difference_s'],
            'max_pre_risk_npc_position_difference_m': response['maximum_NPC_position_difference_m'],
            'start_time_stop_minus_hold_s': round(pair['right_minus_left']['NPC_start_time_s'], 2),
            'order_after_alignment': [mode_by_case[pair[arm+'_episode']] for arm in ('left', 'right')],
            'outcomes': pair['statuses'],
        })
    by_variant = {item['variant']: item for item in results}
    assert by_variant['approach6']['order_after_alignment'] == ['NPC_behind', 'NPC_ahead']
    assert by_variant['approach7']['order_after_alignment'] == ['NPC_behind', 'NPC_ahead']
    assert by_variant['approach8']['order_after_alignment'] == ['NPC_behind', 'NPC_behind']
    assert [by_variant[f'approach{i}']['start_time_stop_minus_hold_s'] for i in (6, 7, 8)] == [-6.35, -4.90, 2.4]
    assert len(ranking['groups']) == 6
    assert all(g['pareto_actions_on_two_goal_times'] == ['action_fast'] for g in ranking['groups'])
    return {'paired': results, 'fast_action_dominates_two_goal_times_groups': len(ranking['groups'])}


def bicycle_evidence(thresholds):
    audit = load(BICYCLE / 'results/response24_audit_v1/VRU_audit.json')
    assert audit['status'] == 'passed'
    pairs = [pair for pair in audit['pairs'] if pair['family'] == 'bicycle_cross']
    assert len(pairs) == 6
    assert all(p['prefix_maximum_position_difference_m'] == p['prefix_maximum_velocity_difference_mps'] == 0 for p in pairs)
    near = [p for p in pairs if p['variant'] == 'near']
    far = [p for p in pairs if p['variant'] == 'far']
    assert all(p['statuses'] == ['completed', 'completed'] for p in near)
    assert all(p['statuses'] == ['overlap', 'completed'] for p in far)
    early_no_response = [p['seed'] for p in far if p['maximum_pre_risk_NPC_position_difference_m'] <= thresholds['npc_position_change_m']]
    assert early_no_response == [371, 572]
    return {'near': near, 'far': far, 'risk_differs_without_prerisk_motion_change_seeds': early_no_response}


def peer_evidence():
    audit = load(PEER / 'results/peer4/peer_response_audit.json')
    assert audit['checks']['status'] == 'passed'
    assert audit['physical_audit_sha256'] == digest(PEER / 'results/peer4/mixed_response_audit.json')
    observations = []
    for pair in audit['pairs']:
        witness = pair['causal_witness']
        assert pair['same_ego_target_schedule'] == 'passed'
        assert witness['only_replaced_actor'] == 'merger' and witness['ego_and_crosser_match']
        assert witness['original_decision']['mode'] == 'wait'
        assert witness['swap_reproduces_actual_action_difference']
        observations.append({
            'seed': pair['seed'], 'first_crosser_action_difference_s': pair['first_crosser_action_difference_s'],
            'crosser_start_time_late_minus_early_merger_gate_s': round(pair['late_minus_early_NPC_start_s']['crosser'], 2),
        })
    assert len(observations) == 2
    return observations


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    catalog = load(BATCH / 'configs/scene_cards.json')
    assert catalog['physics_dt_s'] == 0.05 and catalog['command_application_lag_frames'] == 1
    scenarios = catalog['scenarios']
    assert len({s['id'] for s in scenarios}) == len(scenarios) == 4
    assert [len(s['actors']) for s in scenarios] == [2, 2, 2, 3]
    sources = {}
    for card in scenarios:
        targets = card['targets_mps']
        assert set(targets) == set(catalog['actions'])
        assert targets['hold'] > targets['slow'] > targets['stop'] == 0
        ends = [segment['until_frame'] for segment in card['fixed_approach']]
        assert ends == sorted(set(ends)) and ends[0] > 0
        assert card.get('intervention_frames', catalog['card_defaults']['intervention_frames']) > 0
        source_path = ROOT / card['source_config']
        assert load(source_path)
        sources[card['source_config']] = digest(source_path)
    result = {
        'status': 'passed', 'new_carla_runs': 0, 'validated_cards': [card['id'] for card in scenarios],
        'source_config_sha256': sources,
        'pedestrian': crossing_evidence(catalog['thresholds']),
        'merge': merge_evidence(),
        'bicycle': bicycle_evidence(catalog['thresholds']),
        'three_actor_peer_reference': peer_evidence(),
    }
    output = json.dumps(result, indent=2)+'\n'
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(output, encoding='utf-8')
    else:
        print(output, end='')


if __name__ == '__main__':
    main()
