"""Verify official model control, matched prefixes and physical outcomes."""

import argparse
from itertools import islice
import json
import math
from pathlib import Path
from statistics import median
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'src'))
from client import BATCH, make_case, read, write
from trajectory_game.randomness import KeyedRandom

sys.path.insert(0, str(BATCH.parent/'B073_crossing_variation_20261104'))
from coverage_checks import (check_observations, compare_prefix, digest, frozen_runtime,
                             near, physical_metrics, read_map, require, speed)


def read_rows(path, limit=None):
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in islice(stream, limit)]


def check_controls(rows, specs, config, protocol, start, world):
    commands, previous = [], {}
    counts = {'prefix': 0, 'original_control': 0, 'task_terminal': 0, 'route_exit': 0}
    latencies, steers = [], []
    rng, bias = KeyedRandom(config['episodes'][0]['seed']), {}
    first_native = world['first_native_frame']
    dt = protocol['clock']['physics_step_ns']
    tolerance = protocol['audit']['control_tolerance']
    for frame, row in enumerate(rows):
        measured = row['world_frame']
        require(measured['frame'] == frame and measured['native_frame'] == first_native+frame
                and measured['time_ns'] == frame*dt, 'world clock differs')
        check_observations(rows,row,frame,specs,rng,bias)
        require(row['per_actor_observations']['ego'] is None, 'model ego received scripted observations')
        for key, feedback in measured['feedback'].items():
            if key not in previous:
                require(frame == 0 and feedback['applied_command_id'] is None,'missing previous command')
                continue
            command = previous[key]
            expected = command['control_values']
            if command['control_type'] == 'vehicle' and not expected.get('manual_gear_shift',False):
                expected = {k:v for k,v in expected.items() if k!='gear'}
            actual = {key:feedback['control_readback'][key] for key in expected}
            require(feedback['applied_command_id'] == command['command_id'] and near(actual,expected,tolerance),
                    f'{key}: control readback differs at {frame}')
        issued = {item['actor_id']:item for item in row['issued_commands']}
        expected_actors = set(specs) if frame+1 < len(rows) else set()
        require(issued.keys() == expected_actors and len(issued) == len(row['issued_commands']),
                'command batch differs')
        for key, command in issued.items():
            require(command['issued_frame'] == frame and command['apply_frame'] == command['valid_through_frame'] == frame+1,
                    'control timing differs')
            plan = row['plans'].get(key)
            if key != 'ego':
                require(plan is not None and command['plan_id'] == plan['plan_id'],'NPC plan differs')
                continue
            evidence = row['ego_evidence']['ego']
            reason = evidence['reason']
            counts[reason] += 1
            if reason in ('prefix','original_control'):
                require(evidence['sensor_native_frame'] == measured['native_frame'],'model sensor frame differs')
                sensors = evidence['sensor_ids']
                require({'gps','imu'} <= set(sensors) and any(name.startswith('rgb') for name in sensors),
                        'official sensors missing')
                latencies.append(evidence['inference_ms'])
            if reason == 'prefix':
                require(frame < start and plan is not None and command['plan_id'] == plan['plan_id'],
                        'prefix control differs')
            else:
                require(plan is None and command['plan_id'] is None and command['intent_id'] is None,
                        'native control carries a trajectory')
                if reason == 'original_control':
                    require(frame >= start and command['control_values'] == evidence['original_control'],
                            'official control was changed')
                    steers.append(abs(command['control_values']['steer']))
                else:
                    require(command['control_values']['throttle'] == 0 and command['control_values']['brake'] == 1,
                            'terminal stop differs')
        commands.append(issued)
        previous = issued
    require(counts['prefix'] == start and counts['original_control'] > 0,'native handoff missing')
    require(all(math.isfinite(x) and x > 0 for x in latencies),'invalid inference latency')
    return commands, {'frames_by_control_source':counts,'median_step_ms':median(latencies),
                      'max_native_abs_steer':max(steers)}


