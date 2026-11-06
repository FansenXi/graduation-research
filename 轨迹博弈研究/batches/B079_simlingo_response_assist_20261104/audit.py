"""Verify matched VLA proposals, steering and longitudinal control."""

import argparse
from collections import Counter, defaultdict
from copy import deepcopy
import importlib.util
from itertools import combinations
from pathlib import Path
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'src'))
from client import BATCH, make_case, read, write
from trajectory_game.randomness import KeyedRandom

B078 = BATCH.parent/'B078_simlingo_native_baseline_20261104'
loader = importlib.util.spec_from_file_location('native_audit',B078/'audit.py')
native = importlib.util.module_from_spec(loader)
loader.loader.exec_module(native)
from coverage_checks import (actor_state, check_observations, compare_prefix, control_diff, digest, frozen_runtime,
                             near, physical_metrics, read_map, require, speed)


def check_trace(rows, specs, config, protocol, case, world):
    branch, arm = case['native_start_frame'], case['arm']
    rng, bias = KeyedRandom(config['episodes'][0]['seed']), {}
    native_frame, step = world['first_native_frame'], protocol['clock']['physics_step_ns']
    tol = protocol['audit']['control_tolerance']
    commands, previous, counts, switches = [], {}, Counter(), []
    decision_count = disagreement_count = 0
    first_decision = None
    selected, target = None, None
    for frame, row in enumerate(rows):
        measured = row['world_frame']
        require(measured['frame'] == frame and measured['native_frame'] == native_frame+frame
                and measured['time_ns'] == frame*step, 'world clock differs')
        check_observations(rows,row,frame,specs,rng,bias)
        for actor, feedback in measured['feedback'].items():
            if frame:
                expected = previous[actor]
                values = {key:value for key,value in expected['control_values'].items()
                          if key != 'gear' or expected['control_values'].get('manual_gear_shift')}
                actual = {key:feedback['control_readback'][key] for key in values}
                require(feedback['applied_command_id'] == expected['command_id'] and near(values,actual,tol),
                        f'{actor}: control readback differs at {frame}')
            else:
                require(feedback['applied_command_id'] is None,'unexpected initial control')
        issued = {item['actor_id']:item for item in row['issued_commands']}
        expected_actors = set(specs) if frame+1 < len(rows) else set()
        require(issued.keys() == expected_actors and len(issued) == len(row['issued_commands']),
                'command batch differs')
        for actor, control in issued.items():
            require(control['issued_frame'] == frame and control['apply_frame'] == control['valid_through_frame'] == frame+1,
                    'control timing differs')
            plan = row['plans'].get(actor)
            if actor != 'ego':
                require(plan is not None and control['plan_id'] == plan['plan_id'],'NPC plan differs')
                continue
            evidence = row['ego_evidence']['ego']
            reason = evidence['reason']
            counts[reason] += 1
            if reason in ('task_terminal','route_exit'):
                require(plan is None and control['control_values']['brake'] == 1,'terminal stop differs')
                continue
            require(evidence['sensor_native_frame'] == measured['native_frame'],'model sensor frame differs')
            require(plan is not None and control['plan_id'] == plan['plan_id'],'bridge plan differs')
            sample = next(sample for sample in plan['samples'] if sample['frame'] == frame+1)
            require(control['saturation']['reference_speed_mps'] == sample['speed_mps'],
                    'controller did not track the issued plan')
            if reason == 'prefix':
                require(frame < branch,'prefix extends beyond handoff')
                continue
            require(frame >= branch and evidence['selection'] == arm,'bridge selection mode differs')
            steer = evidence['original_control']['steer']
            require(plan['evidence']['model_steer'] == steer and control['control_values']['steer'] == steer,
                    'model steering was changed')
            action = evidence['selected_action']
            if not switches or switches[-1]['action'] != action:
                switches.append({'frame':frame,'action':action,'speed_mps':evidence['target_speed_mps']})
            if reason != 'bridge_planned':
                if reason == 'bridge_carry':
                    require(action == selected and evidence['target_speed_mps'] == target,
                            'carried selection changed between decisions')
                else:
                    require(action == 'stop' and evidence['target_speed_mps'] == 0.,
                            'unavailable input did not trigger the configured stop')
                selected, target = action, evidence['target_speed_mps']
                continue
            decision_count += 1
            choices = evidence['comparisons']
            speeds = evidence['candidate_speeds_mps']
            hold = max(0.,min(specs['ego']['motion']['max_speed_mps'],evidence['model_speed_proposal_mps']))
            require(near(hold,speeds['hold'],1e-8),'model speed proposal differs')
            require(set(choices) == {'cv','open_loop','conditioned'},'forecast comparison missing')
            paths = [{k:[sample['ego_sl_m'] for sample in v['prediction']] for k,v in c['candidates'].items()}
                     for c in choices.values()]
            require(all(set(path) == set(speeds) and path == paths[0] for path in paths),
                    'candidate set or trajectory differs by forecast')
            expected = 'hold' if arm == 'proposal' else choices[arm]['selected_action']
            require(action == expected and near(evidence['target_speed_mps'],speeds[action],1e-8),
                    'chosen action differs')
            selected, target = action, evidence['target_speed_mps']
            disagreement_count += int(choices['cv']['selected_action'] != choices['conditioned']['selected_action'])
            if first_decision is None:
                first_decision = {'frame':frame,'model_speed_mps':evidence['model_speed_proposal_mps'],
                                  'candidate_speeds_mps':speeds,
                                  'shadow_actions':{key:item['selected_action'] for key,item in choices.items()}}
        commands.append(issued)
        previous = issued
    require(counts['prefix'] == branch and decision_count > 0,'bridge handoff missing')
    return commands, {'frames_by_control_source':dict(counts),'decisions':decision_count,
                      'cv_conditioned_disagreement':disagreement_count,'first_decision':first_decision,'action_changes':switches}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    summary = read(run/'pilot_summary.json')
    require(summary['status'] == 'passed','run failed')
    runtime = frozen_runtime(run)
    launch = read(run/'config.json')
    require(launch['baseline_protocol'] == protocol,'launcher protocol differs')
    inference = read(run/'inference_gpu_attribution.json')
    require(inference['records'] and all(item['gpu_uuid'] == runtime['gpu_uuid'] for item in inference['records']),
            'inference GPU differs')
    cases, groups, shared_configs = {}, defaultdict(list), {}
    for scene in protocol['scenarios']:
        name = scene['name']
        folder = run/'cases'/name
        episode = folder/name
        config_path = folder/'source/input_config.json'
        config = read(config_path)
        require(config == make_case(scene,launch),f'{name}: frozen input differs')
        comparable = deepcopy(config)
        ego = next(actor for actor in comparable['scene']['actors'] if actor['actor_id'] == 'ego')
        require(ego['behavior'].pop('selection') == comparable['source_manifest'].pop('arm') == scene['arm'],
                'selection mode differs from protocol')
        comparable['episodes'][0].pop('episode_id')
        require(shared_configs.setdefault(scene['scene'],comparable) == comparable,
                'paired case changed inputs beyond the selection mode')
        result = read(episode/'episode_summary.json')
        receipt = next(item for item in summary['cases'] if item['name'] == name)
        require(not result['fault'] and not receipt['fault'] and all(
            result[k] == receipt['result'][k] for k in ('episode_id','frame_count','task_outcome')),
            f'{name}: result differs')
        trace = episode/'steps.jsonl'
        require(digest(trace) == result['artifact_manifest']['steps_sha256'],f'{name}: trace digest differs')
        require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'],f'{name}: config digest differs')
        rows = native.read_rows(trace)
        manifest = result['artifact_manifest']
        require(len(rows) == result['frame_count'] == manifest['steps_rows'],'trace length differs')
        cleanup = manifest['cleanup']
        require(not cleanup['errors'] and set(cleanup['owned_actor_ids']) == set(cleanup['destroyed_actor_ids']),
                'owned sensors or actors remain')
        specs = {item['actor_id']:item for item in read(episode/'resolved_run_spec.json')['scene']['actors']}
        world = read_map(episode,'carla',protocol,specs)
        commands, bridge = check_trace(rows,specs,config,protocol,scene,world)
        start = scene['native_start_frame']
        ref = scene['scene']
        reference = B078/'records/raw/simlingo_native_v1/cases'/ref/ref/'steps.jsonl'
        prefix = compare_prefix({'rows':rows},{'rows':native.read_rows(reference,start+1)},start+1,protocol['audit'])
        require(prefix['matches'],f'{name}: physical approach differs from B078')
        metrics = physical_metrics(rows,result,specs,protocol)
        outcomes = native.outcome_evidence(rows,metrics,protocol,start)
        end = metrics['goal_frames']['ego']
        if end is None:
            end = outcomes['terminal_frame']
        step = protocol['clock']['physics_step_ns']/1e9
        wait = sum(speed(actor_state(row,'ego')) <= specs['ego']['motion']['stop_speed_epsilon']
                   for row in rows[start:end])*step
        cases[name] = dict(metrics,**outcomes,frames=len(rows),readbacks=sum(len(c) for c in commands),
                           ego_wait_from_handoff_s=wait,bridge=bridge,reference_prefix=prefix)
        groups[scene['scene']].append((name,commands))
    pairs = []
    for group in groups.values():
        for (a,x),(b,y) in combinations(group,2):
            changed = next((i for i in range(min(len(x),len(y))) if control_diff(
                x[i],y[i],'ego',protocol['audit']['control_tolerance'])),None)
            pairs.append({'cases':[a,b],'first_control_difference_frame':changed})
    require(len(cases) == len(summary['cases']),'case count differs')
    return {'status':'passed','runtime':runtime,'inference_gpu':inference,'cases':cases,'pairs':pairs}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    result = audit(args.run)
    write(args.out,result)
    print(json.dumps({'status':result['status'],'cases':len(result['cases']),'pairs':len(result['pairs'])}))
