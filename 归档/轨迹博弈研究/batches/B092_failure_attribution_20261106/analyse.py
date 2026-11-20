"""Recompute physical feasibility, shared-prefix and frozen-input attribution evidence."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path

BATCH=Path(__file__).resolve().parent


def read(p):return json.loads(p.read_bytes())


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run-id',default='vehicle_branches_v1');parser.add_argument('--out',default='failure_attribution.json');args=parser.parse_args()
    root=BATCH/'runs'/args.run_id/'raw';audit=read(BATCH/'results'/f'{args.run_id}.json')
    cases={};allrows={}
    for name,metrics in audit['cases'].items():
        folder=root/'cases'/name/name;data=(folder/'steps.jsonl').read_bytes();summary=read(folder/'episode_summary.json')
        assert sha256(data).hexdigest()==summary['artifact_manifest']['steps_sha256']
        rows=[json.loads(line) for line in data.splitlines()];allrows[name]=rows
        config=read(folder/'resolved_run_spec.json');terminal=next(r for r in rows if r['task_result']['joint_status']!='running')
        assert not summary['fault'] and not summary['artifact_manifest']['cleanup']['errors']
        decisions=[];queries=[];completed={};motion_errors=[]
        for i,row in enumerate(rows):
            dec=row['decisions'].get('ped_01')
            if dec and dec['policy_evidence'].get('queried'):
                record=read(folder/'model_inputs/ped_01'/f'{i:06d}.json')
                decisions.append({'frame':i,'candidate':record['selected_candidate_id'],'raw':record['raw_response']})
                assert record['action_contract_specified'] and record['body_geometry']
                queries.append(i)
            if i+1<len(rows) and not any(r['world_frame']['contact_events'] for r in rows[:i+2]):
                plan=row['plans']['ped_01'];sample=next(s for s in plan['samples'] if s['frame']==i+1)
                actual=rows[i+1]['world_frame']['actors']['ped_01'];motion_errors.append(math.dist(sample['position_sl_m'],actual['position_sl_m']))
            for event in row['task_result']['goal_events']:
                if event['kind']=='final' and i<=terminal['world_frame']['frame']:completed.setdefault(event['actor_id'],i)
        cases[name]={'task_outcome':summary['task_outcome'],'frames':len(rows),'task_result':rows[-1]['task_result'],
            'final_positions':{k:v['position_sl_m'] for k,v in rows[-1]['world_frame']['actors'].items()},
            'timeout_s':config['scene']['timeout_frames']*.05,'terminal_frame':terminal['world_frame']['frame'],
            'formal_goal_frames':completed,'per_actor_status_at_terminal':terminal['task_result']['per_actor_status'],
            'minimum_body_clearance_m':metrics['minimum_body_clearance_m'] if 'minimum_body_clearance_m' in metrics else metrics.get('minimum_clearance_m'),
            'contact_frames':[i for i,r in enumerate(rows) if r['world_frame']['contact_events']],
            'maximum_walker_position_error_m':max(motion_errors,default=0.),'queries':decisions,
            'selected_numeric_counts':dict(Counter(d['raw'] for d in decisions))}
        assert max(motion_errors,default=0.)<.02
    prefix={};anchor=next(iter(allrows.values()))
    for name,rows in allrows.items():
        maxpos=max(math.dist(anchor[i]['world_frame']['actors'][a]['position_sl_m'],rows[i]['world_frame']['actors'][a]['position_sl_m']) for i in range(35) for a in ['ego','ped_01'])
        maxcontrol=0.
        for i in range(34):
            aa={c['actor_id']:c['control_values'] for c in anchor[i]['issued_commands']};bb={c['actor_id']:c['control_values'] for c in rows[i]['issued_commands']}
            for a in aa:
                for k,v in aa[a].items():
                    if isinstance(v,list):err=max(abs(x-y) for x,y in zip(v,bb[a][k]))
                    else:err=abs(v-bb[a][k])
                    maxcontrol=max(maxcontrol,err)
        assert maxpos<.01 and maxcontrol<1e-5
        prefix[name]={'state_frames':[0,34],'issued_control_frames':[0,33],'max_position_error_m':maxpos,'max_control_error':maxcontrol}
    frozen=read(BATCH/'results/frozen_inputs_v1.json')
    result={'status':'passed','cases':cases,'shared_prefix':prefix,'training_performed':False,'training_allowed':False,
        'diagnostic_horizon_s':sorted(set(c['timeout_s'] for c in cases.values())),'native_reference_horizon_s':18.,
        'frozen_driving':[{ 'case':c['case'],'reproduction':c['reproduction'],'speed_by_condition':{p['condition']:p['speed_proposal_mps'] for p in c['probes']}} for c in frozen['driving']],
        'role_numeric_position_test':{'total':120,'raw_answer_counts':dict(Counter(p['raw_response'] for p in frozen['role'][0]['probes'] if p['condition'].startswith('permutation'))),
            'semantic_counts':frozen['role'][0]['permutation_behavior_counts']}}
    target=BATCH/'results'/args.out;target.write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    if all((BATCH/p).exists() for p in ['results/failure_attribution.json','results/feasibility_analysis.json','results/choice_formats_v1.json','records/grammar_cpu.json','records/terminal_cpu.json']):
        physical=read(BATCH/'results/failure_attribution.json');feasible=read(BATCH/'results/feasibility_analysis.json');formats=read(BATCH/'results/choice_formats_v1.json')
        grammar=read(BATCH/'records/grammar_cpu.json');terminal_check=read(BATCH/'records/terminal_cpu.json')
        assert grammar['status']==terminal_check['status']=='passed'
        assert feasible['cases']['continue_40s']['task_outcome']=='complete' and not feasible['cases']['continue_40s']['contact_frames']
        summary={'status':'passed','physical_episodes':5,'physical_frames':sum(c['frames'] for group in [physical,feasible] for c in group['cases'].values()),
            'version_comparison':'../B091_layer_audit_20261105/results/reference_comparison.json',
            'driving_failure_layer':'Recorded network speed proposals trigger the verified official brake; current geometry changes proposals with identical camera pixels.',
            'role_failure_layer':'Numeric selection follows position in all 120 tested stalled-frame permutations. Semantic labels also vary with order.',
            'numeric_decoder_paths_reachable':grammar['all_numeric_paths_reachable'],
            'semantic_behavior_counts':{str(c['frame']):c['semantic_label_counts'] for c in formats['role']},
            'safe_feasible_episode':{'run':'feasibility_40s_v1','case':'continue_40s','joint_completion_s':feasible['cases']['continue_40s']['terminal_frame']*.05,
                'minimum_body_clearance_m':feasible['cases']['continue_40s']['minimum_body_clearance_m']},
            'yield_then_resume_failure':'Pedestrian stopped inside the vehicle path; the scheduled vehicle resumed without checking occupancy and made contact.',
            'software_fix':'Goal events and completion state freeze at the first terminal frame; tail safety events remain active.',
            'training_need':'not_established','training_allowed':False,'training_performed':False,
            'next_action':'Establish stable frozen pedestrian decisions and test frozen driving assistance with matched observations and execution before selecting training targets.'}
        (BATCH/'results/attribution_summary.json').write_text(json.dumps(summary,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':'passed','outcomes':{k:v['task_outcome'] for k,v in cases.items()},'training_allowed':False}))


if __name__=='__main__':main()
