"""Verify single-field interventions and unchanged physical episode mechanics."""
from pathlib import Path
import ast
import copy
import hashlib
import json
import sys

BATCH=Path(__file__).resolve().parents[1];ROOT=BATCH.parents[1];BASE=BATCH.parent/'B008_mixed_20261031'
sys.path[:0]=[str(BATCH),str(ROOT/'src')]
from ledger import participant_settings,validate_protocol,intervention_target
from mixed_rules import parameters,MixedPolicy,Actor,Snapshot


def differences(a,b,prefix=''):
    if isinstance(a,dict):return [p for k in a for p in differences(a[k],b[k],prefix+'.'+k)]
    return [] if a==b else [prefix]


def main():
    protocol=json.loads((BATCH/'configs/peer4.json').read_text('utf-8'));validate_protocol(protocol,.05)
    field_checks=0;prefix_checks=0
    for seed in protocol['seeds']:
        base=parameters('pedestrian',seed)
        for variant,gate in protocol['peer_gate_variants'].items():
            s=participant_settings(protocol,'pedestrian',seed,variant)
            expected=copy.deepcopy(base);expected['merge']['decision_start_s']=gate
            assert s==expected and s['cross']==base['cross'];field_checks+=1
            s['cross']['desired_speed_mps']=999.
            assert participant_settings(protocol,'pedestrian',seed,variant)==expected
        early=MixedPolicy('responsive',participant_settings(protocol,'pedestrian',seed,'merge_early'))
        late=MixedPolicy('responsive',participant_settings(protocol,'pedestrian',seed,'merge_late'))
        for k in range(60):
            snap=Snapshot(k*.05,(Actor('ego','vehicle',5.,0.,0.,0.,2.4,1.),Actor('merger','vehicle',12.,-3.5,0.,0.,2.4,1.),Actor('crosser','pedestrian',26.,4.2,0.,0.,.3,.3)))
            assert early.decide(snap)==late.decide(snap);prefix_checks+=1
        snap=Snapshot(3.,snap.actors);assert early.decide(snap)[0].mode=='merge' and late.decide(snap)[0].mode=='wait'
        a=participant_settings(protocol,'pedestrian',seed,'merge_early');b=participant_settings(protocol,'pedestrian',seed,'merge_late')
        assert differences(a,b)==['.merge.decision_start_s']
    originals={}
    for name in ['mixed_rules.py','physical.py','geometry_probe.py']:
        assert (BATCH/name).read_bytes()==(BASE/name).read_bytes();originals[name]=hashlib.sha256((BATCH/name).read_bytes()).hexdigest()
    original=next(n for n in ast.parse((BASE/'mixed_loop.py').read_text('utf-8')).body if isinstance(n,ast.FunctionDef) and n.name=='episode')
    modified=next(n for n in ast.parse((BATCH/'mixed_loop.py').read_text('utf-8')).body if isinstance(n,ast.FunctionDef) and n.name=='episode')
    modified.args.args.pop()
    for n in ast.walk(modified):
        if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='participant_settings':n.func.id='parameters';n.args=n.args[1:3]
        if isinstance(n,ast.Dict):
            entries=[(k,v) for k,v in zip(n.keys,n.values) if not isinstance(k,ast.Constant) or k.value!='peer_variant']
            n.keys=[k for k,v in entries];n.values=[v for k,v in entries]
    assert ast.dump(original,include_attributes=False)==ast.dump(modified,include_attributes=False)
    rejected=0
    for gates in [{'early':3.,'late':3.},{'early':1.,'late':8.},{'early':3.,'late':float('inf')},{'early':3.},{'bad-name':3.,'late':8.}]:
        bad={**protocol,'peer_gate_variants':gates}
        try:validate_protocol(bad,.05)
        except ValueError:rejected+=1
        else:raise AssertionError('Invalid peer intervention accepted')
    try:participant_settings(protocol,'pedestrian',101,'unknown')
    except ValueError:rejected+=1
    else:raise AssertionError('Unknown peer intervention accepted')
    result={'status':'passed','single_field_variant_checks':field_checks,'identical_before_gate_decisions':prefix_checks,
        'intervened_field':'merge.decision_start_s','ego_and_crosser_settings_identical':'passed','physical_episode_AST_unchanged_after_explicit_variant_binding':'passed',
        'invalid_protocol_rejections':rejected,'unchanged_runtime_sha256':originals,
        'source_sha256':{str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [BATCH/'ledger.py',BATCH/'mixed_loop.py',BATCH/'configs/peer4.json',Path(__file__)]}}
    (BATCH/'records/peer_settings_checks.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k not in ['source_sha256','unchanged_runtime_sha256']}))


if __name__=='__main__':main()
