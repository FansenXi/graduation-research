"""Exercise cached-footprint planning on audited instance-camera observations."""
from pathlib import Path
import argparse
import hashlib
import json
import math
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];sys.path[:0]=[str(BATCH),str(ROOT/'tools')]
from visibility import VisibleTrack
from observer import measure_visible,project_actor
from pair_model import Controller,encode
from verify_numbers import assert_payload


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--audit',type=Path,required=True);parser.add_argument('--out',type=Path,required=True);args=parser.parse_args()
    proof=read(args.audit);assert proof['checks']['status']=='passed' and proof['run_id']==args.run.name and read(args.run/'status.json')['stage']=='passed';protocol=read(BATCH/'configs/planning8.json');cases=[];total=0
    for case in proof['cases']:
        folder=args.run/case['episode_id'];assert sha(folder/'steps.jsonl')==case['steps_sha256'];initial=read(folder/'initial_state.json');rows=[json.loads(t) for t in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        controllers={m:Controller(protocol['planning'],m,.05,2.,3.,6.) for m in protocol['methods']};track=VisibleTrack(protocol['minimum_visible_pixels'],protocol['maximum_track_age_s']);calls=0;plans={m:0 for m in controllers};hidden_cached_motion=0;zero_age=0
        for row in rows:
            i=row['step'];frame=row['frame'];t=row['time_s'];pixel_count=row['pixel_measurement']['pixel_count']
            def reader():
                nonlocal calls
                assert pixel_count>=protocol['minimum_visible_pixels'];calls+=1;return measure_visible(row['actors']['crosser'],frame,t,initial['route_start'],initial['road_yaw_deg'],'pedestrian')
            obs=track.update(frame,t,pixel_count,reader);old=row['observation'];assert obs.visible==old['visible'] and obs.age_s==old['age_s'] and (obs.sample is None)==(old['sample'] is None)
            if obs.sample is not None:
                for field in ['s_m','lateral_m','v_s_mps','v_lateral_mps']:assert abs(getattr(obs.sample,field)-old['sample'][field])<1e-5
                if not obs.visible and math.hypot(obs.sample.v_s_mps,obs.sample.v_lateral_mps)>.2:hidden_cached_motion+=1
            own=project_actor(row['actors']['ego'],initial['route_start'],initial['road_yaw_deg'],'ego','vehicle');outputs={m:c.advance(own,obs,i,frame) for m,c in controllers.items()}
            for m,(target,plan,phase) in outputs.items():
                if plan is not None:plans[m]+=1
            if obs.age_s==0:
                for a,b in [('cv','cv_compensated'),('response','response_compensated')]:
                    x,y=outputs[a],outputs[b]
                    if x[1] is not None and y[1] is not None:assert x[0]==y[0];assert_payload(encode(x[1]['options']),encode(y[1]['options']));zero_age+=1
        assert calls==case['visible_frames'];total+=len(rows)
        cases.append({'episode_id':case['episode_id'],'frames':len(rows),'visible_reader_calls':calls,'hidden_cached_moving_frames':hidden_cached_motion,'zero_age_equivalent_plan_pairs':zero_age,'planning_calls':plans,'steps_sha256':sha(folder/'steps.jsonl')})
    result={'run_id':args.run.name,'checks':{'status':'passed','cases':len(cases),'frames':total,'cached_shape_and_mask_gated_inputs':'passed','current_and_previous_projection_consistency':'passed'},'execution':'CPU input-contract replay; generated controls are not physically executed','cases':cases,
        'physical_audit_sha256':sha(args.audit),'analysis_source_sha256':sha(Path(__file__)),'observer_sha256':sha(BATCH/'observer.py'),'planner_sha256':sha(BATCH/'pair_model.py')}
    args.out.mkdir(exist_ok=True,parents=True);(args.out/'visibility_input_replay.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
