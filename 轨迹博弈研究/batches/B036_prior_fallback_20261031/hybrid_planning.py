"""Four matched combinations of frozen conditional prediction, motion prior and CV gate."""
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import numpy as np
import base_planning as base
from learned_planning import Scene, choose as learned_choose
from planning import choose as motion_choose
from legacy_hybrid import choose as legacy_choose
from motion_prior import transform

METHODS = ['mlp_conditional', 'mlp_conditional_motionblend', 'mlp_conditional_cv_fallback', 'mlp_conditional_motionblend_cv_fallback']
ROOT = Path(__file__).resolve().parent
SELECTION_BYTES = (ROOT/'motion_prior_selection.json').read_bytes()
PROTOCOL_BYTES = (ROOT/'motion_prior_protocol.json').read_bytes()
SELECTION_SHA = hashlib.sha256(SELECTION_BYTES).hexdigest()
PROTOCOL_SHA = hashlib.sha256(PROTOCOL_BYTES).hexdigest()
SELECTION = json.loads(SELECTION_BYTES)
PROTOCOL = json.loads(PROTOCOL_BYTES)


def validate_prior_config(config):
    prior = config['motion_prior']
    assert prior['selection_sha256'] == SELECTION_SHA
    assert prior['protocol_sha256'] == PROTOCOL_SHA == SELECTION['protocol_sha256']
    assert prior['projection'] == PROTOCOL['projection']
    expected = {}
    for family in PROTOCOL['families']:
        selected = SELECTION['selection']['conditional'][family]['blend']
        assert selected['method'] == 'blend' and selected['eligible']
        expected[family] = selected['tau_s']
    assert prior['family_tau_s'] == expected
    return prior


def overlap(option):
    return any(h['collision_exposure_s'] > 0. for h in option['cost']['hypotheses'])


def apply_gate(scene, config, proposal, selected, options, metadata, method, source_predictor):
    all_overlap = all(overlap(o) for o in options)
    reason = 'learned_candidate_set_has_zero_overlap_option'; cv_options = []
    effective = options
    if all_overlap:
        _, cv_options = motion_choose(scene, 'cv', config, proposal)
        assert [x['candidate'] for x in cv_options] == [x['candidate'] for x in options]
        eligible = [o for o in cv_options if not overlap(o)]
        if eligible:
            selected = min(eligible, key=lambda x: x['cost']['total']); effective = cv_options
            reason = 'motion_reference_zero_overlap_action'
        else:
            reason = 'both_predictors_have_no_zero_overlap_action'
    active = reason == 'motion_reference_zero_overlap_action'
    output = {**metadata, 'predictor': method, 'effective_predictor': 'cv' if active else source_predictor,
              'fallback': {'all_learned_candidates_predict_overlap': all_overlap, 'active': active, 'reason': reason,
                           'reference_scope': 'Complete6second nominal candidate; same measured state and candidate/cost functions.',
                           'original_learned_choice': min(options, key=lambda x: x['cost']['total'])['candidate'].name,
                           'learned_candidate_costs': {o['candidate'].name: o['cost'] for o in options},
                           'eligible_CV_candidate_names': [o['candidate'].name for o in cv_options if not overlap(o)],
                           'source_candidate_forecasts': [{'candidate': o['candidate'].name,
                                                          'forecasts': [asdict(f) for f in o['forecasts']],
                                                          'learned_prediction': o.get('learned_prediction')} for o in options]}}
    return {**selected, 'metadata': output}, effective


def choose(scene, method, config=None, proposal_speed_mps=None, public=None, models=None):
    if method not in METHODS:
        raise ValueError('Registered prior/fallback factorial method required')
    if method == 'mlp_conditional':
        return legacy_choose(scene, method, config, proposal_speed_mps, public, models)
    if method == 'mlp_conditional_cv_fallback':
        learned, options = learned_choose(scene, 'mlp_conditional', config, proposal_speed_mps, public, models)
        return apply_gate(scene, config, proposal_speed_mps, learned, options, learned['metadata'], method, 'mlp_conditional')
    prior = validate_prior_config(config)
    assert prior['projection'] == models.projection
    for entry in models.receipt['models']:
        assert entry['checkpoint_sha256'] == PROTOCOL['checkpoints'][entry['mode']]
    learned, original = learned_choose(scene, 'mlp_conditional', config, proposal_speed_mps, public, models)
    h = np.asarray(public['values'], dtype=np.float32)
    relative = np.asarray([[[s-scene.other_s_m, y-scene.other_lateral_m] for s, y in o['forecasts'][0].states[1:]] for o in original], dtype=np.float32)
    tau = prior['family_tau_s'][scene.family]
    blended = transform(np.repeat(h[None], len(original), axis=0), relative, 'blend', tau, prior['projection'])
    options, forecasts = [], []
    for i, option in enumerate(original):
        points = ((scene.other_s_m, scene.other_lateral_m), *tuple((scene.other_s_m+float(s), scene.other_lateral_m+float(y)) for s, y in blended[i]))
        forecast = base.Forecast(1., points, 'validation_selected_motion_blend')
        raw = option['learned_prediction']['raw_relative_displacement_m']
        options.append({'candidate': option['candidate'], 'forecasts': [forecast],
                        'cost': base.cost(scene, option['candidate'], [forecast], config),
                        'learned_prediction': {'raw_relative_displacement_m': raw,
                                              'mean_projection_change_m': float(np.linalg.norm(np.asarray(raw)-blended[i], axis=1).mean()),
                                              'motion_prior_mean_change_m': float(np.linalg.norm(blended[i]-relative[i], axis=1).mean())}})
        forecasts.append({'candidate': option['candidate'].name,
                          'original_forecast': asdict(option['forecasts'][0]), 'blended_forecast': asdict(forecast),
                          'raw_relative_displacement_m': raw, 'original_cost': option['cost'], 'blended_cost': options[-1]['cost']})
    blended_choice = min(options, key=lambda x: x['cost']['total'])
    selected, effective = blended_choice, options
    metadata = {**learned['metadata'], 'predictor': method, 'effective_predictor': 'mlp_conditional_motionblend',
                'motion_prior': {'active': True, 'kind': 'exponential_current_velocity_blend', 'tau_s': tau,
                                 'selection_sha256': SELECTION_SHA, 'protocol_sha256': PROTOCOL_SHA,
                                 'original_learned_choice': learned['candidate'].name,
                                 'blended_choice': blended_choice['candidate'].name, 'forecast_records': forecasts}}
    if method == 'mlp_conditional_motionblend_cv_fallback':
        return apply_gate(scene, config, proposal_speed_mps, selected, options, metadata, method, 'mlp_conditional_motionblend')
    return {**selected, 'metadata': metadata}, effective
