"""Replay the first independent/joint control divergence and decompose its costs."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def breakdown(scene,option,settings):
    terms=[]
    for branch in option['forecasts']:
        collision=clearance=waiting=comfort=0.;previous=scene.actor('ego').v_s_mps
        pair_exposure={k:0. for k in branch['trajectory'][0]['pair_risks']};first_contact={k:None for k in pair_exposure}
        for row in branch['trajectory']:
            ego=next(a for a in row['actors'] if a.role=='ego')
            collision+=sum(float(v['intersection_area_m2']>0) for v in row['pair_risks'].values())*settings.dt_s
            for pair,risk in row['pair_risks'].items():
                if risk['intersection_area_m2']>0:
                    pair_exposure[pair]+=settings.dt_s
                    if first_contact[pair] is None:first_contact[pair]=row['time_s']
            clearance+=sum(math.exp(-v['clearance_m']) for v in row['pair_risks'].values())*settings.dt_s
            waiting+=float(ego.speed_mps<.2 and ego.s_m<scene.ego_goal_s_m)*settings.dt_s
            comfort+=((ego.v_s_mps-previous)/settings.dt_s)**2*settings.dt_s;previous=ego.v_s_mps
        last={a.role:a for a in branch['trajectory'][-1]['actors']}
        ego_progress=max(0.,min(scene.ego_goal_s_m,last['ego'].s_m)-min(scene.ego_goal_s_m,scene.actor('ego').s_m))
        car_progress=max(0.,min(scene.merger_goal_s_m,last['merger'].s_m)-min(scene.merger_goal_s_m,scene.actor('merger').s_m))
        cross_progress=max(0.,max(scene.cross_goal_lateral_m,scene.actor('crosser').lateral_m)-max(scene.cross_goal_lateral_m,last['crosser'].lateral_m))
        values={'collision':settings.collision_weight*collision,'clearance':settings.clearance_weight*clearance,'ego_progress':-settings.ego_progress_weight*ego_progress,
            'peer_progress':-settings.peer_progress_weight*(car_progress+cross_progress),'comfort':settings.comfort_weight*comfort,'waiting':settings.waiting_weight*waiting}
        terms.append({'weight':branch['weight'],'total':sum(values.values()),'terms':values,'car_progress_m':car_progress,'cross_progress_m':cross_progress,'collision_exposure_by_pair_s':pair_exposure,'first_contact_by_pair_s':first_contact,
            'first_predicted_merger_lateral_change_s':next((r['time_s'] for r in branch['trajectory'] if abs(next(a for a in r['actors'] if a.role=='merger').lateral_m-scene.actor('merger').lateral_m)>.05),None),
            'first_predicted_crosser_motion_s':next((r['time_s'] for r in branch['trajectory'] if abs(next(a for a in r['actors'] if a.role=='crosser').lateral_m-scene.actor('crosser').lateral_m)>.05),None)})
    expected={name:sum(b['weight']*b['terms'][name] for b in terms) for name in terms[0]['terms']}
    tail=settings.tail_risk_weight*max(b['total'] for b in terms);total=sum(expected.values())+tail
    assert abs(total-option['cost'])<1e-8
    return {'expected_terms':expected,'tail_cost':tail,'total':total,'hypotheses':terms,'expected_collision_exposure_by_pair_s':{k:sum(t['weight']*t['collision_exposure_by_pair_s'][k] for t in terms) for k in terms[0]['collision_exposure_by_pair_s']}}


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    run=args.run;audit=read(args.audit);assert audit['checks']['status']=='passed' and audit['run_id']==run.name and read(run/'status.json')['stage']=='passed'
    root=Path(__file__).resolve().parents[3];sys.path[:0]=[str(run/'source'),str(root/'tools')]
    from planning_bridge import Controller,encode
    from joint_prediction import Actor,Scene,choose
    from verify_numbers import assert_payload
    cfg=read(run/'config.json');protocol=cfg['baseline_protocol'];groups={}
    for e in audit['episodes']:
        folder=run/e['episode_id'];assert sha(folder/'steps.jsonl')==e['steps_sha256'] and sha(folder/'plans.jsonl')==e['plans_sha256']
        groups.setdefault((e['crossing_kind'],e['seed'],e['condition']),{})[e['method']]={'folder':folder,'rows':lines(folder/'steps.jsonl')}
    cases=[]
    for key,methods in groups.items():
        if not {'independent','joint'}<=set(methods):continue
        left,right=methods['independent'],methods['joint'];first=next((i for i,(a,b) in enumerate(zip(left['rows'],right['rows'])) if a['ego_target_speed_mps']!=b['ego_target_speed_mps']),None)
        if first is None:
            cases.append({'crossing_kind':key[0],'seed':key[1],'condition':key[2],'first_control_divergence':None});continue
        a,b=left['rows'][first],right['rows'][first];assert not a.get('terminal_without_actions') and not b.get('terminal_without_actions')
        same_state=a['executed_snapshot']==b['executed_snapshot'];saved={}
        for name,entry in [('independent',left),('joint',right)]:
            with (entry['folder']/'plans.jsonl').open('r',encoding='utf-8') as stream:
                for text in stream:
                    plan=json.loads(text)
                    if plan['step']==first:saved[name]=plan;break
        assert set(saved)=={'independent','joint'}
        scene=Scene(**{**saved['independent']['scene'],'actors':tuple(Actor(**x) for x in saved['independent']['scene']['actors'])})
        controller=Controller(protocol['planning'],'independent',cfg['simulation_dt_s'],protocol['prefix_duration_s'],protocol['prefix_target_speed_mps']);replays={}
        for method in ['cv','independent','joint']:
            selected,options=choose(scene,controller.candidates,method,controller.settings)
            if method in saved and same_state:assert selected['candidate']==saved[method]['selected'];assert_payload(encode(options),saved[method]['options'])
            replays[method]={'selected':selected['candidate'],'target_speed_mps':controller.candidates[selected['candidate']][0],
                'candidate_costs':{o['candidate']:breakdown(scene,o,controller.settings) for o in options}}
        differences={}
        for method,entry in replays.items():
            low=entry['candidate_costs'][replays['joint']['selected']];high=entry['candidate_costs'][replays['independent']['selected']]
            differences[method]={'comparison':'joint-selected minus independent-selected at identical observed state','expected_term_differences':{k:low['expected_terms'][k]-high['expected_terms'][k] for k in low['expected_terms']},'tail_difference':low['tail_cost']-high['tail_cost'],'total_difference':low['total']-high['total']}
        cases.append({'crossing_kind':key[0],'seed':key[1],'condition':key[2],'first_control_divergence':{'step':first,'time_s':a['time_s'],'same_executed_snapshot':same_state,
            'independent_target_mps':a['ego_target_speed_mps'],'joint_target_mps':b['ego_target_speed_mps'],'scene':asdict(scene),'same_state_replays':replays,'candidate_preference_decomposition':differences}})
    result={'run_id':run.name,'checks':{'status':'passed','groups':len(cases),'decomposed_candidate_scores':'passed'},'cases':cases,'physical_audit_sha256':sha(args.audit),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(exist_ok=True,parents=True);(args.out/'planning_choice_diagnosis.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
