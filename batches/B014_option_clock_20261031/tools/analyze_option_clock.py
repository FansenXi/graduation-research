"""Audit physical execution and reconstruct option phases from selection history."""
from pathlib import Path
from dataclasses import replace
import argparse
import copy
import hashlib
import importlib.util
import json
import math
import sys


def read(p): return json.loads(p.read_text('utf-8'))
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parents[1]
    root = batch.parents[1]
    path = batch / 'tools/analyze_handoff.py'
    spec = importlib.util.spec_from_file_location('option_handoff_audit', path)
    parent = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = parent
    spec.loader.exec_module(parent)
    parent.main()
    sys.path.insert(0, str(root / 'tools'))
    from verify_numbers import assert_payload
    planner_path=args.run/'source/planning.py'
    spec=importlib.util.spec_from_file_location('option_counterfactual_planner',planner_path)
    planner=importlib.util.module_from_spec(spec);sys.modules[spec.name]=planner;spec.loader.exec_module(planner)
    handoff = read(args.out / 'handoff_audit.json')
    metrics = {e['episode_id']: e for e in handoff['cases']}
    cfg = read(args.run / 'config.json')
    cases = []
    groups = {}
    for summary in read(args.run / 'pilot_summary.json')['episodes']:
        folder = args.run / summary['episode_id']
        initial = read(folder / 'initial_state.json')
        p = initial['protocol']
        mode = p['planning']['option_clock_mode']
        profiles = {v['name']: v for v in p['planning']['segment_profiles']}
        plans = [json.loads(t) for t in (folder / 'plans.jsonl').read_text('utf-8').splitlines()]
        active, start = None, None
        continuing = 0
        completed_phase_plans = 0
        candidate_changes=target_changes=0;first_change=None
        for plan in plans:
            step = plan['step']
            elapsed = (step - start) * cfg['simulation_dt_s'] if active is not None else 0.
            expected_input = {'option_name': active if mode == 'preserve' else None,
                              'option_elapsed_s': elapsed if mode == 'preserve' else 0.}
            assert_payload(plan['option_clock']['input'], expected_input)
            assert_payload({k: plan['scene'][k] for k in expected_input}, expected_input)
            selected = plan['selected']
            if selected in profiles:
                continuing += selected == active
                if selected != active or mode == 'reset': start = step
                active = selected
                actual_elapsed = (step - start) * cfg['simulation_dt_s']
                completed_phase_plans += actual_elapsed + 1e-8 >= profiles[selected]['switch_time_s']
            else:
                active, start, actual_elapsed = None, None, 0.
            expected_after = {'mode': mode, 'active_option': active, 'start_step': start, 'elapsed_s': actual_elapsed,
                              'promised_switch_time_s': None if active is None else start * cfg['simulation_dt_s'] + profiles[active]['switch_time_s']}
            assert_payload(plan['option_clock']['after_selection'], expected_after)
            if mode=='preserve':
                scene=planner.Scene(**plan['scene']);reset_scene=replace(scene,option_name=None,option_elapsed_s=0.)
                counterfactual,_=planner.choose(reset_scene,summary['method'],{**p['planning'],'option_clock_mode':'reset'},plan['model_proposal_speed_mps'])
                actual_target=next(v['candidate']['target_speed_mps'] for v in plan['options'] if v['candidate']['name']==plan['selected'])
                target_changed=abs(counterfactual['candidate'].target_speed_mps-actual_target)>1e-8
                candidate_changes+=counterfactual['candidate'].name!=plan['selected'];target_changes+=target_changed
                if target_changed and first_change is None:
                    first_change={'step':step,'time_s':step*cfg['simulation_dt_s'],'scene':plan['scene'],'model_proposal_speed_mps':plan['model_proposal_speed_mps'],'preserved_candidate':plan['selected'],'preserved_target_speed_mps':actual_target,'reset_candidate':counterfactual['candidate'].name,'reset_target_speed_mps':counterfactual['candidate'].target_speed_mps}
        entry = {'episode_id': summary['episode_id'], 'mode': mode, 'plans': len(plans),
                 'continued_same_option_plans': continuing, 'selected_option_after_phase_deadline_plans': completed_phase_plans,
                 'clock_only_candidate_changes':candidate_changes,'clock_only_target_changes':target_changes,'first_clock_only_target_change':first_change,
                 'steps_sha256': sha(folder / 'steps.jsonl'), 'plans_sha256': sha(folder / 'plans.jsonl')}
        cases.append(entry)
        key = (summary['family'], summary['seed'], summary['condition'], summary['method'])
        assert mode not in groups.setdefault(key, {})
        groups[key][mode] = {'metric': metrics[summary['episode_id']], 'initial': initial, 'clock': entry,'rows':[json.loads(t) for t in (folder/'steps.jsonl').read_text('utf-8').splitlines()]}
    pairs = []
    for key, values in sorted(groups.items()):
        assert set(values) == {'reset', 'preserve'}
        a, b = values['reset'], values['preserve']
        pa, pb = copy.deepcopy(a['initial']['protocol']), copy.deepcopy(b['initial']['protocol'])
        del pa['planning']['option_clock_mode']; del pb['planning']['option_clock_mode']
        assert pa == pb and a['initial']['npc_parameters'] == b['initial']['npc_parameters']
        matching = {}
        for role in ['ego', 'other']:
            x, y = a['metric']['handoff_state'][role], b['metric']['handoff_state'][role]
            position = math.dist(x['position_m'], y['position_m'])
            velocity = math.dist(x['velocity_mps'], y['velocity_mps'])
            rotation = max(abs((v - w + 180) % 360 - 180) for v, w in zip(x['rotation_deg'], y['rotation_deg']))
            assert position <= .25 and velocity <= .25 and rotation <= 1.
            matching[role] = {'position_m': position, 'velocity_mps': velocity, 'rotation_deg': rotation}
        complete = a['metric']['status'] == b['metric']['status'] == 'completed'
        first_control=None
        for x,y in zip(a['rows'],b['rows']):
            assert x['time_s']==y['time_s']
            if max(abs(x['ego_control'][k]-y['ego_control'][k]) for k in ['steer','throttle','brake'])>1e-5:
                first_control={'step':x['step'],'time_s':x['time_s'],'ego_position_difference_m':math.dist(x['ego']['position_m'],y['ego']['position_m']),'ego_velocity_difference_mps':math.dist(x['ego']['velocity_mps'],y['ego']['velocity_mps']),'model_proposal_reset_mps':x['model_proposal_speed_mps'],'model_proposal_preserve_mps':y['model_proposal_speed_mps'],'reset_control':x['ego_control'],'preserve_control':y['ego_control']}
                break
        factorial=None
        first_clock=b['clock']['first_clock_only_target_change']
        if first_control is not None and first_clock is not None and first_control['step']==first_clock['step']:
            original=planner.Scene(**first_clock['scene']);cells=[]
            for clock_mode in ['reset','preserve']:
                current=replace(original,option_name=None,option_elapsed_s=0.) if clock_mode=='reset' else original
                for proposal_name in ['reset','preserve']:
                    proposal=first_control['model_proposal_'+proposal_name+'_mps']
                    selected,_=planner.choose(current,key[3],{**b['initial']['protocol']['planning'],'option_clock_mode':clock_mode},proposal)
                    cells.append({'clock_mode':clock_mode,'proposal_source':proposal_name,'proposal_mps':proposal,'selected':selected['candidate'].name,'target_speed_mps':selected['candidate'].target_speed_mps})
            invariant=all(len({v['target_speed_mps'] for v in cells if v['clock_mode']==mode})==1 for mode in ['reset','preserve'])
            factorial={'step':first_control['step'],'same_scene':first_clock['scene'],'cells':cells,'target_invariant_to_observed_proposal_swap':invariant,'clock_changes_target':len({v['target_speed_mps'] for v in cells})>1}
        pairs.append({'family': key[0], 'seed': key[1], 'condition': key[2], 'method': key[3],
                      'reset': a['metric'], 'preserve': b['metric'], 'matched_handoff': matching,
                      'first_actual_control_difference':first_control,
                      'first_difference_factorial_witness':factorial,
                      'preserve_minus_reset_both_goal_time_s': b['metric']['both_goal_time_s'] - a['metric']['both_goal_time_s'] if complete else None})
    assert len(pairs) == cfg['baseline_protocol']['paired_groups']
    result = {'run_id': args.run.name,
              'checks': {'status': 'passed', 'episodes': len(cases), 'clock_pairs': len(pairs),
                         'option_history_and_deadlines': 'passed', 'single_factor_protocol': 'passed'},
              'cases': cases, 'pairs': pairs, 'handoff_audit_sha256': sha(args.out / 'handoff_audit.json'),
              'analysis_script_sha256': sha(Path(__file__)), 'handoff_auditor_sha256': sha(path)}
    result['frozen_planner_sha256']=sha(planner_path)
    (args.out / 'option_clock_pairs.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result['checks']))


if __name__ == '__main__': main()
