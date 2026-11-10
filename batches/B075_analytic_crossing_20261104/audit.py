"""Verify the matched branches and separate first decisions from outcomes."""

import argparse
from itertools import combinations
import json
from pathlib import Path
import sys
from types import SimpleNamespace

from client import BATCH, load_template, make_case, read, write
from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import ActionCandidate, PreviewTiming
from trajectory_game.motion import preview_candidate

sys.path.insert(0, str(BATCH.parent/'B073_crossing_variation_20261104'))
from coverage_checks import (actor_state, check_trace, compare_prefix, control_diff, digest, frozen_runtime,
                             physical_metrics, read_map, require, speed)


def bound(state, axis, function):
    return function(point[axis] for point in state['box_vertices_sl_m'])


def first_frame(rows, start, predicate):
    return next((i for i in range(start, len(rows)) if predicate(rows[i])), None)


def elapsed(frame, start, dt):
    return None if frame is None else (frame-start)*dt


def describe_branch(row):
    ego, walker = (actor_state(row, key) for key in ('ego', 'ped_01'))
    return {
        'ego_position_sl_m': ego['position_sl_m'],
        'ego_speed_mps': speed(ego),
        'walker_position_sl_m': walker['position_sl_m'],
        'walker_speed_mps': speed(walker),
        'gap_m': bound(walker, 0, min)-bound(ego, 0, max),
    }


def crossing_metrics(rows, result, specs, config, protocol):
    metrics = physical_metrics(rows, result, specs, protocol)
    branch = protocol['branch_frame']
    dt = config['clock']['physics_step_ns']/1e9
    buffer = protocol['ego_planning']['risk_buffer_m']
    ready = protocol['walker_ready_frame']
    require(len(rows) > branch, 'episode terminated before intervention')
    require(all(speed(actor_state(row, 'ped_01')) <= .1 for row in rows[:ready]),
            'walker moved before the scheduled decision start')
    intent = first_frame(rows, ready, lambda row: row['decisions'].get('ped_01', {}).get(
        'proposed_intent', {}).get('action') == 'PROCEED')
    initial_l = actor_state(rows[branch], 'ped_01')['position_sl_m'][1]
    moves = first_frame(rows, branch, lambda row: actor_state(row, 'ped_01')['position_sl_m'][1] < initial_l-.05)
    clears = first_frame(rows, branch, lambda row: bound(actor_state(row, 'ped_01'), 1, max)
                         <= bound(actor_state(row, 'ego'), 1, min)-buffer)
    approach = first_frame(rows, branch, lambda row: bound(actor_state(row, 'ego'), 0, max)
                           >= bound(actor_state(row, 'ped_01'), 0, min))
    passed = first_frame(rows, branch, lambda row: bound(actor_state(row, 'ego'), 0, min)
                         > bound(actor_state(row, 'ped_01'), 0, max))
    ego_wait = sum(speed(actor_state(row, 'ego')) <= specs['ego']['motion']['stop_speed_epsilon']
                   for row in rows[branch:metrics['goal_frames']['ego']])
    evidence = rows[branch]['ego_evidence'].get('ego', {})
    forecast = {}
    for method, item in evidence.get('comparisons', {}).items():
        forecast[method] = {'selected_action': item['selected_action'], 'clearances_m': {
            name: candidate['minimum_clearance_m'] for name, candidate in item['candidates'].items()}}
    observation = rows[branch]['per_actor_observations']['ego']
    observation_receipt = None if observation is None else {
        key: observation[key] for key in ('observation_id','observed_frame','available_frame')}
    metrics.update(branch_state=describe_branch(rows[branch]), first_forecasts=forecast,
                   branch_observation=observation_receipt,
                   selected_action=evidence.get('selected_action'), first_proceed_s=elapsed(intent,branch,dt),
                   walker_motion_s=elapsed(moves,branch,dt), walker_clear_s=elapsed(clears,branch,dt),
                   ego_reaches_crossing_s=elapsed(approach,branch,dt), ego_clears_crossing_s=elapsed(passed,branch,dt),
                   ego_wait_before_goal_s=ego_wait*dt,
                   goal_time_from_branch_s={key: elapsed(frame,branch,dt) for key,frame in metrics['goal_frames'].items()})
    return metrics


