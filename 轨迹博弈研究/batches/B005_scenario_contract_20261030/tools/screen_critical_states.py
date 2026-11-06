"""Screen hypothetical waiting states for candidate-dependent decisions in frozen A."""
from pathlib import Path
from dataclasses import replace
import csv
import hashlib
import importlib.util
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B003_mechanisms_20261030/records/raw/action_condition24_v1'
    reference=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    sys.path.insert(0,str(run/'source'))
    spec=importlib.util.spec_from_file_location('critical_state_frozen_planner',run/'source/planning.py')
    planner=importlib.util.module_from_spec(spec);spec.loader.exec_module(planner)
    cfg=read(run/'config.json')['baseline_protocol']['planning'];rows=[];inputs=[]
    for family in ['vehicle_merge','pedestrian_cross','bicycle_cross']:
        source=reference/(family+'_s43_responsive_vnominal_response')/'plans.jsonl'
        template=planner.Scene(**json.loads(source.read_text('utf-8').splitlines()[0])['scene'])
        conflicts=[16.,18.,20.] if family=='vehicle_merge' else [18.,22.,26.]
        for conflict in conflicts:
            for ego_s in range(0,31,2):
                for speed_index in range(17):
                    speed=speed_index*.5
                    scene=replace(template,ego_s_m=float(ego_s),ego_speed_mps=speed,conflict_s_m=conflict,
                        other_s_m=conflict-5. if family=='vehicle_merge' else conflict,
                        other_lateral_m=-3.5 if family=='vehicle_merge' else 4.2,other_v_s_mps=0.,other_v_lateral_mps=0.)
                    conditional,options=planner.choose(scene,'response',cfg,None)
                    unconditional,_=planner.choose(scene,'response_unconditioned',cfg,None)
                    cv,_=planner.choose(scene,'cv',cfg,None)
                    dependent=any(o['forecasts']!=options[0]['forecasts'] for o in options)
                    changed=conditional['candidate'].name!=unconditional['candidate'].name
                    required=4. if family=='vehicle_merge' else 5.5/({'pedestrian_cross':1.3,'bicycle_cross':1.9}[family])+1.2
                    eta=max(0.,conflict-ego_s-2.5)/max(.2,speed)
                    rows.append({'family':family,'conflict_s_m':conflict,'ego_s_m':ego_s,'ego_speed_mps':speed,
                        'forecast_candidate_dependence':dependent,'conditioning_changes_choice':changed,
                        'conditioned_choice':conditional['candidate'].name,'unconditioned_choice':unconditional['candidate'].name,
                        'cv_choice':cv['candidate'].name,'approximate_ego_eta_s':eta,
                        'distance_to_reference_gap_s':abs(eta-required)})
        inputs.append({'family':family,'template_source':source.relative_to(root).as_posix(),'plans_sha256':sha(source)})
    cells=[];witnesses=[]
    for family in sorted({r['family'] for r in rows}):
        family_rows=[r for r in rows if r['family']==family]
        candidates=[r for r in family_rows if r['conditioning_changes_choice'] and 0<r['ego_speed_mps']<=6. and r['ego_s_m']<r['conflict_s_m']]
        witnesses.extend(sorted(candidates,key=lambda r:r['distance_to_reference_gap_s'])[:8])
        for conflict in sorted({r['conflict_s_m'] for r in family_rows}):
            group=[r for r in family_rows if r['conflict_s_m']==conflict]
            cells.append({'family':family,'conflict_s_m':conflict,'states':len(group),
                'candidate_dependent_forecasts':sum(r['forecast_candidate_dependence'] for r in group),
                'conditioning_changes_choice':sum(r['conditioning_changes_choice'] for r in group)})
    result={'status':'passed','study_type':'Same-state hypothetical grid for selecting physical test initial states',
        'physical_counterfactual_results':False,'states':len(rows),'cells':cells,'witnesses':witnesses,
        'candidate_dependent_states':sum(r['forecast_candidate_dependence'] for r in rows),
        'conditioning_changes_choice_states':sum(r['conditioning_changes_choice'] for r in rows),
        'axes':{'ego_s_m':list(range(0,31,2)),'ego_speed_mps':[k*.5 for k in range(17)],
            'other_motion':'stationary at the waiting line','ego_candidates_mps':[6.,1.5,0.]},
        'inputs':inputs,'planner_source_sha256':sha(run/'source/planning.py'),'base_planner_sha256':sha(run/'source/base_planning.py'),
        'protocol_sha256':sha(run/'config.json'),'script_sha256':sha(Path(__file__))}
    output=batch/'results/critical_screen';output.mkdir(parents=True,exist_ok=True)
    (output/'critical_states.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    with (output/'critical_grid.csv').open('w',encoding='utf-8',newline='') as handle:
        writer=csv.DictWriter(handle,fieldnames=list(rows[0]));writer.writeheader();writer.writerows(rows)
    print(json.dumps({'states':len(rows),'cells':cells,'witnesses':len(witnesses)}))


if __name__=='__main__':main()
