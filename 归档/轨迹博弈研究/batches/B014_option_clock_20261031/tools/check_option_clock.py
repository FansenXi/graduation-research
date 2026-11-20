"""Check reset equivalence and independent phase deadlines on audited pilot states."""
from dataclasses import asdict, replace
from pathlib import Path
import ast
import hashlib
import json
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'tools')]
from option_clock import OptionClock
from planning import Scene, choose
from segment_candidates import candidates
from verify_numbers import assert_payload


def read(p): return json.loads(p.read_text('utf-8'))
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def options_payload(options):
    return [{'candidate': asdict(o['candidate']), 'forecasts': [asdict(f) for f in o['forecasts']], 'cost': o['cost']} for o in options]


def main():
    protocol_path = BATCH / 'configs/pilot4.draft.json'
    p = read(protocol_path)
    reset = p['initial_variants'][0]['planning']
    preserve = p['initial_variants'][1]['planning']
    assert {k: v for k, v in reset.items() if k != 'option_clock_mode'} == {k: v for k, v in preserve.items() if k != 'option_clock_mode'}
    assert p['methods'] == ['cv', 'response'] and p['expected_episodes'] == 4 and p['paired_groups'] == 2
    run = ROOT / 'batches/B007_segments_20261031/records/raw/segment_pilot4_v1'
    audit = ROOT / 'batches/B007_segments_20261031/results/pilot4/segment_pairs.json'
    assert read(audit)['checks']['status'] == 'passed' and read(run / 'status.json')['stage'] == 'passed'
    equivalence = 0
    replay_changes = []
    inputs = {}
    for path in sorted(run.glob('*/plans.jsonl')):
        summary = read(path.parent / 'summary.json')
        cfg = read(path.parent / 'initial_state.json')['protocol']['planning']
        plans = [json.loads(t) for t in path.read_text('utf-8').splitlines()]
        for plan in plans:
            scene = Scene(**plan['scene'])
            selected, options = choose(scene, summary['method'], {**cfg, 'option_clock_mode': 'reset'}, plan['model_proposal_speed_mps'])
            assert selected['candidate'].name == plan['selected']
            assert_payload(options_payload(options), plan['options'])
            equivalence += 1
        if summary['initial_variant'] == 'segments':
            clock = OptionClock(preserve, .05)
            first = None
            changed = 0
            for plan in plans:
                context = clock.begin(plan['step'])
                scene = replace(Scene(**plan['scene']), **context)
                selected, options = choose(scene, summary['method'], preserve, plan['model_proposal_speed_mps'])
                after = clock.commit(selected['candidate'].name, plan['step'])
                old_target = next(o['candidate']['target_speed_mps'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])
                differs = abs(old_target - selected['candidate'].target_speed_mps) > 1e-8
                changed += differs
                if first is None and differs:
                    first = {'step': plan['step'], 'time_s': plan['step'] * .05, 'scene': asdict(scene),
                             'reset_candidate': plan['selected'], 'reset_target_mps': old_target,
                             'preserved_candidate': selected['candidate'].name,
                             'preserved_target_mps': selected['candidate'].target_speed_mps,
                             'clock_after': after}
            replay_changes.append({'episode_id': summary['episode_id'], 'same_executed_state_target_changes': changed,
                                   'first_change': first, 'execution': 'Shadow decisions on fixed recorded states; controls not physically executed.'})
        inputs[path.relative_to(ROOT).as_posix()] = sha(path)
    assert equivalence == 324
    scene = Scene('vehicle_merge', 4., 2.5, 11., -3.5, 0., 0., 16.)
    phase_steps = 0
    for profile in preserve['segment_profiles']:
        for mode, cfg in [('reset', reset), ('preserve', preserve)]:
            clock = OptionClock(cfg, .05)
            release = None
            for index in range(12):
                step = 40 + index * 4
                context = clock.begin(step)
                current = replace(scene, **context)
                generated = next(c for c in candidates(current, cfg, 3.) if c.name == profile['name'])
                elapsed = index * .2 if mode == 'preserve' else 0.
                expected_target = profile['before_speed_mps'] if elapsed < profile['switch_time_s'] - 1e-8 else profile['after_speed_mps']
                assert generated.target_speed_mps == expected_target
                s, speed = scene.ego_s_m, scene.ego_speed_mps
                for k, state in enumerate(generated.states[1:]):
                    target = profile['before_speed_mps'] if elapsed + k * .2 < profile['switch_time_s'] - 1e-8 else profile['after_speed_mps']
                    a = min(2., max(-4., (target - speed) / .2))
                    new_speed = max(0., speed + a * .2)
                    s += (speed + new_speed) * .1
                    assert_payload(state, (s, new_speed, a))
                    speed = new_speed
                after = clock.commit(profile['name'], step)
                expected_release = 2. + profile['switch_time_s'] + (index * .2 if mode == 'reset' else 0.)
                assert_payload(after['promised_switch_time_s'], expected_release)
                if release is not None and mode == 'preserve': assert after['promised_switch_time_s'] == release
                release = after['promised_switch_time_s']
                phase_steps += 1
    clock = OptionClock(preserve, .05)
    clock.begin(40); clock.commit('slow_resume_12', 40)
    clock.begin(44); clock.commit('wait', 44)
    assert clock.active is None
    assert clock.begin(48) == {'option_name': None, 'option_elapsed_s': 0.}
    restarted = clock.commit('slow_resume_12', 48)
    assert restarted['start_step'] == 48
    rejected = 0
    operations = [lambda: OptionClock({**preserve, 'option_clock_mode': 'invalid'}, .05),
                  lambda: OptionClock(preserve, 0.), lambda: clock.begin(49),
                  lambda: clock.commit('wait', 52), lambda: Scene('vehicle_merge', 4., 2., 11., -3.5, 0., 0., 16., option_elapsed_s=1.),
                  lambda: replace(scene, option_name='slow_resume_12', option_elapsed_s=float('nan')),
                  lambda: choose(replace(scene, option_name='unknown'), 'cv', preserve, 3.),
                  lambda: choose(replace(scene, option_name='slow_resume_12'), 'cv', reset, 3.)]
    for operation in operations:
        try: operation()
        except ValueError: rejected += 1
        else: raise AssertionError('Invalid clock operation accepted')
    def control_ast(path):
        return ast.dump(next(n for n in ast.walk(ast.parse(path.read_text('utf-8'))) if isinstance(n, ast.FunctionDef) and n.name == 'control'), include_attributes=False)
    assert control_ast(BATCH / 'method_loop.py') == control_ast(run / 'source/method_loop.py')
    assert sha(BATCH / 'base_planning.py') == sha(run / 'source/base_planning.py')
    unchanged = 0
    for name, digest in read(BATCH / 'records/parent_source_sha256.json')['files'].items():
        if name not in ['planning.py', 'segment_candidates.py', 'method_loop.py']:
            assert sha(BATCH / name) == sha(run / 'source' / name) == digest
            unchanged += 1
    sources = [Path(__file__), protocol_path, BATCH / 'option_clock.py', BATCH / 'planning.py', BATCH / 'segment_candidates.py', BATCH / 'method_loop.py']
    result = {'status': 'passed', 'physical_status': 'not_dispatched', 'reset_equivalent_real_plans': equivalence,
              'independent_phase_and_rollout_checks': phase_steps, 'rejections': rejected,
              'preemption_and_restart': 'passed', 'physical_control_function_AST': 'unchanged', 'cost_and_forecasts_source': 'unchanged',
              'unchanged_parent_runtime_files': unchanged,
              'recorded_state_shadow_decisions': replay_changes, 'physical_audit_sha256': sha(audit), 'input_sha256': inputs,
              'source_sha256': {f.relative_to(ROOT).as_posix(): sha(f) for f in sources}}
    (BATCH / 'records/option_clock_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k not in ['recorded_state_shadow_decisions', 'input_sha256', 'source_sha256']}))


if __name__ == '__main__': main()
