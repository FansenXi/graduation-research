"""Exercise continuous stability and preserve the parent physical frame loop."""
from pathlib import Path
from copy import deepcopy
import ast
import hashlib
import json
import sys
import math
import tempfile
from types import SimpleNamespace

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
from settlement import StabilitySettings, evaluate_window, acknowledge_spawn


def main():
    protocol = json.loads((BATCH / 'configs/calibration3.json').read_text('utf-8'))
    settings = StabilitySettings.from_protocol(protocol)
    parent = ROOT / 'batches/B019_visibility_20261031/records/raw/grounded_visibility_calibration3_v1'
    failure_root = ROOT / 'batches/B013_visibility_20261031/records/raw/moving_visibility_geometry4_v4'
    failure = json.loads((failure_root / 'visible_static_pedestrian_s113_scripted/occluder_settling_trace.json').read_text('utf-8'))
    assert not evaluate_window(failure, settings)['accepted']
    assert not evaluate_window(failure[:21], settings)['accepted']
    trace = [{'world_frame': 100 + i, 'state': {'position_m': [1. + i * .0005, 2., .01],
              'rotation_deg': [0., 0., 179.98 + i * .01], 'velocity_mps': [.01, 0., 0.]}} for i in range(5)]
    assert evaluate_window(trace, settings)['accepted']
    assert not evaluate_window(trace[:4], settings)['accepted']
    rejected = 0
    for field, index, value in [('velocity_mps', 0, .051), ('position_m', 2, .03), ('rotation_deg', 1, .2)]:
        changed = deepcopy(trace); changed[-1]['state'][field][index] = value
        assert not evaluate_window(changed, settings)['accepted']; rejected += 1
    invalid = 0
    for kind in ['gap', 'nan', 'dimension']:
        changed = deepcopy(trace)
        if kind == 'gap': changed[-1]['world_frame'] += 1
        elif kind == 'nan': changed[-1]['state']['velocity_mps'][0] = float('nan')
        else: changed[-1]['state']['rotation_deg'] = [0., 0.]
        try: evaluate_window(changed, settings)
        except ValueError: invalid += 1
        else: raise AssertionError('Invalid trace accepted')
    for field, value in [('settling_required_frames', True), ('settling_required_frames', 2),
                         ('maximum_settling_speed_mps', float('nan')), ('maximum_settling_position_span_m', 0.)]:
        changed = dict(protocol); changed[field] = value
        try: StabilitySettings.from_protocol(changed)
        except ValueError: invalid += 1
        else: raise AssertionError('Invalid stability configuration accepted')
    tree = ast.parse((BATCH / 'closed_loop.py').read_text('utf-8'))
    fixture = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'fixture')
    freeze = next(n for n in fixture.body if isinstance(n, ast.FunctionDef) and n.name == 'freeze_occluder')
    with tempfile.TemporaryDirectory(dir=BATCH / 'work', prefix='continuous_gate_') as temporary:
        out = Path(temporary)
        assert out.resolve().is_relative_to((BATCH / 'work').resolve())
        moving = deepcopy(trace); moving[0]['state']['velocity_mps'] = [.2, 0., 0.]
        calls = []; state = trace[-1]['state']
        namespace = {'math': math, 'json': json, 'out': out, 'p': protocol,
                     'StabilitySettings': StabilitySettings, 'evaluate_window': evaluate_window,
                     'settling_trace': moving, 'actor_state': lambda actor: deepcopy(state),
                     'occluder': SimpleNamespace(set_simulate_physics=lambda value: calls.append(value)),
                     'world': SimpleNamespace(get_snapshot=lambda: SimpleNamespace(frame=104)), 'settlements': [],
                     'atomic_json': lambda path, value: path.write_text(json.dumps(value), 'utf-8')}
        exec(compile(ast.fix_missing_locations(ast.Module(body=[freeze], type_ignores=[])), '<freeze>', 'exec'), namespace)
        try: namespace['freeze_occluder']('preparation', 0.)
        except RuntimeError as error: assert str(error) == 'Occluder not continuously settled'
        else: raise AssertionError('Transient low speed accepted')
        assert not calls and not namespace['settlements']
        namespace['settling_trace'] = trace
        assert namespace['freeze_occluder']('preparation', 0.) == state
        attempts = json.loads((out / 'occluder_freeze_attempts.json').read_text())
        assert [a['accepted'] for a in attempts] == [False, True]
        assert calls == [False] and len(namespace['settlements']) == 1
    def physical_loop(path):
        tree = ast.parse(path.read_text('utf-8'))
        loop = next(n for n in ast.walk(tree) if isinstance(n, ast.For) and ast.unparse(n.target) == 'step')
        loop.body = [n for n in loop.body if not (isinstance(n, ast.If) and
                     ('spawn_occluder(' in ast.unparse(n) or 'freeze_occluder(' in ast.unparse(n) or 'acknowledge_spawn(' in ast.unparse(n)))]
        return ast.dump(loop, include_attributes=False)
    assert physical_loop(BATCH / 'closed_loop.py') == physical_loop(parent / 'source/closed_loop.py')
    unchanged = {}
    for path in (parent / 'source').rglob('*.py'):
        rel = path.relative_to(parent / 'source')
        if rel.as_posix() in ['closed_loop.py', 'settlement.py']: continue
        local = BATCH / rel if len(rel.parts) == 1 else ROOT / 'src' / rel
        assert local.read_bytes() == path.read_bytes(), rel
        unchanged[rel.as_posix()] = hashlib.sha256(local.read_bytes()).hexdigest()
    expected = {'id': 1, 'position_m': [2., 3., .01], 'rotation_deg': [0., 0., 1.], 'velocity_mps': [0., 0., 0.]}
    actual = {**deepcopy(expected), 'id': 2}
    receipt = {'status': 'requested', 'source_actor_id': 1, 'actor_id': 2, 'requested_world_frame': 100, 'target_state': expected, 'physics_enabled': False}
    accepted = acknowledge_spawn(receipt, actual, 101, .05)
    assert accepted['status'] == 'passed'
    assert acknowledge_spawn(receipt, actual, 100, .05)['status'] == 'failed'
    assert acknowledge_spawn(receipt, actual, 102, .05)['status'] == 'failed'
    zero = {**deepcopy(actual), 'position_m': [0., 0., 0.]}
    assert acknowledge_spawn(receipt, zero, 101, .05)['status'] == 'failed'
    wrong_actor = {**deepcopy(actual), 'id': 3}
    assert acknowledge_spawn(receipt, wrong_actor, 101, .05)['status'] == 'failed'
    moving = {**deepcopy(actual), 'velocity_mps': [.2, 0., 0.]}
    assert acknowledge_spawn(receipt, moving, 101, .05)['status'] == 'failed'
    result = {'status': 'passed', 'parent_failure_and_transient_apex_rejected': True,
              'stable_and_wrapped_rotation_accepted': True, 'grounded_pose_acknowledgement_cases': 6, 'motion_rejections': rejected,
              'rejected_and_accepted_freezes_recorded_before_physics_change': True,
              'invalid_inputs_rejected': invalid, 'physical_frame_loop_unchanged_except_fixture_events': True,
              'inherited_runtime_files_unchanged': unchanged,
              'source_sha256': {name: hashlib.sha256((BATCH / name).read_bytes()).hexdigest()
                                for name in ['closed_loop.py', 'settlement.py']},
              'check_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH / 'records/settlement_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k not in ['inherited_runtime_files_unchanged', 'source_sha256']}))


if __name__ == '__main__':
    main()
