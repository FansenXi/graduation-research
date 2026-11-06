"""Locate measured joint waiting and its saved action/policy conditions."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import statistics

from game_metrics import risk

ROOT = Path(__file__).resolve().parents[1]


def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(s) for s in path.read_text('utf-8').splitlines()]


def describe_option(option, scene, dt):
    forecasts = option['forecasts']; moments = {}
    for horizon in [1.,3.,6.]:
        index = round(horizon/dt)
        if not forecasts or any(index >= len(f['states']) for f in forecasts): continue
        moments[str(horizon)] = {'NPC_forward_displacement_m':sum(f['weight']*(f['states'][index][0]-scene['other_s_m']) for f in forecasts),
                                'NPC_lateral_displacement_m':sum(f['weight']*(f['states'][index][1]-scene['other_lateral_m']) for f in forecasts)}
    return {'candidate':option['candidate']['name'],'target_mps':option['candidate']['target_speed_mps'],
            'cost':option['cost'],'predicted_NPC_displacement':moments}


def main():
    parser = argparse.ArgumentParser()
    for name in ['run','audit','out']: parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--minimum-duration-s',type=float,default=2.)
    args = parser.parse_args(); assert args.minimum_duration_s > 0
    audit = read(args.audit); cfg = read(args.run/'config.json'); protocol = cfg['baseline_protocol']
    assert audit['status'] == 'passed' and audit['run_id'] == args.run.name
    assert read(args.run/'status.json')['stage'] == 'passed'
    pilot = read(args.run/'pilot_summary.json')
    assert len(audit['episodes']) == len(pilot['episodes']) == pilot['expected'] == pilot['completed'] == protocol['expected_episodes']
    manifest_path = args.run.parents[2]/'records/receipts'/args.run.name/'raw_manifest.json'
    assert audit['raw_manifest_sha256'] == sha(manifest_path)
    evaluation_path = args.run/'source/configs/evaluation_v1.json'
    threshold = read(evaluation_path)['waiting_speed_threshold_mps']; dt = cfg['simulation_dt_s']
    cases = []; inputs = {}
    for entry in audit['episodes']:
        folder = args.run/entry['episode_id']
        for name,key in [('steps.jsonl','steps_sha256'),('plans.jsonl','plans_sha256')]: assert sha(folder/name) == entry[key]
        rows = lines(folder/'steps.jsonl'); plans = {p['step']:p for p in lines(folder/'plans.jsonl')}
        intervals = []; current = []
        for row in rows:
            if risk(row):
                if current: intervals.append(current); current = []
                break
            joint = row['time_s'] >= entry['handoff']['time_s'] and row['ego_goal_time_s'] is None and row['other_goal_time_s'] is None
            joint = joint and row['ego_speed_mps'] < threshold and row['other_speed_mps'] < threshold
            if joint: current.append(row)
            elif current: intervals.append(current); current = []
        if current: intervals.append(current)
        details = []
        for interval in intervals:
            if len(interval)*dt+1e-8 < args.minimum_duration_s: continue
            assessments = [q['npc_decision']['assessment'] for q in interval if q['npc_decision'] is not None and 'assessment' in q['npc_decision']]
            gaps = [q['target_follower_gap_m'] for q in assessments if q['target_follower_gap_m'] is not None]
            start,last = interval[0],interval[-1]
            queries = [p for step,p in sorted(plans.items()) if start['step'] <= step <= last['step']]
            first = queries[0] if queries else None
            details.append({'start_s':start['time_s'],'last_sample_s':last['time_s'],'duration_s':len(interval)*dt,'samples':len(interval),
                            'mean_ego_target_mps':statistics.mean(q['ego_target_speed_mps'] for q in interval),
                            'maximum_ego_target_mps':max(q['ego_target_speed_mps'] for q in interval),
                            'fraction_ego_target_below_waiting_threshold':sum(q['ego_target_speed_mps'] <= threshold for q in interval)/len(interval),
                            'ego_progress_range_m':[min(q['ego_progress_m'] for q in interval),max(q['ego_progress_m'] for q in interval)],
                            'NPC_progress_range_m':[min(q['other_progress_m'] for q in interval),max(q['other_progress_m'] for q in interval)],
                            'NPC_committed_samples':sum(q['npc_decision'].get('committed',False) for q in interval if q['npc_decision']),
                            'NPC_assessment_safe_fraction':sum(a['safe'] for a in assessments)/len(assessments) if assessments else None,
                            'NPC_incentive_fraction':sum(a['incentive_satisfied'] for a in assessments)/len(assessments) if assessments else None,
                            'follower_gap_range_m':[min(gaps),max(gaps)] if gaps else None,
                            'fraction_nonpositive_follower_gap':sum(v <= 0. for v in gaps)/len(gaps) if gaps else None,
                            'selected_candidates':dict(Counter(p['selected'] for p in queries)),
                            'first_sampled_plan':None if first is None else {'time_s':first['step']*dt,'scene':first['scene'],
                                'selected':first['selected'],'model_proposal_speed_mps':first['model_proposal_speed_mps'],
                                'options':[describe_option(o,first['scene'],protocol['planning']['dt_s']) for o in first['options']]}})
        cases.append({'episode_id':entry['episode_id'],'method':entry['method'],'variant':entry['initial_variant'],
                      'NPC_style':entry['npc_style'],'status':entry['status'],'sustained_joint_waiting':details,
                      'longest_joint_wait_s':max((len(v)*dt for v in intervals),default=0.),
                      'total_joint_wait_s':sum(len(v)*dt for v in intervals)})
        inputs[entry['episode_id']] = {'steps_sha256':entry['steps_sha256'],'plans_sha256':entry['plans_sha256']}
    result = {'status':'passed','run_id':args.run.name,'registered_episodes':len(cases),'cases':cases,
              'definitions':{'waiting_speed_mps':threshold,'minimum_reported_duration_s':args.minimum_duration_s,
                             'interval':'After handoff, both goals unreached, before contact/overlap/missing actor',
                             'duration':'Sample count times physical dt; retain longest and total waiting even for short intervals',
                             'NPC_policy_fields':'Actual executed NPC assessments used as diagnostic evidence'},
              'audit_sha256':sha(args.audit),'evaluation_sha256':sha(evaluation_path),'input_sha256':inputs,
              'analysis_source_sha256':sha(Path(__file__)),'created_at':datetime.now(timezone.utc).isoformat()}
    args.out.mkdir(parents=True,exist_ok=False)
    (args.out/'joint_waiting.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf-8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes());(args.out/'game_metrics.py').write_bytes((ROOT/'tools/game_metrics.py').read_bytes())
    print(json.dumps({'status':'passed','cases':len(cases),'cases_with_sustained_joint_wait':sum(bool(c['sustained_joint_waiting']) for c in cases),
                      'longest_joint_wait_s':max(c['longest_joint_wait_s'] for c in cases)}))


if __name__ == '__main__': main()
