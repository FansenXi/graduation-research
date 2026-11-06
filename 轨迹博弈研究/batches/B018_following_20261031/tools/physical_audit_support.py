"""Verify executed actor availability and bounded idempotent cleanup."""

import math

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
