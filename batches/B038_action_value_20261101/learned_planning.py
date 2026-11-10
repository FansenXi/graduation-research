"""Frozen learned forecasts inside the existing common candidate and cost planner."""
from dataclasses import asdict
import numpy as np
import base_planning as base
from planning import Scene, choose as original_choose


def choose(scene, method, config=None, proposal_speed_mps=None, public=None, models=None):
    selected, original_options = original_choose(scene, 'cv', config, proposal_speed_mps)
    if method == 'cv':
        return {**selected, 'metadata': {**selected['metadata'], 'public_response_history': public}}, original_options
    if method not in ['mlp_conditional', 'mlp_unconditioned'] or public is None or models is None:
        raise ValueError('Frozen learned predictor and public history required')
    cfg = {**base.DEFAULTS, **(config or {})}
    if cfg['dt_s'] != .2 or cfg['horizon_steps'] != 30:
        raise ValueError('Frozen response model requires30steps of0.2seconds')
    common_metadata = selected['metadata']
    mode = method.removeprefix('mlp_'); candidates = [x['candidate'] for x in original_options]
    raw, projected = models.forecast_many(scene, candidates, public, mode)
    options = []
    for index, candidate in enumerate(candidates):
        points = ((scene.other_s_m, scene.other_lateral_m), *tuple((scene.other_s_m+float(ds), scene.other_lateral_m+float(dy)) for ds, dy in projected[index]))
        forecasts = [base.Forecast(1., points, 'frozen_'+mode+'_projected')]
        options.append({'candidate': candidate, 'forecasts': forecasts, 'cost': base.cost(scene, candidate, forecasts, cfg),
                        'learned_prediction': {'raw_relative_displacement_m': raw[index].tolist(),
                                               'mean_projection_change_m': float(np.linalg.norm(raw[index]-projected[index], axis=1).mean())}})
    selected = min(options, key=lambda x: x['cost']['total'])
    metadata = {'predictor': method, 'public_response_history': public, 'forecast_modes': 1, 'weights_device': 'cpu',
                'checkpoints': {x['mode']: x['checkpoint_sha256'] for x in models.receipt['models']},
                'query_prefix_masking': True, 'causal_route_speed_projection': True,
                'effective_scene': asdict(scene), 'observation_compensation': False,
                'other_observation_age_s': scene.other_observation_age_s,
                'goal_braking_candidates': cfg.get('goal_braking_candidates', False),
                'maximum_candidate_speed_mps': common_metadata['maximum_candidate_speed_mps'],
                'proposal_speed_used_mps': common_metadata['proposal_speed_used_mps']}
    return {**selected, 'metadata': metadata}, options
