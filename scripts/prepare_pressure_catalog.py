"""Build an audited parent-calibration catalogue; this does not execute perturbations."""
import argparse
import ast
import hashlib
import json
from pathlib import Path
from datetime import datetime,timezone


def build(metadata,mapping,base_tasks,per_stratum=3):
    rows=metadata['libero_goal'];names=mapping['libero_goal']
    if len(rows)!=len(names) or len({r['id'] for r in rows})!=len(rows) or len(set(names))!=len(names):
        raise ValueError('Duplicate/missing variant IDs or task names')
    for r in rows:
        if type(r['id']) is not int or not 1<=r['id']<=len(names) or names[r['id']-1]!=r['name']:
            raise ValueError('Classification uses 1-based IDs; task map does not match')
        if r['difficulty_level'] is not None and (type(r['difficulty_level']) is not int or not 1<=r['difficulty_level']<=5):
            raise ValueError('Invalid published difficulty stratum')
    output=[]
    for task in base_tasks:
        for category in ('Objects Layout','Robot Initial States'):
            for difficulty in range(1,6):
                variants=sorted([r for r in rows if r['name'].startswith(task+'_') and r['category']==category and r['difficulty_level']==difficulty],key=lambda r:(r['name'],r['id']))
                # Split variants before any parent/child outcome is inspected.
                development=variants[:per_stratum];reserved=variants[per_stratum:per_stratum*2]
                output.append({'base_task':task,'category':category,'published_difficulty_stratum':difficulty,
                               'development':[dict(r,runtime_task_index=r['id']-1) for r in development],
                               'reserved':[dict(r,runtime_task_index=r['id']-1) for r in reserved],
                               'available_variants':len(variants),'enough_for_equal_holdout':len(variants)>=per_stratum*2})
    if not any(row['development'] for row in output):raise ValueError('No matching variants')
    return output


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--source',required=True);p.add_argument('--output',required=True)
    p.add_argument('--tasks',nargs='+',default=['put_the_bowl_on_the_stove','open_the_top_drawer_and_put_the_bowl_inside','push_the_plate_to_the_front_of_the_stove'])
    a=p.parse_args();source=Path(a.source);out=Path(a.output)
    metadata=json.loads((source/'task_classification.json').read_text())
    mapping=ast.literal_eval(ast.parse((source/'libero_suite_task_map.py').read_text()).body[0].value)
    result={'status':'METADATA_READY_GPU_ENVIRONMENT_UNVERIFIED','created_at_utc':datetime.now(timezone.utc).isoformat(),
            'source':json.loads((source/'receipt.json').read_text()),
            'source_sha256':{name:hashlib.sha256((source/name).read_bytes()).hexdigest() for name in ('task_classification.json','libero_suite_task_map.py')},
            'unrated_variants_excluded':sum(r['difficulty_level'] is None for r in metadata['libero_goal']),
            'selection_uses_child':False,'published_level_is_physical_amplitude':False,'initial_state_trials_per_variant':1,
            'strata':build(metadata,mapping,a.tasks),
            'execution_gates':['Isolated checkout/config/assets; original LIBERO unchanged','Assets verified and dependency smoke tests passed',
                               'Task ID/name mapping verified in imported runtime','Finite and reachable initial states; no penetration or already-solved reset',
                               'Mechanism-specific perturbation parameters extracted before claiming single-factor amplitude gradients',
                               'Parent-only development calibration, exact seed/variant identities, reserved variants sealed']}
    with out.open('x') as f:json.dump(result,f,indent=2,allow_nan=False)
    print(json.dumps({'output':str(out),'development_variants':sum(len(r['development']) for r in result['strata']),
                      'reserved_variants':sum(len(r['reserved']) for r in result['strata']),'status':result['status']}))


if __name__=='__main__':main()
