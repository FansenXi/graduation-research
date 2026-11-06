"""Verify the actual controls and safety outcome from the archived close state."""

import argparse
import json
import math
from pathlib import Path
import sys

from client import BATCH, load_scene, make_case, read, write

REFERENCE = BATCH.parent/'B070_follow_candidates_20261104'
sys.path.append(str(REFERENCE))
from coverage_checks import (actor_state, check_trace, compare_prefix, control_diff, digest,
                             frozen_runtime, physical_metrics, read_map, require)
from trajectory_game.scenario import clearance_m


def rows_at(path):
    with path.open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def audit(run):
    protocol = read(BATCH/'configs/protocol.json')
    require(protocol == read(run/'config.json')['baseline_protocol'], 'protocol mismatch')
    pilot = read(run/'pilot_summary.json')
    require(pilot['status'] == 'passed' and pilot['backend'] == 'carla', 'physical run failed')
    runtime = frozen_runtime(run)
    scenario = protocol['scenarios'][0]
    settings = protocol['close_separation']
    branch = settings['start_frame']
    data = {}
    cases = {}
    for method in protocol['methods']:
        name = f"{scenario['name']}_{method['id']}"
        folder = run/'cases'/name
        episode = folder/name
        config_path = folder/'source/input_config.json'
        config = read(config_path)
        _, expected = make_case(load_scene(scenario),scenario,protocol,method,'carla',
                                {k:v for k,v in config['resources'].items() if k != 'backend'})
        require(config == expected, 'case configuration mismatch')
        specs = {a['actor_id']:a for a in read(episode/'resolved_run_spec.json')['scene']['actors']}
        result = read(episode/'episode_summary.json')
        require(not result['fault'], 'case has a component fault')
        trace = episode/'steps.jsonl'
        require(digest(trace) == result['artifact_manifest']['steps_sha256'], 'step trace hash mismatch')
        rows = rows_at(trace)
        world = read_map(episode,'carla',protocol,specs)
        commands, count, _ = check_trace(rows,result,config,specs,protocol,world)
        metrics = physical_metrics(rows,result,specs,protocol)
        separation_frames = []
        for row in rows:
            evidence = row['ego_evidence'].get('ego',{})
            if evidence.get('selected_action') == 'separate':
                step = row['world_frame']['frame']
                require(method['id'] == 'separation' and step >= branch
                        and evidence['target_speed_mps'] == settings['speed_mps'], 'invalid separation execution')
                if evidence['reason'] == 'planned':
                    option = evidence['comparisons']['conditioned']['candidates']['separate']
                    require(option['feasible'] and all(c['rejection'] is None for c in option['separation_checks'].values()),
                            'executed a rejected separation')
                separation_frames.append(step)
        e = rows[branch]['ego_evidence']['ego']
        c = e['comparisons']['conditioned']['candidates'].get('separate',{})
        distances = [clearance_m(actor_state(row,'ego')['box_vertices_sl_m'],
                                actor_state(row,'crosser')['box_vertices_sl_m']) for row in rows[branch:]]
        buffer = protocol['ego_planning']['risk_buffer_m']
        recovered = next((i for i,d in enumerate(distances) if d >= buffer),None)
        cases[method['id']] = dict(metrics,frames=len(rows),readbacks=count,branch_selected=e['selected_action'],
                                    branch_clearance_m=distances[0],separation_frames=separation_frames,
                                    maximum_separation_speed_mps=max((math.hypot(*actor_state(rows[i+1],'ego')['velocity_sl_m'])
                                                                      for i in separation_frames if i+1 < len(rows)),default=None),
                                    predicted_separation=c.get('separation_checks'),recovered_after_frames=recovered,
                                    minimum_before_recovery_m=min(distances if recovered is None else distances[:recovered+1]),
                                    minimum_after_recovery_m=None if recovered is None else min(distances[recovered:]))
        data[method['id']] = {'rows':rows,'commands':commands}
    require(len(pilot['cases']) == len(cases) == 2, 'unexpected case count')
    base, fixed = data['base'], data['separation']
    prefix = compare_prefix(base,fixed,branch+1,protocol['audit'])
    old = REFERENCE/'records/raw/follow_candidates_v1/cases/triad_crossing_base/triad_crossing_base/steps.jsonl'
    require(digest(old) == read(BATCH/'results/preflight.json')['source_trace_sha256'], 'historical trace differs')
    old_prefix = compare_prefix(base,{'rows':rows_at(old)},branch+1,protocol['audit'])
    require(prefix['matches'] and old_prefix['matches'], 'common prefix does not reproduce the historical state')
    tol = protocol['audit']['control_tolerance']
    first = next((i for i,(a,b) in enumerate(zip(base['commands'],fixed['commands'])) if control_diff(a,b,'ego',tol)),None)
    require(first == branch, 'actual control did not separate at the intervention frame')
    require(cases['base']['branch_selected'] == 'stop' and cases['separation']['branch_selected'] == 'separate', 'branch decision mismatch')
    fixed_result = cases['separation']
    criteria = {
        'no_contact_or_overlap': fixed_result['first_risk_frame'] is None,
        'recovered_in_time': fixed_result['recovered_after_frames'] is not None and fixed_result['recovered_after_frames'] <= settings['within_frames'],
        'maintained_start_clearance_within_5mm': fixed_result['minimum_before_recovery_m'] >= fixed_result['branch_clearance_m']-.005,
        'remained_above_normal_clearance': fixed_result['minimum_after_recovery_m'] is not None and fixed_result['minimum_after_recovery_m'] >= buffer,
        'all_goals_completed': fixed_result['task_outcome'] == 'complete',
    }
    return {'status':'passed' if all(criteria.values()) else 'failed','criteria':criteria,'runtime':runtime,'cases':cases,
            'common_prefix':prefix,'historical_prefix':old_prefix,'first_control_difference_frame':first,
            'first_readback_difference_frame':first+1}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    result = audit(args.run)
    write(args.out,result)
    print(json.dumps({'status':result['status'],'criteria':result['criteria']}))
    raise SystemExit(result['status'] != 'passed')


if __name__ == '__main__':
    main()
