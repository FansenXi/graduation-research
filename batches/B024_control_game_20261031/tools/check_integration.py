"""Check planner identity, real-frame control reconstruction and model instrumentation."""
from dataclasses import asdict
import ast
import copy
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'src'), str(ROOT / 'tools')]
from verify_numbers import assert_payload
from control_bridge import ControlBridge
from method_loop import validate
from planning import Scene, choose
from trajectory_game.response_rules import vehicle_control
from model_adapter import SimLingoAdapter

def read(path): return json.loads(path.read_text('utf-8'))
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


class RemoveSensorMetadata(ast.NodeTransformer):
    def visit_Assign(self, node):
        for target in node.targets:
            base = target.value if isinstance(target, ast.Subscript) else target
            if isinstance(base, ast.Attribute) and isinstance(base.value, ast.Name) and base.value.id == 'self' and base.attr == 'last_sensor_metadata':
                return None
        return self.generic_visit(node)


def main():
    p = read(BATCH / 'configs/critical6.json'); validate(p, .05)
    lineage = {}; parents = {}
    for name in ['launch.py', 'planning.py', 'base_planning.py', 'history.py', 'goals.py', 'handoff.py', 'prototypes/__init__.py', 'prototypes/terminal_candidates.py']:
        source = ROOT / 'batches/B017_slow_handoff_20261031' / name
        assert (BATCH / name).read_bytes() == source.read_bytes(); lineage[name] = sha(source); parents[name] = str(source.relative_to(ROOT))
    for name in ['speed_control.py', 'measurements.py', 'control_delivery.py']:
        source = ROOT / 'batches/B023_tracking_20261031' / name
        assert (BATCH / name).read_bytes() == source.read_bytes(); lineage[name] = sha(source); parents[name] = str(source.relative_to(ROOT))
    original = ast.parse((ROOT / 'src/trajectory_game/model_adapter.py').read_text('utf-8'))
    current = ast.parse((BATCH / 'model_adapter.py').read_text('utf-8'))
    expected = ast.dump(original, include_attributes=False)
    cleaned = RemoveSensorMetadata().visit(copy.deepcopy(current))
    a = next(n for n in original.body if isinstance(n, ast.ClassDef)); b = next(n for n in cleaned.body if isinstance(n, ast.ClassDef))
    for method in ['__init__', 'flush', 'step']:
        left = next(n for n in a.body if isinstance(n, ast.FunctionDef) and n.name == method)
        right = next(n for n in b.body if isinstance(n, ast.FunctionDef) and n.name == method)
        assert ast.dump(left, include_attributes=False) == ast.dump(right, include_attributes=False), method
    left = next(n for n in original.body if isinstance(n, ast.FunctionDef)); right = next(n for n in current.body if isinstance(n, ast.FunctionDef))
    assert ast.dump(left, include_attributes=False) == ast.dump(right, include_attributes=False)
    tracking = ROOT / 'batches/B023_tracking_20261031/records/raw/speed_tracking_steps9_v1'; audit = read(ROOT / 'batches/B023_tracking_20261031/results/pilot9/tracking_audit.json')
    proof = next(e for e in audit['episodes'] if e['episode_id'] == 'tracking_pi_hold_1p5'); folder = tracking / proof['episode_id']
    assert sha(folder / 'frames.jsonl') == proof['frames_sha256']; rows = lines(folder / 'frames.jsonl'); initial = read(folder / 'initial_state.json')
    bridge = ControlBridge(p, .05, 'pi_hold'); pairs = [ControlBridge(p, .05, mode) for mode in ['p_hold', 'pi_hold']]; prefix_equal = 0; switch = None
    for row in rows:
        projection = row['projection']; inputs = [row['step'], projection['speed_mps'], row['target_speed_mps'], projection['s_m'], projection['lateral_m'], row['state']['rotation_deg'][2], initial['road_yaw_deg']]
        target, command, state = bridge.advance(*inputs)
        assert_payload(command, row['issued_control']); assert_payload(target, row['target_speed_mps'])
        for key in row['controller_state']: assert_payload(state[key], row['controller_state'][key])
        commands = [controller.advance(*inputs) for controller in pairs]
        if row['step'] < 140:
            assert_payload(commands[0][1], commands[1][1]); assert_payload(commands[0][2]['integral_after'], commands[1][2]['integral_after']); prefix_equal += 1
        elif row['step'] == 140:
            switch = {'step': 140, 'speed_mps': projection['speed_mps'], 'commands': {mode: value[1] for mode, value in zip(['p_hold', 'pi_hold'], commands)},
                      'integral_before': {mode: value[2]['integral_before'] for mode, value in zip(['p_hold', 'pi_hold'], commands)},
                      'integral_after': {mode: value[2]['integral_after'] for mode, value in zip(['p_hold', 'pi_hold'], commands)}}
            assert_payload(commands[0][1]['throttle'], .55 * (1.5 - projection['speed_mps']))
            assert commands[0][2]['integral_after'] == 0. and commands[1][2]['integral_after'] > 1.
            assert_payload(commands[0][2]['integral_before'], commands[1][2]['integral_before'])
    assert prefix_equal == 140
    source = ROOT / 'batches/B017_slow_handoff_20261031/records/raw/slow_handoff_pilot3_v2'; parent_audit = read(ROOT / 'batches/B017_slow_handoff_20261031/results/pilot3/handoff_audit.json')
    decisions = 0
    for case in parent_audit['cases']:
        folder = source / case['episode_id']; effective = read(folder / 'initial_state.json')['protocol']
        for plan in lines(folder / 'plans.jsonl'):
            selected, options = choose(Scene(**plan['scene']), plan['method'], effective['planning'], plan['model_proposal_speed_mps'])
            assert selected['candidate'].name == plan['selected']
            payload = [{'candidate': asdict(o['candidate']), 'forecasts': [asdict(f) for f in o['forecasts']], 'cost': o['cost']} for o in options]
            assert_payload(payload, plan['options']); assert_payload(selected['metadata'], plan['planner_metadata']); decisions += 1
    cleanup_cases = []
    for mode in ['valid', 'wrong_id', 'error', 'short', 'empty']:
        adapter = SimLingoAdapter.__new__(SimLingoAdapter); sensors = [] if mode == 'empty' else [SimpleNamespace(id=17, is_listening=lambda: False)]
        adapter.owned = sensors; adapter.agent = SimpleNamespace(); adapter.carla = SimpleNamespace(command=SimpleNamespace(DestroyActor=lambda identifier: identifier)); observed = []
        def submit(batch, tick):
            observed.append((batch, tick))
            if mode == 'short': return []
            return [SimpleNamespace(actor_id=18 if mode == 'wrong_id' else 17, error='rejected' if mode == 'error' else '')]
        client = SimpleNamespace(apply_batch_sync=submit)
        try:
            adapter.close(client); assert mode in ['valid', 'empty']
            assert adapter.cleanup_receipt['status'] == 'passed' and not adapter.owned
        except RuntimeError:
            assert mode in ['wrong_id', 'error', 'short'] and adapter.cleanup_receipt['status'] == 'failed'
        assert all(tick is False for _, tick in observed); cleanup_cases.append(mode)
    invalid = 0
    for step in [-1, 1, .0]:
        try: ControlBridge(p, .05, 'pi_hold').advance(step, 1., 1.5, 0., 0., 0., 0.); raise AssertionError('Invalid frame accepted')
        except ValueError: invalid += 1
    result = {'status': 'passed', 'byte_identical_runtime_files': lineage, 'parent_paths': parents,
              'model_sensor_math_and_input_AST_identity': True, 'recorded_PI_controls_reconstructed': len(rows),
              'common_prefix_frames_compared': prefix_equal, 'handoff_switch': switch, 'parent_complete_plans_reconstructed': decisions,
              'model_cleanup_acknowledgment_cases': cleanup_cases, 'invalid_frame_sequences_rejected': invalid,
              'protocol_sha256': sha(BATCH / 'configs/critical6.json'), 'analysis_script_sha256': sha(Path(__file__)),
              'tracking_audit_sha256': sha(ROOT / 'batches/B023_tracking_20261031/results/pilot9/tracking_audit.json'),
              'parent_audit_sha256': sha(ROOT / 'batches/B017_slow_handoff_20261031/results/pilot3/handoff_audit.json')}
    (BATCH / 'records').mkdir(exist_ok=True); (BATCH / 'records/integration_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'identical_runtime_files': len(lineage), 'PI_frames': len(rows), 'common_prefix_frames': prefix_equal,
                      'complete_parent_plans': decisions, 'cleanup_cases': len(cleanup_cases), 'invalid_frames': invalid, 'switch': switch}))


if __name__ == '__main__': main()
