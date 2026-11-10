"""Diagnose frozen response error using measured ego futures in a pre-risk window."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import statistics
import sys

def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);assert audit['status']=='passed' and audit['run_id']==args.run.name
    assert audit['scope']=='finished_case_snapshot' and len(audit['episodes'])==4
    cfg=read(args.run/'config.json');assert cfg['server']=='10.128.131.169' and cfg['gpu_index']==4
    frozen=read(args.run/'source_sha256.json')
    for name,digest in frozen.items():assert sha(args.run/'source'/name)==digest
    sys.path.insert(0,str(args.run/'source'))
    import os
    import numpy as np
    import torch
    from planning import Scene
    from base_planning import Candidate
    from public_history import measured_sample
    from response_learning.model import FrozenModels
    assert os.environ['CUDA_VISIBLE_DEVICES']=='' and torch.cuda.device_count()==0
    torch.set_num_threads(cfg['cpu_threads']);models=FrozenModels(cfg['learned_models'],cfg['response_projection'])
    groups={};inputs={};details=[];focus=[];prefix_checks=unconditioned_checks=nominal_checks=0;forecasts=0
    for e in audit['episodes']:
        folder=args.run/e['episode_id'];assert sha(folder/'steps.jsonl')==e['steps_sha256'] and sha(folder/'plans.jsonl')==e['plans_sha256']
        inputs[e['episode_id']]={'steps':e['steps_sha256'],'plans':e['plans_sha256']}
        item={'entry':e,'initial':read(folder/'initial_state.json'),'rows':lines(folder/'steps.jsonl'),'plans':lines(folder/'plans.jsonl')}
        groups.setdefault(e['post_handoff_controller'],{})[e['method']]=item
    def risky(row):
        return any(row['collisions'].values()) or row.get('footprint_intersection_area_m2',0.)>0. or set(row['actors'])!={'ego','other'}
    for controller,group in groups.items():
        assert set(group)=={'cv','mlp_conditional'}
        risk_step=min(next((r['step'] for r in v['rows'] if risky(r)),len(v['rows'])) for v in group.values())
        left,right=group['cv']['rows'],group['mlp_conditional']['rows']
        first=next(a['step'] for a,b in zip(left,right) if not a['terminal_without_actions'] and not b['terminal_without_actions'] and abs(a['ego_target_speed_mps']-b['ego_target_speed_mps'])>1e-6)
        for executed_method,item in group.items():
            initial=item['initial'];by_step={r['step']:r for r in item['rows']}
            for plan in item['plans']:
                anchor=plan['step'];available=min(30,(risk_step-1-anchor)//4)
                if available<1:continue
                scene=Scene(**plan['scene']);public=plan['planner_metadata']['public_response_history']
                chosen=next(x for x in plan['options'] if x['candidate']['name']==plan['selected'])
                nominal=Candidate(chosen['candidate']['name'],chosen['candidate']['target_speed_mps'],tuple(tuple(v) for v in chosen['candidate']['states']))
                actual=[(scene.ego_s_m,scene.ego_speed_mps,0.)];labels=[]
                for k in range(1,available+1):
                    row=by_step[anchor+4*k];assert not risky(row)
                    sample=measured_sample(row['frame'],row['time_s'],row['actors'],initial['route_start'],initial['road_yaw_deg'])
                    actual.append((sample.ego_s,sample.ego_v_s,0.));labels.append((sample.other_s-scene.other_s_m,sample.other_y-scene.other_lateral_m))
                held=list(actual);continued=list(actual)
                for k in range(available+1,31):
                    held.append((actual[-1][0],0.,0.));continued.append((continued[-1][0]+max(0.,actual[-1][1])*.2,actual[-1][1],0.))
                candidates=[nominal,Candidate('executed_prefix_hold_tail',0.,tuple(held)),Candidate('executed_prefix_continue_tail',max(0.,actual[-1][1]),tuple(continued))]
                predictions={}
                for mode in ['conditional','unconditioned']:
                    raw,projected=models.forecast_many(scene,candidates,public,mode);forecasts+=3
                    assert np.max(np.abs(raw[1,:available]-raw[2,:available]))<1e-6
                    assert np.max(np.abs(projected[1,:available]-projected[2,:available]))<1e-6;prefix_checks+=1
                    if mode=='unconditioned':
                        assert np.max(np.abs(raw[0]-raw[1]))<1e-6 and np.max(np.abs(projected[0]-projected[1]))<1e-6;unconditioned_checks+=1
                    if mode=='conditional' and executed_method=='mlp_conditional':
                        original_raw=np.asarray(chosen['learned_prediction']['raw_relative_displacement_m'])
                        original_projected=np.asarray([(s-scene.other_s_m,y-scene.other_lateral_m) for s,y in chosen['forecasts'][0]['states'][1:]])
                        assert np.max(np.abs(original_raw-raw[0]))<3e-5 and np.max(np.abs(original_projected-projected[0]))<3e-5;nominal_checks+=1
                    predictions[mode]={'raw':raw,'projected':projected}
                    for k,label in enumerate(labels,1):
                        for source,index in [('nominal',0),('executed',1)]:
                            xy=projected[index,k-1];error=xy-np.asarray(label)
                            details.append({'episode_id':item['entry']['episode_id'],'controller':controller,'executed_method':executed_method,
                                            'anchor_step':anchor,'anchor_time_s':anchor*.05,'horizon_s':k*.2,'model':mode,'ego_condition':source,
                                            'predicted_NPC_displacement_m':xy.tolist(),'raw_NPC_displacement_m':raw[index,k-1].tolist(),
                                            'actual_NPC_displacement_m':label,'NPC_error_m':float(np.linalg.norm(error)),
                                            'ego_nominal_progress_error_m':nominal.states[k][0]-actual[k][0],
                                            'ego_nominal_speed_error_mps':nominal.states[k][1]-actual[k][1]})
                if anchor==first:
                    focus_k=min(5,available);label=np.asarray(labels[focus_k-1]);point={'episode_id':item['entry']['episode_id'],'controller':controller,'executed_method':executed_method,
                           'first_action_difference_s':first*.05,'horizon_s':focus_k*.2,'common_first_risk_time_s':risk_step*.05,'actual_NPC_displacement_m':label.tolist(),
                           'ego_nominal_progress_error_m':nominal.states[focus_k][0]-actual[focus_k][0],
                           'models':{mode:{source:{'raw_displacement_m':pred['raw'][index,focus_k-1].tolist(),'projected_displacement_m':pred['projected'][index,focus_k-1].tolist(),
                                                  'NPC_error_m':float(np.linalg.norm(pred['projected'][index,focus_k-1]-label))} for source,index in [('nominal',0),('executed',1)]} for mode,pred in predictions.items()}}
                    focus.append(point)
    paired=[]
    for controller,group in groups.items():
        a,b=[next(x for x in focus if x['controller']==controller and x['executed_method']==m) for m in ['cv','mlp_conditional']]
        anchors=[next(p for p in group[m]['plans'] if abs(p['step']*.05-a['first_action_difference_s'])<1e-8) for m in ['cv','mlp_conditional']]
        assert anchors[0]['scene']==anchors[1]['scene']
        assert anchors[0]['planner_metadata']['public_response_history']['values']==anchors[1]['planner_metadata']['public_response_history']['values']
        assert a['horizon_s']==b['horizon_s']
        paired.append({'controller':controller,'anchor_time_s':a['first_action_difference_s'],'horizon_s':a['horizon_s'],
                       'actual_NPC_response_distance_m':math.dist(a['actual_NPC_displacement_m'],b['actual_NPC_displacement_m']),
                       'predicted_response_distance_m':{mode:math.dist(a['models'][mode]['executed']['projected_displacement_m'],b['models'][mode]['executed']['projected_displacement_m']) for mode in ['conditional','unconditioned']}})
    aggregate=[]
    for model in ['conditional','unconditioned']:
        for source in ['nominal','executed']:
            for k in range(1,31):
                subset=[x for x in details if x['model']==model and x['ego_condition']==source and abs(x['horizon_s']-k*.2)<1e-8]
                if subset:aggregate.append({'model':model,'ego_condition':source,'horizon_s':k*.2,'samples':len(subset),'mean_NPC_error_m':statistics.mean(x['NPC_error_m'] for x in subset)})
    args.out.mkdir(parents=True,exist_ok=False);detail=args.out/'executed_condition_queries.jsonl'
    detail.write_text(''.join(json.dumps(x,allow_nan=False)+'\n' for x in details),'utf-8')
    proof={'status':'passed','scope':'Offline diagnostic using measured ego futures in matched pre-risk windows; no online policy change',
           'run_id':audit['run_id'],'source_audit_sha256':sha(args.audit),'input_sha256':inputs,'CPU_only':True,
           'forecast_trajectories':forecasts,'future_tail_prefix_checks':prefix_checks,'unconditioned_invariance_checks':unconditioned_checks,
           'deployed_conditional_nominal_reconstructions':nominal_checks,'first_divergence_focus':focus,'paired_response_at_first_divergence':paired,
           'horizon_error_summary':aggregate,'frozen_models':json.loads(json.dumps(models.receipt)),'frozen_verification':models.verify(),
           'detail_sha256':sha(detail),'analysis_script_sha256':sha(Path(__file__))}
    (args.out/'executed_condition_diagnosis.json').write_text(json.dumps(proof,indent=2,allow_nan=False)+'\n','utf-8')
    print(json.dumps({'status':'passed','forecast_trajectories':forecasts,'prefix_checks':prefix_checks,'nominal_reconstructions':nominal_checks,
                      'focus':[{'controller':x['controller'],'executed_method':x['executed_method'],'nominal_error_m':x['models']['conditional']['nominal']['NPC_error_m'],
                                'executed_condition_error_m':x['models']['conditional']['executed']['NPC_error_m']} for x in focus]}))


if __name__=='__main__':main()
