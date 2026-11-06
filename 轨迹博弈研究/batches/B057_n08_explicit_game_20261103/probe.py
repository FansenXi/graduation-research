"""Compare causal self-vehicle rankings and inspect archived intervention outcomes."""
import argparse
from dataclasses import dataclass, asdict
import hashlib
import json
import math
from pathlib import Path
from statistics import median
from time import perf_counter_ns

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]
B052 = ROOT / 'batches/B052_n07_temporal_holdout_20261103'
B056 = ROOT / 'batches/B056_n08_crossing_probe_20261103'
B038 = ROOT / 'batches/B038_action_value_20261101'


@dataclass(frozen=True)
class Body:
    s: float
    l: float
    vs: float
    vl: float
    half_s: float
    half_l: float


@dataclass(frozen=True)
class Input:
    frame: int
    observed_frame: int
    available_frame: int
    ego: Body
    pedestrian: Body
    conflict_s: float
    lane_bounds: tuple


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_trace(path, expected):
    assert digest(path) == expected, path
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def body(actor):
    s, lateral = actor['position_sl_m']
    vs, vl = actor['velocity_sl_m']
    return Body(s, lateral, vs, vl, max(abs(p[0]-s) for p in actor['box_vertices_sl_m']),
                max(abs(p[1]-lateral) for p in actor['box_vertices_sl_m']))


def causal_input(rows, frame, config, params):
    row = rows[frame]
    ego = body(row['world_frame']['actors']['ego'])
    delivered = row['per_actor_observations'].get('ego')
    if delivered:
        observation = delivered['observed_actors'][0]
        assert observation['actor_id'] == 'ped_01' and observation['valid']
        observed, available = observation['observed_frame'], observation['available_frame']
    else:
        available = frame
        observed = frame-params['synthetic_observation_delay_frames']
        observation = rows[observed]['world_frame']['actors']['ped_01']
    assert 0 <= observed <= available <= frame
    public = config['scene']['public_geometry']
    return Input(frame, observed, available, ego, body(observation), public['conflict_s_m'],
                 tuple(public['ego_lane_lateral_bounds_m']))


def ego_rollout(state, action, steps, p):
    e, dt = state.ego, p['physics_dt_s']
    x, speed = e.s, e.vs
    samples = [(x, e.l, speed)]
    for step in range(1, steps+1):
        if step >= p['commands_lag_frames']:
            target = p['candidate_speeds_mps'][action] if step < p['intervention_frames']+p['commands_lag_frames'] else p['release_target_mps']
            delta = min(p['ego_acceleration_mps2']*dt, max(-p['ego_braking_mps2']*dt, target-speed))
            speed = max(0., speed+delta)
        x += speed*dt
        samples.append((x, e.l, speed))
    return samples


def pedestrian_rollout(state, ego, style, p):
    actor, own = state.pedestrian, state.ego
    dt = p['physics_dt_s']
    age = (state.frame-state.observed_frame)*dt
    x, lateral = actor.s+actor.vs*age, actor.l+actor.vl*age
    if style == 'cv':
        return [(x+i*actor.vs*dt, lateral+i*actor.vl*dt, math.hypot(actor.vs, actor.vl))
                for i in range(len(ego))]
    speed = max(0., -actor.vl)
    committed = speed > p['stopped_speed_mps']
    samples = [(x, lateral, speed)]
    stop = p['stopped_speed_mps']
    exit_l = state.lane_bounds[0]-actor.half_l-p['safety_buffer_m']
    for step in range(1, len(ego)):
        ego_s, _, ego_speed = ego[max(0, step-p['pedestrian_reaction_frames'])]
        ego_passed = ego_s-own.half_s > x+actor.half_s
        distance = x-actor.half_s-own.half_s-ego_s
        travel = max(0., lateral-exit_l)/p['pedestrian_nominal_speed_mps']
        time_to_arrive = max(0., distance)/max(.01, ego_speed)
        safe_gap = distance > p['safety_buffer_m'] and (ego_speed <= stop
                   or time_to_arrive > travel+p['pedestrian_min_acceptance_gap_s'])
        if step >= p['pedestrian_reaction_frames']:
            if style == 'gap':
                committed |= ego_passed or safe_gap
            elif style == 'wait_for_pass':
                committed |= ego_passed
            elif style == 'spontaneous_start':
                committed |= step >= p['uncertain_start_after_frames']
            else:
                raise ValueError(style)
        if committed:
            speed = min(p['pedestrian_nominal_speed_mps'], speed+p['pedestrian_acceleration_mps2']*dt)
            lateral -= speed*dt
        samples.append((x, lateral, speed))
    return samples


