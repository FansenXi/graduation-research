"""Summarize matched closed-loop effects and independent pilot repetitions."""
from pathlib import Path
import argparse
import csv
import hashlib
import itertools
import json
import math
import statistics


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def metric_rows(run,audit):
    assert read(run/'status.json')['stage']=='passed' and audit['checks']['status']=='passed' and audit['run_id']==run.name
    summaries={e['episode_id']:e for e in read(run/'pilot_summary.json')['episodes']};result=[]
    for e in audit['episodes']:
        folder=run/e['episode_id'];assert sha(folder/'steps.jsonl')==e['steps_sha256'] and sha(folder/'plans.jsonl')==e['plans_sha256']
        s=summaries[e['episode_id']];assert read(folder/'summary.json')==s
        row={k:e[k] for k in ['episode_id','crossing_kind','seed','condition','method','status','collision','all_goals_time_s','planning_calls','planning_mean_wall_s']}
        row.update({r+'_goal_time_s':e['goal_times_s'][r] for r in ['ego','merger','crosser']})
        row.update(goal_time_sum_s=sum(e['goal_times_s'].values()) if all(v is not None for v in e['goal_times_s'].values()) else None,
            min_clearance_m=s['min_footprint_clearance_m'],peak_overlap_area_m2=s['peak_footprint_intersection_area_m2'],pre_risk_waiting_sum_s=sum(e['pre_risk_waiting_s'].values()),steps_sha256=e['steps_sha256'])
        result.append(row)
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);parser.add_argument('--pilot-run',type=Path);parser.add_argument('--pilot-audit',type=Path);args=parser.parse_args()
    audit=read(args.audit);rows=metric_rows(args.run,audit);groups={}
    for row in rows:groups.setdefault((row['crossing_kind'],row['seed'],row['condition']),{})[row['method']]=row
    pairs=[]
    for key,methods in sorted(groups.items()):
        assert set(methods)=={'cv','independent','joint'}
        for left,right in itertools.combinations(['cv','independent','joint'],2):
            a,b=methods[left],methods[right];eligible=a['status']==b['status']=='completed'
            pairs.append({'crossing_kind':key[0],'seed':key[1],'condition':key[2],'left':left,'right':right,'both_completed':eligible,
                'all_goal_time_delta_s':b['all_goals_time_s']-a['all_goals_time_s'] if eligible else None,'goal_time_sum_delta_s':b['goal_time_sum_s']-a['goal_time_sum_s'] if eligible else None,
                'minimum_clearance_delta_m':b['min_clearance_m']-a['min_clearance_m'],'waiting_sum_delta_s':b['pre_risk_waiting_sum_s']-a['pre_risk_waiting_sum_s']})
    totals=[]
    for method in ['cv','independent','joint']:
        values=[r for r in rows if r['method']==method];complete=[r for r in values if r['status']=='completed'];calls=sum(r['planning_calls'] for r in values)
        totals.append({'method':method,'episodes':len(values),'completed':len(complete),'collisions':sum(r['collision'] for r in values),'projected_overlap_cases':sum(r['peak_overlap_area_m2']>0 for r in values),
            'all_goal_time_mean_s':statistics.mean(r['all_goals_time_s'] for r in complete) if complete else None,'goal_time_sum_mean_s':statistics.mean(r['goal_time_sum_s'] for r in complete) if complete else None,
            'minimum_clearance_m':min(r['min_clearance_m'] for r in values),'call_weighted_planning_mean_ms':1000*sum(r['planning_calls']*r['planning_mean_wall_s'] for r in values)/calls,'planning_calls':calls})
    repeats=[]
    if args.pilot_run is not None:
        assert args.pilot_audit is not None;pilot=metric_rows(args.pilot_run,read(args.pilot_audit))
        for old in pilot:
            current=next(r for r in rows if all(r[k]==old[k] for k in ['crossing_kind','seed','condition','method']))
            a=lines(args.pilot_run/old['episode_id']/'steps.jsonl');b=lines(args.run/current['episode_id']/'steps.jsonl');n=min(len(a),len(b));errors=[]
            for x,y in zip(a,b):
                assert x['time_s']==y['time_s']
                if set(x['actors'])!=set(y['actors']):break
                errors.append({r:math.dist(x['actors'][r]['position_m'],y['actors'][r]['position_m']) for r in x['actors']})
            repeats.append({'crossing_kind':old['crossing_kind'],'seed':old['seed'],'method':old['method'],'common_frames':len(errors),'same_episode_length':len(a)==len(b),
                'same_status':old['status']==current['status'],'all_goal_time_delta_s':current['all_goals_time_s']-old['all_goals_time_s'] if old['status']==current['status']=='completed' else None,
                'position_RMSE_m':{r:math.sqrt(sum(e[r]**2 for e in errors)/len(errors)) for r in ['ego','merger','crosser']}})
    effects=[]
    for left,right in itertools.combinations(['cv','independent','joint'],2):
        values=[p for p in pairs if p['left']==left and p['right']==right and p['both_completed']];d=[p['all_goal_time_delta_s'] for p in values]
        effects.append({'left':left,'right':right,'eligible_pairs':len(d),'mean_all_goal_time_delta_s':statistics.mean(d) if d else None,'right_faster_pairs':sum(x<-.001 for x in d),'same_time_pairs':sum(abs(x)<=.001 for x in d),'right_slower_pairs':sum(x>.001 for x in d)})
    result={'run_id':args.run.name,'checks':{'status':'passed','episodes':len(rows),'matched_groups':len(groups),'pilot_repeats':len(repeats)},'episodes':rows,'method_totals':totals,'pairs':pairs,'paired_effects':effects,'pilot_repeats':repeats,'physical_audit_sha256':sha(args.audit),'analysis_script_sha256':sha(Path(__file__))}
    args.out.mkdir(exist_ok=True,parents=True);(args.out/'planning_comparison.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
    with (args.out/'episodes.csv').open('w',encoding='utf-8',newline='') as stream:
        writer=csv.DictWriter(stream,fieldnames=list(rows[0]));writer.writeheader();writer.writerows(rows)
    print(json.dumps(result['checks']))


if __name__=='__main__':main()
