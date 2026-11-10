"""Summarize pre-goal uncertainty, measured motion and cross-seed variability."""
import argparse,hashlib,json,math,statistics
from collections import defaultdict,Counter
from pathlib import Path


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--run',type=Path,required=True);ap.add_argument('--audit',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);a=ap.parse_args()
    audit=json.loads(a.audit.read_text());assert audit['status']=='passed' and not a.out.exists();cfg=json.loads((a.run/'config.json').read_text());p=cfg['baseline_protocol'];cases=[]
    for case in audit['cases']:
        file=a.run/case['episode_id']/'steps.jsonl';assert hashlib.sha256(file.read_bytes()).hexdigest()==case['steps_sha256']
        rows=[json.loads(x) for x in file.read_text().splitlines()];active=[]
        for row in rows:
            if row['time_s']<p['ego_prefix_duration_s']:continue
            if any(row['contact_events'].values()) or row['overlap_m2']>1e-5:break
            if row['NPC_goal_time_s'] is not None:break
            active.append(row)
        decisions=[x['NPC_decision'] for x in active if x['NPC_decision'] is not None and (x['step']-round(p['ego_prefix_duration_s']/.05))%5==0]
        entropy=[-sum(q*math.log(max(q,1e-12)) for q in x['action_probabilities']) for x in decisions]
        longest=waiting=0;intervals=0;was_waiting=False;backward=0.
        for row in active:
            low=abs(row['NPC_signed_speed_mps'])<.2
            if low:waiting+=1;longest=max(longest,waiting)
            else:waiting=0
            if low and not was_waiting:intervals+=1
            was_waiting=low;backward+=max(0.,-row['NPC_signed_speed_mps'])*.05
        dv=[(y['NPC_signed_speed_mps']-x['NPC_signed_speed_mps'])/.05 for x,y in zip(active,active[1:])]
        cases.append({**{k:case[k] for k in ['episode_id','family','variant','seed','method','status','first_NPC_motion_s','NPC_goal_s']},
          'active_pre_risk_samples':len(active),'active_decisions':len(decisions),
          'mean_action_entropy_nats':statistics.mean(entropy) if entropy else None,
          'active_executed_action_counts':dict(Counter(d['executed_action'] for d in decisions)),
          'active_policy_action_switches':sum(x['executed_action']!=y['executed_action'] for x,y in zip(decisions,decisions[1:])),
          'measured_waiting_intervals':intervals,'longest_waiting_s':longest*.05,'backward_travel_m':backward,
          'maximum_absolute_measured_acceleration_mps2':max(map(abs,dv),default=0.),
          'measured_acceleration_RMS_mps2':math.sqrt(statistics.mean(v*v for v in dv)) if dv else 0.})
    groups=defaultdict(list)
    for c in cases:groups[c['family'],c['variant'],c['method']].append(c)
    spread=[]
    for key,subset in groups.items():
        values=[c['NPC_goal_s'] for c in subset if c['NPC_goal_s'] is not None]
        starts=[c['first_NPC_motion_s'] for c in subset if c['first_NPC_motion_s'] is not None]
        spread.append({'family':key[0],'variant':key[1],'method':key[2],'seeds':[c['seed'] for c in subset],
          'statuses':dict(Counter(c['status'] for c in subset)),
          'NPC_goal_time_range_s':[min(values),max(values)] if values else None,
          'NPC_start_time_range_s':[min(starts),max(starts)] if starts else None})
    result={'status':'passed','run_id':a.run.name,'cases':cases,'cross_seed_groups':spread,
       'definition':'Active window starts at handoff and ends before first pair risk or NPC goal; policy entropy and measured motion recorded separately',
       'audit_sha256':hashlib.sha256(a.audit.read_bytes()).hexdigest(),'analysis_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    a.out.mkdir(parents=True);(a.out/'behavior_summary.json').write_text(json.dumps(result,indent=2)+'\n');(a.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({'status':'passed','cases':len(cases),'groups':len(spread)}))


if __name__=='__main__':main()