def waiting_gap_margin(rows, spec, start):
    """Replay the rule's time test over the fixed-slow waiting phase."""
    walker = next(actor for actor in spec.scene.actors if actor.role == 'npc')
    key = walker.actor_id
    margin = spec.scene.public_geometry.conflict_margin_m
    response = walker.response
    dt = spec.clock.physics_step_ns/1e9
    samples = []
    for frame, row in enumerate(rows[start:], start):
        decision = row['decisions'].get(key)
        if not decision:
            continue
        action = decision['proposed_intent']['action']
        if action == 'PROCEED':
            break
        candidates = [item for item in decision['candidates'] if item['action'] == 'PROCEED']
        if action != 'WAIT' or not candidates:
            continue
        observation = row['per_actor_observations'][key]
        state = actor_state(row, key)
        other = observation['observed_actors'][0]
        longitudinal, lateral = other['position_sl_m']
        half_s = max(abs(p[0]-longitudinal) for p in other['box_vertices_sl_m'])
        half_l = max(abs(p[1]-lateral) for p in other['box_vertices_sl_m'])
        walker_half_l = max(abs(p[1]-state['position_sl_m'][1]) for p in state['box_vertices_sl_m'])
        remaining = spec.scene.public_geometry.conflict_s_m-half_s-longitudinal
        if remaining <= 0:
            break
        velocity = other['velocity_sl_m'][0]
        if velocity <= walker.motion.stop_speed_epsilon:
            continue
        plan = row['plans'][key]
        intent = row['active_intents'][key]['intent']
        context = SimpleNamespace(
            active_intent=SimpleNamespace(intent=SimpleNamespace(**intent)),
            active_plan=SimpleNamespace(phase=plan['phase'], samples=[SimpleNamespace(**s) for s in plan['samples']]),
            own_feedback=SimpleNamespace(frame=frame, own_state=SimpleNamespace(**state),
                                         control_readback=row['world_frame']['feedback'][key]['control_readback']))
        candidate = min(candidates,
                        key=lambda item: abs(item['desired_speed_mps']-walker.motion.desired_speed_mps))
        proceed = ActionCandidate(candidate['candidate_id'], 'PROCEED', walker.task.final_goal,
                                  candidate['desired_speed_mps'])
        timing = PreviewTiming(frame,walker.reaction_delay.frames,1,response.horizon_frames,response.step_frames,
                               spec.clock.physics_step_ns)
        trajectory = preview_candidate(proceed,context,walker.motion,timing)
        threshold = lateral-half_l-walker_half_l-margin
        clear = next(((s.frame-frame)*dt for s in trajectory.samples if s.position_sl_m[1] < threshold), None)
        if clear is not None:
            eta = remaining/max(.01,velocity)
            required = clear+walker.behavior['rule_time_margin_s']
            samples.append({'frame':frame,'eta_s':eta,'required_s':required,'margin_s':eta-required})
    return {'evaluated_frames':len(samples),'largest_time_margin':max(samples,key=lambda s:s['margin_s'],default=None)}


def compare(first, second, branch, gates):
    end = min(len(first['rows']), len(second['rows']))
    different = next((i for i in range(end) if control_diff(first['commands'][i],second['commands'][i],
                                                           'ego',gates['control_tolerance'])),None)
    prefix = compare_prefix(first,second,end if different is None else different+1,gates)
    require(prefix['matches'] and (different is None or different >= branch), 'common prefix differs')
    return {'first_ego_control_difference_frame': different, 'prefix': prefix}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    template = load_template(protocol)
    summary = read(run/'pilot_summary.json')
    require(summary['status'] == 'passed', 'run failed')
    backend = summary['backend']
    runtime = frozen_runtime(run) if backend == 'carla' else None
    if runtime:
        require(read(run/'config.json')['baseline_protocol'] == protocol,'launcher protocol differs')
    cases, traces = {}, {}
    for name in protocol['arms']:
        folder = run/'cases'/name
        episode = folder/name
        config_path = folder/'source/input_config.json'
        config = read(config_path)
        resources = {key:value for key,value in config['resources'].items() if key != 'backend'}
        expected_config = make_case(template,protocol,name,backend,resources)
        if backend == 'carla':
            # The launcher runs the client from the frozen source directory.
            expected_config['source_manifest']['batch'] = (run/'source').name
        require(config == expected_config,f'{name}: input differs')
        receipt = next(item for item in summary['cases'] if item['name'] == name)
        result = read(episode/'episode_summary.json')
        require(not result['fault'] and not receipt['fault']
                and all(result[key] == receipt['result'][key] for key in ('episode_id','frame_count','task_outcome')),
                f'{name}: result differs')
        trace = episode/'steps.jsonl'
        require(digest(trace) == result['artifact_manifest']['steps_sha256'],f'{name}: trace digest differs')
        require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'],f'{name}: config digest differs')
        with trace.open(encoding='utf-8') as stream:
            rows = [json.loads(line) for line in stream]
        specs = {a['actor_id']:a for a in read(episode/'resolved_run_spec.json')['scene']['actors']}
        world = read_map(episode,backend,protocol,specs)
        commands, readbacks, _ = check_trace(rows,result,config,specs,protocol,world)
        traces[name] = {'rows':rows,'commands':commands}
        cases[name] = dict(crossing_metrics(rows,result,specs,config,protocol),frames=len(rows),readbacks=readbacks)
        if name == 'fixed_slow':
            cases[name]['walker_rule_gap'] = waiting_gap_margin(rows,load_run_spec(config_path),protocol['walker_ready_frame'])
    require(len(cases) == len(summary['cases']), 'unexpected case count')
    branch = protocol['branch_frame']
    comparisons = [dict(arms=[a,b],**compare(traces[a],traces[b],branch,protocol['audit']))
                   for a,b in combinations(cases,2)]
    baseline = cases['cv']
    choices = baseline['first_forecasts']
    require(set(choices) == {'cv','open_loop','conditioned'}
            and all(cases[name]['first_forecasts'] == choices for name in ('shared','conditioned')),
            'first forecasts differ across matched arms')
    limits = protocol['eligibility']
    state = baseline['branch_state']
    measured = {'longitudinal_gap_m':state['gap_m'],'ego_speed_mps':state['ego_speed_mps'],
                'walker_l_m':state['walker_position_sl_m'][1]}
    eligibility = all(limits[key][0] <= val <= limits[key][1] for key,val in measured.items()) \
        and state['walker_speed_mps'] <= limits['walker_max_still_speed_mps']
    expected = {'cv':'stop','open_loop':'stop','conditioned':'slow'}
    return {'status':'passed','backend':backend,'runtime':runtime,'cases':cases,'comparisons':comparisons,
            'eligible_measured_state':eligibility,
            'predicted_selection_reproduced':all(choices[k]['selected_action'] == a for k,a in expected.items())}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    output = audit(args.run)
    write(args.out,output)
    print(json.dumps({key:value for key,value in output.items() if key not in ('cases','comparisons')}))
