"""Finite response-policy tree with a shared prefix and observable branch groups."""
from dataclasses import dataclass
import itertools
import math
import base_planning as base
from planning import choose as original_choose


@dataclass(frozen=True)
class Leaf:
    candidate: base.Candidate
    forecast: base.Forecast
    own_base: float
    other_value: float
    collision_exposure_s: float


def segmented(scene, config, prefix, suffix, branch_step):
    speed = scene.ego_speed_mps; s = scene.ego_s_m; states = [(s, speed, 0.)]; dt = config['dt_s']
    for k in range(config['horizon_steps']):
        target = prefix.target_speed_mps if k < branch_step else suffix.target_speed_mps
        a = max(-config['maximum_braking_mps2'], min(config['maximum_acceleration_mps2'], (target-speed)/dt))
        updated = max(0., speed+a*dt); s += (speed+updated)*.5*dt; speed = updated
        states.append((s, speed, a))
    return base.Candidate(prefix.name+'>'+suffix.name+'@'+str(branch_step), prefix.target_speed_mps, tuple(states))


def observation_groups(forecasts, branch_step, resolution_m):
    """Connected components retain one action for every unresolved mode pair."""
    if not math.isfinite(resolution_m) or resolution_m < 0:
        raise ValueError('Finite nonnegative public observation resolution required')
    adjacency = {i: {i} for i in range(len(forecasts))}
    for i, j in itertools.combinations(range(len(forecasts)), 2):
        distance = max(math.dist(a, b) for a, b in zip(forecasts[i].states[:branch_step+1], forecasts[j].states[:branch_step+1]))
        if distance <= resolution_m:
            adjacency[i].add(j); adjacency[j].add(i)
    remaining = set(adjacency); groups = []
    while remaining:
        visited = set(); frontier = {min(remaining)}
        while frontier:
            visited |= frontier; frontier = set.union(*(adjacency[i] for i in frontier))-visited
        remaining -= visited; groups.append(tuple(sorted(visited)))
    return tuple(groups)


def aggregate(leaves, config):
    weights = [x.forecast.weight for x in leaves]
    if not leaves or any(not math.isfinite(w) or w <= 0 for w in weights) or not math.isclose(sum(weights), 1., abs_tol=1e-9):
        raise ValueError('A complete normalized finite response distribution is required')
    own = sum(x.forecast.weight*x.own_base for x in leaves)
    other = sum(x.forecast.weight*x.other_value for x in leaves)
    tail = config['tail_risk_weight']*max(0., max(x.other_value for x in leaves)-other)
    return {'total': own+other+tail, 'expected_own_base': own, 'expected_other_term': other,
            'tail_penalty': tail, 'expected_collision_exposure_s': sum(x.forecast.weight*x.collision_exposure_s for x in leaves),
            'maximum_collision_exposure_s': max(x.collision_exposure_s for x in leaves),
            'expected_ego_progress_m': sum(x.forecast.weight*(x.candidate.states[-1][0]-x.candidate.states[0][0]) for x in leaves)}


def evaluate_assignment(cache, groups, assignment, config):
    mapping = {mode: suffix for group, suffix in zip(groups, assignment) for mode in group}
    assert set(mapping) == set(range(len(cache[0])))
    leaves = [cache[mapping[mode]][mode] for mode in sorted(mapping)]
    return {'cost': aggregate(leaves, config), 'suffix_indices': tuple(mapping[k] for k in sorted(mapping)),
            'leaves': leaves, 'observation_groups': groups}


def compact(solution):
    return {'root_candidate': solution['root_candidate'], 'root_target_speed_mps': solution['root_target_speed_mps'],
            'branch_step': solution['branch_step'], 'cost': solution['cost'],
            'observation_groups': solution['observation_groups'],
            'leaves': [{'mode': x.forecast.hypothesis, 'weight': x.forecast.weight, 'candidate': x.candidate.name,
                        'suffix_index': suffix, 'own_base': x.own_base, 'other_value': x.other_value,
                        'collision_exposure_s': x.collision_exposure_s} for x, suffix in zip(solution['leaves'], solution['suffix_indices'])]}


