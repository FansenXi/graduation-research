"""Trace audited predictor choices, candidate risks and actual contact timing."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys

ROOT=Path(__file__).resolve().parents[3]
def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);assert audit['status']=='passed'
    assert audit.get('scope') in ['finished_case_snapshot','complete_registered_run']
    cfg=read(args.run/'config.json');dt=cfg['simulation_dt_s'];assert dt==.05
    frozen=read(args.run/'source_sha256.json')
    for name,digest in frozen.items():assert sha(args.run/'source'/name)==digest
    sys.path[:0]=[str(args.run/'source'),str(ROOT/'tools')]
    from planning import Scene,choose as reference_choose
    records=[];details=[];indexed={}
    def candidate_summary(option):
        cost=option['cost'];risks=[h['collision_exposure_s'] for h in cost['hypotheses']]
        raw=option.get('learned_prediction')
        return {'name':option['candidate']['name'],'target_speed_mps':option['candidate']['target_speed_mps'],
                'total_cost':cost['total'],'maximum_predicted_collision_exposure_s':max(risks),
                'NPC_position_at1s_m':option['forecasts'][0]['states'][5],
                'raw_NPC_displacement_at1s_m':None if raw is None else raw['raw_relative_displacement_m'][4]}
    for entry in audit['episodes']:
        folder=args.run/entry['episode_id'];summary=read(folder/'summary.json');initial=read(folder/'initial_state.json')
        assert sha(folder/'steps.jsonl')==entry['steps_sha256'] and sha(folder/'plans.jsonl')==entry['plans_sha256']
        rows=lines(folder/'steps.jsonl');plans=lines(folder/'plans.jsonl');by_step={r['step']:r for r in rows}
        first_contact=next((r for r in rows if any(r['collisions'].values())),None)
        queries=[];horizon_errors={str(h):[] for h in [.2,.4,.8,1.,2.,4.,6.]}
        for record in plans:
            scene=Scene(**record['scene']);selected=next(x for x in record['options'] if x['candidate']['name']==record['selected'])
            cv,cv_options=reference_choose(scene,'cv',initial['protocol']['planning'],record['model_proposal_speed_mps'])
            options=[candidate_summary(x) for x in record['options']]
            cv_summary=[candidate_summary({'candidate':vars(x['candidate']),'cost':x['cost'],
                                           'forecasts':[vars(f) for f in x['forecasts']]}) for x in cv_options]
            errors=[]
            for h in [.2,.4,.8,1.,2.,4.,6.]:
                future=by_step.get(record['step']+round(h/dt));k=round(h/initial['protocol']['planning']['dt_s'])
                if future is None or 'executed_snapshot' not in future:continue
                actual=future['executed_snapshot'];forecast=selected['forecasts'][0]['states'][k]
                longitudinal=forecast[0]-actual['other_s_m'];lateral=forecast[1]-actual['other_lateral_m']
                error={'horizon_s':h,'NPC_error_m':math.hypot(longitudinal,lateral),
                       'NPC_longitudinal_error_m':longitudinal,'NPC_lateral_error_m':lateral,
                       'predicted_NPC_position_m':forecast,'actual_NPC_position_m':[actual['other_s_m'],actual['other_lateral_m']],
                       'planned_ego_vs_actual_progress_error_m':selected['candidate']['states'][k][0]-actual['ego_s_m']}
                errors.append(error);horizon_errors[str(h)].append(error['NPC_error_m'])
            query={'step':record['step'],'time_s':record['step']*dt,'scene':record['scene'],'selected':record['selected'],
                   'same_state_CV_selected':cv['candidate'].name,'all_candidates_predict_overlap':all(x['maximum_predicted_collision_exposure_s']>0 for x in options),
                   'has_CV_zero_overlap_candidate':any(max(h['collision_exposure_s'] for h in x['cost']['hypotheses'])==0 for x in cv_options),
                   'options':options,'CV_options_at_same_state':cv_summary,'selected_prediction_errors_on_actual_followup':errors}
            queries.append(query);details.append({'episode_id':entry['episode_id'],**query})
        first_all=next((x for x in queries if x['all_candidates_predict_overlap']),None)
        rescued=next((x for x in queries if x['all_candidates_predict_overlap'] and x['has_CV_zero_overlap_candidate']),None)
        case={'episode_id':entry['episode_id'],'method':entry['method'],'controller':entry['post_handoff_controller'],
              'variant':entry['initial_variant'],'status':summary['status'],'NPC_start_s':summary['other_start_time_s'],
              'actual_first_contact_s':None if first_contact is None else first_contact['time_s'],
              'actual_first_contact_events':None if first_contact is None else first_contact['collisions'],
              'minimum_physical_clearance_m':summary['min_footprint_clearance_m'],'peak_physical_overlap_m2':summary['peak_footprint_intersection_area_m2'],
              'queries':len(queries),'all_candidate_overlap_queries':sum(x['all_candidates_predict_overlap'] for x in queries),
              'first_all_candidate_overlap':first_all,'first_all_overlap_with_CV_zero_overlap_option':rescued,
              'prediction_errors_on_executed_followup':{h:{'samples':len(values),'mean_error_m':statistics.mean(values) if values else None} for h,values in horizon_errors.items()}}
        records.append(case);indexed[entry['initial_variant'],entry['post_handoff_controller'],entry['method']]={'case':case,'rows':rows,'plans':{p['step']:p for p in plans}}
    pairs=[]
    for (variant,controller,method),item in indexed.items():
        key=(variant,controller,'cv')
        if method=='cv' or key not in indexed:continue
        reference=indexed[key];common=[(a,b) for a,b in zip(reference['rows'],item['rows']) if not a['terminal_without_actions'] and not b['terminal_without_actions']]
        first=next(((a,b) for a,b in common if abs(a['ego_target_speed_mps']-b['ego_target_speed_mps'])>1e-6),None)
        evidence=None
        if first is not None:
            a,b=first;step=a['step'];evidence={'step':step,'time_s':a['time_s'],'CV_target_mps':a['ego_target_speed_mps'],'learned_target_mps':b['ego_target_speed_mps'],
                'actor_position_difference_m':{role:math.dist(a[role]['position_m'],b[role]['position_m']) for role in ['ego','other']},
                'actor_velocity_difference_mps':{role:math.dist(a[role]['velocity_mps'],b[role]['velocity_mps']) for role in ['ego','other']},
                'CV_plan':reference['plans'].get(step),'learned_plan':item['plans'].get(step)}
        pairs.append({'variant':variant,'controller':controller,'method':method,'first_actual_target_difference':evidence,
                      'CV_status':reference['case']['status'],'learned_status':item['case']['status']})
    args.out.mkdir(parents=True,exist_ok=False);detail=args.out/'planning_diagnosis.jsonl'
    detail.write_text(''.join(json.dumps(x,allow_nan=False)+'\n' for x in details),'utf-8')
    result={'status':'passed','run_id':audit['run_id'],'scope':audit['scope'],'run_fully_audited':audit['run_fully_audited'],
            'audit_sha256':sha(args.audit),'registered_episodes':audit['registered_episode_count'],'cases':records,'paired_first_divergences':pairs,
            'prediction_evaluation':'Forecasts conditioned on the selected nominal ego trajectory; executed future ego error is recorded alongside each NPC error.',
            'detail_sha256':sha(detail),'detail_path':str(detail.resolve()),'analysis_script_sha256':sha(Path(__file__))}
    (args.out/'learning_safety_diagnosis.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','scope':result['scope'],'cases':len(records),'queries':len(details),
                      'first_divergences':[{k:x['first_actual_target_difference'][k] for k in ['time_s','CV_target_mps','learned_target_mps','actor_position_difference_m']} for x in pairs if x['first_actual_target_difference']]}))


if __name__=='__main__':main()