def outcome_evidence(rows, metrics, protocol, start):
    step = protocol['clock']['physics_step_ns']/1e9
    terminal = next((i for i,row in enumerate(rows) if row['task_result']['termination_reason']), len(rows)-1)
    states = rows[terminal]['world_frame']['actors']
    first_risk = metrics['first_risk_frame']
    risk_window = []
    if first_risk is not None:
        for frame in range(max(0,first_risk-5),min(first_risk+1,len(rows))):
            row = rows[frame]
            evidence = row['ego_evidence'].get('ego',{})
            risk_window.append({'frame':frame,'ego_speed_mps':speed(row['world_frame']['actors']['ego']),
                                'model_speed_proposal_mps':evidence.get('model_speed_proposal_mps'),
                                'original_control':evidence.get('original_control'),
                                'actual_ego_control':row['world_frame']['feedback']['ego']['control_readback']})
    return {'terminal_frame':terminal,'time_from_handoff_s':(terminal-start)*step,
            'terminal_actors':{key:{'position_sl_m':state['position_sl_m'],'speed_mps':speed(state)}
                               for key,state in states.items()},'risk_window':risk_window}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    summary = read(run/'pilot_summary.json')
    require(summary['status'] == 'passed','baseline failed')
    runtime = frozen_runtime(run)
    launch = read(run/'config.json')
    require(launch['baseline_protocol'] == protocol,'launcher protocol differs')
    inference = read(run/'inference_gpu_attribution.json')
    require(bool(inference['records']) and all(item['gpu_uuid'] == runtime['gpu_uuid']
                                              for item in inference['records']),'inference GPU differs')
    baseline = BATCH.parent/'B077_response_policy_comparison_20261104/records/raw/response_comparison_v1/cases'
    cases = {}
    for scene in protocol['scenarios']:
        name = scene['name']
        folder = run/'cases'/name
        episode = folder/name
        config_path = folder/'source/input_config.json'
        config = read(config_path)
        require(config == make_case(scene,launch),f'{name}: frozen input differs')
        result = read(episode/'episode_summary.json')
        receipt = next(item for item in summary['cases'] if item['name'] == name)
        require(not result['fault'] and not receipt['fault'] and all(
            result[key] == receipt['result'][key] for key in ('episode_id','frame_count','task_outcome')),
            f'{name}: result differs')
        trace = episode/'steps.jsonl'
        require(digest(trace) == result['artifact_manifest']['steps_sha256'],f'{name}: trace digest differs')
        require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'],f'{name}: config digest differs')
        rows = read_rows(trace)
        manifest = result['artifact_manifest']
        require(len(rows) == result['frame_count'] == manifest['steps_rows'], 'trace length differs')
        cleanup = manifest['cleanup']
        require(not cleanup['errors'] and set(cleanup['owned_actor_ids']) == set(cleanup['destroyed_actor_ids']),
                'owned sensors or actors remain')
        specs = {item['actor_id']:item for item in read(episode/'resolved_run_spec.json')['scene']['actors']}
        world = read_map(episode,'carla',protocol,specs)
        start = scene['native_start_frame']
        commands, model = check_controls(rows,specs,config,protocol,start,world)
        ref_name = f'{name}_cv'
        ref_rows = read_rows(baseline/ref_name/ref_name/'steps.jsonl', start+1)
        prefix = compare_prefix({'rows':rows},{'rows':ref_rows},start+1,protocol['audit'])
        require(prefix['matches'],f'{name}: physical approach differs from B077')
        metrics = physical_metrics(rows,result,specs,protocol)
        metrics.update(frames=len(rows),control_readbacks=sum(len(item) for item in commands),
                       model=model,reference_prefix=prefix,**outcome_evidence(rows,metrics,protocol,start))
        cases[name] = metrics
    require(len(cases) == len(summary['cases']),'case count differs')
    return {'status':'passed','runtime':runtime,'inference_gpu':inference,'cases':cases}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    result = audit(args.run)
    write(args.out,result)
    print(json.dumps({'status':result['status'],'cases':len(result['cases'])}))
