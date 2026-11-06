"""Deterministic random-stream, action-response and motion checks before CARLA."""
import argparse,hashlib,json,sys
from pathlib import Path
import numpy as np
B=Path(__file__).resolve().parents[1];sys.path.insert(0,str(B));from npc_policy import Policy


def rollout(family,seed,method,distance):
    policy=Policy(B/'configs/learned_policy.json',family,seed);ego_v=3.;d=distance;y=4.2;speed=0.;rows=[]
    for tick in range(100):
        t=tick*.25;decision=policy.decide(tick,t,d,ego_v,y,speed)
        target=0. if method=='yield' and t<5 else 4.5
        ego_v+=float(np.clip(target-ego_v,-.75,.5));d-=ego_v*.25
        acceleration=2.5 if family=='pedestrian_cross' else 1.8
        speed+=float(np.clip(decision['target_speed_mps']-speed,-acceleration*.25,acceleration*.25));y-=speed*.25
        rows.append({'tick':tick,'d':d,'ego_v':ego_v,'y':y,'speed':speed,'decision':decision})
    return rows


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--out',type=Path,required=True);args=ap.parse_args();assert not args.out.exists()
    protocol=json.loads((B/'configs/response24.json').read_text());cases=[];streams=[];repeat=paired=0
    for family in protocol['families']:
        for variant in protocol['initial_variants']:
            for seed in protocol['seeds']:
                left=rollout(family,seed,'hold',variant['conflict_s_m']);right=rollout(family,seed,'yield',variant['conflict_s_m'])
                assert left==rollout(family,seed,'hold',variant['conflict_s_m']);repeat+=1
                assert [r['decision']['uniform'] for r in left]==[r['decision']['uniform'] for r in right];paired+=1
                assert left[0]['decision']['private_state']==right[0]['decision']['private_state']
                changes=sum(np.max(np.abs(np.array(a['decision']['action_probabilities'])-np.array(b['decision']['action_probabilities'])))>1e-6 for a,b in zip(left,right))
                assert changes>0
                for method,rows in [('hold',left),('yield',right)]:
                    probabilities=np.array([r['decision']['action_probabilities'] for r in rows]);assert np.allclose(probabilities.sum(1),1,atol=1e-6) and np.isfinite(probabilities).all()
                    cases.append({'family':family,'variant':variant['id'],'seed':seed,'method':method,'final_y':rows[-1]['y'],
                                  'sampled_action_counts':np.bincount([r['decision']['sampled_action'] for r in rows],minlength=4).tolist(),
                                  'maximum_probability':float(probabilities.max()),'paired_probability_changes':int(changes)})
                streams.append([r['decision']['uniform'] for r in left])
    assert len({tuple(x) for x in streams})==len(protocol['seeds'])
    args.out.mkdir(parents=True)
    result={'status':'passed','scope':'Synthetic CPU checks; physical response not measured here','cases':cases,
            'exact_repeat_checks':repeat,'matched_random_stream_checks':paired,'policy_sha256':hashlib.sha256((B/'configs/learned_policy.json').read_bytes()).hexdigest(),
            'analysis_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (args.out/'policy_checks.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({'status':'passed','cases':len(cases),'exact_repeats':repeat,'paired_random_streams':paired}))


if __name__=='__main__':main()
