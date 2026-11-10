"""Fixed ego methods behind a common public-state planning interface."""
from dataclasses import asdict
import math
import base_planning as base
from learned_planning import Scene, choose as learned_choose
from tree_planning import choose as tree_choose

METHODS = ['cv', 'mlp_conditional', 'mlp_unconditioned', 'segmented_response', 'observed_tree']
ACTIONS = ['action_hold', 'action_yield', 'action_medium', 'action_fast']


def choose(scene, method, config, proposal_speed_mps=None, public=None, models=None,
           intervention_elapsed_s=None, intervention=None):
    if method in ACTIONS:
        if intervention is None or intervention_elapsed_s is None or not math.isfinite(intervention_elapsed_s) or intervention_elapsed_s < 0:
            raise ValueError('Measured action intervention time and fixed schedule required')
        inside = intervention_elapsed_s < intervention['action_intervention_s']
        target = config['action_target_speeds_mps'][method] if inside else intervention['action_release_target_mps']
        candidate = base.Candidate(method+('_intervention' if inside else '_release'), target,
                                   ((scene.ego_s_m, scene.ego_speed_mps, 0.),))
        selected = {'candidate': candidate, 'forecasts': [], 'cost': None,
                    'metadata': {'predictor': 'fixed_action_intervention', 'method': method,
                                 'elapsed_s': intervention_elapsed_s, 'intervention_active': inside,
                                 'public_response_history': public}}
        return selected, [{k: v for k, v in selected.items() if k != 'metadata'}]
    if method not in METHODS or public is None:
        raise ValueError('Registered frozen method and measured public history required')
    if method in METHODS[:3]:
        return learned_choose(scene, method, config, proposal_speed_mps, public, models)
    selected, options = tree_choose(scene, method, config, proposal_speed_mps)
    return {**selected, 'metadata': {**selected['metadata'], 'public_response_history': public}}, options


def option_trace(option):
    return {'candidate': asdict(option['candidate']), 'forecasts': [asdict(x) for x in option['forecasts']],
            'cost': option['cost'], 'policy_tree': option.get('policy_tree'),
            'learned_prediction': option.get('learned_prediction')}
