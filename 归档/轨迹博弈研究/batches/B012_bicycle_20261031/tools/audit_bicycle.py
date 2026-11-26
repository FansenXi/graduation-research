"""Audit pair contacts and actor availability from frozen physical records."""
from pathlib import Path
from dataclasses import asdict
import argparse
import hashlib
import itertools
import json
import math
import sys


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(x) for x in p.read_text('utf-8').splitlines()]


def verify_availability(row,initial):
    roles=set(initial['actors']);availability=row['actor_availability'];raw=row['actors']
    assert set(availability)==roles and row['world_snapshot_frame']==row['frame']
    present=row['present_actor_ids'];assert len(present)==len(set(present)) and set(present)<={a['id'] for a in initial['actors'].values()}
    assert set(raw)=={r for r,v in availability.items() if v['status']=='live'}
    assert set(row['missing_actor_roles'])==roles-set(raw)
    for role,v in availability.items():
        assert v['actor_id']==initial['actors'][role]['id'] and v['snapshot_present']==(v['actor_id'] in present)
        assert type(v['proxy_alive']) is bool
        if v['status']=='live':
            assert v['proxy_alive'] and v['snapshot_present'] and raw[role]['id']==v['actor_id']
            fields=[raw[role][key] for key in ['position_m','velocity_mps','rotation_deg']]+raw[role]['bounding_box_world_vertices_m']
            assert len(fields)==11 and all(len(x)==3 and all(type(y) in [int,float] and math.isfinite(y) for y in x) for x in fields)
        elif v['status']=='removed':assert not v['proxy_alive'] or not v['snapshot_present']
        elif v['status']=='degenerate_geometry':
            assert min(v['projected_world_extents_m'])<=initial['protocol']['minimum_actor_extent_m'] and 'state' in v
        elif v['status']=='invalid_state':assert 'state' in v
        elif v['status']=='read_error':assert 'error' in v
        else:raise AssertionError('Unknown actor availability status')
    if row.get('collision_event_drain'):
        d=row['collision_event_drain'];assert d['world_ticks_requested']==0 and 0<=d['elapsed_wall_s']<=initial['protocol']['collision_event_drain_timeout_s']+.1


