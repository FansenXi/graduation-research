"""Locate the controller-induced replanning change and the early-response risk branch."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def main():
    run = BATCH / 'records/raw/common_handoff_control6_v1'; audit_path = BATCH / 'results/pilot6/control_game_audit.json'; audit = read(audit_path)
    assert audit['status'] == 'passed'; sys.path.insert(0, str(run / 'source')); from planning import Scene, choose
    entries = {}
    for case in audit['episodes']:
        folder = run / case['episode_id']; assert sha(folder / 'steps.jsonl') == case['steps_sha256'] and sha(folder / 'plans.jsonl') == case['plans_sha256']
        entries[(case['post_handoff_controller'], case['method'])] = {'case': case, 'initial': read(folder / 'initial_state.json'), 'rows': lines(folder / 'steps.jsonl'), 'plans': lines(folder / 'plans.jsonl')}
    a, b = [entries[(mode, 'response_unconditioned')] for mode in ['p_hold', 'pi_hold']]
    step = next(left['step'] for left, right in zip(a['rows'], b['rows']) if left['ego_target_speed_mps'] != right['ego_target_speed_mps'])
    plans = [next(plan for plan in entry['plans'] if plan['step'] == step) for entry in [a, b]]; matrix = []
    for state_index, plan in enumerate(plans):
        for proposal_index, other in enumerate(plans):
            selected, _ = choose(Scene(**plan['scene']), 'response_unconditioned', a['initial']['protocol']['planning'], other['model_proposal_speed_mps'])
            matrix.append({'state_controller': ['p_hold', 'pi_hold'][state_index], 'proposal_controller': ['p_hold', 'pi_hold'][proposal_index],
                           'proposal_mps': other['model_proposal_speed_mps'], 'ego_s_m': plan['scene']['ego_s_m'], 'ego_speed_mps': plan['scene']['ego_speed_mps'],
                           'selected': selected['candidate'].name, 'target_mps': selected['candidate'].target_speed_mps})
    response = entries[('pi_hold', 'response')]; first = response['plans'][0]; cfg = response['initial']['protocol']['planning']; costs = []
    for option in first['options']:
        cost = option['cost']; base = -cfg['ego_progress_weight'] * cost['ego_progress_m'] + cfg['comfort_weight'] * cost['acceleration_integral'] + cfg['waiting_weight'] * cost['waiting_s']
        expected = sum(h['weight'] * h['value'] for h in cost['hypotheses']); tail = cfg['tail_risk_weight'] * max(0., max(h['value'] for h in cost['hypotheses']) - expected)
        assert abs(base + expected + tail - cost['total']) < 1e-8
        branches = []
        for forecast, hypothesis in zip(option['forecasts'], cost['hypotheses']):
            start = forecast['states'][0]; first_move = next((i * cfg['dt_s'] for i, value in enumerate(forecast['states']) if max(abs(value[j]-start[j]) for j in [0, 1]) > .01), None)
            branches.append({'hypothesis': hypothesis['hypothesis'], 'weight': hypothesis['weight'], 'first_predicted_move_after_plan_s': first_move,
                             'collision_exposure_s': hypothesis['collision_exposure_s'], 'risk_and_progress_value': hypothesis['value']})
        costs.append({'candidate': option['candidate']['name'], 'target_mps': option['candidate']['target_speed_mps'], 'total': cost['total'],
                      'ego_and_comfort_base': base, 'expected_other_term': expected, 'tail_penalty': tail, 'branches': branches})
    result = {'status': 'passed', 'audit_sha256': sha(audit_path), 'first_controller_induced_target_difference_step': step,
              'first_controller_induced_target_difference_time_s': step * .05, 'same_state_proposal_swap_matrix': matrix,
              'initial_response_scene': first['scene'], 'initial_response_costs': costs,
              'private_environment_settings': response['initial']['npc_parameters'], 'analysis_script_sha256': sha(Path(__file__))}
    out = BATCH / 'results/risk_gate_v1'; out.mkdir(exist_ok=False); (out/'risk_gate_diagnosis.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({'status':'passed','first_target_difference_time_s':step*.05,'state_proposal_matrix':matrix,'costs':costs}))


if __name__ == '__main__': main()
