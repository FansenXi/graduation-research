"""Probe shared future-braking candidates at a verified identical-state divergence."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--diagnosis',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    run=args.run;diagnosis=read(args.diagnosis);assert read(run/'status.json')['stage']=='passed' and diagnosis['run_id']==run.name and diagnosis['checks']['status']=='passed'
    sys.path[:0]=[str(run/'source'),str(BATCH/'tools')];from joint_prediction import Actor,Scene,choose;from planning_bridge import Controller;from diagnose_planning_choice import breakdown
    config=BATCH/'configs/braking_candidates_probe.json';design=read(config);protocol=read(run/'config.json')['baseline_protocol'];outcomes=[]
    for case in diagnosis['cases']:
        witness=case['first_control_divergence']
        if witness is None or not witness['same_executed_snapshot']:continue
        scene=Scene(**{**witness['scene'],'actors':tuple(Actor(**x) for x in witness['scene']['actors'])});controller=Controller(protocol['planning'],'joint',.05,protocol['prefix_duration_s'],protocol['prefix_target_speed_mps']);settings=controller.settings
        candidates=dict(controller.candidates)
        for speed in design['before_target_speeds_mps']:
            assert 0<=speed<=settings.maximum_speed_mps
            for switch in design['brake_after_s']:
                assert abs(round(switch/settings.dt_s)*settings.dt_s-switch)<1e-8 and 0<switch<settings.horizon_steps*settings.dt_s
                name=f'target{speed:g}_brake{switch:g}s';candidates[name]=tuple(speed if i*settings.dt_s<switch-1e-8 else design['after_target_speed_mps'] for i in range(settings.horizon_steps))
        methods=[]
        for mode in ['cv','independent','joint']:
            original,baseline=choose(scene,controller.candidates,mode,settings);selected,options=choose(scene,candidates,mode,settings)
            assert original['candidate']==witness['same_state_replays'][mode]['selected']
            assert abs(original['cost']-witness['same_state_replays'][mode]['candidate_costs'][original['candidate']]['total'])<1e-8
            description=breakdown(scene,selected,settings)
            added=min((o for o in options if o['candidate'] not in controller.candidates),key=lambda o:o['cost']);added_terms=breakdown(scene,added,settings)
            methods.append({'mode':mode,'baseline_selected':original['candidate'],'baseline_initial_target_mps':controller.candidates[original['candidate']][0],'baseline_cost':original['cost'],
                'augmented_selected':selected['candidate'],'augmented_initial_target_mps':candidates[selected['candidate']][0],'augmented_targets_mps':candidates[selected['candidate']],
                'augmented_cost':selected['cost'],'cost_change':selected['cost']-original['cost'],'selected_cost_breakdown':description,
                'best_added_candidate':added['candidate'],'best_added_initial_target_mps':candidates[added['candidate']][0],'best_added_cost':added['cost'],'best_added_cost_breakdown':added_terms,
                'best_added_minus_selected_terms':{k:added_terms['expected_terms'][k]-description['expected_terms'][k] for k in description['expected_terms']},'best_added_minus_selected_tail':added_terms['tail_cost']-description['tail_cost'],
                'candidate_summary':[{'candidate':o['candidate'],'initial_target_mps':candidates[o['candidate']][0],'cost':o['cost'],'expected_collision_exposure_sum_s':sum(h['weight']*h['collision_duration_sum_s'] for h in o['hypothesis_costs'])} for o in options]})
        outcomes.append({'crossing_kind':case['crossing_kind'],'seed':case['seed'],'time_s':witness['time_s'],'total_shared_candidates':len(candidates),'methods':methods})
    result={'run_id':run.name,'checks':{'status':'passed','same_state_cases':len(outcomes),'shared_candidate_generation_and_original_score_reconstruction':'passed'},'scope':'Offline model-predicted candidate coverage','cases':outcomes,
        'diagnosis_sha256':sha(args.diagnosis),'design_sha256':sha(config),'frozen_prediction_sha256':sha(run/'source/joint_prediction.py'),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(exist_ok=True,parents=True);(args.out/'planning_candidate_probe.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
