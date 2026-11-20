"""Check numerical parity, artifact binding, and common-runner assembly."""
import argparse
from dataclasses import replace
import json
from pathlib import Path
import runpy
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
BATCH = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT/'src'))
from client import build_case, load_assets, read, run_core
from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import FeatureFrame
from trajectory_game.policy_models import FrozenPpo, SpeedPrior


def write(path, value):
    path.write_text(json.dumps(value, indent=2)+'\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run-id', required=True)
    args = parser.parse_args()
    if not args.run_id.isidentifier():
        parser.error('run-id must be a simple identifier')
    old = ROOT/'batches/B041_feature_calibrated_npc_20261102'
    sys.path.insert(0, str(old))
    from npc_policy import Policy

    fixtures = runpy.run_path(str(ROOT/'batches/B045_modular_mvp_20261102/tools/check_cpu_behavior.py'))
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(fixtures['Checks'])
    regression = unittest.TextTestRunner().run(suite)
    assert regression.wasSuccessful()
    clock, ped, ego = fixtures['CLOCK'], fixtures['PED'], fixtures['EGO']
    state, context = fixtures['state'], fixtures['context']
    manifest = read(BATCH/'configs/models.json')
    assets = load_assets(manifest, lambda item: ROOT/item['project_source'])
    differences = {}
    for kind in ('empirical', 'neural'):
        prior = SpeedPrior({'kind': kind, 'weight': .15, 'asset_sha256': assets[kind]['sha256'],
                            'asset_json': assets[kind]['asset_json']}, clock)
        reference = Policy(old, 'pedestrian_cross', 2963, 'learned' if kind == 'neural' else kind,
                           ped.initial_state.position_sl_m, ped.task.final_goal.region['center_sl_m'])
        errors = []
        for frame in range(0, 75, 5):
            fitted = .1 if frame < 30 else 1.3
            feature = FeatureFrame(ped.actor_id, ped.feature_spec.spec_id, frame, frame,
                                   {'speed_fit_past_1s': fitted}, {'speed_fit_past_1s': True})
            ctx = replace(context(frame=frame), features=feature)
            probabilities, evidence = prior.distribution(ctx)
            expected = reference.prior(evidence['speed_bin'], evidence['age_bin']).sum(1)
            errors.extend(abs(a-float(b)) for a, b in zip(probabilities, expected))
            assert prior.distribution(ctx)[1]['state_age_s'] == evidence['state_age_s']
        assert prior.distribution(context(frame=80))[0] is None
        differences[kind] = max(errors)

    source = assets['ppo']
    ppo = FrozenPpo({'asset_sha256': source['sha256'], 'asset_json': source['asset_json']}, clock)
    reference = Policy(old, 'pedestrian_cross', 2963, 'baseline',
                       ped.initial_state.position_sl_m, ped.task.final_goal.region['center_sl_m']).response
    errors = []
    for frame in range(0, 50, 5):
        other = state(ego, (frame*.1, 0.), (2.+frame*.01, 0.))
        ctx = context(frame=frame, other=other)
        probabilities, evidence = ppo.probabilities(ctx, .6, 1.1)
        expected = reference.probabilities(evidence['features'])
        errors.extend(abs(a-float(b)) for a, b in zip(probabilities, expected))
    differences['ppo'] = max(errors)
    assert max(differences.values()) <= 1e-6, differences

    base = read(BATCH/'configs/base.json')
    protocol = read(BATCH/'configs/primary.json')
    root = BATCH/'runs'/args.run_id
    root.mkdir(parents=True, exist_ok=False)
    cases = []
    for case in protocol['cases']:
        if case['intervention'] != 'hold':
            continue
        config = build_case(base, protocol, case, assets)
        config['resources']['backend'] = 'point'
        config['scene']['actors'][1]['motion'].pop('walker_acceleration_gain', None)
        path = root/f'{case["name"]}.json'
        write(path, config)
        spec = load_run_spec(path)
        if case['policy'] == 'ppo':
            config['scene']['actors'][1]['behavior']['policy_model']['asset_sha256'] = '0'*64
            damaged = root/'corrupt_asset.json'
            write(damaged, config)
            try:
                load_run_spec(damaged)
            except ValueError as error:
                assert 'SHA256' in str(error)
            else:
                raise AssertionError('corrupt artifact accepted')
        out = root/case['name']
        assert run_core(['--config', str(path), '--out', str(out)]) == 0
        episode = read(out/'pilot_summary.json')['episodes'][0]
        assert episode['fault'] is None
        count = 0
        with (out/case['name']/'steps.jsonl').open(encoding='utf-8') as stream:
            for line in stream:
                row = json.loads(line)
                for decision in row['decisions'].values():
                    evidence = decision['policy_evidence']
                    if evidence.get('asset_sha256'):
                        assert evidence['asset_sha256'] == assets[case['policy']]['sha256']
                        count += 1
        assert count > 0 if case['policy'] in assets else count == 0
        cases.append(dict(case, outcome=episode['task_outcome'], frames=episode['frame_count'],
                          model_queries=count, architecture=spec.architecture_id))
    result = {'status': 'passed', 'cpu_regressions': regression.testsRun,
              'max_probability_difference': differences, 'artifact_rejection': True, 'cases': cases}
    (BATCH/'results').mkdir(exist_ok=True)
    write(BATCH/'results/local_preflight.json', result)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
