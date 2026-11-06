"""Reject malformed or unacknowledged control batches and preserve the physics clock."""
from pathlib import Path
from types import SimpleNamespace
import ast
import hashlib
import json
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
from control_delivery import apply_controls


def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


class Client:
    def __init__(self, fault=None):
        self.calls = []
        self.fault = fault

    def apply_batch_sync(self, commands, tick):
        assert tick is False
        self.calls.append((commands, tick))
        replies = [SimpleNamespace(actor_id=value[1], error='') for value in commands]
        if self.fault == 'RPC': raise RuntimeError('controlled RPC failure')
        if self.fault == 'short': return replies[:-1]
        if self.fault == 'extra': return replies + [SimpleNamespace(actor_id=99, error='')]
        if self.fault == 'order': return replies[::-1]
        if self.fault == 'error': replies[0].error = 'controlled actor failure'
        return replies


def main():
    api = SimpleNamespace(VehicleControl=lambda **k: SimpleNamespace(**k),
                          WalkerControl=lambda **k: SimpleNamespace(**k),
                          Vector3D=lambda **k: SimpleNamespace(**k),
                          command=SimpleNamespace(ApplyVehicleControl=lambda identity, command: ('vehicle', identity, command),
                                                  ApplyWalkerControl=lambda identity, command: ('walker', identity, command)))
    actors = {'ego': SimpleNamespace(id=101), 'crosser': SimpleNamespace(id=202)}
    commands = {'ego': {'steer': .1, 'throttle': .4, 'brake': 0.},
                'crosser': {'speed': 1.3, 'direction': [.6, -.8, 0.]}}
    client = Client()
    receipt = apply_controls(client, api, actors, commands)
    assert receipt['status'] == 'passed' and not receipt['errors'] and len(client.calls) == 1
    assert [(r['role'], r['actor_id']) for r in receipt['requests']] == [('ego', 101), ('crosser', 202)]
    sent = client.calls[0][0]
    assert [(v[0], v[1]) for v in sent] == [('vehicle', 101), ('walker', 202)]
    assert sent[0][2].steer == .1 and sent[1][2].speed == 1.3
    assert (sent[1][2].direction.x, sent[1][2].direction.y, sent[1][2].direction.z) == (.6, -.8, 0.)
    vehicle_pair = {'ego': commands['ego'], 'crosser': {'steer': 0., 'throttle': 0., 'brake': 1.}}
    assert apply_controls(Client(), api, actors, vehicle_pair)['status'] == 'passed'
    assert apply_controls(Client(), api, {'ego': actors['ego']}, {'ego': commands['ego']})['status'] == 'passed'
    for fault in ['RPC', 'short', 'extra', 'order', 'error']:
        client = Client(fault)
        result = apply_controls(client, api, actors, commands)
        assert result['status'] == 'failed' and result['errors'] and result['requested_world_tick'] is False
        assert len(client.calls) == 1
    invalid = [({}, {}), (actors, {'ego': commands['ego']}),
               ({'ego': actors['ego'], 'crosser': actors['ego']}, commands),
               (actors, {**commands, 'ego': {'steer': float('nan'), 'throttle': .4, 'brake': 0.}}),
               (actors, {**commands, 'ego': {'steer': 0., 'throttle': 1.1, 'brake': 0.}}),
               (actors, {**commands, 'ego': {'steer': 0., 'throttle': True, 'brake': 0.}}),
               (actors, {**commands, 'crosser': {'speed': 1.3, 'direction': [0., 0., 0.]}}),
               (actors, {**commands, 'crosser': {'speed': float('inf'), 'direction': [1., 0., 0.]}}),
               (actors, {**commands, 'crosser': {'speed': 1.3, 'direction': [1., 0.]}}),
               (actors, {**commands, 'ego': {'acceleration': .4}})]
    for mapping, values in invalid:
        client = Client()
        try: apply_controls(client, api, mapping, values)
        except ValueError: pass
        else: raise AssertionError('Malformed control reached the server')
        assert not client.calls
    helper_tree = ast.parse((BATCH / 'control_delivery.py').read_text('utf-8'))
    batches = [n for n in ast.walk(helper_tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'apply_batch_sync']
    assert len(batches) == 1 and isinstance(batches[0].args[1], ast.Constant) and batches[0].args[1].value is False
    new = ast.parse((BATCH / 'closed_loop.py').read_text('utf-8'))
    old_path = BATCH / 'records/raw/moving_visibility_calibration3_v1/source/closed_loop.py'
    old = ast.parse(old_path.read_text('utf-8'))
    def ticks(tree):
        return [ast.dump(n, include_attributes=False) for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'tick']
    assert ticks(new) == ticks(old)
    assert not any(isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'apply_control' for n in ast.walk(new))
    unchanged = {}
    for name in ['observer.py', 'visibility.py', 'pair_model.py', 'joint_prediction.py', 'goals.py']:
        assert sha(BATCH / name) == sha(old_path.parent / name)
        unchanged[name] = sha(BATCH / name)
    sources = [Path(__file__), BATCH / 'control_delivery.py', BATCH / 'closed_loop.py']
    result = {'status': 'passed', 'physical_status': 'pending', 'valid_control_grids': 3,
              'server_failure_modes': 5, 'malformed_command_rejections': len(invalid),
              'batch_world_tick': False, 'physical_world_tick_AST': 'unchanged',
              'actor_apply_control_calls': 0, 'unchanged_observation_prediction_and_goal_sources': unchanged,
              'source_sha256': {p.relative_to(ROOT).as_posix(): sha(p) for p in sources}}
    (BATCH / 'records/control_delivery_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k not in ['source_sha256', 'unchanged_observation_prediction_and_goal_sources']}))


if __name__ == '__main__': main()
