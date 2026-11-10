"""Check common candidates and measure each closed-loop result from the branch."""

import argparse
from collections import Counter
from itertools import combinations
import json
from pathlib import Path
import sys

from client import BATCH, load_scene, make_case, read, write

sys.path.insert(0, str(BATCH.parent/'B073_crossing_variation_20261104'))
from coverage_checks import (actor_state, check_trace, compare_prefix, control_diff, digest, frozen_runtime,
                             motion_delta, physical_metrics, read_map, require, speed)


def planner_metrics(rows, specs, scene, protocol):
    branch = scene['planning_start_frame']
    actor = specs['ego']
    method = actor['behavior']['method']
    forecasts = rows[branch]['ego_evidence'].get('ego', {}).get('comparisons', {})
    require(set(forecasts) == set(protocol['methods'].values()), 'first branch forecasts are missing')
    changes, no_feasible, actions = [], [], Counter()
    for frame, row in enumerate(rows[branch:], branch):
        evidence = row['ego_evidence'].get('ego', {})
        if evidence.get('reason') != 'planned':
            continue
        comparisons = evidence['comparisons']
        ego_paths = [{key:[sample['ego_sl_m'] for sample in item['prediction']]
                      for key,item in forecast['candidates'].items()} for forecast in comparisons.values()]
        require(all(ego_paths[0] == path for path in ego_paths[1:]), f'forecast-dependent action set at {frame}')
        own = comparisons[method]
        selected = own['selected_action']
        require(evidence['selected_action'] == selected, f'planner decision differs at {frame}')
        actions[selected] += 1
        if own['fallback'] is not None:
            no_feasible.append(frame)
        if not changes or changes[-1]['action'] != selected:
            candidate = own['candidates'][selected]
            changes.append({'frame':frame,'action':selected,'target_speed_mps':evidence['target_speed_mps'],
                            'predicted_minimum_m':candidate['minimum_clearance_m'],'fallback':own['fallback']})
    require(bool(changes), 'no actual planning decision')
    return {'first_forecasts':{key:{'action':item['selected_action'],
            'candidate_minimum_m':{a:c['minimum_clearance_m'] for a,c in item['candidates'].items()}}
            for key,item in forecasts.items()},
            'actions':changes,'plan_counts':dict(actions),'fallback_count':len(no_feasible),
            'first_fallback_frame':next(iter(no_feasible),None)}


def case_metrics(rows, outcome, specs, scene, protocol):
    metrics = physical_metrics(rows,outcome,specs,protocol)
    branch = scene['planning_start_frame']
    step = protocol['clock']['physics_step_ns']/1e9
    end = metrics['goal_frames']['ego']
    if end is None:
        end = next((i for i,row in enumerate(rows) if row['task_result']['termination_reason']),len(rows))
    stops = sum(speed(actor_state(row,'ego')) <= specs['ego']['motion']['stop_speed_epsilon']
                for row in rows[branch:end])
    times = {key:None if f is None else (f-branch)*step for key,f in metrics['goal_frames'].items()}
    metrics.update(ego_wait_s=stops*step, goal_time_from_branch_s=times,
                   all_goal_time_s=max(times.values()) if all(t is not None for t in times.values()) else None,
                   planning=planner_metrics(rows,specs,scene,protocol))
    if scene['family'] == 'pedestrian_cross':
        start_l = actor_state(rows[branch],'ped_01')['position_sl_m'][1]
        move = next((i for i,row in enumerate(rows[branch:],branch)
                     if actor_state(row,'ped_01')['position_sl_m'][1] < start_l-.05),None)
        clear = next((i for i,row in enumerate(rows[branch:],branch)
                      if max(p[1] for p in actor_state(row,'ped_01')['box_vertices_sl_m'])
                      <= min(p[1] for p in actor_state(row,'ego')['box_vertices_sl_m'])
                      - protocol['ego_planning']['risk_buffer_m']),None)
        metrics['walker_motion_s'] = None if move is None else (move-branch)*step
        metrics['walker_clear_s'] = None if clear is None else (clear-branch)*step
    return metrics


