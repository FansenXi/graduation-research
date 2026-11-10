"""Check exact runtime inheritance and contact-safe model sensor cleanup."""
import ast
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT/'src')]
from method_loop import validate
from model_adapter import SimLingoAdapter
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parent = ROOT/'batches/B024_control_game_20261031'; source = parent/'records/raw/common_handoff_control6_v1/source'
    manifest = json.loads((source.parent/'source_sha256.json').read_text('utf-8')); identical = {}; changed = {}
    for name, digest in manifest.items():
        assert sha(source/name) == digest
        current = ROOT/'src'/name if name.startswith('trajectory_game/') else BATCH/name
        if sha(current) == digest: identical[name] = digest
        else: changed[name] = sha(current)
    assert len(identical) == 22 and set(changed) == {'model_adapter.py'}
    trees = [ast.parse(path.read_text('utf-8')) for path in [source/'model_adapter.py', BATCH/'model_adapter.py']]
    for tree in trees:
        klass = next(node for node in tree.body if isinstance(node, ast.ClassDef))
        klass.body = [node for node in klass.body if not (isinstance(node, ast.FunctionDef) and node.name == 'close')]
    assert ast.dump(trees[0], include_attributes=False) == ast.dump(trees[1], include_attributes=False)
    p = json.loads((BATCH/'configs/factorial24.json').read_text('utf-8')); validate(p, .05)
    assert len(p['initial_variants']) == 4 and p['expected_episodes'] == 24 and p['paired_groups'] == 8
    variants = {(v['npc_parameter_overrides']['decision_start_s'], v['npc_parameter_overrides']['time_margin_s']) for v in p['initial_variants']}
    assert variants == {(gate, margin) for gate in [7.1, 7.5] for margin in [.8, 1.8]}
    cases = []
    for mode in ['valid', 'absent', 'race_absent', 'stop_error_race', 'error', 'wrong_id', 'short', 'RPC_error', 'empty']:
        obj = SimLingoAdapter.__new__(SimLingoAdapter); obj.agent = SimpleNamespace(); calls = []
        def stop():
            if mode == 'stop_error_race': raise RuntimeError('sensor disappeared')
        sensor = SimpleNamespace(id=17, is_alive=mode != 'absent', is_listening=lambda: True, stop=stop)
        obj.owned = [] if mode == 'empty' else [sensor]; obj.carla = SimpleNamespace(command=SimpleNamespace(DestroyActor=lambda identifier: identifier))
        def submit(batch, tick):
            calls.append((batch, tick))
            if mode == 'RPC_error': raise RuntimeError('transport failed')
            if mode == 'short': return []
            error = 'unable to destroy actor: not found' if mode in ['race_absent', 'stop_error_race'] else 'rejected' if mode == 'error' else ''
            return [SimpleNamespace(actor_id=0 if error else 18 if mode == 'wrong_id' else 17, error=error)]
        should_pass = mode in ['valid', 'absent', 'race_absent', 'stop_error_race', 'empty']
        try:
            obj.close(SimpleNamespace(apply_batch_sync=submit)); assert should_pass and not obj.owned
            assert obj.cleanup_receipt['status'] == 'passed'
        except RuntimeError:
            assert not should_pass and obj.cleanup_receipt['status'] == 'failed'
        assert all(tick is False for _, tick in calls)
        if mode in ['absent', 'empty']: assert not calls
        cases.append({'case': mode, 'expected_success': should_pass, 'receipt': obj.cleanup_receipt})
    result = {'status': 'passed', 'parent_run': 'common_handoff_control6_v1', 'identical_runtime_files': identical,
              'changed_runtime_files': changed, 'change': 'Model sensor cleanup accepts confirmed prior removal and acknowledged not-found races; inference and all control/planning code unchanged.',
              'adapter_except_cleanup_AST_identity': True, 'expected_episodes': 24, 'private_factor_cells': len(variants), 'cleanup_cases': cases,
              'protocol_sha256': sha(BATCH/'configs/factorial24.json'), 'check_script_sha256': sha(Path(__file__))}
    (BATCH/'records/factorial_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    print(json.dumps({'status':'passed','identical_runtime_files':len(identical),'factor_cells':4,'cleanup_cases':len(cases)}))


if __name__ == '__main__': main()
