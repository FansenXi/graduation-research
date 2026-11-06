"""Compare matched fixtures from two complete audited runs against CV."""
import argparse
import datetime
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from game_metrics import prefix_difference, response_effect


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def load(run, audit_path, method):
    audit = read(audit_path)
    protocol = read(run/'config.json')['baseline_protocol']
    registered = read(run/'pilot_summary.json')
    assert audit['status'] == 'passed' and audit['run_id'] == run.name
    assert read(run/'status.json')['stage'] == 'passed'
    assert len(audit['episodes']) == protocol['expected_episodes'] == registered['expected'] == registered['completed']
    assert {e['episode_id'] for e in audit['episodes']} == {e['episode_id'] for e in registered['episodes']}
    cases = {}
    for entry in audit['episodes']:
        if entry['method'] != method:
            continue
        folder = run/entry['episode_id']
        for name, field in [('steps.jsonl', 'steps_sha256'), ('plans.jsonl', 'plans_sha256'), ('vehicle_physics.json', 'physics_sha256')]:
            assert sha(folder/name) == entry[field], (folder, name)
        initial = read(folder/'initial_state.json')
        key = (initial['family'], initial['seed'], initial['condition'], initial['initial_variant'], entry['post_handoff_controller'])
        assert key not in cases
        cases[key] = {'audit': entry, 'initial': initial, 'steps': lines(folder/'steps.jsonl'),
                      'plans': lines(folder/'plans.jsonl'), 'physics': read(folder/'vehicle_physics.json')}
    assert cases
    return protocol, cases