def choose(scene, config, proposal_speed_mps, branch_time_s, resolution_m=.15, include_runtime=False):
    cfg = {**base.DEFAULTS, **config}; dt = cfg['dt_s']; ratio = branch_time_s/dt
    if not math.isfinite(ratio) or not math.isclose(ratio, round(ratio), abs_tol=1e-9) or not 1 <= round(ratio) < cfg['horizon_steps']:
        raise ValueError('Branch must follow a shared action and lie inside the horizon')
    branch = round(ratio); original, options = original_choose(scene, 'response', cfg, proposal_speed_mps)
    profiles = [x['candidate'] for x in options]; solutions = {'segmented_openloop': [], 'no_information_tree': [], 'observed_cluster_tree': [], 'ideal_information_tree': []}
    segmented_options = []
    objective_checks = prefix_checks = assignments = 0; options_per_prefix = []
    for prefix in profiles:
        cache = []; predictions = []; own_prefix = None; other_prefix = None
        for suffix in profiles:
            candidate = segmented(scene, cfg, prefix, suffix, branch); forecasts = base.response_forecast(scene, candidate, cfg)
            if prefix.name == suffix.name:
                assert candidate.states == prefix.states
            assert len({x.hypothesis for x in forecasts}) == len(forecasts)
            if own_prefix is None:
                own_prefix = candidate.states[:branch+1]; other_prefix = [x.states[:branch+2] for x in forecasts]
            assert candidate.states[:branch+1] == own_prefix
            assert [x.states[:branch+2] for x in forecasts] == other_prefix
            prefix_checks += 1
            leaves = []
            for forecast in forecasts:
                one = base.cost(scene, candidate, [base.Forecast(1., forecast.states, forecast.hypothesis)], cfg)
                term = one['hypotheses'][0]
                leaves.append(Leaf(candidate, forecast, one['total']-term['value'], term['value'], term['collision_exposure_s']))
            same = aggregate(leaves, cfg); original_cost = base.cost(scene, candidate, forecasts, cfg)
            assert math.isclose(same['total'], original_cost['total'], abs_tol=1e-8)
            objective_checks += 1; cache.append(leaves); predictions.append(forecasts)
            if include_runtime:
                segmented_options.append({'candidate': candidate, 'forecasts': forecasts, 'cost': original_cost, 'policy_tree': None})
        groups = observation_groups(predictions[0], branch, resolution_m); n = len(cache[0])
        counts = {}
        for kind, allowed in [('segmented_openloop', (tuple(range(n)),)), ('no_information_tree', (tuple(range(n)),)),
                              ('observed_cluster_tree', groups), ('ideal_information_tree', tuple((i,) for i in range(n)))]:
            count = 0
            for assignment in itertools.product(range(len(profiles)), repeat=len(allowed)):
                value = evaluate_assignment(cache, allowed, assignment, cfg)
                value.update(root_candidate=prefix.name, root_target_speed_mps=prefix.target_speed_mps, branch_step=branch)
                solutions[kind].append(value); assignments += 1; count += 1
            counts[kind] = count
        options_per_prefix.append({'prefix': prefix.name, 'observation_groups': groups, 'assignments': counts})
    order = {profile.name: index for index, profile in enumerate(profiles)}
    selected = {kind: min(values, key=lambda x: (x['cost']['total'], order[x['root_candidate']], x['suffix_indices'])) for kind, values in solutions.items()}
    values = {kind: solution['cost']['total'] for kind, solution in selected.items()}
    assert math.isclose(values['segmented_openloop'], values['no_information_tree'], abs_tol=1e-8)
    assert values['observed_cluster_tree'] <= values['segmented_openloop']+1e-8
    assert values['ideal_information_tree'] <= values['observed_cluster_tree']+1e-8
    assert values['segmented_openloop'] <= original['cost']['total']+1e-8
    result = {'constant_target_response': {'selected': original['candidate'].name, 'target_speed_mps': original['candidate'].target_speed_mps, 'cost': original['cost']},
            'solutions': {kind: compact(value) for kind, value in selected.items()},
            'checks': {'common_prefixes': prefix_checks, 'original_objective_equivalences': objective_checks,
                       'enumerated_policy_assignments': assignments, 'prefixes': options_per_prefix}}
    if include_runtime:
        trees = []
        for prefix in profiles:
            value = min((x for x in solutions['observed_cluster_tree'] if x['root_candidate'] == prefix.name),
                        key=lambda x: (x['cost']['total'], x['suffix_indices']))
            prefix_candidate = base.Candidate(prefix.name, prefix.target_speed_mps, prefix.states[:branch+1])
            trees.append({'candidate': prefix_candidate, 'forecasts': [x.forecast for x in value['leaves']], 'cost': value['cost'],
                          'policy_tree': {'branch_step': branch, 'observation_groups': value['observation_groups'],
                                          'leaves': value['leaves'], 'suffix_indices': value['suffix_indices']}})
        result['runtime'] = {'segmented_options': segmented_options, 'observed_tree_options': trees}
    return result
