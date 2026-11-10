"""Summarize both factors, common-state proposal swaps and the physical NPC decision gate."""
from dataclasses import asdict
import argparse
import csv
import hashlib
import importlib.util
import itertools
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]
def delta(a, b): return None if a is None or b is None else b - a


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit', type=Path, required=True); parser.add_argument('--out', type=Path, required=True); args = parser.parse_args()
    audit = read(args.audit); assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    args.out.mkdir(exist_ok=False); p = read(args.run / 'config.json')['baseline_protocol']
    sys.path.insert(0, str(args.run / 'source'))
    from planning import Scene, choose
    from control_bridge import ControlBridge
    from trajectory_game.response_rules import Participant, Observation
    helper_path = ROOT / 'batches/B006_critical_handoff_20261031/tools/screen_decision_boundaries.py'
    spec = importlib.util.spec_from_file_location('control_game_candidate_time', helper_path); helpers = importlib.util.module_from_spec(spec); spec.loader.exec_module(helpers)
    entries = {}; gates = []
    for case in audit['episodes']:
        folder = args.run / case['episode_id']; assert sha(folder / 'steps.jsonl') == case['steps_sha256'] and sha(folder / 'plans.jsonl') == case['plans_sha256']
        rows = lines(folder / 'steps.jsonl'); plans = lines(folder / 'plans.jsonl'); initial = read(folder / 'initial_state.json'); effective = initial['protocol']
        key = (initial['seed'], initial['initial_variant'], case['post_handoff_controller'], case['method'])
        entries[key] = {'case': case, 'initial': initial, 'rows': rows, 'plans': plans, 'effective': effective}
        first = plans[0]; candidate = next(option['candidate'] for option in first['options'] if option['candidate']['name'] == first['selected'])
        gate_time = effective['npc_parameter_overrides']['decision_start_s']; gate_step = round(gate_time / .05)
        gate = rows[gate_step] if len(rows) > gate_step else None
        if gate is None or gate['terminal_without_actions']:
            gates.append({'episode_id': case['episode_id'], 'gate_observed': False}); continue
        relative = gate_time - first['step'] * .05
        nominal_s, nominal_v = helpers.ego_at(type('Candidate', (), {'states': candidate['states']})(), relative, effective['planning']['dt_s'])
        actual = gate['executed_snapshot']; policy = Participant('vehicle_merge', 'responsive', effective['merge_conflict_s_m'], initial['npc_parameters'])
        nominal_decision = policy.decide(Observation(gate_time, nominal_s, nominal_v, actual['other_s_m'], actual['other_lateral_m'], actual['other_speed_mps']))
        target = candidate['target_speed_mps']; prefix_window = rows[first['step']:gate_step]
        changes = [{'time_s': row['time_s'], 'target_mps': row['ego_target_speed_mps']} for row in prefix_window if row.get('ego_target_speed_mps') != target]
        gates.append({'episode_id': case['episode_id'], 'gate_observed': True, 'gate_time_s': gate_time,
                      'first_selected': first['selected'], 'first_target_mps': target, 'first_nominal_s_m': nominal_s, 'first_nominal_speed_mps': nominal_v,
                      'actual_s_m': actual['ego_s_m'], 'actual_speed_mps': actual['ego_speed_mps'],
                      'nominal_minus_actual_position_m': nominal_s - actual['ego_s_m'], 'nominal_minus_actual_speed_mps': nominal_v - actual['ego_speed_mps'],
                      'actual_gate_decision': gate['npc_decision'], 'nominal_gate_decision': asdict(nominal_decision),
                      'first_target_held_until_gate': not changes, 'target_changes_before_gate': changes,
                      'actual_NPC_commit_s': case['other_start_time_s']})
    comparisons = []
    for seed, variant in itertools.product(p['seeds'], [v['id'] for v in p['initial_variants']]):
        pairs = [(mode, left, mode, right, 'prediction') for mode in p['ego_post_handoff_controllers']
                 for left, right in [('cv', 'response'), ('response', 'response_unconditioned'), ('cv', 'response_unconditioned')]]
        pairs += [('p_hold', method, 'pi_hold', method, 'controller') for method in p['methods']]
        for mode_a, method_a, mode_b, method_b, factor in pairs:
            a, b = entries[(seed, variant, mode_a, method_a)], entries[(seed, variant, mode_b, method_b)]
            available = [(left, right) for left, right in zip(a['rows'], b['rows']) if not left['terminal_without_actions'] and not right['terminal_without_actions']]
            first_target = next((left['step'] for left, right in available if abs(left['ego_target_speed_mps'] - right['ego_target_speed_mps']) > 1e-8), None)
            first_control = next((left['step'] for left, right in available if max(abs(left['ego_control'][field] - right['ego_control'][field]) for field in ['throttle', 'brake', 'steer']) > 1e-8), None)
            witness = None
            if first_control is not None:
                left, right = a['rows'][first_control], b['rows'][first_control]
                physical = {role: {'position_difference_m': math.dist(left[role]['position_m'], right[role]['position_m']),
                                   'velocity_difference_mps': math.dist(left[role]['velocity_mps'], right[role]['velocity_mps'])} for role in ['ego', 'other']}
                common = all(item['position_difference_m'] <= 1e-4 and item['velocity_difference_mps'] <= 1e-4 for item in physical.values())
                witness = {'step': first_control, 'time_s': left['time_s'], 'physical_differences': physical, 'common_physical_state': common,
                           'actual_targets_mps': [left['ego_target_speed_mps'], right['ego_target_speed_mps']], 'actual_commands': [left['ego_control'], right['ego_control']],
                           'integral_before': [left['ego_controller_state']['integral_before'], right['ego_controller_state']['integral_before']]}
                if factor == 'prediction' and common and first_control in {plan['step'] for plan in a['plans']}:
                    plan_a = next(plan for plan in a['plans'] if plan['step'] == first_control)
                    plan_b = next(plan for plan in b['plans'] if plan['step'] == first_control)
                    scene = Scene(**plan_a['scene']); values = [plan_a['model_proposal_speed_mps'], plan_b['model_proposal_speed_mps'], 1.5, 3., 6.]
                    matrix = []
                    for proposal in values:
                        choices = {}
                        for method in [method_a, method_b]:
                            option, _ = choose(scene, method, a['effective']['planning'], proposal)
                            choices[method] = {'candidate': option['candidate'].name, 'target_mps': option['candidate'].target_speed_mps}
                        matrix.append({'proposal_mps': proposal, 'choices': choices})
                    witness['same_state_proposal_swap_matrix'] = matrix
                    witness['actual_proposal_swap_preserves_target_difference'] = all(abs(row['choices'][method_a]['target_mps'] - row['choices'][method_b]['target_mps']) > 1e-8 for row in matrix[:2])
                if factor == 'controller' and common:
                    bridges = [ControlBridge(a['effective'], .05, mode) for mode in ['p_hold', 'pi_hold']]
                    result = None
                    for row in a['rows'][:first_control + 1]:
                        current = row['executed_snapshot']
                        result = [bridge.advance(row['step'], current['ego_speed_mps'], row['ego_target_speed_mps'], current['ego_s_m'], current['ego_lateral_m'],
                                                  row['ego']['rotation_deg'][2], a['initial']['road_yaw_deg'], row['goal_brake_reason']) for bridge in bridges]
                    witness['same_history_same_target_controller_commands'] = {mode: value[1] for mode, value in zip(['p_hold', 'pi_hold'], result)}
            ca, cb = a['case'], b['case']
            comparisons.append({'seed': seed, 'variant': variant, 'factor': factor, 'left': ca['episode_id'], 'right': cb['episode_id'],
                                'first_target_difference_step': first_target, 'first_control_difference_step': first_control, 'first_control_witness': witness,
                                'ego_goal_delta_s': delta(ca['ego_goal_time_s'], cb['ego_goal_time_s']),
                                'NPC_start_delta_s': delta(ca['other_start_time_s'], cb['other_start_time_s']),
                                'both_goals_delta_s': delta(ca['both_goals_time_s'], cb['both_goals_time_s']),
                                'minimum_clearance_delta_m': cb['minimum_clearance_m'] - ca['minimum_clearance_m'],
                                'statuses': [ca['status'], cb['status']], 'collisions': [ca['collision'], cb['collision']],
                                'peak_overlap_m2': [ca['peak_overlap_m2'], cb['peak_overlap_m2']]})
    columns = ['episode_id', 'post_handoff_controller', 'method', 'status', 'ego_goal_time_s', 'other_start_time_s', 'other_goal_time_s', 'both_goals_time_s', 'minimum_clearance_m', 'peak_overlap_m2', 'collision']
    with (args.out / 'control_game_metrics.csv').open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, columns, extrasaction='ignore'); writer.writeheader(); writer.writerows(audit['episodes'])
    result = {'status': 'passed', 'run_id': args.run.name, 'audit_sha256': sha(args.audit), 'episodes': audit['episodes'],
              'gate_diagnoses': gates, 'factor_comparisons': comparisons, 'analysis_script_sha256': sha(Path(__file__)), 'candidate_interpolation_helper_sha256': sha(helper_path),
              'interpretation': 'Gate rollout error includes any recorded replanning before the gate; held-target cases identify execution mismatch directly.'}
    (args.out / 'control_game_comparison.json').write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'episodes': len(audit['episodes']), 'factor_pairs': len(comparisons), 'gate_diagnoses': len(gates)}))


if __name__ == '__main__': main()
