"""Validate the full four-family, three-initial-state raw-model baseline."""
from pathlib import Path
import argparse
import csv
import hashlib
import json
import math


def read(path):return json.loads(path.read_text('utf-8'))


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();run=args.run;out=args.out;out.mkdir(parents=True,exist_ok=True)
    assert read(run/'status.json')['stage']=='passed'
    config=read(run/'config.json');protocol=config['baseline_protocol'];pilot=read(run/'pilot_summary.json')
    expected={(family,seed,variant['id']) for family in protocol['families'] for seed in protocol['seeds'] for variant in protocol['initial_variants']}
    observed={(e['family'],e['seed'],e['initial_variant']['id']) for e in pilot['episodes']}
    assert observed==expected and pilot['completed']==pilot['expected']==len(expected)==12
    devices=read(run/'renderer_gpu_attribution.json')
    assert devices and all(d['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487' for d in devices)
    for name,digest in read(run/'source_sha256.json').items():assert hashlib.sha256((run/'source'/name).read_bytes()).hexdigest()==digest
    results=[]
    for e in pilot['episodes']:
        directory=run/e['episode_id'];assert read(directory/'summary.json')==e
        rows=[json.loads(l) for l in (directory/'steps.jsonl').read_text().splitlines()]
        assert len(rows)==e['steps']
        assert all(r['step']==i and r['action_applies_from_frame']==r['frame']+1 for i,r in enumerate(rows))
        assert all(b['frame']==a['frame']+1 and abs(b['simulation_time_s']-a['simulation_time_s']-.05)<1e-5 for a,b in zip(rows,rows[1:]))
        for r in rows:
            assert all(math.isfinite(v) for v in r['control'].values())
            assert -1<=r['control']['steer']<=1 and 0<=r['control']['throttle']<=1 and 0<=r['control']['brake']<=1
        assert abs(rows[-1]['route_progress_m']-e['route_progress_m'])<1e-6
        assert e['collision']==bool(e['ego_collision_events'] or e['other_collision_events'])
        assert (directory/'front.mp4').stat().st_size>0
        metrics={k:e[k] for k in ['episode_id','family','seed','status','ego_completion','collision','route_progress_m',
            'min_footprint_clearance_m','other_completion','simulation_duration_s','steps']}
        metrics.update(initial_variant=e['initial_variant']['id'],
            any_throttle_steps=sum(r['control']['throttle']>.01 for r in rows),
            near_full_brake_steps=sum(r['control']['brake']>.99 for r in rows),
            positive_footprint_overlap_steps=sum(r['geometry'] is not None and r['geometry']['intersection_area_m2']>0 for r in rows),
            first_other_activation_step=next((r['step'] for r in rows if r['other_active']),None))
        results.append(metrics)
    summary={'run_id':run.name,'episodes':results,'total_episodes':len(results),
        'ego_completed':sum(r['ego_completion'] for r in results),'collision_episodes':sum(r['collision'] for r in results),
        'timeout_episodes':sum(r['status']=='timeout' for r in results),'total_steps':sum(r['steps'] for r in results),
        'checks':['complete four-family by three-initial-state coverage','frozen source hashes','physical GPU4',
            'continuous frames and 20Hz time','control ranges','event consistency','nonempty videos'],
        'failure_review':[r['episode_id'] for r in results if r['status']!='completed']}
    (out/'expanded_baseline_summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n','utf-8')
    with (out/'expanded_baseline.csv').open('w',newline='',encoding='utf-8-sig') as f:
        writer=csv.DictWriter(f,fieldnames=list(results[0]));writer.writeheader();writer.writerows(results)
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
