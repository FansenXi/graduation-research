"""Verify four method interfaces with trace forecasts or actual frozen CPU models."""
from copy import deepcopy
from dataclasses import asdict
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np


def read(path): return json.loads(path.read_text(encoding='utf8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    for name in ['root', 'fixtures', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    parser.add_argument('--real-models', action='store_true')
    args = parser.parse_args(); root = args.root.resolve()
    sys.path[:0] = [str(root), str(root/'tools'), str(root.parents[1]/'tools'), str(root.parents[1]/'src')]
    from verify_numbers import assert_payload as equal
    from hybrid_planning import Scene, choose, METHODS, validate_prior_config
    from legacy_hybrid import choose as legacy_choose
    from method_loop import validate
    cfg, protocol = read(root/'configs/server169.json'), read(root/'configs/factorial16.json')
    validate(protocol, .05); spec = validate_prior_config(protocol['planning'])
    fixtures = read(args.fixtures); assert fixtures['prior_selection_sha256'] == spec['selection_sha256']
    begun = time.monotonic(); models = None; rng = None
    if args.real_models:
        import os, torch
        assert os.environ.get('CUDA_VISIBLE_DEVICES') == '' and torch.cuda.device_count() == 0
        torch.set_num_threads(cfg['cpu_threads']); rng = torch.random.get_rng_state().clone()
        from response_learning.model import FrozenModels
        models = FrozenModels(cfg['learned_models'], cfg['response_projection'])
        assert torch.equal(rng, torch.random.get_rng_state())
    class TraceModels:
        def __init__(self, fixture):
            self.fixture = fixture; self.projection = cfg['response_projection']
            self.receipt = {'models': [{'mode': k, 'checkpoint_sha256': v['sha256']} for k, v in cfg['learned_models'].items()]}
        def forecast_many(self, scene, candidates, public, mode):
            assert mode == 'conditional'; equal(asdict(scene), self.fixture['scene'])
            equal(public, self.fixture['public'])
            source = self.fixture['original_options']
            equal([asdict(c) for c in candidates], [o['candidate'] for o in source])
            raw = np.asarray([o['learned_prediction']['raw_relative_displacement_m'] for o in source], np.float32)
            projected = np.asarray([[[s-scene.other_s_m, y-scene.other_lateral_m] for s, y in o['forecasts'][0]['states'][1:]] for o in source], np.float32)
            return raw, projected
    details = []; prior_reference = active_gate = 0
    def trace(options):
        return [{'candidate': asdict(o['candidate']), 'forecasts': [asdict(f) for f in o['forecasts']],
                 'cost': o['cost'], 'learned_prediction': o.get('learned_prediction')} for o in options]
    for fixture in fixtures['queries']:
        scene = Scene(**fixture['scene']); model = models if models is not None else TraceModels(fixture)
        outputs = {}
        for method in METHODS:
            selected, options = choose(scene, method, protocol['planning'], fixture['proposal'], fixture['public'], model)
            assert [o['candidate'].name for o in options] == ['cruise', 'slow', 'wait', 'model_proposal']
            assert np.isfinite([o['cost']['total'] for o in options]).all()
            outputs[method] = (selected, options)
        baseline, baseline_options = outputs[METHODS[0]]
        assert baseline['candidate'].name == fixture['original_selected']
        equal(trace(baseline_options), fixture['original_options'], absolute=1e-5, relative=1e-5)
        old, old_options = legacy_choose(scene, METHODS[2], protocol['planning'], fixture['proposal'], fixture['public'], model)
        selected, options = outputs[METHODS[2]]
        assert old['candidate'] == selected['candidate']
        equal(trace(options), trace(old_options), absolute=1e-5, relative=1e-5)
        metadata = deepcopy(selected['metadata']); metadata['fallback'].pop('source_candidate_forecasts')
        equal(metadata, old['metadata'], absolute=1e-5, relative=1e-5)
        blended, blended_options = outputs[METHODS[1]]
        if fixture['prior_reference'] is not None:
            ref = fixture['prior_reference']; assert blended['candidate'].name == ref['blend_selected']
            for option, expected in zip(blended_options, ref['options']):
                equal(option['cost'], expected['cost'], absolute=1e-5, relative=1e-5)
                equal(option['forecasts'][0].states[1], expected['NPC_position_at_0_2s_m'], absolute=1e-5)
            prior_reference += 1
        for method in [METHODS[2], METHODS[3]]:
            selected, options = outputs[method]; meta = selected['metadata']['fallback']
            assert len(meta['source_candidate_forecasts']) == 4
            if meta['active']:
                assert meta['all_learned_candidates_predict_overlap'] and selected['candidate'].name in meta['eligible_CV_candidate_names']
                assert all(h['collision_exposure_s'] == 0 for h in selected['cost']['hypotheses']); active_gate += 1
        details.append({'episode_id': fixture['episode_id'], 'step': fixture['step'],
                        'choices': {m: outputs[m][0]['candidate'].name for m in METHODS},
                        'targets_mps': {m: outputs[m][0]['candidate'].target_speed_mps for m in METHODS},
                        'gate_active': {m: outputs[m][0]['metadata']['fallback']['active'] for m in [METHODS[2], METHODS[3]]}})
    invalid = deepcopy(protocol['planning']); invalid['motion_prior']['family_tau_s']['vehicle_merge'] = .5
    try:
        validate_prior_config(invalid)
    except AssertionError:
        invalid_rejected = True
    else:
        raise AssertionError('Nonselected prior parameter was accepted')
    if models is not None:
        assert models.verify()['status'] == 'passed' and torch.equal(rng, torch.random.get_rng_state())
    result = {'status': 'passed', 'execution': 'frozen_CPU_models' if models is not None else 'audited_trace_forecasts',
              'audited_source_queries': len(details), 'method_queries': len(details)*4,
              'actual_model_queries_including_legacy_reference': len(details)*5 if models is not None else 0,
              'legacy_fallback_equivalence_queries': len(details), 'independent_prior_reference_queries': prior_reference,
              'active_gate_method_queries': active_gate, 'nonselected_prior_parameter_rejected': invalid_rejected,
              'frozen_models_unchanged': models.verify() if models is not None else None,
              'fixtures_sha256': sha(args.fixtures), 'selection_sha256': spec['selection_sha256'],
              'source_sha256': {n: sha(root/n) for n in ['hybrid_planning.py', 'legacy_hybrid.py', 'motion_prior.py', 'projection_base.py', 'method_loop.py']},
              'check_source_sha256': sha(Path(__file__)), 'elapsed_s': time.monotonic()-begun, 'queries': details}
    assert not args.out.exists(); args.out.write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', encoding='utf8')
    print(json.dumps({k: v for k, v in result.items() if k not in ['queries', 'source_sha256']}))


if __name__ == '__main__': main()
