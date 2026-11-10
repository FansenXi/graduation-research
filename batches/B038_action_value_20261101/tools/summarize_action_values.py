"""Measure realized response and task-value differences within four fixed actions."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def action_summary(cases, definition):
    tolerance = definition['goal_time_tolerance_s']; overlap_tolerance = definition['overlap_tolerance_m2']
    feasible = [c for c in cases if c['completed'] and not c['collision'] and c['peak_overlap_m2'] <= overlap_tolerance
                and c['safety_tail_observed_s']+1e-8 >= c['safety_tail_required_s']]
    dominated, pareto = [], []
    for case in feasible:
        dominators = [other['method'] for other in feasible if other is not case
                      and other['ego_goal_time_s'] <= case['ego_goal_time_s']+tolerance
                      and other['NPC_goal_time_s'] <= case['NPC_goal_time_s']+tolerance
                      and (other['ego_goal_time_s'] < case['ego_goal_time_s']-tolerance
                           or other['NPC_goal_time_s'] < case['NPC_goal_time_s']-tolerance)]
        if dominators: dominated.append({'method':case['method'],'dominated_by':dominators})
        else: pareto.append(case['method'])
    best = {}
    for metric in ['ego_goal_time_s','NPC_goal_time_s','both_goals_time_s']:
        minimum = min((c[metric] for c in feasible),default=None)
        best[metric] = {'minimum_s':minimum,'actions':[c['method'] for c in feasible if abs(c[metric]-minimum) <= tolerance] if minimum is not None else []}
    values = [c['both_goals_time_s'] for c in feasible]
    return {'feasible_actions':[c['method'] for c in feasible],'best_observed_actions':best,
            'pareto_actions_on_two_goal_times':pareto,'dominated_actions':dominated,
            'feasible_both_goal_time_spread_s':max(values)-min(values) if values else None}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run','audit','comparison','out']: parser.add_argument('--'+name,type=Path,required=True)
    args = parser.parse_args(); audit = read(args.audit); data = read(args.comparison)
    assert audit['status'] == data['status'] == 'passed' and audit['run_id'] == data['run_id'] == args.run.name
    assert data['audit_sha256'] == sha(args.audit) and len(audit['episodes']) == len(data['cases']) == 24
    protocol = read(args.run/'config.json')['baseline_protocol']
    definition_path = args.run/'source/records/action_value_definition_v1.json'
    definition = read(definition_path); frozen = read(args.run/'source_sha256.json')
    assert sha(definition_path) == frozen['records/action_value_definition_v1.json']
    assert protocol['methods'] == list(definition['action_targets_mps']) and protocol['expected_episodes'] == 24
    groups = defaultdict(list)
    for case in data['cases']:
        groups[case['seed'],case['variant'],case['NPC_style']].append(case)
    records = []
    for key, cases in sorted(groups.items()):
        assert {c['method'] for c in cases} == set(protocol['methods']) and len(cases) == 4
        pairs = [p for p in data['paired_comparisons'] if (p['seed'],p['variant'],p['NPC_style']) == key]
        assert len(pairs) == 6
        records.append({'seed':key[0],'variant':key[1],'NPC_style':key[2],'cases':cases,
                        **action_summary(cases,definition),
                        'pairwise_response':[{k:p[k] for k in ['left_method','right_method','response','first_target_difference','statuses']} for p in pairs]})
    assert len(records) == 6
    result = {'status':'passed','run_id':args.run.name,'groups':records,'definition':definition,
              'audit_sha256':sha(args.audit),'comparison_sha256':sha(args.comparison),
              'definition_sha256':sha(definition_path),'input_case_sha256':data['input_sha256'],
              'analysis_source_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'action_values.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','groups':6,'cases':24,'response_pairs':36}))


if __name__ == '__main__': main()
