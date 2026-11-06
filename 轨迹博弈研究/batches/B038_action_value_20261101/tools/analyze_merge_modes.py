"""Describe ahead/behind merge geometry in a complete audited independent-NPC run."""
import argparse
from collections import Counter
import csv
import hashlib
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(ROOT/'tools'))
from game_metrics import risk


def read(path):return json.loads(path.read_text('utf-8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path):return [json.loads(x) for x in path.read_text('utf-8').splitlines()]


def order(own,ego,threshold):
    ahead=own['s_m']-own['half_length_m']-ego['s_m']-ego['half_length_m']
    behind=ego['s_m']-ego['half_length_m']-own['s_m']-own['half_length_m']
    mode='NPC_ahead' if ahead>threshold else 'NPC_behind' if behind>threshold else 'longitudinal_overlap'
    return mode,ahead,behind


def main():
    parser=argparse.ArgumentParser()
    for name in ['run','audit','out']:parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--definition',type=Path,default=Path(__file__).resolve().parents[1]/'records/merge_mode_analysis_v1.json')
    args=parser.parse_args();run=args.run.resolve();audit=read(args.audit);definition=read(args.definition)
    assert run.parent.name=='raw' and run.parent.parent.name=='records' and run.parents[2].parent==ROOT/'batches'
    manifest=run.parents[2]/'records/receipts'/run.name/'raw_manifest.json'
    assert audit['status']=='passed' and audit['run_id']==run.name and audit['raw_manifest_sha256']==sha(manifest)
    raw={x['path']:x for x in read(manifest)};p=read(run/'config.json')['baseline_protocol'];summary=read(run/'pilot_summary.json')
    assert read(run/'status.json')['stage']=='passed' and len(audit['episodes'])==p['expected_episodes']==summary['expected']==summary['completed']
    assert {x['episode_id'] for x in audit['episodes']}=={x['episode_id'] for x in summary['episodes']}
    assert p['experiment_kind'] in definition['supported_experiment_kinds']
    inputs={};cases=[]
    for entry in audit['episodes']:
        folder=run/entry['episode_id']
        for name in ['steps.jsonl','initial_state.json']:
            key=entry['episode_id']+'/'+name;assert sha(folder/name)==raw[key]['sha256'];inputs[key]=raw[key]['sha256']
        assert sha(folder/'steps.jsonl')==entry['steps_sha256']
        rows=lines(folder/'steps.jsonl');initial=read(folder/'initial_state.json');config=initial['npc_parameters']['independent']
        event=next((row for row in rows if row['npc_decision'] and row['npc_decision'].get('policy_family')=='independent_IDM_MOBIL' and row['npc_decision']['committed']),None)
        first_risk=next((row['step'] for row in rows if risk(row)),len(rows))
        value={'episode_id':entry['episode_id'],'variant':entry['initial_variant'],'NPC_style':initial['npc_style'],
               'method':entry['method'],'status':entry['status'],'collision':entry['collision'],'commit_time_s':None,
               'commit_mode':'no_commit','commit_pre_risk':None,'NPC_ahead_gap_m':None,'NPC_behind_gap_m':None,
               'merge_aligned_time_s':None,'mode_when_aligned':None,'NPC_goal_time_s':entry['other_goal_time_s'],
               'ego_goal_time_s':entry['ego_goal_time_s'],'both_goals_time_s':entry['both_goals_time_s']}
        if event:
            decision=event['npc_decision'];observation=decision['observation'];own=observation['own'];neighbors=observation['neighbors']
            assert len(neighbors)==1 and neighbors[0]['role']=='ego' and decision['assessment']['safe'] and decision['assessment']['incentive_satisfied']
            ego=neighbors[0];mode,ahead,behind=order(own,ego,definition['geometry_gap_threshold_m'])
            assert event['time_s']==entry['other_start_time_s'] and event['time_s']>=config['decision_start_s']
            value.update(commit_time_s=event['time_s'],commit_mode=mode,commit_pre_risk=event['step']<first_risk,
                         NPC_ahead_gap_m=ahead,NPC_behind_gap_m=behind,commit_NPC_vehicle=own,commit_ego_vehicle=ego)
            aligned=next((row for row in rows if event['step']<=row['step']<first_risk and
                          abs(row['other_lateral_m']-config['target_lateral_m'])<=definition['merge_alignment_tolerance_m']),None)
            if aligned:
                state=aligned['npc_decision']['observation'];assert len(state['neighbors'])==1
                value.update(merge_aligned_time_s=aligned['time_s'],mode_when_aligned=order(state['own'],state['neighbors'][0],definition['geometry_gap_threshold_m'])[0])
        else:assert entry['other_start_time_s'] is None
        cases.append(value)
    aggregates=[]
    for method in p['methods']:
        selected=[x for x in cases if x['method']==method]
        aggregates.append({'method':method,'cases':len(selected),'scientific_statuses':dict(Counter(x['status'] for x in selected)),
                           'commit_modes':dict(Counter(x['commit_mode'] for x in selected)),
                           'aligned_before_risk':sum(x['merge_aligned_time_s'] is not None for x in selected)})
    result={'status':'passed','run_id':run.name,'audit_sha256':sha(args.audit),'definition_sha256':sha(args.definition),
            'raw_manifest_sha256':sha(manifest),'cases':cases,'method_summaries':aggregates,
            'input_sha256':inputs,'analysis_source_sha256':sha(Path(__file__)),
            'risk_source_sha256':sha(ROOT/'tools/game_metrics.py')}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'merge_modes.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    fields=['episode_id','variant','NPC_style','method','status','collision','commit_time_s','commit_mode','commit_pre_risk',
            'NPC_ahead_gap_m','NPC_behind_gap_m','merge_aligned_time_s','mode_when_aligned','NPC_goal_time_s','ego_goal_time_s','both_goals_time_s']
    with (args.out/'merge_modes.csv').open('w',encoding='utf-8',newline='') as file:
        writer=csv.DictWriter(file,fieldnames=fields,extrasaction='ignore');writer.writeheader();writer.writerows(cases)
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    (args.out/'analysis_definition.json').write_bytes(args.definition.read_bytes())
    (args.out/'game_metrics.py').write_bytes((ROOT/'tools/game_metrics.py').read_bytes())
    print(json.dumps({'status':'passed','cases':len(cases),'methods':aggregates}))


if __name__=='__main__':main()
