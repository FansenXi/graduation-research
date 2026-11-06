"""Screen timed braking candidates at audited stationary-lead decision states."""
from dataclasses import asdict
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import sys


BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1]
sys.path.insert(0,str(ROOT/'tools'));from verify_numbers import assert_payload
from diagnose_forecast_heading import derive_stable_cost


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);return m


def hull(points):
    p=sorted(set(points))
    def cross(a,b,c):return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
    lo=[];hi=[]
    for target,sequence in [(lo,p),(hi,reversed(p))]:
        for v in sequence:
            while len(target)>1 and cross(target[-2],target[-1],v)<=0:target.pop()
            target.append(v)
    return lo[:-1]+hi[:-1]


def overlap(a,b):
    for poly in [a,b]:
        for x,y in zip(poly,poly[1:]+poly[:1]):
            axis=(-(y[1]-x[1]),y[0]-x[0]);pa=[v[0]*axis[0]+v[1]*axis[1] for v in a];pb=[v[0]*axis[0]+v[1]*axis[1] for v in b]
            if max(pa)<min(pb) or max(pb)<min(pa):return False
    return True


def held_geometry(scene,candidate,forecasts,row,origin):
    world=row['ego']['position_m'];local=row['executed_snapshot']
    yaw=math.atan2(world[1]-origin[1],world[0]-origin[0])-math.atan2(local['ego_lateral_m'],local['ego_s_m']);c,s=math.cos(yaw),math.sin(yaw)
    def project(vertices):return hull([((x-origin[0])*c+(y-origin[1])*s,-(x-origin[0])*s+(y-origin[1])*c) for x,y,z in vertices])
    ego=project(row['ego']['bounding_box_world_vertices_m']);other=project(row['other']['bounding_box_world_vertices_m']);exposure=[]
    for forecast in forecasts:
        contacts=0
        for e,o in zip(candidate.states[1:],forecast.states[1:]):
            ep=[(x+e[0]-scene.ego_s_m,y-local['ego_lateral_m']) for x,y in ego]
            op=[(x+o[0]-scene.other_s_m,y+o[1]-scene.other_lateral_m) for x,y in other]
            contacts+=overlap(ep,op)
        exposure.append(contacts)
    return exposure


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    assert read(args.run/'status.json')['stage']=='passed';audit=read(args.audit);assert audit['run_id']==args.run.name and audit['checks']['status']=='passed'
    sys.path.insert(0,str(args.run/'source'));planner=load('braking_probe_frozen',args.run/'source/planning.py')
    generator_path=ROOT/'batches/B007_segments_20261031/segment_candidates.py'
    assert sha(args.run/'source/base_planning.py')==sha(generator_path.parent/'base_planning.py')
    generator=load('braking_probe_segments',generator_path);design_path=BATCH/'configs/braking_probe.json';design=read(design_path)
    heading_path=BATCH/'configs/heading_probe.json';heading=read(heading_path);stable_cost,stable_ast=derive_stable_cost(args.run/'source/base_planning.py',vars(planner.base),heading['original_heading_displacement_threshold_m'],heading['stable_heading_displacement_threshold_m'])
    physical_dt=read(args.run/'config.json')['simulation_dt_s'];summaries=[];witnesses=[];stable_witnesses=[];tested=0;feasible_total=0;lower_total=0;stable_lower_total=0;false_geometry=0;false_witness=None
    for summary in read(args.run/'pilot_summary.json')['episodes']:
        if summary['method']!='response_observed':continue
        folder=args.run/summary['episode_id'];initial=read(folder/'initial_state.json');cfg=initial['protocol']['planning'];n=cfg['horizon_steps'];dt=cfg['dt_s'];goal=initial['protocol']['ego_goal_s_m'];cases=[]
        rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        plans=[json.loads(x) for x in (folder/'plans.jsonl').read_text('utf-8').splitlines()]
        for p in plans:
            scene=planner.Scene(**p['scene'])
            if scene.ego_s_m<design['minimum_ego_progress_m'] or abs(scene.other_v_s_mps)>design['maximum_observed_lead_speed_mps'] or abs(scene.other_lateral_m)>.5:continue
            selected,options=planner.choose(scene,'response_observed',cfg,p['model_proposal_speed_mps']);recorded=next(o for o in p['options'] if o['candidate']['name']==p['selected'])
            assert selected['candidate'].name==p['selected'];assert_payload(selected['cost'],recorded['cost'])
            stable_original=[{'candidate':o['candidate'].name,'cost':stable_cost(scene,o['candidate'],o['forecasts'],cfg)} for o in options];stable_selected=min(stable_original,key=lambda o:o['cost']['total'])
            feasible=[];state_tested=0
            for speed in design['target_speeds_mps']:
                for switch in design['switch_times_s']:
                    settings={**cfg,'segment_profiles':[{'name':'probe_brake','switch_time_s':switch,'before_speed_mps':speed,'after_speed_mps':0.}]}
                    candidate=generator.candidates(scene,settings,p['model_proposal_speed_mps'])[-1];state_tested+=1
                    assert candidate.states==tuple(candidate.states) and len(candidate.states)==n+1
                    forecasts=planner.observed_axis_response(scene,candidate,cfg);cost=planner.base.cost(scene,candidate,forecasts,cfg)
                    first_goal=next((i for i,s in enumerate(candidate.states) if s[0]>=goal),None)
                    safe=all(h['collision_exposure_s']==0. for h in cost['hypotheses'])
                    if first_goal is None or (n-first_goal)*dt+1e-8<design['required_predicted_safety_tail_s'] or candidate.states[-1][1]>design['final_speed_tolerance_mps'] or not safe:continue
                    contacts=held_geometry(scene,candidate,forecasts,rows[p['step']],initial['route_start'])
                    if any(contacts):
                        false_geometry+=1
                        if false_witness is None:false_witness={'episode_id':summary['episode_id'],'time_s':p['step']*physical_dt,'scene':p['scene'],'candidate':asdict(candidate),'cost_terms':cost,'held_observed_polygon_contact_steps':contacts}
                        continue
                    feasible.append({'before_speed_mps':speed,'switch_time_s':switch,'predicted_goal_after_s':first_goal*dt,
                        'predicted_safety_tail_s':(n-first_goal)*dt,'end_s_m':candidate.states[-1][0],'held_observed_polygon_contact_steps':contacts,'cost':cost,'stable_heading_cost':stable_cost(scene,candidate,forecasts,cfg),'candidate':asdict(candidate)})
            tested+=state_tested;feasible_total+=len(feasible);best=min(feasible,key=lambda x:x['cost']['total']) if feasible else None
            lower=best is not None and best['cost']['total']<selected['cost']['total'];lower_total+=int(lower)
            stable_best=min(feasible,key=lambda x:x['stable_heading_cost']['total']) if feasible else None
            stable_lower=stable_best is not None and stable_best['stable_heading_cost']['total']<stable_selected['cost']['total'];stable_lower_total+=int(stable_lower)
            case={'step':p['step'],'time_s':p['step']*physical_dt,'ego_s_m':scene.ego_s_m,'tested':state_tested,'safe_goal_and_tail_candidates':len(feasible),
                'original_selected':p['selected'],'original_cost':selected['cost']['total'],'best_new_cost':None if best is None else best['cost']['total'],'new_candidate_lower_cost':lower,
                'stable_original_selected':stable_selected['candidate'],'stable_original_cost':stable_selected['cost']['total'],'best_new_stable_cost':None if stable_best is None else stable_best['stable_heading_cost']['total'],'new_candidate_lower_cost_with_stable_heading':stable_lower}
            cases.append(case)
            if lower and not any(w['episode_id']==summary['episode_id'] for w in witnesses):
                witnesses.append({'episode_id':summary['episode_id'],**case,'scene':p['scene'],'original_candidate':asdict(selected['candidate']),'original_cost_terms':selected['cost'],'advance_then_stop':best})
            if stable_lower and not any(w['episode_id']==summary['episode_id'] for w in stable_witnesses):stable_witnesses.append({'episode_id':summary['episode_id'],**case,'scene':p['scene'],'advance_then_stop':stable_best})
        summaries.append({'episode_id':summary['episode_id'],'eligible_stopped_lead_states':len(cases),'cases':cases,'plans_sha256':sha(folder/'plans.jsonl')})
    assert tested>0
    result={'run_id':args.run.name,'checks':{'status':'passed','timed_candidates_tested':tested,'safe_goal_and_tail_candidates':feasible_total,
        'states_with_lower_cost_feasible_candidate':lower_total,'states_with_lower_cost_feasible_candidate_after_heading_stabilization':stable_lower_total,'frozen_cost_zero_risk_with_held_polygon_contact':false_geometry,'original_selection_and_cost_reconstructed':'passed'},
        'scope':'Saved-state candidate coverage under the same forecasts, costs and limits, additionally checking translated current physical polygons with held orientations; physical execution is the next experiment.',
        'first_geometry_disagreement':false_witness,
        'episodes':summaries,'witnesses':witnesses,'stable_heading_library_witnesses':stable_witnesses,'heading_config_sha256':sha(heading_path),'stable_cost_AST_sha256':stable_ast,'probe_config_sha256':sha(design_path),'frozen_planner_sha256':sha(args.run/'source/planning.py'),
        'candidate_generator_sha256':sha(generator_path),'physical_audit_sha256':sha(args.audit),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(parents=True,exist_ok=True);(args.out/'braking_coverage_probe.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