def score(state, ego, ped, p):
    """Compute one branch's cost from matching 50-ms samples."""
    dt, safe = p['physics_dt_s'], p['safety_buffer_m']
    own, other = state.ego, state.pedestrian
    clearance = min(math.hypot(max(0., abs(ex-px)-own.half_s-other.half_s),
                               max(0., abs(ey-py)-own.half_l-other.half_l))
                    for (ex, ey, _), (px, py, _) in zip(ego, ped))
    scale = p['release_target_mps']*(len(ego)-1)*dt
    progress = max(0., 1-(ego[-1][0]-ego[0][0])/scale)
    low_speed = p['stopped_speed_mps']
    wait_ego = sum(v <= low_speed and x-own.half_s < state.conflict_s for x, _, v in ego[1:])/(len(ego)-1)
    wait_ped = sum(v <= low_speed and y > state.lane_bounds[0]-other.half_l for _, y, v in ped[1:])/(len(ped)-1)
    effort = sum(((b[2]-a[2])/dt/p['ego_braking_mps2'])**2 for a,b in zip(ego, ego[1:]))/(len(ego)-1)
    unweighted = {'risk': (max(0., safe-clearance)/safe)**2, 'ego_progress_deficit': progress,
                  'ego_wait': wait_ego, 'pedestrian_wait': wait_ped, 'ego_effort': effort}
    costs = {k: v*p['cost_weights'][k] for k, v in unweighted.items()}
    return {'feasible_clearance': clearance >= safe, 'min_clearance_m': clearance,
            'costs': costs, 'total': sum(costs.values()),
            'pedestrian_delta_l_m': ped[-1][1]-ped[0][1]}


def gap_gate(state, ego, p):
    observed = state.pedestrian
    lower, upper = state.lane_bounds
    margin = p['expanded_crossing_lateral_margin_m']
    occupied = observed.l+observed.half_l >= lower-margin and observed.l-observed.half_l <= upper+margin
    enters = max(s+state.ego.half_s for s, _, _ in ego) >= state.conflict_s-observed.half_s
    approach = state.ego.s-state.ego.half_s < state.conflict_s+observed.half_s
    return not (occupied and enters and approach)


def predict(state, horizon, p):
    steps = round(horizon/p['physics_dt_s'])
    method_weights = {'constant_velocity': {'cv': 1.}, 'expanded_gap_rule': {'cv': 1.},
                      'finite_gap_response': {'gap': 1.}, 'finite_response_mixture': p['response_weights']}
    estimates = {method: {} for method in method_weights}
    for action in p['candidate_speeds_mps']:
        ego = ego_rollout(state, action, steps, p)
        branches = {style: score(state, ego, pedestrian_rollout(state, ego, style, p), p)
                    for style in ('cv', 'gap', 'wait_for_pass', 'spontaneous_start')}
        for method, weights in method_weights.items():
            costs = {key: sum(weights[style]*branches[style]['costs'][key] for style in weights)
                     for key in p['cost_weights']}
            margin_feasible = all(branches[style]['feasible_clearance'] for style in weights)
            rule_feasible = method != 'expanded_gap_rule' or gap_gate(state, ego, p)
            estimates[method][action] = {
                'feasible': margin_feasible and rule_feasible, 'feasible_clearance': margin_feasible,
                'gap_gate': rule_feasible, 'costs': costs, 'total': sum(costs.values()),
                'branches': {style: branches[style] for style in weights}}
    return {method: rank(values) for method, values in estimates.items()}


def rank(values):
    ordered = sorted(values, key=lambda action: (not values[action]['feasible'], values[action]['total']))
    selected = next((action for action in ordered if values[action]['feasible']), None)
    return {'ranked_actions': ordered, 'selected': selected, 'no_feasible_candidate': selected is None,
            'candidates': values}


def score_recorded(state, traces, horizon, p):
    """Label only after predictions are complete, using actual candidate suffixes."""
    last = state.frame+round(horizon/p['physics_dt_s'])
    values = {}
    for action, trace in traces.items():
        assert last < len(trace)
        samples = trace[state.frame:last+1]
        tracks = [[body(row['world_frame']['actors'][actor]) for row in samples] for actor in ('ego','ped_01')]
        ex, pe = [[(b.s, b.l, math.hypot(b.vs, b.vl)) for b in track] for track in tracks]
        value = score(state, ex, pe, p)
        contacts = [event for r in samples for event in r['world_frame']['contact_events']]
        value['feasible'] = value['feasible_clearance'] and not contacts
        value['window_contact_events'] = len(contacts)
        values[action] = value
    return rank(values)


def point_diagnostics(base, p):
    result = load(B056 / 'results/point_intervention_v3.json')
    protocol = load(B056 / 'batch.json')
    cases = {c['name']: c for c in result['cases']}
    assert result['status'] == 'passed' and result['backend'] == 'point'
    assert result['base_config_sha256'] == digest(B052 / 'configs/base.json')
    assert p['candidate_speeds_mps'] == protocol['speed_mps']
    assert p['intervention_frames'] == protocol['duration_frames']
    runs = B056 / 'runs' / result['run_id']
    out = []
    for policy in protocol['pedestrian_policies']:
        for seed_text, frame in protocol['intervention_frames_by_seed'].items():
            seed = int(seed_text)
            names = {action: f'{policy}_{action}_s{seed}' for action in p['candidate_speeds_mps']}
            traces = {a: read_trace(runs/n/n/'steps.jsonl', cases[n]['steps_sha256']) for a,n in names.items()}
            reference = traces['hold']
            assert all(a['world_frame']['actors'] == b['world_frame']['actors']
                       for trace in traces.values()
                       for a, b in zip(reference[:frame+1], trace[:frame+1]))
            state = causal_input(reference[:frame+1], frame, base, p)
            assert all(causal_input(trace[:frame+1], frame, base, p) == state for trace in traces.values())
            results = []
            for h in p['horizons_s']:
                ranking = predict(state, h, p)
                recorded = score_recorded(state, traces, h, p)
                results.append({'horizon_s': h, 'model_rankings': ranking, 'recorded_suffix_oracle': recorded})
            out.append({'seed': seed, 'actual_pedestrian_policy_for_evaluation_only': policy, 'input': asdict(state),
                        'case_step_hashes': {a: cases[n]['steps_sha256'] for a,n in names.items()},
                        'actual_case_outcomes': {a: cases[n]['task_outcome'] for a,n in names.items()},
                        'comparisons': results})
    return out


