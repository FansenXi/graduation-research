"""Check pair evidence and reject absent or zero-impulse contact witnesses."""
from pathlib import Path
import ast
import copy
import hashlib
import json
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from ledger import validate_protocol
from physical import contact_spec,contact_proof


def main():
    protocol=json.loads((BATCH/'configs/geometry5.json').read_text('utf-8'));validate_protocol(protocol,.05)
    checked=0
    for case in ['contact_merger','contact_crosser','contact_merger_crosser','post_contact_lifecycle']:
        driver,pair,observers,layout=contact_spec(case,'pedestrian');assert driver in pair and set(observers)<=set(pair)
        events={r:[] for r in ['ego','merger','crosser']}
        assert not all(contact_proof(events,pair,observers,.001).values())
        for role in observers:events[role]=[{'other_role':next(p for p in pair if p!=role),'impulse':[0.,0.,0.]}]
        assert not all(contact_proof(events,pair,observers,.001).values())
        for role in observers:events[role][0]['impulse']=[1.,2.,3.]
        assert all(contact_proof(events,pair,observers,.001).values());checked+=3
        for role in observers:events[role][0]['other_role']='environment'
        assert not all(contact_proof(events,pair,observers,.001).values());checked+=1
    invalid=[]
    for key,value in [('recording_protocol','old'),('collision_evidence_protocol','old'),('contact_guard_frames',1),('lifecycle_guard_frames',True),('minimum_collision_impulse',0.),('minimum_actor_extent_m',float('nan')),('collision_event_drain_timeout_s',4.),('expected_episodes',3)]:
        p=copy.deepcopy(protocol);p[key]=value;invalid.append(p)
    rejected=0
    for p in invalid:
        try:validate_protocol(p,.05)
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid contact protocol accepted')
    sources=[BATCH/'physical.py',BATCH/'geometry_probe.py',BATCH/'ledger.py',BATCH/'configs/geometry5.json',Path(__file__)]
    for p in [BATCH/'mixed_loop.py',BATCH/'tools/audit_geometry.py',BATCH/'tools/audit_mixed.py']:
        ast.parse(p.read_text('utf-8'))
    result={'status':'passed','positive_missing_zero_and_unrelated_contact_checks':checked,'invalid_protocol_rejections':rejected,
        'three_participant_pairs_and_bilateral_vehicle_channels':'passed','lifecycle_protocol_explicit':'passed',
        'source_sha256':{str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in sources}}
    (BATCH/'records/contact_protocol_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='source_sha256'}))


if __name__=='__main__':main()
