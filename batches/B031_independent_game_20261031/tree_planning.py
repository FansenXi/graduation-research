"""Executable shared root actions with complete branch trajectories in the trace."""
from dataclasses import asdict
from planning import Scene, choose as original_choose
from contingency import choose as build_trees


def choose(scene, method, config=None, proposal_speed_mps=None):
    if method == 'response':
        selected, options = original_choose(scene, 'response', config, proposal_speed_mps)
        options = [{**x, 'policy_tree': None} for x in options]
        return {**selected, 'metadata': {**selected['metadata'], 'candidate_structure': 'constant_target'}}, options
    if method not in ['segmented_response', 'observed_tree']:
        raise ValueError('Registered constant, segmented or observed-tree response required')
    result = build_trees(scene, config, proposal_speed_mps, config['branch_time_s'], config['observation_resolution_m'], include_runtime=True)
    if method == 'segmented_response':
        options = result['runtime']['segmented_options']
    else:
        options = []
        for option in result['runtime']['observed_tree_options']:
            tree = option['policy_tree']
            trace = {'branch_step': tree['branch_step'], 'observation_groups': tree['observation_groups'],
                     'suffix_indices': tree['suffix_indices'],
                     'leaves': [{'candidate': asdict(x.candidate), 'forecast': asdict(x.forecast), 'own_base': x.own_base,
                                 'other_value': x.other_value, 'collision_exposure_s': x.collision_exposure_s} for x in tree['leaves']]}
            options.append({**option, 'policy_tree': trace})
    selected = min(options, key=lambda x: x['cost']['total'])
    metadata = {'predictor': 'response', 'candidate_structure': method, 'branch_time_s': config['branch_time_s'],
                'observation_position_resolution_m': config['observation_resolution_m'],
                'executed_component': 'Shared root target; next planning uses new measured state.',
                'reference_constant_target_choice': result['constant_target_response']['selected'],
                'solver_checks': result['checks'], 'effective_scene': asdict(scene),
                'goal_braking_candidates': config.get('goal_braking_candidates', False),
                'maximum_candidate_speed_mps': config['maximum_candidate_speed_mps']}
    return {**selected, 'metadata': metadata}, options
