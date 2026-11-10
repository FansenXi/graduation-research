"""Reconstruct every frozen learning input from original actor telemetry."""
import ast
import hashlib
import json
from pathlib import Path
import sys
import numpy as np

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT/'src')]
from public_history import PublicHistory, PublicSample, measured_sample
from method_loop import validate


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    source = ROOT/'batches/B026_learning_20261031'; manifest = read(source/'records/dataset_v2.json')
    dataset = source/'work/dataset_v2/data.npz'; assert sha(dataset) == manifest['dataset_sha256']
    arrays = np.load(dataset); windows = 0; measured_frames = 0; private_checks = 0
    for episode in manifest['episodes']:
        if not episode['windows']:
            continue
        folder = ROOT/episode['record_key']
        for name, filename in [('steps', 'steps.jsonl'), ('initial', 'initial_state.json'), ('summary', 'summary.json')]:
            assert sha(folder/filename) == episode['input_sha256'][name]
        initial = read(folder/'initial_state.json'); summary = read(folder/'summary.json')
        origin = initial['route_start']; yaw = initial.get('road_yaw_deg', initial['ego']['rotation_deg'][2])
        conflict = summary.get('conflict_s_m', initial['protocol'].get('merge_conflict_s_m' if episode['family'] == 'vehicle_merge' else 'conflict_s_m'))
        selected = np.flatnonzero(arrays['episode'] == episode['episode_index'])
        anchors = {int(arrays['anchor_step'][k]): k for k in selected}; history = PublicHistory()
        for step, line in enumerate((folder/'steps.jsonl').read_text('utf-8').splitlines()):
            row = json.loads(line); actors = row.get('actors') or {role: row.get(role) for role in ['ego', 'other']}
            if any(not isinstance(actors.get(role), dict) for role in ['ego', 'other']):
                break
            history.push(measured_sample(row['frame'], row['time_s'], actors, origin, yaw)); measured_frames += 1
            if step in anchors:
                value = history.features(episode['family'], conflict)
                assert np.array_equal(np.asarray(value['values'], np.float32), arrays['history'][anchors[step]])
                assert np.allclose(np.diff(value['sample_times_s']), .2, atol=1e-7)
                assert value['sample_frames'][-1] == row['frame']
                windows += 1
                if private_checks < 100:
                    altered = {**actors, 'npc_parameters': {'decision_start_s': -9999, 'margin': 9000}, 'seed': -42}
                    assert measured_sample(row['frame'], row['time_s'], altered, origin, yaw) == history.samples[-1]
                    private_checks += 1
    assert windows == len(arrays['history']) == 2893
    invalid = 0
    for kind in ['short', 'gap', 'nan', 'unknown_family']:
        h = PublicHistory()
        try:
            if kind in ['short', 'unknown_family']:
                for k in range(21 if kind == 'unknown_family' else 20):
                    h.push(PublicSample(k, k*.05, 0., 1., 8., -3.5, 0., 0.))
                h.features('invalid' if kind == 'unknown_family' else 'vehicle_merge', 16.)
            elif kind == 'gap':
                h.push(PublicSample(0, 0., 0., 1., 8., -3.5, 0., 0.)); h.push(PublicSample(2, .1, 0., 1., 8., -3.5, 0., 0.))
            else:
                h.push(PublicSample(0, 0., float('nan'), 1., 8., -3.5, 0., 0.))
        except ValueError:
            invalid += 1
        else:
            raise AssertionError(kind)
    parent = ROOT/'batches/B027_readiness_20261031'; cfg = read(parent/'configs/server169.json')
    same = {name: sha(BATCH/name) for name in cfg['source_files'] if name != 'method_loop.py'}
    assert all(sha(parent/name) == digest for name, digest in same.items())
    for name in ['features.py', 'projection.py']:
        assert sha(source/name) == sha(BATCH/'response_learning'/name)
    trees = [ast.parse(p.read_text('utf-8')) for p in [source/'learning.py', BATCH/'response_learning/model_base.py']]
    for tree in trees:
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.module == 'features':
                node.level = 0
    assert ast.dump(trees[0], include_attributes=False) == ast.dump(trees[1], include_attributes=False)
    for name in ['pilot6', 'factorial24']:
        validate(read(BATCH/f'configs/{name}.json'), .05)
    receipt = {'status': 'passed', 'frozen_dataset_sha256': sha(dataset), 'feature_windows_exactly_reconstructed': windows,
               'measured_frames': measured_frames, 'private_field_invariance_checks': private_checks,
               'invalid_inputs_rejected': invalid, 'byte_identical_parent_runtime_files': same,
               'feature_and_projection_identical_to_B026': True, 'model_base_only_relative_import_changed': True,
               'history_source_sha256': sha(BATCH/'public_history.py'), 'check_source_sha256': sha(Path(__file__))}
    (BATCH/'records/public_history_checks.json').write_text(json.dumps(receipt, indent=2)+'\n', 'utf-8')
    print(json.dumps({k: v for k, v in receipt.items() if k not in ['byte_identical_parent_runtime_files']}))


if __name__ == '__main__':
    main()
