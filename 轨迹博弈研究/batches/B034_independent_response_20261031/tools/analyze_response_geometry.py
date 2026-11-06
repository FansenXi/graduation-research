"""Locate response gates and swap measured ego geometry/speed at shared NPC states."""
from dataclasses import asdict
import argparse
from collections import Counter
import hashlib
import itertools
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'tools'))
from game_metrics import risk
from verify_numbers import assert_payload


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def blocker(assessment,config):
    front=assessment['target_leader'];rear=assessment['target_follower_gap_m']
    if (front is not None and front['gap_m']<=0) or (rear is not None and rear<=0):return 'nonpositive_target_lane_gap'
    if assessment['self_target_acceleration_mps2'] < -config['safe_braking_mps2']:return 'target_front_braking'
    if assessment['target_follower_after_acceleration_mps2'] <= -config['safe_braking_mps2']:return 'target_rear_braking'
    if not assessment['incentive_satisfied']:return 'insufficient_incentive'
    return 'commit_allowed'


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    args=parser.parse_args();audit=read(args.audit);cfg=read(args.run/'config.json')
    assert audit['status']=='passed' and audit['run_id']==args.run.name and len(audit['episodes'])==6
    assert cfg['baseline_protocol']['experiment_kind']=='action_response'
    frozen=read(args.run/'source_sha256.json')
    for name,value in frozen.items():assert sha(args.run/'source'/name)==value
    sys.path.insert(0,str(args.run.resolve()/'source'))
    from npc_policies.mobil import Vehicle,assess
    groups={};input_sha={};checked=0
    for entry in audit['episodes']:
        folder=args.run/entry['episode_id'];path=folder/'steps.jsonl';assert sha(path)==entry['steps_sha256']
        rows=lines(path);initial=read(folder/'initial_state.json');config=initial['npc_parameters']['independent']
        input_sha[entry['episode_id']+'/steps.jsonl']=sha(path);input_sha[entry['episode_id']+'/initial_state.json']=sha(folder/'initial_state.json')
        precommit=[]
        for row in rows:
            decision=row['npc_decision']
            if decision is None or 'assessment' not in decision or row['time_s']<config['decision_start_s']:continue
            observation=decision['observation'];value=assess(Vehicle(**observation['own']),[Vehicle(**x) for x in observation['neighbors']],config)
            assert_payload(value,decision['assessment']);checked+=1
            reason=blocker(value,config)
            assert (reason=='commit_allowed')==(value['safe'] and value['incentive_satisfied'])
            precommit.append({'time_s':row['time_s'],'blocker':reason})
            if decision['committed']:break
        groups.setdefault(entry['initial_variant'],{})[entry['method']]={'entry':entry,'rows':rows,'initial':initial,'config':config,
            'precommit_blockers':dict(Counter(x['blocker'] for x in precommit))}
    assert len(groups)==3 and all(set(g)=={'action_hold','action_yield'} for g in groups.values())
    pairs=[];plot_cases=[]
    for variant,group in groups.items():
        a,b=[group[method] for method in ['action_hold','action_yield']]
        assert a['config']==b['config']
        shared=list(zip(a['rows'],b['rows']));assert all(x['step']==y['step'] for x,y in shared)
        left,right=next((x,y) for x,y in shared if x['npc_decision'] and y['npc_decision'] and
                        x['npc_decision']['committed']!=y['npc_decision']['committed'])
        observations=[x['npc_decision']['observation'] for x in [left,right]]
        assert_payload(observations[0]['own'],observations[1]['own'])
        own=Vehicle(**observations[0]['own']);egos=[x['neighbors'][0] for x in observations]
        assert all(len(x['neighbors'])==1 and x['neighbors'][0]['role']=='ego' for x in observations)
        swaps=[]
        for geometry,speed in itertools.product(range(2),repeat=2):
            neighbor={**egos[geometry],'speed_mps':egos[speed]['speed_mps']}
            assessment=assess(own,[Vehicle(**neighbor)],a['config'])
            if geometry==speed:assert_payload(assessment,[left,right][geometry]['npc_decision']['assessment'])
            swaps.append({'geometry_from':['action_hold','action_yield'][geometry],'speed_from':['action_hold','action_yield'][speed],
                          'public_ego':neighbor,'assessment':assessment,'blocker':blocker(assessment,a['config']),
                          'commit_allowed':assessment['safe'] and assessment['incentive_satisfied']})
        commits=[c['entry']['other_start_time_s'] for c in [a,b]];assert all(x is not None for x in commits)
        first_risk=min((x['time_s'] for c in [a,b] for x in c['rows'] if risk(x)),default=float('inf'))
        start=a['entry']['handoff']['time_s']-1.;end=min(max(commits)+1.5,first_risk-cfg['simulation_dt_s'])
        pairs.append({'variant':variant,'method_order':['action_hold','action_yield'],'commit_times_s':commits,
            'first_commit_divergence_s':left['time_s'],'fixed_public_NPC':asdict(own),
            'NPC_observations_equal_at_first_divergence':True,'geometry_speed_cross_swaps':swaps,
            'cases':[{'episode_id':c['entry']['episode_id'],'status':c['entry']['status'],'precommit_blockers':c['precommit_blockers']} for c in [a,b]],
            'plot_window_s':[start,end]})
        for c in [a,b]:
            plot_cases.append({'variant':variant,'method':c['entry']['method'],'handoff_s':c['entry']['handoff']['time_s'],
                'action_duration_s':c['initial']['protocol']['action_intervention_s'],'commit_time_s':c['entry']['other_start_time_s'],
                'samples':[{k:x[k] for k in ['time_s','ego_speed_mps','ego_progress_m','other_progress_m','other_speed_mps']}
                           for x in c['rows'] if start<=x['time_s']<=end]})
    result={'status':'passed','run_id':args.run.name,'audit_sha256':sha(args.audit),'pairs':pairs,
            'precommit_assessments_recomputed':checked,'fixed_NPC_geometry_speed_interventions':12,
            'intervention_scope':'CPU MOBIL assessments at the first measured commit divergence; all physical outcomes remain those of the six audited episodes',
            'input_sha256':input_sha,'frozen_source_sha256':frozen,'analysis_source_sha256':sha(Path(__file__)),
            'shared_analysis_source_sha256':{p.name:sha(p) for p in [ROOT/'tools/game_metrics.py',ROOT/'tools/verify_numbers.py']}}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'geometry_diagnosis.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    plot={'cases':plot_cases,'pairs':[{k:p[k] for k in ['variant','commit_times_s','plot_window_s']} for p in pairs],
          'source_evidence_sha256':{args.audit.resolve().relative_to(ROOT).as_posix():sha(args.audit)},'run_id':args.run.name}
    plot['source_evidence_sha256'][(args.out/'geometry_diagnosis.json').resolve().relative_to(ROOT).as_posix()]=sha(args.out/'geometry_diagnosis.json')
    (args.out/'plot_data.json').write_text(json.dumps(plot,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','pairs':3,'precommit_assessments':checked,'fixed_NPC_geometry_speed_interventions':12,
        'first_divergences':[[p['variant'],p['first_commit_divergence_s'],[(s['geometry_from'],s['speed_from'],s['commit_allowed']) for s in p['geometry_speed_cross_swaps']]] for p in pairs]}))


if __name__=='__main__':main()
