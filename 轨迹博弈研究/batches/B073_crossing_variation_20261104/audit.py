"""Check matched interventions, private profile sampling and realized crossing order."""

import argparse
from collections import Counter
from itertools import combinations
import json
from pathlib import Path
from types import SimpleNamespace

from client import BATCH, make_case, read, write

from coverage_checks import (actor_state, check_trace, compare_prefix, control_diff, digest,
                             frozen_runtime, motion_delta, physical_metrics, read_map, require)
from trajectory_game.behavior import RulePolicy
from trajectory_game.randomness import KeyedRandom


def sample_profile(spec, seed):
    actor = SimpleNamespace(actor_id=spec['actor_id'],behavior=spec['behavior'],
                            task=SimpleNamespace(final_goal=SimpleNamespace(**spec['task']['final_goal'])))
    policy = RulePolicy(None)
    policy.reset(actor,KeyedRandom(seed),None)
    return policy.crossing_style,policy.ready_frame,policy.hesitation_frames


def sampling_check(protocol):
    result = {}
    for scene in protocol['scenes']:
        _,config = make_case(protocol,scene,'responsive','hold','point',{})
        actor = config['scene']['actors'][1]
        variation = actor['behavior']['crossing_variation']
        variation['style_weights'] = {'responsive':.4,'hesitant':.3,'self_timed':.3}
        samples = [sample_profile(actor,seed) for seed in range(128)]
        require(samples == [sample_profile(actor,seed) for seed in range(128)],'sampling is not reproducible')
        counts = Counter(row[0] for row in samples)
        require(set(counts) == set(protocol['styles']) and len({row[1] for row in samples}) > 1,'sampling lacks variation')
        result[scene['kind']] = {'reproducible_seeds':len(samples),'style_counts':dict(counts),
                                 'ready_frames':sorted({row[1] for row in samples})}
    return result


def action(row, npc):
    decision = row['decisions'].get(npc)
    return decision['proposed_intent']['action'] if decision else None


def summarize(rows, config, scene, profile):
    npc = scene['npc_id']
    mode,ready,hesitation = profile
    first_proceed = first_motion = first_independent = None
    ego_entry = ego_clear = npc_entry = npc_clear = None
    geom = config['scene']['public_geometry']
    lo,hi = geom['ego_lane_lateral_bounds_m']
    cross = scene['conflict_s_m']
    for i,row in enumerate(rows):
        ego,other = (actor_state(row,key) for key in ('ego',npc))
        ego_s = [p[0] for p in ego['box_vertices_sl_m']]
        other_l = [p[1] for p in other['box_vertices_sl_m']]
        if ego_entry is None and max(ego_s) >= cross and min(ego_s) <= cross:
            ego_entry = i
        if ego_clear is None and min(ego_s) > cross:
            ego_clear = i
        if npc_entry is None and min(other_l) <= hi and max(other_l) >= lo:
            npc_entry = i
        if npc_clear is None and max(other_l) < lo:
            npc_clear = i
        if first_motion is None and other['position_sl_m'][1] < config['scene']['actors'][1]['initial_state']['position_sl_m'][1]-.02:
            first_motion = i
        decision = row['decisions'].get(npc)
        if decision is None:
            continue
        evidence = decision['policy_evidence']
        if 'crossing_style' not in evidence:
            require(row['task_result']['per_actor_status'][npc] in ('complete','terminated'),'missing behavior profile')
            continue
        require((evidence['crossing_style'],evidence['ready_frame'],evidence['hesitation_frames']) == profile,
                'profile changed mid-episode')
        if action(row,npc) != 'PROCEED':
            continue
        require(i >= ready,'crossing before sampled preparation time')
        if first_proceed is None:
            first_proceed = i
        if not evidence['gap_safe']:
            require(mode == 'self_timed','yielding policy advanced outside its gap rule')
            if first_independent is None:
                first_independent = i
        if mode == 'hesitant':
            require(i-evidence['safe_since'] >= hesitation,'hesitation interval was bypassed')
    return {'profile':{'style':mode,'ready_frame':ready,'hesitation_frames':hesitation},
            'first_proceed_frame':first_proceed,'first_motion_frame':first_motion,
            'first_proceed_with_gap_rejected_frame':first_independent,
            'ego_crossing_entry_frame':ego_entry,'ego_crossing_clear_frame':ego_clear,
            'other_lane_entry_frame':npc_entry,'other_lane_clear_frame':npc_clear}