def main():
    parser = argparse.ArgumentParser()
    for name in ['run', 'audit', 'reference-run', 'reference-audit', 'out']:
        parser.add_argument('--'+name, type=Path, required=True)
    parser.add_argument('--method', choices=['observed_tree', 'cv', 'mlp_conditional_cv_fallback'], default='observed_tree')
    args = parser.parse_args()
    protocol, selected = load(args.run, args.audit, args.method)
    reference_protocol, reference = load(args.reference_run, args.reference_audit, 'cv')
    assert set(selected) <= set(reference)
    reference_fixture_count = len(reference)
    reference = {key:reference[key] for key in selected}
    selected_variants = {key[3] for key in selected}
    variants = {v['id']:v for v in protocol['initial_variants']}
    reference_variants = {v['id']:v for v in reference_protocol['initial_variants']}
    assert selected_variants <= variants.keys() and selected_variants <= reference_variants.keys()
    assert all(variants[key] == reference_variants[key] for key in selected_variants)
    shared_fields = ['families', 'seeds', 'conditions', 'map_suffix', 'route_index', 'route_length_m',
                     'carla_quality', 'ego_goal_s_m', 'timeout_sim_s', 'cruise_speed_mps',
                     'planning_interval_frames', 'npc_exit_s_m', 'ego_exit_s_m', 'post_completion_sim_s',
                     'ego_goal_mode', 'ego_prefix_duration_s', 'ego_prefix_target_speed_mps', 'warmup_frames',
                     'ego_prefix_controller', 'ego_post_handoff_controllers', 'controller_settings', 'control_delivery']
    assert all(protocol[field] == reference_protocol[field] for field in shared_fields)
    planning, reference_planning = protocol['planning'], reference_protocol['planning']
    extensions = set(planning)-set(reference_planning)
    assert extensions <= {'branch_time_s', 'observation_resolution_m'}
    assert set(reference_planning) <= set(planning)
    assert all(planning[field] == reference_planning[field] for field in reference_planning)
    records = []
    for key, a in selected.items():
        b = reference[key]
        assert a['initial']['npc_parameters'] == b['initial']['npc_parameters']
        assert a['initial']['route_start'] == b['initial']['route_start']
        assert a['initial']['road_yaw_deg'] == b['initial']['road_yaw_deg']
        assert a['physics'] == b['physics']
        assert all({k:v for k,v in a['initial'][role].items() if k != 'id'} ==
                   {k:v for k,v in b['initial'][role].items() if k != 'id'} for role in ['ego', 'other'])
        prefix = prefix_difference(a['steps'], b['steps'], a['audit']['handoff']['step'])
        assert prefix['maximum_actor_position_difference_m'] <= 1e-4
        assert prefix['maximum_actor_velocity_difference_mps'] <= 1e-4
        assert prefix['maximum_prefix_control_difference'] <= 1e-5
        paired = list(zip(a['steps'], b['steps']))
        assert all(x['step'] == y['step'] and abs(x['time_s']-y['time_s']) < 1e-8 for x,y in paired)
        available = [(x,y) for x,y in paired if set(x['actors']) == set(y['actors']) == {'ego', 'other'}]
        trajectory = {}
        for role in ['ego', 'other']:
            position = [math.dist(x[role]['position_m'], y[role]['position_m']) for x,y in available]
            velocity = [math.dist(x[role]['velocity_mps'], y[role]['velocity_mps']) for x,y in available]
            trajectory[role] = {'samples': len(position), 'position_RMSE_m': math.sqrt(statistics.mean(v*v for v in position)),
                                'maximum_position_difference_m': max(position), 'maximum_velocity_difference_mps': max(velocity)}
        actions = [(x,y) for x,y in available if not x['terminal_without_actions'] and not y['terminal_without_actions']]
        command = [abs(x[role+'_control'][field]-y[role+'_control'][field]) for x,y in actions
                   for role in ['ego','other'] for field in ['throttle','brake','steer']]
        target_changes = [(x['step'], x['time_s'], x['ego_target_speed_mps'], y['ego_target_speed_mps'])
                          for x,y in actions if abs(x['ego_target_speed_mps']-y['ego_target_speed_mps']) > 1e-6]
        plans_a = {x['step']:x for x in a['plans']}; plans_b = {x['step']:x for x in b['plans']}
        common = sorted(plans_a.keys() & plans_b.keys())
        proposal = [abs(plans_a[step]['model_proposal_speed_mps']-plans_b[step]['model_proposal_speed_mps']) for step in common]
        same_state = [step for step in common if plans_a[step]['scene'] == plans_b[step]['scene']]
        fields = ['status', 'both_goals_time_s', 'ego_goal_time_s', 'other_goal_time_s', 'collision', 'minimum_clearance_m', 'planning_mean_ms']
        records.append({'family':key[0], 'seed':key[1], 'condition':key[2], 'variant':key[3], 'controller':key[4],
                        'episode_ids':[a['audit']['episode_id'],b['audit']['episode_id']],
                        'outcomes':[{field:entry['audit'][field] for field in fields} for entry in [a,b]],
                        'steps_sha256':[a['audit']['steps_sha256'],b['audit']['steps_sha256']],
                        'plans_sha256':[a['audit']['plans_sha256'],b['audit']['plans_sha256']],
                        'physics_identical':True, 'initial_states_identical_except_ids':True, 'common_prefix':prefix,
                        'matched_frames':len(paired), 'frame_counts':[len(a['steps']),len(b['steps'])], 'trajectory':trajectory,
                        'maximum_both_actor_control_difference':max(command), 'changed_target_frames':len(target_changes),
                        'first_target_difference':target_changes[0] if target_changes else None,
                        'NPC_response':response_effect(a['steps'],b['steps'],a['audit']['handoff']['step']),
                        'matched_planning_steps':len(common), 'exact_scene_matches':len(same_state),
                        'maximum_model_proposal_difference_mps':max(proposal) if proposal else None,
                        'maximum_same_scene_model_proposal_difference_mps':max((abs(plans_a[s]['model_proposal_speed_mps']-plans_b[s]['model_proposal_speed_mps']) for s in same_state),default=None)})
    result = {'status':'passed', 'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'run_id':args.run.name, 'reference_run_id':args.reference_run.name,
              'method_order':[args.method,'cv'], 'pairs':len(records), 'shared_protocol_fields':shared_fields,
              'shared_planning_fields':sorted(reference_planning),
              'tree_planning_extensions':{field:planning[field] for field in sorted(extensions)},
              'scope':'Complete registered runs; motion comparisons use the matched fixture subset',
              'registered_episode_counts':[protocol['expected_episodes'],reference_protocol['expected_episodes']],
              'reference_fixture_count':reference_fixture_count,'matched_variant_ids':sorted(selected_variants),
              'method_design':{'observed_tree':'16 segmented profiles with a shared initial action and later observation branches',
                               'cv':'Four constant-target candidates with constant-velocity NPC forecasts',
                               'mlp_conditional_cv_fallback':'Four constant-target candidates; original learned choice with a zero-overlap CV reference gate'},
              'comparisons':records, 'audit_sha256':[sha(args.audit),sha(args.reference_audit)],
              'config_sha256':[sha(args.run/'config.json'),sha(args.reference_run/'config.json')],
              'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'CV_reference.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','pairs':len(records),'maximum_position_difference_by_pair':[
        [x['variant'],x['controller'],max(v['maximum_position_difference_m'] for v in x['trajectory'].values())] for x in records]}))


if __name__ == '__main__':
    main()
