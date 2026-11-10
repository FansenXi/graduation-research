"""Check the observation boundary and both new runtime entry points on CPU."""
from dataclasses import replace
import argparse
import ast
import importlib
import json
from pathlib import Path
import runpy
import sys
import unittest

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT/'src'))
from client import build_case, load_assets, read, run_core
from trajectory_game.policy_models import TemporalPolicyModel, temporal_features


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    if not args.run_id.isidentifier():
        parser.error('run-id must be an identifier')
    f = runpy.run_path(str(ROOT/'batches/B045_modular_mvp_20261102/tools/check_cpu_behavior.py'))
    test = unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(f['Checks']))
    assert test.wasSuccessful()
    modules = read(ROOT/'plans/architecture/modules.json')['modules']
    for item in modules:
        module = importlib.import_module('trajectory_game.'+item['id'])
        assert set(module.__all__) == set(item['symbols']), item['id']
        tree = ast.parse((ROOT/item['path']).read_text(encoding='utf-8'), feature_version=(3, 10))
        imports = {x.module.split('.')[0] for x in ast.walk(tree)
                   if isinstance(x, ast.ImportFrom) and x.level and x.module}
        assert imports <= set(item['dependencies']), item['id']
    assets = load_assets(read(BATCH/'configs/models.json'), lambda item: ROOT/item['project_source'])
    clock, ego, ped = f['CLOCK'], f['EGO'], f['PED']
    asset = assets['temporal']
    model = TemporalPolicyModel({'asset_json': asset['asset_json'], 'asset_sha256': asset['sha256']}, clock)
    current = f['observation'](f['state'](ped), f['state'](ego, (8., 0.), (2., 0.)), 20)
    vectors = []
    for speed in (1., 4.):
        observed = f['observation'](f['state'](ped), f['state'](ego, (5., 0.), (speed, 0.)), 14)
        history = f['ObservationSample'](observed.observation_id, 14, 14, observed.own_state, observed.observed_actors)
        unavailable = replace(history, observation_id='unavailable', observed_frame=15, available_frame=21)
        features, evidence = temporal_features(replace(current, history=(history, unavailable)), 20, clock)
        assert evidence['history_observed_frame'] == 14
        vectors.append(features)
    assert vectors[0][:7] == vectors[1][:7]
    sensitivity = abs(model.probability(vectors[0])-model.probability(vectors[1]))
    assert sensitivity > .001, sensitivity
    base, protocol = read(BATCH/'configs/base.json'), read(BATCH/'configs/physical.json')
    root = BATCH/'runs'/args.run_id
    root.mkdir(parents=True, exist_ok=False)
    results = []
    for case in protocol['cases']:
        if case['seed'] != 7301:
            continue
        config = build_case(base, protocol, case, assets)
        config['resources']['backend'] = 'point'
        config['scene']['actors'][1]['motion'].pop('walker_acceleration_gain', None)
        source = root/f'{case["name"]}.json'
        source.write_text(json.dumps(config), encoding='utf-8')
        out = root/case['name']
        assert run_core(['--config', str(source), '--out', str(out)]) == 0
        episode = read(out/'pilot_summary.json')['episodes'][0]
        assert not episode['fault']
        reactions, queries, observations = 0, 0, 0
        with (out/case['name']/'steps.jsonl').open(encoding='utf-8') as stream:
            for line in stream:
                row = json.loads(line)
                frame = row['world_frame']['frame']
                for evidence in row['ego_evidence'].values():
                    if 'observed_frame' in evidence:
                        observations += 1
                        assert evidence['observed_frame'] <= evidence['available_frame'] <= frame
                    if evidence['reason'] == 'occupied_crossing':
                        reactions += 1
                        assert evidence['target_speed_mps'] == 0
                for decision in row['decisions'].values():
                    evidence = decision['policy_evidence']
                    if 'proceed_probability' in evidence:
                        queries += 1
                        assert decision['proposed_intent']['action'] != 'PROCEED' or evidence['gap_safe']
        assert (case['intervention'] == 'reactive') == bool(observations)
        assert (case['policy'] == 'temporal') == bool(queries)
        results.append(dict(case, outcome=episode['task_outcome'], frames=episode['frame_count'],
                            reactive_yield_frames=reactions, temporal_queries=queries))
    assert any(row['reactive_yield_frames'] > 0 for row in results)
    data = {'status': 'passed', 'regression_checks': test.testsRun, 'modules': len(modules),
            'unavailable_history_excluded': True, 'probability_change_with_same_current': sensitivity,
            'cases': results}
    (BATCH/'results/preflight.json').write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(data))


if __name__ == '__main__':
    main()