def compare(x,y,metrics,other,protocol,changed):
    source = 'ego' if changed == 'ego_action' else other
    gates = protocol['audit']
    common = min(len(x['rows']),len(y['rows']))
    first = next((i for i in range(common) if control_diff(x['commands'][i],y['commands'][i],source,gates['control_tolerance'])),None)
    prefix = compare_prefix(x,y,common if first is None else first+1,gates)
    require(prefix['matches'],'paired traces diverged before the registered control')
    if changed == 'ego_action':
        require(first is not None and first >= protocol['branch_frame'],'ego branch did not apply')
    end = min([common]+[item['first_risk_frame'] for item in metrics if item['first_risk_frame'] is not None])
    npc_intent = next((i for i in range(end) if action(x['rows'][i],other) != action(y['rows'][i],other)),None)
    npc_motion = next((i for i in range(end) if motion_delta(actor_state(x['rows'][i],other),
                                                            actor_state(y['rows'][i],other))[0] > .02),None)
    return {'changed':changed,'matched_prefix':prefix,'first_control_difference_frame':first,
            'first_readback_difference_frame':None if first is None else first+1,
            'first_other_intent_difference_before_risk':npc_intent,'first_other_motion_difference_before_risk':npc_motion,
            'risk_window_end_exclusive':end}


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    pilot = read(run/'pilot_summary.json')
    require(pilot['status']=='passed','runner did not finish')
    backend = pilot['backend']
    runtime = frozen_runtime(run) if backend == 'carla' else None
    if runtime:
        require(protocol == read(run/'config.json')['baseline_protocol'],'protocol differs from launcher')
    cases, trace, pairs = {}, {}, []
    for scene in protocol['scenes']:
        for style in protocol['styles']:
            for arm in protocol['actions']:
                name = f"{scene['kind']}_{style}_{arm}"
                case = next(item for item in pilot['cases'] if item['name'] == name)
                folder = run/'cases'/name
                episode = folder/name
                config_path = folder/'source/input_config.json'
                config = read(config_path)
                _,expected = make_case(protocol,scene,style,arm,backend,{k:v for k,v in config['resources'].items() if k!='backend'})
                require(config == expected and not case['fault'],'registered configuration differs or case fault')
                result = read(episode/'episode_summary.json')
                rows_path = episode/'steps.jsonl'
                require(digest(rows_path) == result['artifact_manifest']['steps_sha256'],'trace digest differs')
                require(digest(config_path) == read(episode/'source_manifest.json')['config_sha256'],'config digest differs')
                with rows_path.open(encoding='utf-8') as stream:
                    rows = [json.loads(line) for line in stream]
                specs = {a['actor_id']:a for a in read(episode/'resolved_run_spec.json')['scene']['actors']}
                world = read_map(episode,backend,protocol,specs)
                commands,reads,_ = check_trace(rows,result,config,specs,protocol,world)
                metrics = physical_metrics(rows,result,specs,protocol)
                profile = sample_profile(config['scene']['actors'][1],scene['seed'])
                cases[name] = dict(metrics,frames=len(rows),readbacks=reads,**summarize(rows,config,scene,profile))
                trace[name] = {'rows':rows,'commands':commands}
            key = f"{scene['kind']}_{style}"
            names = [f'{key}_{a}' for a in protocol['actions']]
            require(cases[names[0]]['profile'] == cases[names[1]]['profile'],'ego branch changed private randomness')
            pairs.append(dict(cases=names,**compare(*(trace[n] for n in names),[cases[n] for n in names],
                                                    scene['npc_id'],protocol,'ego_action')))
        for a,b in combinations(protocol['styles'],2):
            names = [f"{scene['kind']}_{x}_hold" for x in (a,b)]
            pairs.append(dict(cases=names,**compare(*(trace[n] for n in names),[cases[n] for n in names],
                                                    scene['npc_id'],protocol,'other_style')))
    require(len(cases)==len(pilot['cases'])==12,'incomplete physical or point grid')
    return {'status':'passed','backend':backend,'runtime':runtime,'sampling':sampling_check(protocol),'cases':cases,'pairs':pairs}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    output = audit(args.run)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    write(args.out,output)
    print(json.dumps({'status':output['status'],'cases':len(output['cases']),'pairs':len(output['pairs'])}))
