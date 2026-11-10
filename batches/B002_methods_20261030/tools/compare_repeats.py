"""Compare completed matching episodes, including snapshots from an ongoing run."""
from pathlib import Path
import argparse
import datetime
import hashlib
import json
import math
import statistics


def read(path):return json.loads(path.read_text())
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--a',type=Path,required=True);parser.add_argument('--b',type=Path,required=True)
    parser.add_argument('--family',required=True);parser.add_argument('--variant',required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();a=args.a;b=args.b
    import cv2
    import numpy as np
    assert read(a/'status.json')['stage']=='passed'
    manifest_a=read(a/'source_sha256.json');manifest_b=read(b/'source_sha256.json')
    unchanged=['planning.py','model_adapter.py','trajectory_game/response_rules.py','trajectory_game/carla_support.py']
    assert all(manifest_a[k]==manifest_b[k] for k in unchanged)
    episodes_a={x['episode_id']:x for x in read(a/'pilot_summary.json')['episodes'] if x['family']==args.family and x['initial_variant']==args.variant}
    episodes_b={x['episode_id']:x for x in read(b/'pilot_summary.json')['episodes'] if x['family']==args.family and x['initial_variant']==args.variant}
    common=sorted(episodes_a.keys()&episodes_b.keys());assert len(common)==3
    results=[]
    for key in common:
        pa=a/key;pb=b/key;ia=read(pa/'initial_state.json');ib=read(pb/'initial_state.json')
        assert ia['protocol']==ib['protocol'] or all(ia['protocol'][k]==ib['protocol'][k] for k in ['conflict_s_m','merge_conflict_s_m','other_goal_s_m','ego_goal_s_m','planning','planning_interval_frames'])
        assert ia['npc_parameters']==ib['npc_parameters']
        initial_errors={role:{'position_m':math.dist(ia[role]['position_m'],ib[role]['position_m']),
            'velocity_mps':math.dist(ia[role]['velocity_mps'],ib[role]['velocity_mps']),
            'angle_deg':max(abs((x-y+180)%360-180) for x,y in zip(ia[role]['rotation_deg'],ib[role]['rotation_deg']))} for role in ['ego','other']}
        assert all(e['position_m']<.01 and e['velocity_mps']<.01 and e['angle_deg']<.1 for e in initial_errors.values())
        ra=[json.loads(x) for x in (pa/'steps.jsonl').read_text().splitlines()];rb=[json.loads(x) for x in (pb/'steps.jsonl').read_text().splitlines()]
        n=min(len(ra),len(rb));assert all(x['time_s']==y['time_s'] for x,y in zip(ra,rb))
        cut=min(next((i for i,r in enumerate(rows) if r['footprint_intersection_area_m2']>0 or any(r['collisions'].values())),len(rows)) for rows in [ra,rb])
        cut=min(cut,n);assert cut>0
        errors={}
        for role in ['ego','other']:
            values=[math.dist(x[role]['position_m'][:2],y[role]['position_m'][:2]) for x,y in zip(ra,rb)]
            errors[role]={'common_steps':n,'rmse_m':math.sqrt(statistics.mean(x*x for x in values)),'maximum_m':max(values),
                'pre_contact_steps':cut,'pre_contact_rmse_m':math.sqrt(statistics.mean(x*x for x in values[:cut])),
                'pre_contact_maximum_m':max(values[:cut])}
        image_a=cv2.imread(str(pa/'front_first.png'));image_b=cv2.imread(str(pb/'front_first.png'));assert image_a.shape==image_b.shape
        evidence=[]
        for root,folder in [(a,pa),(b,pb)]:
            for name in ['summary.json','initial_state.json','steps.jsonl','front_first.png']:
                p=folder/name;evidence.append({'run_id':root.name,'path':p.relative_to(root).as_posix(),'bytes':p.stat().st_size,'sha256':digest(p)})
        results.append({'episode_id':key,'initial_errors':initial_errors,'trajectory_errors':errors,
            'first_rgb_mae_255':float(np.abs(image_a.astype(np.int16)-image_b.astype(np.int16)).mean()),
            'outcomes':[{k:s[k] for k in ['status','steps','ego_goal_time_s','other_start_time_s','other_goal_time_s','ego_progress_m']} for s in [episodes_a[key],episodes_b[key]]],
            'evidence':evidence})
    result={'analysis_script_sha256':digest(Path(__file__)),'captured_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'run_a':a.name,'run_b':b.name,'captured_run_b_stage':read(b/'status.json')['stage'],
        'matching_algorithm_files':unchanged,'recording_changes':'second run adds overlap screenshot/index and records zero target after ego goal',
        'completed_episode_comparisons':results}
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps([{k:v for k,v in x.items() if k not in ['evidence','initial_errors']} for x in results],indent=2))


if __name__=='__main__':main()