def compare(first, second, scene, gates):
    x,y = (item['rows'] for item in (first,second))
    count = min(len(x),len(y))
    diff = next((i for i in range(count) if control_diff(first['commands'][i],second['commands'][i],
                                                        'ego',gates['control_tolerance'])),None)
    prefix = compare_prefix(first,second,count if diff is None else diff+1,gates)
    require(prefix['matches'] and (diff is None or diff >= scene['planning_start_frame']),'paired prefix differs')
    risk_bound = min([count]+[item['metrics']['first_risk_frame'] for item in (first,second)
                              if item['metrics']['first_risk_frame'] is not None])
    peers = set(x[0]['world_frame']['actors'])-{'ego'}
    moves = {}
    if diff is not None:
        moves = {key:next((i for i in range(diff+1,risk_bound)
                 if motion_delta(actor_state(x[i],key),actor_state(y[i],key))[0]>gates['actor_response_m']),None)
                 for key in sorted(peers)}
    return {'cases':[first['name'],second['name']],'prefix':prefix,
            'first_ego_control_difference_frame':diff,'other_motion_difference_before_risk':moves}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    summary = read(run/'pilot_summary.json')
    require(summary['status'] == 'passed','run failed')
    backend = summary['backend']
    runtime = frozen_runtime(run) if backend == 'carla' else None
    if runtime:
        require(read(run/'config.json')['baseline_protocol'] == protocol,'launcher protocol differs')
    cases, pairs = {}, []
    for scene in protocol['scenarios']:
        matched = []
        template = load_scene(scene)
        for arm in protocol['methods']:
            name = f"{scene['name']}_{arm}"
            folder = run/'cases'/name
            episode = folder/name
            config_path = folder/'source/input_config.json'
            config = read(config_path)
            resources = {k:v for k,v in config['resources'].items() if k!='backend'}
            require(config == make_case(template,scene,protocol,arm,backend,resources)[1],f'{name}: input differs')
            result = read(episode/'episode_summary.json')
            receipt = next(item for item in summary['cases'] if item['name'] == name)
            require(not result['fault'] and not receipt['fault'] and all(
                result[key] == receipt['result'][key] for key in ('episode_id','frame_count','task_outcome')),
                f'{name}: result differs')
            trace = episode/'steps.jsonl'
            require(digest(trace) == result['artifact_manifest']['steps_sha256'],f'{name}: trace digest differs')
            require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'],f'{name}: config digest differs')
            with trace.open(encoding='utf-8') as stream:
                rows = [json.loads(line) for line in stream]
            specs = {item['actor_id']:item for item in read(episode/'resolved_run_spec.json')['scene']['actors']}
            world = read_map(episode,backend,protocol,specs)
            commands, readbacks, _ = check_trace(rows,result,config,specs,protocol,world)
            metrics = case_metrics(rows,result,specs,scene,protocol)
            cases[name] = dict(metrics,frames=len(rows),readbacks=readbacks)
            matched.append({'name':name,'rows':rows,'commands':commands,'metrics':metrics})
        first = matched[0]['metrics']['planning']['first_forecasts']
        require(all(x['metrics']['planning']['first_forecasts'] == first for x in matched),
                f"{scene['name']}: initial forecasts differ across arms")
        pairs.extend(compare(a,b,scene,protocol['audit']) for a,b in combinations(matched,2))
    require(len(cases) == len(summary['cases']),'case coverage differs')
    return {'status':'passed','backend':backend,'runtime':runtime,'cases':cases,'pairs':pairs}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    result = audit(args.run)
    write(args.out,result)
    print(json.dumps({'status':result['status'],'cases':len(result['cases']),'pairs':len(result['pairs'])}))
