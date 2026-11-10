"""Check removed actors, zero geometry and bounded callback draining."""
from dataclasses import asdict
import copy
import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace


BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];sys.path[:0]=[str(ROOT/'src'),str(BATCH)]
from trajectory_game.actor_lifecycle import capture,snapshot_membership,drain_events,contact_covers
from ledger import Goals
from mixed_rules import parameters,Actor,Snapshot


def state(identity):
    return {'id':identity,'type':'fixture','position_m':[2.,0.,.5],'rotation_deg':[0.,0.,0.],'velocity_mps':[0.,0.,0.],
        'bounding_box_world_vertices_m':[[2.+x,y,.5+z] for x in [-1.,1.] for y in [-.5,.5] for z in [-.5,.5]]}


def main():
    actors={'ego':SimpleNamespace(id=1,is_alive=True),'merger':SimpleNamespace(id=2,is_alive=True),'crosser':SimpleNamespace(id=3,is_alive=True)}
    snapshot=SimpleNamespace(find=lambda identity:SimpleNamespace(id=identity) if identity in [1,2] else None)
    assert snapshot_membership(snapshot,actors)==[1,2]
    calls=[]
    def read(actor):calls.append(actor.id);return state(actor.id)
    raw,availability=capture(actors,read,[1,2]);assert set(raw)=={'ego','merger'} and calls==[1,2] and availability['crosser']['status']=='removed'
    zero=state(3);zero['bounding_box_world_vertices_m']=[[0.,0.,0.]]*8
    raw,a=capture(actors,lambda actor:zero if actor.id==3 else state(actor.id),[1,2,3]);assert 'crosser' not in raw and a['crosser']['status']=='degenerate_geometry'
    invalid=state(3);invalid['position_m'][0]=float('nan')
    raw,a=capture(actors,lambda actor:invalid if actor.id==3 else state(actor.id),[1,2,3]);assert a['crosser']['status']=='invalid_state' and a['crosser']['state']['position_m'][0] is None
    def fail(actor):
        if actor.id==3:raise RuntimeError('actor removed while reading')
        return state(actor.id)
    raw,a=capture(actors,fail,[1,2,3]);assert a['crosser']['status']=='read_error' and set(raw)=={'ego','merger'}
    t=[0.];events={'ego':[],'merger':[],'crosser':[]}
    def wait(dt):
        t[0]+=dt
        if t[0]>=.02 and not events['ego']:events['ego'].append({'frame':12,'other_id':3})
    drained=drain_events(events,lambda e:bool(e['ego']),.1,lambda:t[0],wait);assert drained['condition_met'] and drained['elapsed_wall_s']<=.1 and drained['world_ticks_requested']==0
    t[0]=0.;empty=drain_events({'ego':[]},lambda e:bool(e['ego']),.03,lambda:t[0],lambda dt:t.__setitem__(0,t[0]+dt));assert not empty['condition_met'] and abs(empty['elapsed_wall_s']-.03)<1e-8
    assert not contact_covers(['crosser'],{'ego':[{'other_role':'environment'}],'crosser':[]})
    assert contact_covers(['crosser'],{'ego':[{'other_role':'crosser'}],'crosser':[]})
    protocol=json.loads((BATCH/'configs/intervention6.json').read_text('utf-8'));goals=Goals(protocol,parameters('pedestrian',101))
    s=Snapshot(1.,(Actor('ego','vehicle',41.,0.,0.,0.,2.4,1.),Actor('merger','vehicle',21.,0.,0.,0.,2.4,1.),Actor('crosser','pedestrian',26.,-6.1,0.,0.,.3,.3)))
    goals.update(s);before=copy.deepcopy(goals.times);goals.advance_unavailable(1.05);assert goals.times==before and abs(goals.observed_tail_s()-.05)<1e-8
    try:goals.advance_unavailable(1.05)
    except ValueError:pass
    else:raise AssertionError('Duplicate terminal clock accepted')
    result={'status':'passed','snapshot_absence_with_stale_proxy':'passed','missing_actor_reader_not_called':'passed','degenerate_geometry_excluded':'passed','nonfinite_state_preserved_safely':'passed','read_failure_preserved':'passed','bounded_callback_drain_without_tick':'passed','related_contact_required_for_missing_actor':'passed','unavailable_clock_keeps_goal_latches':'passed','source_sha256':{str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [ROOT/'src/trajectory_game/actor_lifecycle.py',BATCH/'ledger.py',Path(__file__)]}}
    (BATCH/'records/lifecycle_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
