"""Join first active guards to matched-state physical followup and saved costs."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'tools'))
from analyze_planning_followup import numeric_history


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','comparison','followup','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);comparison=read(args.comparison);followup=read(args.followup)
    assert all(x['status']=='passed' and x['run_id']==args.run.name for x in [audit,comparison,followup])
    assert comparison['audit_sha256']==followup['audit_sha256']==sha(args.audit) and len(audit['episodes'])==8
    detail_path=args.followup.parent/'planning_followup_detail.jsonl';assert sha(detail_path)==followup['detail_sha256']
    detail={(x['episode_id'],x['step'],x['horizon_s']):x for x in lines(detail_path)}
    audited={x['episode_id']:x for x in audit['episodes']};records=[];inputs={}
    for pair in comparison['paired_comparisons']:
        case=next(x for x in comparison['cases'] if x['episode_id']==pair['fallback'])
        if not case['fallback_active_plans']:continue
        plans=[]
        for episode in [pair['baseline'],pair['fallback']]:
            path=args.run/episode/'plans.jsonl';assert sha(path)==audited[episode]['plans_sha256'];inputs[episode+'/plans.jsonl']=sha(path)
            plans.append({x['step']:x for x in lines(path)})
        step=next(s for s in sorted(plans[1]) if plans[1][s]['planner_metadata']['fallback']['active'])
        a,b=[x[step] for x in plans];assert a['scene']==b['scene'] and numeric_history(a)==numeric_history(b)
        scores=[detail[episode,step,.2] for episode in [pair['baseline'],pair['fallback']]]
        assert math.dist(scores[0]['actual_NPC_position_m'],scores[1]['actual_NPC_position_m'])<=1e-8
        chosen=next(x for x in b['options'] if x['candidate']['name']==b['selected'])
        original=next(x for x in a['options'] if x['candidate']['name']==a['selected'])
        gate=b['planner_metadata']['fallback'];assert gate['active'] and gate['all_learned_candidates_predict_overlap']
        records.append({'variant':pair['variant'],'controller':pair['controller'],'step':step,'time_s':scores[0]['time_s'],
            'shared_scene':a['scene'],'numeric_history_present':numeric_history(a) is not None,
            'model_proposals_mps':[a['model_proposal_speed_mps'],b['model_proposal_speed_mps']],
            'chosen_candidates':[a['selected'],b['selected']],
            'target_speeds_mps':[original['candidate']['target_speed_mps'],chosen['candidate']['target_speed_mps']],
            'horizon_s':.2,'actual_NPC_positions_equal':True,'followup_scores':scores,
            'learned_candidate_costs':gate['learned_candidate_costs'],
            'eligible_CV_candidates':gate['eligible_CV_candidate_names'],'chosen_CV_cost':chosen['cost']})
    result={'status':'passed','run_id':args.run.name,'first_gate_pairs':records,'audit_sha256':sha(args.audit),
            'comparison_sha256':sha(args.comparison),'followup_sha256':sha(args.followup),'detail_sha256':sha(detail_path),
            'input_plan_sha256':inputs,'analysis_script_sha256':sha(Path(__file__)),
            'followup_analysis_source_sha256':sha(ROOT/'tools/analyze_planning_followup.py')}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'first_gate_diagnosis.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','first_gate_pairs':len(records),'NPC_errors_at_0_2_s':[[x['weighted_NPC_position_error_m'] for x in record['followup_scores']] for record in records]}))


if __name__=='__main__':main()
