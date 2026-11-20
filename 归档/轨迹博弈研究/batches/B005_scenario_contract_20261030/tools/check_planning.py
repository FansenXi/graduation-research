"""Check the shared speed cap against the original candidate and predictor code."""
from pathlib import Path
import ast
import hashlib
import json
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1];sys.path[:0]=[str(batch),str(root/'tools')]
import planning
from verify_numbers import assert_payload


def read(p):return json.loads(p.read_text('utf-8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    run=root/'batches/B002_methods_20261030/records/raw/method_comparison27_v1'
    cfg={**read(run/'config.json')['baseline_protocol']['planning'],'maximum_candidate_speed_mps':6.}
    count=0;clipped=0;inputs=[]
    for path in sorted(run.glob('*/plans.jsonl')):
        for line in path.read_text('utf-8').splitlines():
            row=json.loads(line);scene=planning.Scene(**row['scene']);proposal=row['model_proposal_speed_mps']
            selected,options=planning.choose(scene,row['method'],cfg,proposal)
            old,expected=planning.base.choose(scene,row['method'],cfg,max(0.,min(6.,proposal)))
            assert selected['candidate']==old['candidate'] and options==expected
            assert all(0<=o['candidate'].target_speed_mps<=6. for o in options)
            assert selected['metadata']['proposal_speed_used_mps']==max(0.,min(6.,proposal))
            count+=1;clipped+=proposal>6.
        inputs.append({'episode_id':path.parent.name,'plans_sha256':sha(path)})
    def control_ast(path):
        return next(ast.dump(n,include_attributes=False) for n in ast.walk(ast.parse(path.read_text('utf-8')))
            if isinstance(n,ast.FunctionDef) and n.name=='control')
    assert control_ast(batch/'method_loop.py')==control_ast(root/'batches/B004_latency_20261030/method_loop.py')
    old_summary=read(root/'batches/B002_methods_20261030/results/comparison27/method_summary.json')
    new_summary=read(batch/'work/legacy_auditor_regression/method_summary.json')
    for name in ['episodes','aggregate','checks','prediction_error_interval_s','metric_intervals','input_groups']:
        assert_payload(new_summary[name],old_summary[name])
    result={'status':'passed','decisions_checked':count,'raw_proposals_clipped':clipped,
        'checks':['four common candidates preserved','cap applied to the model speed proposal','predictors and costs equal original implementation',
            'physical controller AST preserved','modified control auditor reproduces all original 27 episode metrics'],
        'source_sha256':{p.relative_to(root).as_posix():sha(p) for p in [Path(__file__),batch/'planning.py',batch/'method_loop.py',batch/'tools/common_method_audit.py']},
        'source_run':run.name,'original_summary_sha256':sha(root/'batches/B002_methods_20261030/results/comparison27/method_summary.json'),
        'inputs':inputs}
    (batch/'records/planning_checks.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k not in ['source_sha256','inputs']},ensure_ascii=False))


if __name__=='__main__':main()
