"""Isolate motion-to-heading instability in the frozen trajectory cost function."""
import argparse
import ast
import copy
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import sys


BATCH=Path(__file__).resolve().parents[1]


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def heading_trace(scene,forecast,threshold):
    heading=math.atan2(scene.other_v_lateral_mps,scene.other_v_s_mps) if math.hypot(scene.other_v_s_mps,scene.other_v_lateral_mps)>.1 else 0.
    trace=[]
    for previous,current in zip(forecast.states,forecast.states[1:]):
        ds,dy=current[0]-previous[0],current[1]-previous[1]
        if math.hypot(ds,dy)>threshold:heading=math.atan2(dy,ds)
        trace.append(math.degrees(heading))
    return trace


def derive_stable_cost(source,globals_,original,stable):
    tree=ast.parse(source.read_text('utf-8'));function=copy.deepcopy(next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='cost'));function.name='stable_heading_cost'
    literals=[n for n in ast.walk(function) if isinstance(n,ast.Constant) and type(n.value) is float and n.value==original];assert len(literals)==1;literals[0].value=stable
    unit=ast.fix_missing_locations(ast.Module(body=[function],type_ignores=[]));namespace=dict(globals_);exec(compile(unit,'derived_heading_cost','exec'),namespace)
    return namespace['stable_heading_cost'],hashlib.sha256(ast.dump(unit,include_attributes=False).encode()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args();audit=read(args.audit)
    assert read(args.run/'status.json')['stage']=='passed' and audit['checks']['status']=='passed' and audit['run_id']==args.run.name
    sys.path.insert(0,str(args.run/'source'));spec=importlib.util.spec_from_file_location('heading_probe_frozen',args.run/'source/planning.py');planner=importlib.util.module_from_spec(spec);sys.modules[spec.name]=planner;spec.loader.exec_module(planner)
    config_path=BATCH/'configs/heading_probe.json';design=read(config_path);original=design['original_heading_displacement_threshold_m'];stable=design['stable_heading_displacement_threshold_m']
    base_path=args.run/'source/base_planning.py';corrected,derived_sha=derive_stable_cost(base_path,vars(planner.base),original,stable)
    cases=[];first=None;changes=0;target_changes=0;disagreements=0;count=0
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');cfg=initial['protocol']['planning'];rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()];eligible=0;local_changes=0;local_targets=0;local_disagreements=0
        for p in [json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]:
            scene=planner.Scene(**p['scene'])
            if abs(scene.other_v_s_mps)>design['maximum_observed_lead_speed_mps'] or abs(scene.other_lateral_m)>.5:continue
            selected,options=planner.choose(scene,summary['method'],cfg,p['model_proposal_speed_mps']);assert selected['candidate'].name==p['selected'];scores=[];eligible+=1;count+=1
            for option in options:
                cost=corrected(scene,option['candidate'],option['forecasts'],cfg);scores.append((cost['total'],option['candidate'].name,option['candidate'].target_speed_mps))
                old_risk=sum(f['weight']*f['collision_exposure_s'] for f in option['cost']['hypotheses']);new_risk=sum(f['weight']*f['collision_exposure_s'] for f in cost['hypotheses'])
                if old_risk==0. and new_risk>0.:
                    local_disagreements+=1;disagreements+=1
                    if first is None:
                        row=rows[p['step']];origin=initial['route_start'];world=row['ego']['position_m'];sample=row['executed_snapshot']
                        road_yaw=math.atan2(world[1]-origin[1],world[0]-origin[0])-math.atan2(sample['ego_lateral_m'],sample['ego_s_m'])
                        first={'episode_id':summary['episode_id'],'step':p['step'],'time_s':row['time_s'],'scene':p['scene'],'candidate':option['candidate'].name,
                            'original_cost':option['cost'],'stable_cost':cost,'observed_other_relative_road_yaw_deg':(row['other']['rotation_deg'][2]-math.degrees(road_yaw)+180)%360-180,
                            'original_heading_trace_deg':heading_trace(scene,option['forecasts'][0],original),'stable_heading_trace_deg':heading_trace(scene,option['forecasts'][0],stable)}
            best=min(scores,key=lambda x:x[0]);changed=best[1]!=selected['candidate'].name;target_changed=abs(best[2]-selected['candidate'].target_speed_mps)>1e-8
            changes+=changed;local_changes+=changed;target_changes+=target_changed;local_targets+=target_changed
        cases.append({'episode_id':summary['episode_id'],'eligible_stopped_lead_states':eligible,'candidate_risk_disagreements':local_disagreements,'same_state_choice_changes':local_changes,'same_state_target_changes':local_targets,'plans_sha256':sha(folder/'plans.jsonl')})
    assert count>0 and first is not None
    result={'run_id':args.run.name,'checks':{'status':'passed','stopped_lead_states':count,'original_zero_risk_candidates_with_stable_risk':disagreements,'same_state_choice_changes':changes,'same_state_target_changes':target_changes,'cost_AST_changed_threshold_only':'passed'},
        'episodes':cases,'first_disagreement':first,'thresholds_m':{'original':original,'stable':stable},'derived_cost_AST_sha256':derived_sha,
        'probe_config_sha256':sha(config_path),'frozen_cost_source_sha256':sha(base_path),'physical_audit_sha256':sha(args.audit),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'forecast_heading_diagnosis.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
