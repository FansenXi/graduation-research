"""Compare fixed-input predictions; optionally produce a binding zero-update gate."""
import argparse,json
from pathlib import Path
import numpy as np
from pilot_core import file_hash,normalize_q99
from runtime import ROOT

def load(path):
    path=Path(path);meta=json.loads(path.with_suffix('.json').read_text())
    if file_hash(path)!=meta['prediction_sha256']:raise ValueError('Prediction content changed')
    with np.load(path,allow_pickle=False) as f:data={k:f[k] for k in f.files}
    for key in ['predictions','commands']:
        if not np.isfinite(data[key]).all():raise ValueError('Nonfinite prediction')
    return data,meta

def align(left,right):
    a,ma=left;b,mb=right
    for k in ['source_sha256','input_kind','max_per_trace','execution_config','predictor_source_sha256','runtime_sha256']:
        if ma[k]!=mb[k]:raise ValueError(f'Prediction protocol mismatch: {k}')
    if ma.get('packages')!=mb.get('packages'):raise ValueError('Runtime packages differ')
    for k in ['ids','tasks','expert']:
        if not np.array_equal(a[k],b[k]):raise ValueError(f'Input alignment mismatch: {k}')
    if a['predictions'].shape!=b['predictions'].shape:raise ValueError('Prediction shape mismatch')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--parent',required=True);p.add_argument('--child',required=True);p.add_argument('--output',required=True)
    p.add_argument('--parent-repeat');p.add_argument('--zero-gate',action='store_true');p.add_argument('--atol',type=float)
    a=p.parse_args();parent,child=load(a.parent),load(a.child);align(parent,child)
    x,mx=parent;y,my=child
    stats=json.loads((ROOT/'upstream/parent/dataset_statistics.json').read_text())['libero_goal_no_noops']['action']
    tasks={}
    for task in sorted(set(x['tasks'])):
        mask=x['tasks']==task;px,py=x['predictions'][mask],y['predictions'][mask]
        nx,ny=normalize_q99(px,stats),normalize_q99(py,stats)
        record={'input_count':int(mask.sum()),'mean_normalized_arm_squared_drift':float(np.mean((nx[...,:6]-ny[...,:6])**2)),
                'mean_raw_arm_squared_drift':float(np.mean((px[...,:6]-py[...,:6])**2)),
                'executed_gripper_disagreement':float(np.mean(x['commands'][mask,...,-1]!=y['commands'][mask,...,-1]))}
        if len(x['expert']):
            target=normalize_q99(x['expert'][mask],stats)
            record.update(parent_expert_mse=float(np.mean((nx-target)**2)),child_expert_mse=float(np.mean((ny-target)**2)))
            record['expert_mse_change']=record['child_expert_mse']-record['parent_expert_mse']
        tasks[str(task)]=record
    result={'tasks':tasks,'scope':'fixed-input descriptive signals; not closed-loop performance predictions',
       'parent_sha256':mx['checkpoint_sha256'],'child_sha256':my['checkpoint_sha256'],
       'raw_action_max_abs':float(np.max(np.abs(x['predictions']-y['predictions']))),
       'control_command_max_abs':float(np.max(np.abs(x['commands']-y['commands'])))}
    if a.zero_gate:
        if a.parent_repeat is None or a.atol is None or not np.isfinite(a.atol) or a.atol<0:
            p.error('zero-gate requires parent-repeat and a finite prespecified nonnegative atol')
        repeat=load(a.parent_repeat);align(parent,repeat)
        if repeat[1]['checkpoint_sha256']!=mx['checkpoint_sha256']:raise ValueError('Repeat is another policy')
        if mx['input_kind']!='history' or mx['source_policy_sha256']!=mx['checkpoint_sha256']:
            raise ValueError('Gate requires observations collected by this parent')
        pilot=json.loads((ROOT/'pilot.json').read_text());required={pilot['target_task'],*pilot['old_tasks']}
        if set(tasks)!=required or min(t['input_count'] for t in tasks.values())<2:
            raise ValueError('Gate bank must cover all four tasks with at least two inputs each')
        receipt=my.get('training_receipt',{})
        if receipt.get('optimizer_updates')!=0 or receipt.get('parent_sha256')!=mx['checkpoint_sha256']:
            raise ValueError('Child is not a recorded zero-update checkpoint of this parent')
        differences={}
        for key in ['predictions','commands']:
            differences[key+'_repeat_max_abs']=float(np.max(np.abs(x[key]-repeat[0][key])))
            differences[key+'_child_max_abs']=float(np.max(np.abs(x[key]-y[key])))
        result.update(passed=all(v<=a.atol for v in differences.values()),atol=a.atol,**differences,
            manifest_sha256=receipt['manifest_sha256'],training_source_sha256=receipt['training_source_sha256'],
            training_helpers_sha256=receipt['training_helpers_sha256'],
            initialization=receipt['initialization'],zero_checkpoint_sha256=my['checkpoint_sha256'],
            scope='zero-update behavior gate on the recorded bank; GPU run required')
    with Path(a.output).open('x',encoding='utf-8') as f:json.dump(result,f,ensure_ascii=False,indent=2)
    print(json.dumps(result,ensure_ascii=False,indent=2))
    if a.zero_gate and not result['passed']:raise SystemExit(2)

if __name__=='__main__':main()
