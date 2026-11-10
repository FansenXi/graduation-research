"""Check scene qualification against measured responsive and fixed action controls."""
import hashlib
import json
from pathlib import Path
from assess_response import qualify

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    source=ROOT/'batches/B001_response_20261030/results/paired36/response_summary.json';reference=read(source)
    gate=read(BATCH/'configs/response_acceptance_v1.json');proofs=[]
    episodes={x['episode_id']:x for x in reference['episodes']}
    for seed in [11,29]:
        for condition in ['responsive','fixed','low_conflict']:
            selected=[x for x in reference['pairs'] if x['seed']==seed and x['condition']==condition];assert len(selected)==3
            cases=[];pairs=[]
            for pair in selected:
                ids=[f"{pair['family']}_s{seed}_{condition}_{action}" for action in ['hold','yield']]
                for name in ids:
                    item=episodes[name];cases.append({'episode_id':name,'status':item['status'],'NPC_completion':item['other_completion']})
                pairs.append({'left_episode':ids[0],'right_episode':ids[1],
                              'right_minus_left':{'NPC_start_time_s':None if any(pair[k] is None for k in ['hold_other_start_time_s','yield_other_start_time_s']) else pair['yield_other_start_time_s']-pair['hold_other_start_time_s']},
                              'response':{'maximum_NPC_position_difference_m':pair['maximum_other_xy_difference_m']}})
            result=qualify({'cases':cases,'paired_comparisons':pairs},gate)
            assert result['gate_status']==('response_scene_verified' if condition=='responsive' else 'fixture_revision_required')
            proofs.append({'seed':seed,'condition':condition,**result})
    result={'status':'passed','execution':'Gate-function regression using measured legacy interventions; independent-NPC qualification awaits physical results.',
            'matched_six_case_groups':len(proofs),'groups':proofs,'reference_summary_sha256':sha(source),
            'gate_sha256':sha(BATCH/'configs/response_acceptance_v1.json'),'assessor_sha256':sha(BATCH/'tools/assess_response.py'),
            'check_source_sha256':sha(Path(__file__))}
    (BATCH/'records/response_gate_checks.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','responsive_groups_qualified':2,'fixed_and_low_conflict_groups_rejected':4}))


if __name__=='__main__':main()
