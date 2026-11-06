"""Fixed development grid for learned NPC safety and actual response in 2D."""
import argparse,hashlib,json,sys
from collections import Counter
from pathlib import Path
import numpy as np
B=Path(__file__).resolve().parents[1];sys.path.insert(0,str(B));from npc_policy import Policy


def rollout(path,family,seed,method,distance):
    policy=Policy(path,family,seed);ego_v=3.;d=distance;y=4.2;speed=0.;rows=[];status='timeout'
    for tick in range(88):
        t=tick*.25;decision=policy.decide(tick,t,d,ego_v,y,speed)
        before={'d':d,'ego_v':ego_v,'y':y,'speed':speed}
        target=0. if method=='yield' and t<5 else 4.5
        ego_v+=float(np.clip(target-ego_v,-.75,.5));d-=ego_v*.25
        acceleration=2.5 if family=='pedestrian_cross' else 1.8
        speed+=float(np.clip(decision['target_speed_mps']-speed,-acceleration*.25,acceleration*.25));y-=speed*.25
        contact=abs(d)<2.8 and abs(y)<(1.25 if family=='pedestrian_cross' else 1.9)
        rows.append({'tick':tick,'t':t,'before':before,'d':d,'ego_v':ego_v,'y':y,'speed':speed,'decision':decision,'contact':contact})
        if contact:status='contact';break
        if y<=-6:status='completed';break
    return status,rows


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--policy',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args();assert not args.out.exists()
    cases=[];pairs=[];repeat=0
    for family in ['pedestrian_cross','bicycle_cross']:
        for distance in [6.,9.,12.,15.,18.,24.]:
            for seed in [19,83,211,421,901]:
                a,left=rollout(args.policy,family,seed,'hold',distance);b,right=rollout(args.policy,family,seed,'yield',distance)
                if distance==9.:
                    assert (a,left)==rollout(args.policy,family,seed,'hold',distance);repeat+=1
                common=list(zip(left,right));assert all(x['decision']['uniform']==y['decision']['uniform'] for x,y in common)
                valid=[]
                for x,y in common:
                    if x['contact'] or y['contact']:break
                    valid.append((x,y))
                pairs.append({'family':family,'distance':distance,'seed':seed,'statuses':[a,b],
                    'maximum_pre_risk_lateral_difference_m':max((abs(x['y']-y['y']) for x,y in valid),default=0.),
                    'different_executed_actions':sum(x['decision']['executed_action']!=y['decision']['executed_action'] for x,y in valid),
                    'different_probabilities':int(sum(np.max(np.abs(np.asarray(x['decision']['action_probabilities'])-np.asarray(y['decision']['action_probabilities'])))>1e-5 for x,y in valid))})
                for method,status,rows in [('hold',a,left),('yield',b,right)]:
                    cases.append({'family':family,'distance':distance,'seed':seed,'method':method,'status':status,
                                  'duration_s':len(rows)*.25,'final_y':rows[-1]['y'],'actions':dict(Counter(x['decision']['executed_action'] for x in rows))})
    result={'status':'passed','scope':'Development-only synthetic 2D grid; no physical or human realism claim',
        'cases':cases,'pairs':pairs,'exact_repeats':repeat,'policy_sha256':hashlib.sha256(args.policy.read_bytes()).hexdigest(),
        'status_counts':dict(Counter(c['status'] for c in cases)),
        'response_pairs_over_0_02_m':sum(p['maximum_pre_risk_lateral_difference_m']>.02 for p in pairs),
        'analysis_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    args.out.mkdir(parents=True);(args.out/'transfer_policy_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes())
    print(json.dumps({k:result[k] for k in ['status','scope','status_counts','response_pairs_over_0_02_m','exact_repeats']}))


if __name__=='__main__':main()