def mutual_wait(base, p):
    run = 'n07_temporal_holdout_v3'
    manifest = {x['path']: x['sha256'] for x in load(B052 / f'records/receipts/{run}/raw_manifest.json')}
    episode = 'belief_reactive_s7301'
    relative = f'core/{episode}/{episode}/steps.jsonl'
    rows = read_trace(B052 / f'records/raw/{run}' / relative, manifest[relative])
    decisions = []
    for frame in p['mutual_wait_frames']:
        row = rows[frame]
        decision = row['decisions'].get('ped_01')
        observed = row['per_actor_observations']['ped_01']['observed_frame']
        if decision:
            costs = decision['scores']
            assert all(math.isclose(sum(v for k,v in s.items() if k.endswith('_cost') and k != 'total_cost'),
                                    s['total_cost'], abs_tol=1e-12) for s in costs)
            assert next(s for s in costs if s['candidate_id'] == decision['selected_candidate_id'])['total_cost'] == min(s['total_cost'] for s in costs)
        decisions.append({'frame': frame, 'pedestrian_phase': row['plans']['ped_01']['phase'],
                          'pedestrian_observation_age_frames': frame-observed,
                          'ego_trigger': row['ego_evidence']['ego']['reason'],
                          'belief': row['beliefs']['ped_01']['hypothesis_probabilities'],
                          'decision': None if not decision else {k: decision[k] for k in ('policy_version','selected_candidate_id','scores')}})
    frame = p['mutual_wait_frames'][-1]
    state = causal_input(rows[:frame+1], frame, base, p)
    assert rows[frame]['ego_evidence']['ego']['target_speed_mps'] == 0
    return {'episode': episode, 'steps_sha256': manifest[relative],
            'pedestrian_belief_policy_decisions': decisions, 'ego_causal_input': asdict(state),
            'ego_recovery_counterfactual_model_only': [{'horizon_s': h, 'rankings': predict(state, h, p)} for h in p['horizons_s']]}, state


def merge_evidence():
    path = B038 / 'results/action24_value_v1/action_values.json'
    result = load(path)
    assert result['status'] == 'passed'
    groups = []
    for g in result['groups']:
        realized = [{'method': c['method'], 'status': c['status'],
                     'ego_goal_time_s': c['ego_goal_time_s'], 'npc_goal_time_s': c['NPC_goal_time_s'],
                     'minimum_clearance_m': c['minimum_clearance_m']}
                    for c in g['cases']]
        assert g['pareto_actions_on_two_goal_times'] == ['action_fast']
        groups.append({'seed': g['seed'], 'variant': g['variant'], 'style': g['NPC_style'],
                       'two_goal_time_pareto': g['pareto_actions_on_two_goal_times'], 'oracle_only': realized})
    return {'source_sha256': digest(path), 'observed_release_contact_cases': sum(c['status'] == 'collision' for g in groups for c in g['oracle_only']), 'groups': groups}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    config = BATCH / 'configs/probe.json'
    p = load(config)
    assert math.isclose(sum(p['response_weights'].values()), 1)
    base = load(B052 / 'configs/base.json')
    point = point_diagnostics(base, p)
    wait, state = mutual_wait(base, p)
    out = {'status': 'passed', 'configuration_sha256': digest(config), 'new_carla_runs': 0,
           'point_comparisons': point, 'mutual_wait': wait, 'merge_intervention_oracle': merge_evidence()}
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(out, indent=2)+'\n', encoding='utf-8')
        times = []
        for _ in range(p['timing_repeats']):
            start = perf_counter_ns()
            predict(state, max(p['horizons_s']), p)
            times.append((perf_counter_ns()-start)/1e6)
        args.out.with_name('timing.json').write_text(json.dumps({'horizon_s': max(p['horizons_s']),
            'physics_steps': round(max(p['horizons_s'])/p['physics_dt_s']), 'ego_candidates': 3,
            'branches_per_candidate_including_cv': 4, 'repeats': len(times), 'median_ms': median(times),
            'p95_ms': sorted(times)[math.ceil(.95*len(times))-1]}, indent=2)+'\n', encoding='utf-8')
    else:
        print(json.dumps(out, indent=2))


if __name__ == '__main__':
    main()
