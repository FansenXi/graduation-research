"""Audit the same-candidate and same-prediction pairs and the archived recovery rollout."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from types import SimpleNamespace

from client import BATCH, load_scene, make_case, read, write
from coverage_checks import (actor_state, check_trace, compare_prefix, control_diff, digest, frozen_runtime,
                             near, physical_metrics, read_map, require)
from trajectory_game.ego_planning import _Body, _body, _ego_path, follow_target


def decision_checks(rows, config, scenario, spec):
    settings = spec['behavior']['follow_recovery']
    speed = spec['behavior']['target_speeds_mps']['hold']
    geometry = config['scene']['public_geometry']['merge']
    lane = geometry['target_lane_l_m']
    dt = config['clock']['physics_step_ns']/1e9
    selections = Counter()
    plans = available = follow_frames = 0
    first_gap = None
    fallback_frames = []
    last_fallback = None
    for frame, row in enumerate(rows):
        evidence = row['ego_evidence'].get('ego', {})
        action = evidence.get('selected_action')
        if evidence.get('reason') in ('planned', 'carry'):
            obs = row['per_actor_observations']['ego']
            require(obs['observed_frame'] == evidence['observed_frame'] and obs['available_frame'] == evidence['available_frame']
                    and obs['observation_id'] == evidence['observation_id'], f'ego input provenance at {frame}')
            seen = {a['actor_id']: a for a in obs['observed_actors'] if a['valid']}
            require(set(seen) == {settings['merger_id'], settings['crosser_id']}-{None}, f'ego observed role set at {frame}')
            own = _body(SimpleNamespace(**actor_state(row,'ego')))
            lead = _body(SimpleNamespace(**seen[settings['merger_id']]), (frame-obs['observed_frame'])*dt)
            cap = speed[int(frame >= scenario['recovery_frame'])]
            target = follow_target(own, lead, cap, lane, settings)
            if first_gap is None and target is not None:
                first_gap = {'frame': frame, 'gap_m': lead.s-own.s-own.half_s-lead.half_s, 'lead_speed_mps': lead.vs}
            if action == 'follow':
                follow_frames += 1
                require(near(evidence['target_speed_mps'], target or 0., 1e-7), f'follow command differs from observation at {frame}')
        if evidence.get('reason') != 'planned':
            continue
        plans += 1
        comparisons = evidence['comparisons']
        names = ['hold','slow','stop']
        if settings['enabled'] and target is not None:
            names.append('follow')
            available += 1
        require(set(comparisons) == {'cv','open_loop','conditioned'}, f'missing forecast method at {frame}')
        expected_pairs = {'ego_merger'} | ({'ego_crosser','merger_crosser'} if settings['crosser_id'] else set())
        common_ego = None
        for method, result in comparisons.items():
            candidates = result['candidates']
            require(list(candidates) == names, f'candidate mismatch at {frame}')
            ego_paths = {k:[p['ego_sl_m'] for p in v['prediction']] for k,v in candidates.items()}
            require(common_ego is None or common_ego == ego_paths, f'candidate depends on prediction method at {frame}')
            common_ego = ego_paths
            reference = None
            for v in candidates.values():
                pairs = v['pair_clearances_m']
                require(set(pairs) == expected_pairs and near(min(pairs.values()),v['minimum_clearance_m'],1e-9)
                        and near(sum(v['costs'].values()),v['total_cost'],1e-9), f'pair clearance or cost at {frame}')
                require(v['feasible'] == (v['minimum_clearance_m'] >= spec['behavior']['risk_buffer_m']), f'risk gate at {frame}')
                if method != 'conditioned':
                    forecast = [(p['other_sl_m'],p.get('crosser_sl_m')) for p in v['prediction']]
                    require(reference is None or reference == forecast, f'common forecast differs by candidate at {frame}')
                    reference = forecast
            ranked = sorted(names,key=lambda k:(not candidates[k]['feasible'],candidates[k]['total_cost']))
            expected = ranked[0] if candidates[ranked[0]]['feasible'] else 'stop'
            require(ranked == result['ranked_actions'] and expected == result['selected_action'], f'ranking at {frame}')
        executed = comparisons[spec['behavior']['method']]
        require(action == executed['selected_action'], f'executed selection at {frame}')
        if executed['fallback'] is not None:
            fallback_frames.append(frame)
            last_fallback = {'frame': frame, 'candidates': {name: c['pair_clearances_m']
                                                            for name,c in executed['candidates'].items()}}
        selections[action] += 1
    require(plans > 0, 'no prediction decisions')
    return {'plans': plans, 'follow_available_queries': available, 'follow_execution_frames': follow_frames,
            'selected_counts': dict(selections), 'first_aligned_front': first_gap,
            'fallback_count': len(fallback_frames), 'first_fallback_frame': next(iter(fallback_frames),None),
            'last_fallback': last_fallback}


def audit_run(run):
    protocol = read(BATCH/'configs/protocol.json')
    pilot = read(run/'pilot_summary.json')
    require(pilot['status'] == 'passed', 'runner failed')
    backend = pilot['backend']
    runtime = frozen_runtime(run) if backend == 'carla' else None
    if runtime is not None:
        require(read(run/'config.json')['baseline_protocol'] == protocol, 'launcher protocol differs')
    results, comparisons = {}, []
    for scenario in protocol['scenarios']:
        data = {}
        for method in protocol['methods']:
            name = f"{scenario['name']}_{method['id']}"
            receipt = next(x for x in pilot['cases'] if x['name'] == name)
            folder = run/'cases'/name
            config_path = folder/'source/input_config.json'
            config = read(config_path)
            resources = dict(config['resources']); resources.pop('backend')
            _, expected = make_case(load_scene(scenario), scenario, protocol, method, backend, resources)
            require(config == expected, f'configuration differs from frozen case: {name}')
            episode = folder/name
            specs = {x['actor_id']:x for x in read(episode/'resolved_run_spec.json')['scene']['actors']}
            outcome = read(episode/'episode_summary.json')
            require(not outcome['fault'] and all(outcome[k] == receipt['result'][k] for k in
                    ('episode_id','frame_count','task_outcome','fault')), f'episode receipt differs: {name}')
            source = read(episode/'source_manifest.json')
            require(digest(config_path) == source['config_sha256'], f'case config hash differs: {name}')
            trace = episode/'steps.jsonl'
            require(digest(trace) == outcome['artifact_manifest']['steps_sha256'], f'trace hash differs: {name}')
            with trace.open(encoding='utf-8') as stream:
                rows = [json.loads(line) for line in stream]
            world = read_map(episode, backend, protocol, specs)
            commands, reads, _ = check_trace(rows, outcome, config, specs, protocol, world)
            metrics = physical_metrics(rows, outcome, specs, protocol)
            results[name] = dict(metrics, frames=len(rows), readbacks=reads,
                                 final_positions_sl_m={key: actor_state(rows[-1],key)['position_sl_m'] for key in specs},
                                 predictions=decision_checks(rows, config, scenario, specs['ego']))
            data[method['id']] = dict(rows=rows,commands=commands)
        for a,b,changed in [('base','follow','candidate'),('shared','follow','prediction')]:
            x,y = data[a],data[b]
            common = min(len(x['rows']),len(y['rows']))
            tol = protocol['audit']['control_tolerance']
            first = next((i for i in range(common) if control_diff(x['commands'][i],y['commands'][i],'ego',tol)),None)
            prefix = compare_prefix(x,y,common if first is None else first+1,protocol['audit'])
            require(prefix['matches'] and (first is None or first >= scenario['planning_start_frame']), 'pair prefix mismatch')
            decision = next((i for i in range(common) if x['rows'][i]['ego_evidence'].get('ego',{}).get('selected_action') !=
                             y['rows'][i]['ego_evidence'].get('ego',{}).get('selected_action')),None)
            branch = {}
            if decision is not None:
                for name, trace in ((a,x),(b,y)):
                    e = trace['rows'][decision]['ego_evidence'].get('ego',{})
                    plan = e.get('comparisons',{}).get(e.get('method'),{})
                    branch[name] = {'selected':e.get('selected_action'),'target_speed_mps':e.get('target_speed_mps'),
                                    'clearances_m':{k:v['pair_clearances_m'] for k,v in plan.get('candidates',{}).items()}}
            comparisons.append({'scene':scenario['name'],'methods':[a,b],'changed':changed,'prefix':prefix,
                                'first_different_selection_frame':decision,'first_different_control_frame':first,
                                'first_different_readback_frame':None if first is None else first+1,'branch':branch})
    require(len(results) == len(pilot['cases']) == 9,'unexpected physical case count')
    return {'status':'passed','backend':backend,'physical_runtime':runtime,'cases':results,'comparisons':comparisons}


def archived_follow_check():
    root = BATCH.parents[1]/'batches/B069_merge_recovery_20261103'
    audit = read(root/'results/physical_recovery_v1.json')['cases']['gap_limited']
    path = next((root/'records/raw/merge_recovery_v1').glob('*_gap_limited/steps.jsonl'))
    require(digest(path) == audit['steps_sha256'],'archived follow trace hash differs')
    with path.open(encoding='utf-8') as stream:
        rows = [json.loads(line) for line in stream]
    branch = read(root/'configs/reference.json')['branch_plan']
    scene = branch['scene']
    cfg = read(BATCH/'configs/protocol.json')
    scenario = cfg['scenarios'][0]
    _, template = make_case(load_scene(scenario),scenario,cfg,cfg['methods'][1],'point',{})
    motion = SimpleNamespace(**template['scene']['actors'][0]['motion'])
    task = SimpleNamespace(runout_s_m=75.)
    ego = _Body(scene['ego_s_m'],0.,scene['ego_speed_mps'],0.,scene['ego_half_length_m'],scene['ego_half_width_m'])
    lead = _Body(scene['other_s_m'],scene['other_lateral_m'],scene['other_v_s_mps'],scene['other_v_lateral_mps'],
                 scene['other_half_length_m'],scene['other_half_width_m'])
    options = dict(template['scene']['actors'][0]['behavior'], recovery_frame=0)
    request = follow_target(ego,lead,6.,0.,options['follow_recovery'])
    predicted = _ego_path(ego,SimpleNamespace(task=task,motion=motion),248,6.,options,.1,2,60,(lead,0.))
    errors = [abs(s-rows[248+2*i]['ego_progress_m']) for i,(s,_,_) in enumerate(predicted)]
    return {'source_sha256':sha256(path.read_bytes()).hexdigest(),'source_frame':248,'samples':len(errors),
            'initial_predicted_target_mps':request,'initial_executed_target_mps':rows[248]['ego_target_speed_mps'],
            'ego_progress_absolute_error_m':{str(t):errors[round(t/.1)] for t in (0.5,1.,3.,6.)},
            'ego_progress_mean_error_m':sum(errors)/len(errors),'ego_progress_max_error_m':max(errors)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    result = audit_run(args.run)
    result['archived_follow_rollout'] = archived_follow_check()
    args.out.parent.mkdir(parents=True,exist_ok=True)
    write(args.out,result)
    print(json.dumps({'status':'passed','cases':len(result['cases']),'pairs':len(result['comparisons'])}))


if __name__ == '__main__':
    main()
