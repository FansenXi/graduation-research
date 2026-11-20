"""Build grouped public-state response windows from the frozen corpus inventory."""
from collections import Counter
import hashlib
import argparse
import json
import math
from pathlib import Path
import sys
import numpy as np

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--protocol', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--manifest', type=Path, required=True); args = parser.parse_args()
    protocol_path = args.protocol; p = read(protocol_path); coverage_path = ROOT / p['coverage']
    assert sha(coverage_path) == p['coverage_sha256']; coverage = read(coverage_path)
    inputs = {r['run']: r['used_files'] for r in coverage['run_input_evidence']}; selected = []; exclusions = []
    families = ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']
    for entry in coverage['episodes_detail']:
        if entry['kind'] != 'single_rule_response' or entry['condition'] != 'responsive': continue
        seed = entry['seed']; split = None
        if seed in p['train_seeds']: split = 'train'
        elif seed in p['validation_seeds']: split = 'validation'
        elif seed == 29 and entry['run'] == 'response_paired36_v1': split = 'test'
        elif seed == 107 and entry['run'] == 'handoff_heldout_styles18_v1': split = 'test'
        elif seed == 97 and entry['run'] == 'slow_handoff_pilot3_v2': split = 'test'
        if split is None: continue
        folder = ROOT / entry['record_key']; run_key = folder.parent.relative_to(ROOT).as_posix(); evidence = inputs[run_key]
        initial_path = folder / 'initial_state.json'; summary_path = folder / 'summary.json'
        for path in [initial_path, summary_path]: assert sha(path) == evidence[path.relative_to(folder.parent).as_posix()]
        initial, summary = read(initial_path), read(summary_path)
        delay = summary.get('npc_observation_delay_s', initial['protocol'].get('npc_observation_delay_s', 0.))
        if delay != 0.:
            exclusions.append({'record_key': entry['record_key'], 'reason': 'nonzero_NPC_observation_delay', 'delay_s': delay}); continue
        assert entry['family'] in families and entry['normalized_motion_signature'] is not None
        selected.append({'entry': entry, 'split': split, 'initial': initial, 'summary': summary})
    selected.sort(key=lambda e: ({'test': 0, 'validation': 1, 'train': 2}[e['split']], e['entry']['record_key']))
    unique = {}; retained = []
    for record in selected:
        fingerprint = record['entry']['normalized_motion_signature']
        if fingerprint in unique:
            if record['split'] == 'test' and unique[fingerprint]['split'] == 'test':
                retained.append(record)
            else:
                exclusions.append({'record_key': record['entry']['record_key'], 'reason': 'duplicate_full_motion_trace', 'retained': unique[fingerprint]['entry']['record_key']})
        else: unique[fingerprint] = record; retained.append(record)
    policy = {split: {e['entry']['policy_parameter_group'] for e in retained if e['split'] == split} for split in ['train', 'validation', 'test']}
    assert not policy['train'] & (policy['validation'] | policy['test']) and not policy['validation'] & policy['test']
    histories = []; ego_futures = []; labels = []; phases = []; split_ids = []; episode_ids = []; anchor_steps = []; records = []
    split_names = ['train', 'validation', 'test']; input_evidence = []
    for episode_index, record in enumerate(retained):
        entry, initial, summary = record['entry'], record['initial'], record['summary']; folder = ROOT / entry['record_key']
        path = folder / 'steps.jsonl'; assert sha(path) == entry['trace_sha256']; rows = []
        origin = initial['route_start']; yaw = initial.get('road_yaw_deg', initial['ego']['rotation_deg'][2]); angle = math.radians(yaw); c, s = math.cos(angle), math.sin(angle)
        conflict = summary.get('conflict_s_m', initial['protocol'].get('merge_conflict_s_m' if entry['family'] == 'vehicle_merge' else 'conflict_s_m'))
        assert conflict is not None
        with path.open(encoding='utf-8') as stream:
            for line in stream:
                row = json.loads(line); states = row.get('actors') or {role: row.get(role) for role in ['ego', 'other']}
                if any(not isinstance(states.get(role), dict) for role in ['ego', 'other']):
                    rows.append(None); continue
                values = []
                for role in ['ego', 'other']:
                    state = states[role]; dx, dy = [state['position_m'][i] - origin[i] for i in range(2)]; vx, vy = state['velocity_mps'][:2]
                    values.append([dx*c+dy*s, -dx*s+dy*c, vx*c+vy*s, -vx*s+vy*c])
                decision = row.get('npc_decision') or row.get('NPC_decision') or {}
                rows.append({'state': values, 'time_s': row['time_s'], 'frame': row['frame'], 'phase': decision.get('mode'), 'contact': any(row.get('collisions', {}).values())})
        start_count = len(histories); censored = invalid = 0
        for anchor in range(20, len(rows), 10):
            if anchor+120 >= len(rows): censored += 1; continue
            observed = rows[anchor-20:anchor+121]
            if any(value is None for value in observed): invalid += 1; continue
            assert all(b['frame'] == a['frame']+1 and abs((b['time_s']-a['time_s'])-.05) < 1e-6 for a, b in zip(observed, observed[1:]))
            one_hot = [float(entry['family'] == family) for family in families]; history = list(one_hot)
            for offset in [-20, -16, -12, -8, -4, 0]:
                own, other = rows[anchor+offset]['state']; history.extend([own[0]-conflict, own[2], other[0]-conflict, other[1], other[2], other[3]])
            own_now, other_now = rows[anchor]['state']; future_ego = []; future_other = []
            for offset in range(4, 121, 4):
                own, other = rows[anchor+offset]['state']; future_ego.append([own[0]-own_now[0], own[2]]); future_other.append([other[0]-other_now[0], other[1]-other_now[1]])
            mode = rows[anchor]['phase']; moves_later = any(row['phase'] in ['merge', 'cross', 'hurry'] for row in rows[anchor+1:anchor+121])
            phase = 1 if mode in ['wait', 'approach'] and moves_later else 0 if mode in ['wait', 'approach'] else 2 if mode in ['merge', 'cross', 'hurry'] else 3
            histories.append(history); ego_futures.append(future_ego); labels.append(future_other); phases.append(phase)
            split_ids.append(split_names.index(record['split'])); episode_ids.append(episode_index); anchor_steps.append(anchor)
        records.append({'episode_index': episode_index, 'record_key': entry['record_key'], 'split': record['split'], 'family': entry['family'], 'seed': entry['seed'],
                        'status': entry['status'], 'policy_parameter_group': entry['policy_parameter_group'], 'motion_signature': entry['normalized_motion_signature'],
                        'windows': len(histories)-start_count, 'censored_future_anchors': censored, 'invalid_state_anchors': invalid,
                        'input_sha256': {'steps': sha(path), 'initial': sha(folder/'initial_state.json'), 'summary': sha(folder/'summary.json')}})
    arrays = {'history': np.asarray(histories, np.float32), 'ego_future': np.asarray(ego_futures, np.float32), 'other_future': np.asarray(labels, np.float32),
              'phase': np.asarray(phases, np.int64), 'split': np.asarray(split_ids, np.int64), 'episode': np.asarray(episode_ids, np.int64), 'anchor_step': np.asarray(anchor_steps, np.int64)}
    assert arrays['history'].shape == (len(histories), 39) and arrays['ego_future'].shape == arrays['other_future'].shape == (len(histories), 30, 2)
    assert all(np.isfinite(value).all() for value in arrays.values())
    split_counts = dict(Counter(split_names[value] for value in split_ids)); assert all(split_counts[name] >= p['minimum_windows_by_split'][name] for name in split_names)
    out = args.out.resolve(); assert out.is_relative_to(BATCH / 'work'); out.mkdir(parents=True, exist_ok=False); np.savez_compressed(out/'data.npz', **arrays)
    manifest = {'status': 'passed', 'protocol_sha256': sha(protocol_path), 'coverage_sha256': sha(coverage_path), 'builder_sha256': sha(Path(__file__)),
                'dataset_file': (out/'data.npz').relative_to(BATCH).as_posix(), 'dataset_sha256': sha(out/'data.npz'), 'arrays': {key: list(value.shape) for key, value in arrays.items()},
                'split_names': split_names, 'split_window_counts': split_counts, 'split_episode_counts': dict(Counter(record['split'] for record in records)),
                'phase_names': ['wait_without_start', 'wait_to_moving', 'moving', 'finished_or_other'], 'phase_counts': dict(Counter(phases)),
                'split_policy_groups': {key: sorted(value) for key, value in policy.items()}, 'episodes': records, 'exclusions': exclusions,
                'feature_fields': ['family_one_hot3', 'history6x(ego_s-conflict,ego_v_s,other_s-conflict,other_lateral,other_v_s,other_v_lateral)',
                                   'future_ego30x(progress_from_anchor,signed_speed)', 'query_time_s'],
                'target': 'Other longitudinal/lateral displacement from anchor at query time; future ego input masked after query.'}
    with args.manifest.open('x', encoding='utf-8') as file: file.write(json.dumps(manifest, indent=2, allow_nan=False)+'\n')
    print(json.dumps({'status': 'passed', 'split_windows': split_counts, 'split_episodes': manifest['split_episode_counts'], 'dataset_sha256': manifest['dataset_sha256'], 'exclusions': len(exclusions)}))


if __name__ == '__main__': main()
