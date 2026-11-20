"""Verify event timing, cumulative logs and geometric extrema for method runs."""
from pathlib import Path
import argparse
import hashlib
import json
import math


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def audit_run(run,out):
    assert read(run/'status.json')['stage']=='passed';cases=[]
    for summary in read(run/'pilot_summary.json')['episodes']:
        folder=run/summary['episode_id'];rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text('utf-8').splitlines()]
        assert len(rows)==summary['steps'] and read(folder/'summary.json')==summary
        previous={'ego':[],'other':[]};first_record=None
        for row in rows:
            for role in ['ego','other']:
                events=row['collisions'][role]
                assert events[:len(previous[role])]==previous[role]
                assert all(rows[0]['frame']<=event['frame']<=row['frame'] for event in events)
                previous[role]=events
            if first_record is None and any(row['collisions'].values()):first_record=row
            assert math.isfinite(row['footprint_clearance_m']) and row['footprint_clearance_m']>=0
            assert math.isfinite(row['footprint_intersection_area_m2']) and row['footprint_intersection_area_m2']>=0
        assert previous==summary['collision_events']
        assert summary['collision']==bool(any(previous.values()))
        assert (summary['status']=='collision')==summary['collision']
        assert math.isclose(summary['min_footprint_clearance_m'],min(r['footprint_clearance_m'] for r in rows),abs_tol=1e-9)
        assert math.isclose(summary['peak_footprint_intersection_area_m2'],max(r['footprint_intersection_area_m2'] for r in rows),abs_tol=1e-9)
        first_overlap=next((r for r in rows if r['footprint_intersection_area_m2']>0),None)
        assert summary['first_footprint_overlap_step']==(first_overlap['step'] if first_overlap is not None else None)
        first_event_frame=min((event['frame'] for events in previous.values() for event in events),default=None)
        cases.append({'episode_id':summary['episode_id'],'frames':len(rows),'collision':summary['collision'],
            'collision_event_records':sum(len(events) for events in previous.values()),
            'first_projected_overlap_frame':first_overlap['frame'] if first_overlap is not None else None,
            'first_event_frame':first_event_frame,'first_recorded_frame':first_record['frame'] if first_record is not None else None,
            'first_event_recording_lag_frames':first_record['frame']-first_event_frame if first_record is not None else None,
            'steps_sha256':sha(folder/'steps.jsonl'),'summary_sha256':sha(folder/'summary.json')})
    result={'run_id':run.name,'checks':{'status':'passed','episodes':len(cases),'frames':sum(c['frames'] for c in cases),
        'cumulative_events_and_summary_flags':'passed','collision_frames_within_observed_episode':'passed','geometric_extrema_and_first_overlap':'passed'},
        'collision_episodes':sum(c['collision'] for c in cases),
        'projected_overlap_episodes':sum(c['first_projected_overlap_frame'] is not None for c in cases),
        'cases':cases,'analysis_script_sha256':sha(Path(__file__))}
    out.mkdir(parents=True,exist_ok=True);(out/'safety_record_audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();result=audit_run(args.run,args.out);print(json.dumps(result['checks']))


if __name__=='__main__':main()
