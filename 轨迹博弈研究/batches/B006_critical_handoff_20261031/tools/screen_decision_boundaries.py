"""Find state regions where conditioning changes both choices and NPC start timing."""
from dataclasses import replace
from pathlib import Path
import csv
import hashlib
import importlib.util
import itertools
import json
import math
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def ego_at(candidate, time_s, dt):
    if time_s >= (len(candidate.states) - 1) * dt - 1e-8:
        return candidate.states[-1][:2]
    k = min(len(candidate.states) - 2, int(math.floor((time_s + 1e-10) / dt)))
    offset = time_s - k * dt
    position, speed, _ = candidate.states[k]
    acceleration = candidate.states[k + 1][2]
    return position + speed * offset + .5 * acceleration * offset ** 2, max(0., speed + acceleration * offset)


def first_start(scene, candidate, config, design, settings, rules):
    p = dict(settings)
    p['decision_start_s'] = design['NPC_decision_gate_after_handoff_s']
    npc = rules.Participant('vehicle_merge', 'responsive', scene.conflict_s_m, p)
    horizon = config['dt_s'] * config['horizon_steps']
    for k in range(round(horizon / design['policy_step_s']) + 1):
        time_s = k * design['policy_step_s']
        s, speed = ego_at(candidate, time_s, config['dt_s'])
        npc.decide(rules.Observation(time_s, s, speed, scene.other_s_m, scene.other_lateral_m, 0.))
        if npc.committed:
            return time_s
    return None


def main():
    design_path = BATCH / 'configs/decision_boundary_screen.json'
    design = read(design_path)
    run = BATCH / 'records/raw' / design['anchor_run']
    audit_path = BATCH / 'results/pilot3/handoff_audit.json'
    audit = read(audit_path)
    assert audit['checks']['status'] == 'passed' and read(run / 'status.json')['stage'] == 'passed'
    case = next(c for c in audit['cases'] if c['episode_id'] == design['anchor_episode'])
    folder = run / design['anchor_episode']
    initial = read(folder / 'initial_state.json')
    source = run / 'source'
    sys.path.insert(0, str(source))
    planner = load('boundary_frozen_planner', source / 'planning.py')
    rules = load('boundary_frozen_rules', source / 'trajectory_game/response_rules.py')
    plans = [json.loads(v) for v in (folder / 'plans.jsonl').read_text('utf-8').splitlines()]
    anchor = next(p for p in plans if p['step'] >= case['handoff_step']
                  and p['step'] * .05 < case['NPC_commit_s']
                  and abs(p['scene']['other_v_s_mps']) < .02)
    config = initial['protocol']['planning']
    anchor_scene = planner.Scene(**anchor['scene'])
    assert anchor_scene.family == 'vehicle_merge' and not case['handoff_state']['npc_committed_before_tick']
    settings = initial['npc_parameters']
    assert abs(anchor_scene.other_v_s_mps) < .02 and anchor_scene.other_s_m >= anchor_scene.conflict_s_m - 5.
    # Verify within-step interpolation against every candidate's stored grid endpoints.
    interpolations = 0
    for candidate in planner.base.candidates(anchor_scene, config, 6.):
        for k, (s, speed, _) in enumerate(candidate.states):
            actual = ego_at(candidate, k * config['dt_s'], config['dt_s'])
            assert abs(actual[0] - s) < 1e-8 and abs(actual[1] - speed) < 1e-8
            interpolations += 1
    rows = []
    cells = {}
    for position, speed, proposal in itertools.product(design['ego_positions_m'], design['ego_speeds_mps'], design['proposal_speeds_mps']):
        scene = replace(anchor_scene, ego_s_m=position, ego_speed_mps=speed)
        conditional, options = planner.choose(scene, 'response', config, proposal)
        unconditioned, alternatives = planner.choose(scene, 'response_unconditioned', config, proposal)
        assert [o['candidate'] for o in options] == [o['candidate'] for o in alternatives]
        candidates = {o['candidate'].name: o['candidate'] for o in options}
        target_changed = abs(conditional['candidate'].target_speed_mps - unconditioned['candidate'].target_speed_mps) > 1e-8
        key = (position, speed)
        cell = cells.setdefault(key, {'ego_s_m': position, 'ego_speed_mps': speed,
                                     'proposals_with_changed_target': 0, 'proposals_with_actual_policy_timing_difference': 0})
        cell['proposals_with_changed_target'] += int(target_changed)
        changed_actual = False
        for margin in design['actual_time_margins_s']:
            private = {**settings, 'time_margin_s': margin}
            starts = {name: first_start(scene, candidate, config, design, private, rules) for name, candidate in candidates.items()}
            a = starts[conditional['candidate'].name]
            b = starts[unconditioned['candidate'].name]
            difference = abs((6. if a is None else a) - (6. if b is None else b))
            influential = target_changed and difference >= design['minimum_start_time_difference_s'] - 1e-8
            changed_actual |= influential
            rows.append({'ego_s_m': position, 'ego_speed_mps': speed, 'proposal_mps': proposal, 'actual_margin_s': margin,
                         'conditional_selected': conditional['candidate'].name, 'conditional_target_mps': conditional['candidate'].target_speed_mps,
                         'unconditioned_selected': unconditioned['candidate'].name, 'unconditioned_target_mps': unconditioned['candidate'].target_speed_mps,
                         'conditional_NPC_start_s': a, 'unconditioned_NPC_start_s': b,
                         'start_time_difference_capped_s': difference, 'target_changed': target_changed,
                         'changed_selected_action_changes_NPC_timing': influential, 'wait_NPC_start_s': starts['wait'], 'cruise_NPC_start_s': starts['cruise']})
        cell['proposals_with_actual_policy_timing_difference'] += int(changed_actual)
    out = BATCH / 'results/decision_boundary_screen'
    out.mkdir(parents=True, exist_ok=True)
    csv_path = out / 'boundary_grid.csv'
    with csv_path.open('w', encoding='utf-8', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    summary = {'checks': {'status': 'passed', 'state_cells': len(cells), 'state_proposal_queries': len(cells) * 3,
                          'private_policy_cases': len(rows), 'candidate_endpoint_interpolations': interpolations,
                          'states_where_conditioning_changes_target': sum(c['proposals_with_changed_target'] > 0 for c in cells.values()),
                          'states_where_selected_actions_change_actual_policy_start': sum(c['proposals_with_actual_policy_timing_difference'] > 0 for c in cells.values())},
               'scope': design['scope'], 'anchor_scene': anchor['scene'], 'anchor_step': anchor['step'],
               'cells': list(cells.values()), 'model_input': 'Shared public scene and candidate ego sequence; private settings only enter the separate scenario-design policy check.',
               'policy_check': 'Stationary uncommitted NPC with the anchor public conflict; exact candidate kinematics and the actual frozen acceptance rule before commitment.',
               'configuration_sha256': sha(design_path), 'anchor_physical_audit_sha256': sha(audit_path),
               'anchor_plans_sha256': sha(folder / 'plans.jsonl'), 'grid_sha256': sha(csv_path),
               'source_sha256': {'screen_script': sha(Path(__file__)), 'frozen_planning': sha(source / 'planning.py'), 'frozen_rules': sha(source / 'trajectory_game/response_rules.py')}}
    (out / 'boundary_screen.json').write_text(json.dumps(summary, indent=2) + '\n', 'utf-8')
    print(json.dumps(summary['checks']))
    print(json.dumps([c for c in summary['cells'] if c['proposals_with_actual_policy_timing_difference'] > 0]))


if __name__ == '__main__':
    main()
