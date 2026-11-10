"""Verify formal environment contacts, deduplication and warmup exclusion."""
from pathlib import Path
from queue import Queue
from types import SimpleNamespace
import json
import sys
BATCH=Path(__file__).resolve().parent;sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.carla_adapter import CarlaAdapter


def main():
    adapter=CarlaAdapter.__new__(CarlaAdapter)
    adapter.actors={'ego':SimpleNamespace(id=1),'ped':SimpleNamespace(id=2)}
    adapter.contact_queue=Queue();adapter.raw_contacts=[];adapter.reported_contacts=set();adapter.first_native=10;adapter.native=15
    def put(observer,native,other,kind):
        adapter.contact_queue.put({'observer':observer,'native_frame':native,'other_id':other,'other_type':kind,'impulse_xyz':[3.,0.,0.]})
    put('ego',9,999,'static.prop.streetbarrier')
    put('ego',12,999,'static.prop.streetbarrier')
    put('ego',12,999,'static.prop.streetbarrier')
    put('ego',13,2,'walker.pedestrian.0001')
    put('ped',13,1,'vehicle.lincoln.mkz_2020')
    events=adapter._contacts()
    assert len(events)==2
    assert events[0].actor_ids==('ego',) and events[0].evidence['scope']=='environment' and events[0].frame==2
    assert events[1].actor_ids==('ego','ped') and events[1].evidence['scope']=='participants'
    assert len(adapter.raw_contacts)==5 and not adapter._contacts()
    result={'status':'passed','checks':['environment_contact_delivered','participant_contact_unchanged','warmup_not_formal','external_deduplicated','participant_pair_deduplicated','raw_callbacks_retained']}
    (BATCH/'records/contact_cpu.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))


if __name__=='__main__':main()
