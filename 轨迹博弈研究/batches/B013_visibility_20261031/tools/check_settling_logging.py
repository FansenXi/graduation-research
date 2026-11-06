"""Check that rejected freeze speeds are recorded and never freeze the actor."""
from pathlib import Path
from types import SimpleNamespace
import ast
import hashlib
import json
import math
import tempfile

BATCH = Path(__file__).resolve().parents[1]


def main():
    path = BATCH / 'closed_loop.py'
    tree = ast.parse(path.read_text('utf-8'))
    fixture = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'fixture')
    freeze = next(n for n in fixture.body if isinstance(n, ast.FunctionDef) and n.name == 'freeze_occluder')
    code = compile(ast.fix_missing_locations(ast.Module(body=[freeze], type_ignores=[])), str(path), 'exec')
    work = BATCH / 'work'
    work.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=work, prefix='settling_check_') as folder:
        out = Path(folder)
        assert out.resolve().is_relative_to(work.resolve())
        calls = []
        state = {'position_m': [1., 2., .1], 'velocity_mps': [.2, 0., 0.]}
        namespace = {'math': math, 'json': json, 'out': out, 'p': {'maximum_settling_speed_mps': .05},
                     'actor_state': lambda actor: dict(state),
                     'occluder': SimpleNamespace(set_simulate_physics=lambda value: calls.append(value)),
                     'world': SimpleNamespace(get_snapshot=lambda: SimpleNamespace(frame=123)), 'settlements': [],
                     'atomic_json': lambda target, value: target.write_text(json.dumps(value), 'utf-8')}
        exec(code, namespace)
        try:
            namespace['freeze_occluder']('initial', 0.)
        except RuntimeError as error:
            assert str(error) == 'Occluder not settled'
        else:
            raise AssertionError('Unsafe freeze accepted')
        attempts = json.loads((out / 'occluder_freeze_attempts.json').read_text())
        assert len(attempts) == 1 and attempts[0]['speed_mps'] == .2 and not attempts[0]['accepted']
        assert not calls and not namespace['settlements']
        state['velocity_mps'] = [.04, 0., 0.]
        namespace['freeze_occluder']('initial', 0.)
        attempts = json.loads((out / 'occluder_freeze_attempts.json').read_text())
        assert len(attempts) == 2 and attempts[1]['accepted'] and attempts[1]['speed_mps'] == .04
        assert calls == [False] and len(namespace['settlements']) == 1
        assert namespace['settlements'][0]['speed_before_freeze_mps'] == .04
    result = {'status': 'passed', 'rejected_freeze_speed_recorded_before_error': True,
              'rejected_actor_remains_physical': True, 'accepted_freeze_and_state_recorded': True,
              'source_sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
              'check_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH / 'records/settling_logging_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
