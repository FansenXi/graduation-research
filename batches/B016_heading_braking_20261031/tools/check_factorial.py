"""Reconstruct the frozen parent and isolate heading and braking-library factors."""
from dataclasses import asdict, is_dataclass
from pathlib import Path
import ast
import copy
import csv
import hashlib
import importlib.util
import json
import math
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'tools')]
import planning
from verify_numbers import assert_payload


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def encode(value):
    if is_dataclass(value):
        return encode(asdict(value))
    if isinstance(value, dict):
        return {k: encode(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [encode(v) for v in value]
    return value


def dump(tree):
    return ast.dump(tree, include_attributes=False)


def main():
    run = ROOT / 'batches/B005_scenario_contract_20261030/records/raw/motion_exit4_v2'
    assert read(run / 'status.json')['stage'] == 'passed'
    proof_path = ROOT / 'batches/B005_scenario_contract_20261030/results/motion_exit4/contract_pairs.json'
    proof = read(proof_path)
    assert proof['checks']['status'] == 'passed'
    parent = run / 'source'
    manifest = read(BATCH / 'records/parent_source_manifest.json')['source_sha256']
    for name, digest in manifest.items():
        assert sha(parent / name) == digest
    unchanged = {}
    for name in ['launch.py', 'history.py', 'goals.py', 'prototypes/__init__.py', 'prototypes/terminal_candidates.py']:
        assert sha(BATCH / name) == manifest[name]
        unchanged[name] = manifest[name]
    for name in manifest:
        if name.startswith('trajectory_game/'):
            assert sha(ROOT / 'src' / name) == manifest[name]
            unchanged[name] = manifest[name]
    old_base = ast.parse((parent / 'base_planning.py').read_text('utf-8'))
    compares = [v for v in ast.walk(old_base) if isinstance(v, ast.Compare) and len(v.comparators) == 1
                and isinstance(v.comparators[0], ast.Constant) and v.comparators[0].value == 1e-6]
    assert len(compares) == 1
    compares[0].comparators[0] = ast.parse("config.get('heading_displacement_threshold_m',1e-6)", mode='eval').body
    assert dump(old_base) == dump(ast.parse((BATCH / 'base_planning.py').read_text('utf-8')))
    old_loop = ast.parse((parent / 'method_loop.py').read_text('utf-8'))
    new_loop = ast.parse((BATCH / 'method_loop.py').read_text('utf-8'))
    new_loop.body = [n for n in new_loop.body if not isinstance(n, ast.ImportFrom) or n.module != 'trajectory_game.resource_cleanup']
    for tree in [old_loop, new_loop]:
        episode = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'episode')
        outer = [n for n in episode.body if isinstance(n, ast.Try)]
        assert len(outer) == 1 and outer[0].finalbody
        outer[0].finalbody = []
    assert dump(old_loop) == dump(new_loop)
    generator_parent = ROOT / 'batches/B007_segments_20261031/segment_candidates.py'
    generator_ast = ast.parse(generator_parent.read_text('utf-8'))
    count = [v for v in ast.walk(generator_ast) if isinstance(v, ast.Constant) and type(v.value) is int and v.value == 12]
    assert len(count) == 1
    count[0].value = 80
    assert dump(generator_ast) == dump(ast.parse((BATCH / 'segment_candidates.py').read_text('utf-8')))
    spec = importlib.util.spec_from_file_location('b016_heading_reference', ROOT / 'batches/B005_scenario_contract_20261030/tools/diagnose_forecast_heading.py')
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    reference, reference_ast = helper.derive_stable_cost(parent / 'base_planning.py', vars(planning.base), 1e-6, .02)
    design_path = BATCH / 'configs/pilot4.json'
    design = read(design_path)
    assert design['methods'] == ['response_observed'] and design['seeds'] == [89] and design['npc_exit_s_m'] == 45.
    variants = design['initial_variants']
    assert {(v['planning']['heading_displacement_threshold_m'], v['planning']['candidate_library']) for v in variants} == {
        (1e-6, 'constant'), (.02, 'constant'), (1e-6, 'braking'), (.02, 'braking')}
    common = [{k: v for k, v in e['planning'].items() if k not in ['candidate_library', 'heading_displacement_threshold_m']} for e in variants]
    assert all(c == common[0] for c in common)
    assert len(common[0]['segment_profiles']) == 80
    original_plans = stable_costs = eligible = candidate_dynamics = 0
    table = []
    witnesses = {}
    for episode in read(run / 'pilot_summary.json')['episodes']:
        folder = run / episode['episode_id']
        cfg = read(folder / 'initial_state.json')['protocol']['planning']
        with (folder / 'plans.jsonl').open(encoding='utf-8') as stream:
            for line in stream:
                plan = json.loads(line)
                scene = planning.Scene(**plan['scene'])
                selected, options = planning.choose(scene, episode['method'], cfg, plan['model_proposal_speed_mps'])
                assert selected['candidate'].name == plan['selected']
                assert_payload(encode(options), plan['options'])
                for option in options:
                    corrected = planning.base.cost(scene, option['candidate'], option['forecasts'], {**cfg, 'heading_displacement_threshold_m': .02})
                    assert_payload(corrected, reference(scene, option['candidate'], option['forecasts'], cfg))
                    stable_costs += 1
                original_plans += 1
                if episode['method'] != 'response_observed' or scene.ego_s_m < 30. or abs(scene.other_v_s_mps) > .02 or abs(scene.other_lateral_m) > .5:
                    continue
                eligible += 1
                for variant in variants:
                    config = variant['planning']
                    best, choices = planning.choose(scene, 'response_observed', config, plan['model_proposal_speed_mps'])
                    assert len(choices) == (4 if config['candidate_library'] == 'constant' else 84)
                    if eligible == 1 and config['candidate_library'] == 'braking':
                        for candidate, profile in zip([v['candidate'] for v in choices][4:], config['segment_profiles']):
                            position, speed = scene.ego_s_m, scene.ego_speed_mps
                            dt = config['dt_s']
                            states = [(position, speed, 0.)]
                            for k in range(config['horizon_steps']):
                                target = profile['before_speed_mps'] if k < round(profile['switch_time_s'] / dt) else 0.
                                following_speed = max(0., speed + max(-config['maximum_braking_mps2'] * dt,
                                                    min(config['maximum_acceleration_mps2'] * dt, target - speed)))
                                position += .5 * (speed + following_speed) * dt
                                states.append((position, following_speed, (following_speed - speed) / dt))
                                speed = following_speed
                            assert_payload(encode(states), encode(candidate.states))
                            candidate_dynamics += 1
                    row = {'episode_id': episode['episode_id'], 'step': plan['step'], 'factor': variant['id'],
                           'selected': best['candidate'].name, 'target_mps': best['candidate'].target_speed_mps,
                           'cost': best['cost']['total'], 'original_selected': selected['candidate'].name,
                           'target_changed': abs(best['candidate'].target_speed_mps - selected['candidate'].target_speed_mps) > 1e-8}
                    table.append(row)
                    if row['target_changed'] and variant['id'] not in witnesses:
                        witnesses[variant['id']] = {**row, 'scene': plan['scene'], 'selected_candidate': encode(best['candidate']),
                                                   'selected_cost': best['cost'], 'original_cost': selected['cost']}
        print(json.dumps({'episode': episode['episode_id'], 'reconstructed_plans': original_plans}), flush=True)
    rejected = 0
    scene = planning.Scene('vehicle_merge', 33., 1., 45., .0015, 0., 0., 18.)
    for value in [0., -1., float('inf'), float('nan'), True, '0.02', 2.]:
        try:
            planning.choose(scene, 'response_observed', {**variants[0]['planning'], 'heading_displacement_threshold_m': value}, 6.)
        except ValueError:
            rejected += 1
        else:
            raise AssertionError('Invalid heading threshold accepted')
    for library in ['unknown', None]:
        try:
            planning.choose(scene, 'response_observed', {**variants[0]['planning'], 'candidate_library': library}, 6.)
        except ValueError:
            rejected += 1
        else:
            raise AssertionError('Invalid library accepted')
    assert original_plans == 500 and eligible == 53 and candidate_dynamics == 160
    summary = [{'factor': v['id'], 'same_state_cases': eligible,
                'target_changes': sum(r['target_changed'] for r in table if r['factor'] == v['id'])} for v in variants]
    csv_path = BATCH / 'records/same_state_factorial.csv'
    with csv_path.open('w', encoding='utf-8', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(table[0]))
        writer.writeheader()
        writer.writerows(table)
    result = {'status': 'passed', 'original_full_plans_reconstructed': original_plans, 'stable_cost_reference_comparisons': stable_costs,
              'stopped_lead_states': eligible, 'factor_evaluations': len(table), 'braking_dynamics_independent_checks': candidate_dynamics,
              'invalid_heading_and_library_rejections': rejected, 'cost_AST_change': 'one configurable displacement threshold',
              'physical_loop_AST_except_cleanup': 'identical', 'segment_generator_AST_change': 'profile count12 to80',
              'summary': summary, 'first_target_change_witnesses': witnesses, 'unchanged_source': unchanged,
              'stable_reference_cost_AST_sha256': reference_ast, 'design_sha256': sha(design_path),
              'physical_audit_sha256': sha(proof_path), 'same_state_factorial_sha256': sha(csv_path),
              'source_sha256': {p.relative_to(BATCH).as_posix(): sha(p) for p in [Path(__file__), BATCH / 'base_planning.py', BATCH / 'planning.py', BATCH / 'segment_candidates.py', BATCH / 'method_loop.py']}}
    (BATCH / 'records/factorial_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k not in ['first_target_change_witnesses', 'unchanged_source', 'source_sha256']}))


if __name__ == '__main__':
    main()
