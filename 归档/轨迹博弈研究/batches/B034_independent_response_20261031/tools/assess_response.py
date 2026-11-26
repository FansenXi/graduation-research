"""Apply registered independent-NPC response requirements to audited action pairs."""
import argparse
import hashlib
import json
from pathlib import Path

BATCH=Path(__file__).resolve().parents[1]
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def qualify(comparison,gate):
    cases={x['episode_id']:x for x in comparison['cases']};reports=[]
    assert len(cases)==len(comparison['cases'])==gate['expected_cases']
    assert len(comparison['paired_comparisons'])==gate['expected_action_pairs']
    paired_names=[p[key] for p in comparison['paired_comparisons'] for key in ['left_episode','right_episode']]
    assert len(set(paired_names))==len(paired_names) and set(paired_names)==set(cases)
    permitted=set(gate['permitted_scientific_statuses']);limits=gate['response_signal']
    for pair in comparison['paired_comparisons']:
        a,b=[cases[pair[key]] for key in ['left_episode','right_episode']]
        delta=pair['right_minus_left']['NPC_start_time_s'];distance=pair['response']['maximum_NPC_position_difference_m']
        timing=delta is not None and abs(delta)>=limits['absolute_commit_time_difference_s_gte']
        motion=distance is not None and distance>=limits['pre_risk_maximum_NPC_position_difference_m_gte']
        reports.append({'left_episode':pair['left_episode'],'right_episode':pair['right_episode'],
                        'scientific_statuses_permitted':a['status'] in permitted and b['status'] in permitted,
                        'NPC_goal_feasible':a['NPC_completion'] or b['NPC_completion'],
                        'response_signal':timing or motion,'commit_time_difference_s':delta,'maximum_pre_risk_NPC_position_difference_m':distance})
    feasible=sum(x['NPC_goal_feasible'] for x in reports);signals=sum(x['response_signal'] for x in reports)
    passed=all(x['scientific_statuses_permitted'] for x in reports) and feasible>=gate['minimum_pairs_with_NPC_goal_feasible'] and signals>=gate['minimum_pairs_with_response_signal']
    return {'status':'passed','gate_status':'response_scene_verified' if passed else 'fixture_revision_required',
            'NPC_goal_feasible_pairs':feasible,'response_signal_pairs':signals,'paired_groups':reports}


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','comparison','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);comparison=read(args.comparison)
    assert audit['status']=='passed' and audit['run_id']==comparison['run_id']==args.run.name and comparison['status']=='passed'
    assert comparison['audit_sha256']==sha(args.audit)
    audited={x['episode_id']:x for x in audit['episodes']}
    assert set(audited)=={x['episode_id'] for x in comparison['cases']}
    for case in comparison['cases']:
        proof=audited[case['episode_id']]
        assert case['status']==proof['status'] and case['method']==proof['method']
        assert case['NPC_completion']==(proof['other_goal_time_s'] is not None)
    protocol=read(args.run/'config.json')['baseline_protocol']
    assert protocol['experiment_kind']=='action_response' and protocol['methods']==['action_hold','action_yield'] and protocol['expected_episodes']==6
    gate_path=args.run/'source/configs/response_acceptance_v1.json'
    assert sha(gate_path)==read(args.run/'source_sha256.json')['configs/response_acceptance_v1.json']
    result=qualify(comparison,read(gate_path))
    result.update(run_id=args.run.name,audit_sha256=sha(args.audit),comparison_sha256=sha(args.comparison),
                  gate_sha256=sha(gate_path),analysis_script_sha256=sha(Path(__file__)))
    args.out.mkdir(parents=True,exist_ok=False);(args.out/'response_acceptance.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({k:result[k] for k in ['status','gate_status','NPC_goal_feasible_pairs','response_signal_pairs']}))


if __name__=='__main__':main()
