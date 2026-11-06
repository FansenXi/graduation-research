"""Verify speed pairs, perception errors and the resulting walker actions."""

import argparse
from collections import defaultdict
import importlib.util
from itertools import combinations
import json
import math
from pathlib import Path

from client import BATCH, cases, load_template, make_case, read, write

REFERENCE = BATCH.parent/'B075_analytic_crossing_20261104'
loader = importlib.util.spec_from_file_location('crossing_audit', REFERENCE/'audit.py')
reference = importlib.util.module_from_spec(loader)
loader.loader.exec_module(reference)
from coverage_checks import (actor_state, check_trace, compare_prefix, control_diff, digest, frozen_runtime,
                             near, read_map, require)


def observe_errors(rows, protocol):
    errors = {}
    for frame, row in enumerate(rows):
        observation = row['per_actor_observations']['ped_01']
        if not observation:
            continue
        sample = observation['observed_frame']
        if not protocol['branch_frame'] <= sample <= frame or sample in errors:
            continue
        peer = observation['observed_actors'][0]
        require(peer['actor_id'] == 'ego', 'pedestrian observed an unexpected peer')
        measured = actor_state(rows[sample], 'ego')
        errors[sample] = [peer[key][0]-measured[key][0] for key in ('position_sl_m','velocity_sl_m')]
    require(bool(errors), 'no pedestrian observations after intervention')
    return errors


def walker_actions(rows, protocol, cutoff):
    start = protocol['branch_frame']
    step = protocol['clock']['physics_step_ns']/1e9
    events = []
    for frame, row in enumerate(rows[start:cutoff], start):
        decision = row['decisions'].get('ped_01')
        if decision:
            action = decision['proposed_intent']['action']
            if not events or action != events[-1]['action']:
                events.append({'time_s': (frame-start)*step, 'action': action})
    return events


def timing(metrics):
    move = metrics['walker_motion_s']
    clear = metrics['walker_clear_s']
    reach = metrics['ego_reaches_crossing_s']
    passed = metrics['ego_clears_crossing_s']
    return {
        'walker_moves_before_ego_reaches': move is not None and (reach is None or move < reach),
        'walker_clears_before_ego_reaches': clear is not None and (reach is None or clear < reach),
        'ego_passes_before_walker_moves': passed is not None and (move is None or passed < move),
    }


def compare_profiles(first, second, branch, gates):
    common = min(len(first['rows']),len(second['rows']))
    difference = next((i for i in range(common) if control_diff(
        first['commands'][i],second['commands'][i],'ped_01',gates['control_tolerance'])),None)
    prefix = compare_prefix(first,second,common if difference is None else difference+1,gates)
    require(prefix['matches'] and (difference is None or difference >= branch), 'pedestrian profile prefix differs')
    return {'cases':[first['name'],second['name']],
            'first_walker_control_difference_frame':difference,'prefix':prefix}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    template = load_template(protocol)
    receipt = read(run/'pilot_summary.json')
    require(receipt['status'] == 'passed', 'run failed')
    backend = receipt['backend']
    runtime = frozen_runtime(run) if backend == 'carla' else None
    if runtime:
        require(read(run/'config.json')['baseline_protocol'] == protocol, 'launcher protocol differs')
    baseline_path = BATCH.parents[1]/protocol['baseline_audit']
    require(digest(baseline_path) == protocol['baseline_audit_sha256'], 'baseline result differs')
    baseline = read(baseline_path)['cases']
    output, groups, streams = {}, defaultdict(dict), defaultdict(list)
    branch = protocol['branch_frame']
    for profile, seed, action in cases(protocol):
        name = f'{profile}_{seed}_{action}'
        folder = run/'cases'/name
        episode = folder/name
        config_path = folder/'source/input_config.json'
        config = read(config_path)
        resources = {k: v for k,v in config['resources'].items() if k != 'backend'}
        require(config == make_case(template,protocol,profile,seed,action,backend,resources)[1],f'{name}: input differs')
        summary = next(item for item in receipt['cases'] if item['name'] == name)
        result = read(episode/'episode_summary.json')
        require(not result['fault'] and not summary['fault']
                and all(result[k] == summary['result'][k] for k in ('episode_id','task_outcome','frame_count')),
                f'{name}: case result differs')
        trace = episode/'steps.jsonl'
        require(digest(trace) == result['artifact_manifest']['steps_sha256'],f'{name}: trace digest differs')
        require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'],f'{name}: input digest differs')
        with trace.open(encoding='utf-8') as stream:
            rows = [json.loads(line) for line in stream]
        specs = {item['actor_id']:item for item in read(episode/'resolved_run_spec.json')['scene']['actors']}
        world = read_map(episode,backend,protocol,specs)
        commands, readbacks, _ = check_trace(rows,result,config,specs,protocol,world)
        metric = reference.crossing_metrics(rows,result,specs,config,protocol)
        cutoff = metric['goal_frames']['ped_01']
        limit = len(rows) if cutoff is None else cutoff
        noise = observe_errors(rows,protocol)
        peaks = [max(abs(item[axis]) for item in noise.values()) for axis in range(2)]
        is_noisy = bool(protocol['profiles'][profile]['noise'])
        require((max(peaks)>1e-3) == is_noisy, f'{name}: measured error differs from the arm')
        if is_noisy:
            streams[seed].append((name,noise))
        if runtime:
            require(near(metric['branch_state'],baseline[f'fixed_{action}']['branch_state'],.01),
                    f'{name}: branch state changed relative to B075')
        output[name] = dict(metric, profile=profile, seed=seed, action=action, frames=len(rows), readbacks=readbacks,
                            crossing_order=timing(metric), walker_actions=walker_actions(rows,protocol,limit),
                            measured_error_peak={'longitudinal_position_m':peaks[0],'longitudinal_speed_mps':peaks[1]})
        groups[profile,seed][action] = {'name':name,'rows':rows,'commands':commands}
    paired = []
    for (profile,seed), pair in groups.items():
        a,b = pair['fast'],pair['slow']
        comparison = reference.compare(a,b,branch,protocol['audit'])
        require(comparison['first_ego_control_difference_frame'] is not None, 'fixed interventions did not execute')
        paired.append(dict(profile=profile,seed=seed,cases=[a['name'],b['name']],**comparison))
    profile_pairs = []
    for (profile,seed), pair in groups.items():
        for (other,other_seed), other_pair in groups.items():
            if seed == other_seed and profile < other:
                profile_pairs.extend(compare_profiles(pair[action],other_pair[action],branch,protocol['audit'])
                                     for action in protocol['actions'])
    error_pairs = []
    for seed, stream in streams.items():
        for (a,x),(b,y) in combinations(stream,2):
            shared = x.keys() & y.keys()
            require(bool(shared) and all(near(x[i],y[i],1e-8) for i in shared),f'{a}/{b}: seeded errors differ')
            error_pairs.append({'seed':seed,'cases':[a,b],'shared_samples':len(shared)})
    require(len(output) == len(receipt['cases']), 'case coverage differs')
    return {'status':'passed','backend':backend,'runtime':runtime,'cases':output,
            'speed_pairs':paired,'profile_pairs':profile_pairs,'matched_noise_pairs':error_pairs,
            'archived_baseline':{name: dict(baseline[name],crossing_order=timing(baseline[name]))
                                 for name in ('fixed_fast','fixed_slow')} if runtime else {}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    report = audit(args.run)
    write(args.out,report)
    print(json.dumps({'status':report['status'],'cases':len(report['cases']),
                      'speed_pairs':len(report['speed_pairs']),'matched_noise_pairs':len(report['matched_noise_pairs'])}))
