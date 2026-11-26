"""Compare full recorded execution of methods in complete independent-NPC runs."""
import argparse
from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import itertools
import json
import math
from pathlib import Path
import statistics

from game_metrics import prefix_difference, response_effect
from verify_numbers import assert_payload

ROOT = Path(__file__).resolve().parents[1]


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(s) for s in path.read_text('utf-8').splitlines()]
def history(plan):
    value = plan['planner_metadata'].get('public_response_history')
    return None if value is None else {k:value[k] for k in ['values','family','conflict_s_m']}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run','audit','out']: parser.add_argument('--'+name,type=Path,required=True)
    args = parser.parse_args(); run = args.run.resolve(); audit = read(args.audit)
    manifest_path = run.parents[2]/'records/receipts'/run.name/'raw_manifest.json'
    assert run.parent.name == 'raw' and audit['status'] == 'passed' and audit['run_id'] == run.name
    assert audit['raw_manifest_sha256'] == sha(manifest_path)
    manifest = {r['path']:r for r in read(manifest_path)}
    assert sha(run/'config.json') == manifest['config.json']['sha256']
    cfg = read(run/'config.json'); p = cfg['baseline_protocol']; pilot = read(run/'pilot_summary.json')
    assert read(run/'status.json')['stage'] == 'passed'
    assert len(audit['episodes']) == len(pilot['episodes']) == pilot['expected'] == pilot['completed'] == p['expected_episodes']
    assert {e['episode_id'] for e in audit['episodes']} == {e['episode_id'] for e in pilot['episodes']}
    assert p['experiment_kind'] in ['action_response','frozen_method_transfer']
    groups, inputs = defaultdict(dict), {}
    for entry in audit['episodes']:
        folder = run/entry['episode_id']
        for name,field in [('steps.jsonl','steps_sha256'),('plans.jsonl','plans_sha256'),('vehicle_physics.json','physics_sha256')]:
            assert sha(folder/name) == entry[field] == manifest[entry['episode_id']+'/'+name]['sha256']
        summary = read(folder/'summary.json'); assert sha(folder/'summary.json') == manifest[entry['episode_id']+'/summary.json']['sha256']
        assert summary == next(e for e in pilot['episodes'] if e['episode_id'] == entry['episode_id'])
        key = (summary['family'],summary['seed'],summary['condition'],summary['initial_variant'],summary['npc_style'],summary['post_handoff_controller'])
        assert entry['method'] not in groups[key]
        groups[key][entry['method']] = {'entry':entry,'rows':lines(folder/'steps.jsonl'),
                                       'plans':{q['step']:q for q in lines(folder/'plans.jsonl')},
                                       'physics':read(folder/'vehicle_physics.json')}
        inputs[entry['episode_id']] = {field:entry[field] for field in ['steps_sha256','plans_sha256','physics_sha256']}
        inputs[entry['episode_id']]['summary_sha256'] = sha(folder/'summary.json')
    assert len(groups) == p['paired_groups']
    records = []; tolerance = 1e-8
    for key, group in sorted(groups.items()):
        assert set(group) == set(p['methods'])
        for left, right in itertools.combinations(p['methods'],2):
            a,b = group[left],group[right]
            assert a['entry']['handoff']['step'] == b['entry']['handoff']['step']
            assert_payload(a['physics'],b['physics'],absolute=.001)
            prefix = prefix_difference(a['rows'],b['rows'],a['entry']['handoff']['step'])
            assert prefix['maximum_actor_position_difference_m'] <= 1e-4
            assert prefix['maximum_actor_velocity_difference_mps'] <= 1e-4
            assert prefix['maximum_prefix_control_difference'] <= 1e-5
            paired = list(zip(a['rows'],b['rows']))
            assert all(x['step'] == y['step'] and abs(x['time_s']-y['time_s']) < 1e-8 for x,y in paired)
            assert all(set(x['actors']) == set(y['actors']) == {'ego','other'} for x,y in paired)
            actual = [(x,y) for x,y in paired if not x['terminal_without_actions'] and not y['terminal_without_actions']]
            motion = {}
            for role in ['ego','other']:
                position = [math.dist(x['actors'][role]['position_m'],y['actors'][role]['position_m']) for x,y in paired]
                velocity = [math.dist(x['actors'][role]['velocity_mps'],y['actors'][role]['velocity_mps']) for x,y in paired]
                command = [abs(x[role+'_control'][k]-y[role+'_control'][k]) for x,y in actual for k in ['throttle','brake','steer']]
                motion[role] = {'maximum_position_difference_m':max(position),
                                'position_RMSE_m':math.sqrt(statistics.mean(v*v for v in position)),
                                'maximum_velocity_difference_mps':max(velocity),'maximum_control_difference':max(command,default=0.)}
            changed = [(x,y) for x,y in actual if abs(x['ego_target_speed_mps']-y['ego_target_speed_mps']) > 1e-6]
            first = None
            if changed:
                x,y = changed[0]; q,r = a['plans'].get(x['step']),b['plans'].get(y['step'])
                first = {'step':x['step'],'time_s':x['time_s'],'targets_mps':[x['ego_target_speed_mps'],y['ego_target_speed_mps']],
                         'both_planner_queries_present':q is not None and r is not None}
                if q is not None and r is not None:
                    first.update(scene_identical=q['scene']==r['scene'],numeric_history_identical=history(q)==history(r),
                                 selected_candidates=[q['selected'],r['selected']],
                                 model_proposals_mps=[q['model_proposal_speed_mps'],r['model_proposal_speed_mps']])
            common = sorted(a['plans'].keys() & b['plans'].keys())
            same = [s for s in common if a['plans'][s]['scene'] == b['plans'][s]['scene'] and history(a['plans'][s]) == history(b['plans'][s])]
            proposals = [abs(a['plans'][s]['model_proposal_speed_mps']-b['plans'][s]['model_proposal_speed_mps'])
                         for s in same if all(q['model_proposal_speed_mps'] is not None for q in [a['plans'][s],b['plans'][s]])]
            full = len(a['rows']) == len(b['rows'])
            same_motion = full and all(motion[role][k] <= tolerance for role in motion for k in ['maximum_position_difference_m','maximum_velocity_difference_mps'])
            same_controls = full and all(motion[role]['maximum_control_difference'] <= tolerance for role in motion)
            records.append({'group':list(key),'methods':[left,right],'episode_ids':[a['entry']['episode_id'],b['entry']['episode_id']],
                            'statuses':[a['entry']['status'],b['entry']['status']], 'frame_counts':[len(a['rows']),len(b['rows'])],
                            'common_samples':len(paired),'full_lengths_match':full,'motion':motion,
                            'identical_full_motion':same_motion,'identical_full_controls':same_controls,
                            'identical_full_execution':same_motion and same_controls and not changed,
                            'changed_target_frames':len(changed),'first_target_difference':first,'common_prefix':prefix,
                            'NPC_response_before_risk':response_effect(a['rows'],b['rows'],a['entry']['handoff']['step']),
                            'matched_planning_queries':len(common),'same_scene_and_history_queries':len(same),
                            'maximum_same_input_proposal_difference_mps':max(proposals,default=None)})
    assert len(records) == len(groups)*math.comb(len(p['methods']),2)
    aggregate = []
    for methods in itertools.combinations(p['methods'],2):
        subset = [r for r in records if r['methods'] == list(methods)]
        aggregate.append({'methods':list(methods),'groups':len(subset),
                          'identical_full_execution_groups':sum(r['identical_full_execution'] for r in subset),
                          'matching_groups':[r['group'] for r in subset if r['identical_full_execution']]})
    result = {'status':'passed','run_id':run.name,'created_at':datetime.now(timezone.utc).isoformat(),
              'scope':'Complete registered run; pairs retain matched length and full-length flags',
              'same_motion_and_control_tolerance':tolerance,'registered_episodes':len(audit['episodes']),
              'matched_groups':len(groups),'pairs':len(records),'comparisons':records,'pair_summaries':aggregate,
              'input_sha256':inputs,'audit_sha256':sha(args.audit),'raw_manifest_sha256':sha(manifest_path),
              'analysis_script_sha256':sha(Path(__file__)),
              'helper_sha256':{n:sha(ROOT/'tools'/n) for n in ['game_metrics.py','verify_numbers.py']}}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'execution_comparison.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes()); helpers = args.out/'analysis_sources'; helpers.mkdir()
    for name in result['helper_sha256']: (helpers/name).write_bytes((ROOT/'tools'/name).read_bytes())
    print(json.dumps({'status':'passed','episodes':len(audit['episodes']),'groups':len(groups),'pairs':len(records),
                      'identical_full_execution_pairs':sum(r['identical_full_execution'] for r in records)}))


if __name__ == '__main__': main()
