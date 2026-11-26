"""Measure where the completed ablation actually exercises candidate dependence."""
from pathlib import Path
import hashlib
import json

batch=Path(__file__).resolve().parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=batch/'records/raw/action_condition24_v1';assert read(run/'status.json')['stage']=='passed'
    comparison=read(batch/'results/action24/same_state_conditioning.json')
    changes={(p['episode_id'],p['step']):p['selection_changed'] for p in comparison}
    cases=[];inputs=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        if summary['method']!='response':continue
        folder=run/summary['episode_id'];plans=read_lines(folder/'plans.jsonl')
        before_cue=0;dependent=0;after_cue_dependent=0;changed=0;before_actual_commit=0
        for plan in plans:
            scene=plan['scene'];y=scene['other_lateral_m'];vy=scene['other_v_lateral_mps']
            cue=(abs(y)<3.1 or abs(vy)>.2) if scene['family']=='vehicle_merge' else (y<3.8 or abs(vy)>.2)
            first=plan['options'][0]['forecasts']
            depends=any(o['forecasts']!=first for o in plan['options'])
            before_cue+=not cue;dependent+=depends;after_cue_dependent+=cue and depends
            changed+=changes[(summary['episode_id'],plan['step'])]
            before_actual_commit+=summary['other_start_time_s'] is None or plan['step']*.05<summary['other_start_time_s']
        assert after_cue_dependent==0
        cases.append({'episode_id':summary['episode_id'],'plans':len(plans),
            'before_observable_commitment_cue':before_cue,'candidate_dependent_plans':dependent,
            'after_cue_candidate_dependent_plans':after_cue_dependent,
            'same_state_selection_changes':changed,'plans_before_actual_NPC_commit':before_actual_commit,
            'actual_NPC_commit_s':summary['other_start_time_s']})
        inputs.append({'episode_id':summary['episode_id'],'plans_sha256':sha(folder/'plans.jsonl'),
            'summary_sha256':sha(folder/'summary.json')})
    keys=['plans','before_observable_commitment_cue','candidate_dependent_plans',
        'after_cue_candidate_dependent_plans','same_state_selection_changes','plans_before_actual_NPC_commit']
    result={'status':'passed','run_id':run.name,'cases':cases,
        'totals':{key:sum(c[key] for c in cases) for key in keys},'inputs':inputs,
        'analysis_script_sha256':sha(Path(__file__)),
        'response_rule_sha256':sha(run/'source/trajectory_game/response_rules.py'),
        'predictor_sha256':sha(run/'source/base_planning.py'),
        'interpretation':'The predictor fixes commitment after the visible cue; the NPC also commits once. Candidate dependence is concentrated before this cue.'}
    (batch/'results/action24/conditioning_support.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps(result['totals']))


def read_lines(p):return [json.loads(line) for line in p.read_text('utf-8').splitlines()]


if __name__=='__main__':main()
