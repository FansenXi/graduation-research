"""Inventory verified local trajectories, policy diversity and paired action support."""
import argparse
import ast
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def signature(value): return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def actors(row):
    if isinstance(row.get('actors'), dict): return {role: state for role, state in row['actors'].items() if isinstance(state, dict)}
    found = {role: row[role] for role in ['ego', 'other'] if isinstance(row.get(role), dict) and 'position_m' in row[role]}
    if not found and isinstance(row.get('state'), dict) and 'position_m' in row['state']: found['ego'] = row['state']
    return found


def normalized_states(row, origin, yaw):
    angle = math.radians(yaw); c, s = math.cos(angle), math.sin(angle); result = {}
    for role, state in actors(row).items():
        if not all(k in state for k in ['position_m', 'velocity_mps']): continue
        x, y = [state['position_m'][i] - origin[i] for i in range(2)]; vx, vy = state['velocity_mps'][:2]
        result[role] = [round(x*c + y*s, 4), round(-x*s + y*c, 4), round(vx*c + vy*s, 4), round(-vx*s + vy*c, 4)]
    return result


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--out', type=Path, required=True); args = parser.parse_args(); args.out.mkdir(exist_ok=False)
    protocol_path = BATCH / 'configs/corpus39.json'; protocol = read(protocol_path)
    episodes = []; run_records = []; policy_groups = defaultdict(list); motion_groups = defaultdict(list); intervention_groups = defaultdict(list)
    used_count = frames_total = 0
    for descriptor in protocol['runs']:
        run = ROOT / descriptor['path']; manifest_path = ROOT / descriptor['manifest']; assert sha(manifest_path) == descriptor['manifest_sha256']
        manifest = {item['path']: item for item in read(manifest_path)}; used = {}
        def source(path):
            nonlocal used_count
            relative = path.relative_to(run).as_posix(); assert relative in manifest
            item = manifest[relative]; digest = sha(path)
            assert path.stat().st_size == item['bytes'] and digest == item['sha256'], str(path)
            used[relative] = digest; used_count += 1; return path
        assert read(source(run / 'status.json'))['stage'] == 'passed'
        pilot = read(source(run / 'pilot_summary.json')); cfg = read(source(run / 'config.json')); frozen = read(source(run / 'source_sha256.json'))
        implementations = {}
        for name, digest in frozen.items():
            if name.endswith('response_rules.py') or name.endswith('mixed_rules.py'):
                path = source(run / 'source' / name); assert sha(path) == digest; tree = ast.parse(path.read_text('utf-8'))
                found = [node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'Participant']
                if found: implementations['Participant_AST'] = signature(ast.dump(found[0], include_attributes=False))
                elif name.endswith('mixed_rules.py'): implementations['mixed_rule_module_AST'] = signature(ast.dump(tree, include_attributes=False))
        assert pilot['completed'] == len(pilot['episodes']) == pilot['expected']
        for summary in pilot['episodes']:
            folder = run / summary['episode_id']; saved = read(source(folder / 'summary.json')); assert saved == summary
            initial_path = folder / 'initial_state.json'; initial = read(source(initial_path)) if initial_path.exists() else {}
            trace_path = next((folder / name for name in ['steps.jsonl', 'frames.jsonl'] if (folder / name).is_file()), None)
            initial_actors = initial.get('actors') or {role: initial[role] for role in ['ego', 'other'] if role in initial}
            initial_actors = {role: state for role, state in initial_actors.items() if isinstance(state, dict)}
            yaw = initial.get('road_yaw_deg', initial_actors.get('ego', {}).get('rotation_deg', [0., 0., 0.])[2])
            origin = initial.get('route_start', [0., 0.]); origin = origin[:2]
            family = summary.get('family') or initial.get('family')
            if family is None and summary.get('mode') == 'planning': family = summary['crossing_kind'] + '_cross'
            private = initial.get('npc_parameters') or initial.get('private_NPC_settings') or summary.get('npc_parameters') or summary.get('private_NPC_settings')
            kind = 'unclassified'
            if 'controller' in summary or summary.get('mode') == 'calibration' or run.parents[2].name.startswith(('B010_', 'B012_')): kind = 'calibration'
            elif private and family in ['vehicle_merge', 'pedestrian_cross', 'bicycle_cross']: kind = 'single_rule_response'
            elif private and ('mix' in (family or '') or 'private_NPC_settings' in initial): kind = 'multiple_rule_response'
            elif run.parents[2].name.startswith('B000_'): kind = 'raw_model_baseline_or_geometry'
            policy_id = signature({'family': family, 'condition': summary.get('condition'), 'private_parameters': private,
                                   'implementations': implementations}) if private else None
            geometry_context = {key: initial.get('protocol', {}).get(key) for key in ['conflict_s_m', 'merge_conflict_s_m', 'crosser_s_m', 'other_goal_s_m', 'crosser_goal_y_m']}
            branch_id = signature({'policy_id': policy_id, 'initial_positions': {role: [round(v-origin[i], 3) for i, v in enumerate(state['position_m'][:2])] for role, state in initial_actors.items() if 'position_m' in state}, 'geometry': geometry_context})
            record = {'run': run.name, 'batch': run.parents[2].name, 'episode_id': summary['episode_id'], 'kind': kind, 'family': family,
                      'condition': summary.get('condition'), 'seed': summary.get('seed'), 'method': summary.get('method'), 'scripted_action': summary.get('action'),
                      'status': summary['status'], 'policy_parameter_group': policy_id, 'policy_implementations': implementations,
                      'NPC_start_time_s': summary.get('other_start_time_s'), 'frames': 0, 'normalized_motion_signature': None,
                      'learning_anchors': 0, 'precommit_positive_anchors': 0, 'precommit_negative_anchors': 0,
                      'commit_event_observed': False, 'trace_available': trace_path is not None}
            compact = []; modes = []; targets = []; all_states = True; first_timestamp = None; timestamp_source = None
            if trace_path is not None:
                source(trace_path)
                with trace_path.open(encoding='utf-8') as file:
                    for line in file:
                        row = json.loads(line); normalized = normalized_states(row, origin, yaw); all_states &= bool(normalized)
                        clock_key = 'time_s' if 'time_s' in row else 'simulation_time_s'
                        value = row[clock_key]
                        if first_timestamp is None: first_timestamp = value; timestamp_source = clock_key
                        compact.append([round(value-first_timestamp, 6), normalized]); targets.append(row.get('ego_target_speed_mps'))
                        decision = row.get('npc_decision') or row.get('NPC_decision')
                        modes.append(decision.get('mode') if isinstance(decision, dict) else None)
                record['frames'] = len(compact); frames_total += len(compact)
                record['timestamp_source'] = timestamp_source
                if all_states and compact: record['normalized_motion_signature'] = signature(compact)
                if kind == 'single_rule_response':
                    h = protocol['history_frames']; future = protocol['future_frames']; stride = protocol['anchor_stride_frames']
                    for anchor in range(h, len(compact) - future, stride):
                        window = compact[anchor-h:anchor+future+1]
                        valid = all(bool(states) and 'ego' in states for _, states in window)
                        valid &= all(abs((b[0]-a[0])-.05) < 1e-6 for a, b in zip(window, window[1:]))
                        if not valid: continue
                        record['learning_anchors'] += 1
                        if modes[anchor] in ['wait', 'approach']:
                            begins = any(mode in ['merge', 'cross', 'hurry'] for mode in modes[anchor+1:anchor+future+1])
                            record['precommit_positive_anchors' if begins else 'precommit_negative_anchors'] += 1
                    record['commit_event_observed'] = any(mode in ['merge', 'cross', 'hurry'] for mode in modes)
                record['trace_sha256'] = used[trace_path.relative_to(run).as_posix()]
            key = descriptor['path'] + '/' + summary['episode_id']; record['record_key'] = key; episodes.append(record)
            if policy_id: policy_groups[policy_id].append(key)
            if record['normalized_motion_signature']: motion_groups[record['normalized_motion_signature']].append(key)
            if summary.get('action') is not None:
                intervention_groups[branch_id].append({'record_key': key, 'action': summary['action'], 'condition': summary.get('condition'),
                                                       'family': family, 'seed': summary.get('seed'), 'motion_signature': record['normalized_motion_signature'],
                                                       'NPC_start_time_s': summary.get('other_start_time_s'), 'compact': compact, 'targets': targets})
        run_records.append({'run': descriptor['path'], 'source_manifest_sha256': sha(manifest_path), 'used_files': used, 'episode_count': len(pilot['episodes'])})
    branches = []
    for group, members in intervention_groups.items():
        unique = {}
        for member in members: unique.setdefault((member['action'], member['motion_signature']), member)
        representatives = {}
        for member in unique.values(): representatives.setdefault(member['action'], member)
        if len(representatives) < 2: continue
        selected = list(representatives.values()); witnesses = []
        for a_index in range(len(selected)):
            for b_index in range(a_index+1, len(selected)):
                a, b = selected[a_index], selected[b_index]
                first = next((i for i, (left, right) in enumerate(zip(a['targets'], b['targets'])) if left != right), None)
                common = None
                if first is not None:
                    left, right = a['compact'][first][1], b['compact'][first][1]
                    common = set(left) == set(right) and all(max(abs(u-v) for u, v in zip(left[role], right[role])) <= .001 for role in left)
                witnesses.append({'left': a['record_key'], 'right': b['record_key'], 'first_target_difference_step': first,
                                  'common_state_at_first_target_difference_within_1mm_and_1mmps': common,
                                  'NPC_start_times_s': [a['NPC_start_time_s'], b['NPC_start_time_s']]})
        branches.append({'group': group, 'family': selected[0]['family'], 'condition': selected[0]['condition'],
                         'raw_episodes': len(members), 'distinct_action_motion_pairs': len(unique), 'actions': sorted(representatives), 'witnesses': witnesses})
    duplicates = [{'motion_signature': key, 'records': value} for key, value in motion_groups.items() if len(value) > 1]
    rule_classes = Counter(e['policy_implementations'].get('Participant_AST') for e in episodes if e['kind'] == 'single_rule_response')
    reactive = [e for e in episodes if e['kind'] == 'single_rule_response']
    result = {'status': 'passed', 'scope': protocol['scope'], 'runs': len(run_records), 'episodes': len(episodes), 'frames_read': frames_total,
              'input_files_verified': used_count, 'episode_kinds': dict(Counter(e['kind'] for e in episodes)),
              'episode_statuses': dict(Counter(e['status'] for e in episodes)), 'single_response_families': dict(Counter(e['family'] for e in reactive)),
              'single_response_Participant_AST_groups': {str(k): v for k, v in rule_classes.items()},
              'single_response_policy_parameter_groups': len({e['policy_parameter_group'] for e in reactive}),
              'distinct_normalized_full_motion_traces': len(motion_groups), 'duplicate_full_motion_groups': duplicates,
              'duplicate_motion_episode_surplus': sum(len(group['records']) - 1 for group in duplicates),
              'learning_anchors': sum(e['learning_anchors'] for e in reactive),
              'precommit_positive_anchors': sum(e['precommit_positive_anchors'] for e in reactive),
              'precommit_negative_anchors': sum(e['precommit_negative_anchors'] for e in reactive),
              'episodes_with_commit_events': sum(e['commit_event_observed'] for e in reactive),
              'paired_scripted_action_groups': branches, 'episodes_detail': episodes, 'run_input_evidence': run_records,
              'protocol_sha256': sha(protocol_path), 'analysis_script_sha256': sha(Path(__file__)),
              'label_definition': 'Generator decision modes label phase coverage; future ego motion is an executed-action conditioning example. Counterfactual planner forecasts are not response labels.',
              'split_requirements': ['Keep full episodes and duplicated physical traces in one split.', 'Group paired interventions and shared scenario/policy sources before slicing windows.', 'Evaluate new rule structures separately from parameter interpolation.']}
    (args.out / 'corpus_coverage.json').write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', 'utf-8')
    print(json.dumps({key: result[key] for key in ['status', 'runs', 'episodes', 'frames_read', 'input_files_verified', 'episode_kinds', 'single_response_families',
                     'single_response_Participant_AST_groups', 'single_response_policy_parameter_groups', 'duplicate_motion_episode_surplus', 'learning_anchors',
                     'precommit_positive_anchors', 'precommit_negative_anchors', 'episodes_with_commit_events']}))
    print(json.dumps({'paired_action_groups': len(branches), 'responsive_paired_groups': sum(group['condition'] == 'responsive' for group in branches)}))


if __name__ == '__main__': main()