def verify_cleanup(receipt):
    assert receipt['status']=='passed' and receipt['requested_world_tick'] is False and not receipt['errors']
    assert receipt['cleanup_timeout_s']==10.
    ids=receipt['owned_actor_ids'];assert len(ids)==len(set(ids))
    requested=[r['requested_actor_id'] for r in receipt['responses']];assert len(requested)==len(set(requested)) and set(requested)<=set(ids)
    for response in receipt['responses']:
        if response['error']:
            assert response['error']=='unable to destroy actor: not found' and response['already_absent_acknowledged'] and response['requested_actor_id'] in receipt['already_absent_actor_ids']
    assert set(ids)==set(requested)|set(receipt['already_absent_actor_ids'])


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();run=args.run;out=args.out;out.mkdir(parents=True,exist_ok=True)
    assert read(run/'status.json')['stage']=='passed';cfg=read(run/'config.json');protocol=cfg['baseline_protocol']
    assert protocol['mode']=='geometry' and protocol['collision_evidence_protocol']=='pair_coverage_v2' and not cfg['capture_inference_gpu']
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert not read(run/'runtime_versions.json')['model_inference']
    devices=read(run/'renderer_gpu_attribution.json');assert devices and all(e['gpu_uuid']==cfg['gpu_uuid'] for e in devices)
    for name,digest in read(run/'source_sha256.json').items():assert sha(run/'source'/name)==digest
    sys.path.insert(0,str(run/'source'))
    from ledger import snapshot_from_states,validate_protocol
    from trajectory_game.actor_lifecycle import contact_covers
    validate_protocol(protocol,cfg['simulation_dt_s'])
    pilot=read(run/'pilot_summary.json');gate=read(run/'geometry_gate.json')
    assert len(pilot['episodes'])==pilot['completed']==pilot['expected']==protocol['expected_episodes'] and gate['status']=='passed' and gate['evidence_protocol']=='pair_coverage_v2'
    assert {e['geometry_case'] for e in pilot['episodes']}==set(protocol['geometry_cases'])=={'crossing_traverse','contact_merger','contact_crosser','contact_merger_crosser'}
    specs={'crossing_traverse':([],[]),'contact_merger':(['ego','merger'],['ego','merger']),
        'contact_crosser':(['ego','crosser'],['ego','crosser']),'contact_merger_crosser':(['merger','crosser'],['merger','crosser']),
        'post_contact_lifecycle':(['ego','crosser'],['ego'])}
    cases=[];pairs_covered=set();channels=set();lifecycle_rows=0
    for summary in pilot['episodes']:
        folder=run/summary['episode_id'];assert read(folder/'summary.json')==summary and summary['status']=='geometry_passed'
        initial=read(folder/'initial_state.json');registered=read(folder/'collision_sensor_registration.json');case=summary['geometry_case']
        pair,observers=specs[case];assert initial['protocol']==protocol and summary['target_contact_roles']==pair and summary['required_sensor_observers']==observers
        assert set(registered)=={'ego','merger','crosser'} and len({r['sensor_id'] for r in registered.values()})==3
        mapping={a['id']:r for r,a in initial['actors'].items()}
        assert all(registered[r]['actor_id']==a['id'] and registered[r]['actor_type']==a['type'] for r,a in initial['actors'].items())
        assert all(p['intersection_area_m2']==0. for p in read(folder/'initial_geometry.json')['pairs'].values())
        rows=lines(folder/'steps.jsonl');assert len(rows)==summary['steps'];previous={r:[] for r in registered};destination=None;first_unavailable=None;last_valid=None;last_valid_frame=None
        for i,row in enumerate(rows):
            assert row['step']==i and abs(row['time_s']-i*cfg['simulation_dt_s'])<1e-8
            assert row['action_applies_from_frame']==row['frame']+1
            if i:assert row['frame']==rows[i-1]['frame']+1
            verify_availability(row,initial);assert set(row['controls'])==set(row['actors'])
            for role in registered:
                events=row['collisions'][role];assert events[:len(previous[role])]==previous[role]
                for event in events:
                    assert rows[0]['frame']<=event['frame']<=row['frame']
                    assert event['other_role']==mapping.get(event['other_id'],'environment') and len(event['impulse'])==3 and all(math.isfinite(x) for x in event['impulse'])
                previous[role]=events
            expected_proof={r:any(e['other_role']==next(p for p in pair if p!=r) and math.sqrt(sum(x*x for x in e['impulse']))>=protocol['minimum_collision_impulse'] for e in previous[r]) for r in observers}
            assert row['positive_sensor_proof']==expected_proof and row['target_contact_roles']==pair and row['required_sensor_observers']==observers
            if len(row['actors'])==3:
                snap=snapshot_from_states(row['time_s'],row['actors'],initial['route_start'],initial['road_yaw_deg'],initial['crossing_kind'])
                assert asdict(snap)=={**row['executed_snapshot'],'actors':tuple(row['executed_snapshot']['actors'])}
                last_valid=row['executed_snapshot'];last_valid_frame=row['frame']
                if destination is None and snap.actor('crosser').lateral_m<=-initial['private_NPC_settings']['cross']['crossing_half_width_m']:destination=row['time_s']
            else:
                assert case=='post_contact_lifecycle' and row['executed_snapshot'] is None and contact_covers(row['missing_actor_roles'],previous)
                if first_unavailable is None:first_unavailable=row['frame']
                lifecycle_rows+=1
            assert row['last_valid_executed_snapshot']==last_valid and row['last_valid_snapshot_frame']==last_valid_frame
        assert previous==summary['collision_events'] and summary['missing_actor_roles']==rows[-1]['missing_actor_roles']
        assert summary['terminal_actor_availability']==rows[-1]['actor_availability'] and summary['final_valid_executed_snapshot']==last_valid and summary['final_valid_snapshot_frame']==last_valid_frame
        if pair:
            first=min(e['frame'] for role in observers for e in previous[role] if e['other_role']==next(p for p in pair if p!=role) and math.sqrt(sum(x*x for x in e['impulse']))>=protocol['minimum_collision_impulse'])
            assert summary['first_target_event_frame']==first and rows[-1]['frame']>=first+protocol['contact_guard_frames'] and all(summary['positive_sensor_proof'].values())
            pairs_covered.add('_'.join(pair));channels.update(observers)
        else:
            assert destination is not None and destination==summary['crossing_destination_time_s']
            assert rows[-1]['time_s']>=destination+.1-1e-8 and not any(previous.values())
        assert summary['first_unavailable_frame']==first_unavailable
        if case=='post_contact_lifecycle':assert first_unavailable is not None and 'crosser' in rows[-1]['missing_actor_roles'] and rows[-1]['frame']>=first_unavailable+protocol['lifecycle_guard_frames']
        assert (folder/'top.mp4').stat().st_size>0 and (folder/'top_initial.png').is_file() and (folder/'top_final.png').is_file()
        cleanup=read(folder/'cleanup_receipt.json');verify_cleanup(cleanup);assert summary['resource_cleanup']==cleanup
        cases.append({'episode_id':summary['episode_id'],'kind':summary['crossing_kind'],'case':case,'frames':len(rows),
            'crossing_destination_time_s':destination,'contact_pair':pair,'positive_channels':observers,
            'raw_event_counts':{r:len(v) for r,v in previous.items()},'first_unavailable_frame':first_unavailable,
            'steps_sha256':sha(folder/'steps.jsonl'),'summary_sha256':sha(folder/'summary.json')})
    assert pairs_covered=={'ego_merger','ego_crosser','merger_crosser'} and lifecycle_rows==0 and channels=={'ego','merger','crosser'}
    result={'run_id':run.name,'checks':{'status':'passed','evidence_protocol':'pair_coverage_v2','cases':len(cases),'frames':sum(c['frames'] for c in cases),
        'spawn_separation':'passed','crossing_destination_reached':'passed','positive_contact_pairs':sorted(pairs_covered),'positive_collision_channels':sorted(channels),'all_three_raw_channels_preserved':'passed',
        'event_role_frame_impulse_and_cumulative_records':'passed','snapshot_projection':'passed','post_contact_unavailable_frames':lifecycle_rows,'complete_actor_lifetime_recording':'passed','all_three_bilateral_vehicle_channels':'passed','bounded_idempotent_cleanup':'passed'},
        'cases':cases,'analysis_script_sha256':sha(Path(__file__))}
    (out/'geometry_audit.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result['checks']))


if __name__=='__main__':main()
