"""Check bicycle pair calibration requires both physical collision channels."""
from pathlib import Path
import ast
import hashlib
import json
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];BASE=BATCH.parent/'B008_mixed_20261031'
sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from physical import contact_spec,contact_proof
from ledger import validate_protocol


def main():
    protocol=json.loads((BATCH/'configs/geometry_bike4.json').read_text('utf-8'));validate_protocol(protocol,.05);checks=0
    for case in protocol['geometry_cases'][1:]:
        driver,pair,observers,layout=contact_spec(case,'bicycle');assert len(pair)==len(observers)==2 and set(pair)==set(observers)
        events={role:[] for role in ['ego','merger','crosser']}
        assert not all(contact_proof(events,pair,observers,.001).values());checks+=1
        for role in observers:events[role]=[{'other_role':next(r for r in pair if r!=role),'impulse':[1.,0.,0.]}]
        assert all(contact_proof(events,pair,observers,.001).values());checks+=1
        events[observers[0]][0]['impulse']=[0.,0.,0.]
        assert not all(contact_proof(events,pair,observers,.001).values());checks+=1
        events[observers[0]][0]['impulse']=[1.,0.,0.];events[observers[1]][0]['other_role']='environment'
        assert not all(contact_proof(events,pair,observers,.001).values());checks+=1
    lineage=json.loads((BATCH/'records/source_lineage.json').read_text('utf-8'))
    for name,digest in lineage['unchanged_source_sha256'].items():assert hashlib.sha256((BATCH/name).read_bytes()).hexdigest()==digest==hashlib.sha256((BASE/name).read_bytes()).hexdigest()
    ast.parse((BATCH/'tools/audit_bicycle.py').read_text('utf-8'))
    result={'status':'passed','bilateral_pair_evidence_checks':checks,'source_equivalence_to_calibrated_B008':'passed','configuration_sha256':hashlib.sha256((BATCH/'configs/geometry_bike4.json').read_bytes()).hexdigest(),'check_source_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    (BATCH/'records/protocol_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result))


if __name__=='__main__':main()
