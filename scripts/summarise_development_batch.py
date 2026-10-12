"""Summarise the two predeclared development branches without acceptance claims."""
import argparse
import json
from pathlib import Path
from report_update_branch import report_branch


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root',default='/root/autodl-tmp/graduation-research')
    p.add_argument('--output',required=True)
    a=p.parse_args();root=Path(a.root)
    design_path=root/'src/experiments/next_round/design.json'
    pilot_path=root/'src/实验验证/vla_update_pilot/pilot.json'
    plan=json.loads((root/'src/experiments/next_round/execution-plan.json').read_text())
    pilot=json.loads(pilot_path.read_text())
    branches=[];table=[];parent_controls=[]
    for job in (job for job in plan['jobs'] if job['batch']==1):
        report=report_branch(job['output'],pilot_path,design_path)
        if report['branch_id'] != job['branch_id'] or any(report['training'][key] != job[key] for key in ('seed','learning_rate','replay_fraction')):
            raise ValueError('Completed branch does not match execution-plan job')
        branches.append(report)
        rows=[json.loads(line) for line in (Path(job['output'])/'evaluations/parent-explore/episodes.jsonl').read_text().splitlines()]
        fields=('success','status','seed','initial_state_sha256','execution_config_sha256','policy_sha256')
        parent_controls.append({(row['task'],row['initial_state_id']):tuple(row[key] for key in fields) for row in rows})
        for child,result in report['comparisons'].items():
            old=result['old_task_counts'];total=result['aggregate']
            target=next(group for group in result['groups'] if group['task']==pilot['target_task'])
            mse=result['expert_window_mse']
            table.append({'branch':job['branch_id'],'replay_fraction':job['replay_fraction'],'seed':job['seed'],
                          'checkpoint_step':int(child.removeprefix('child')),
                          'target_successes':target['n11']+target['n01'],'target_n':target['valid_pairs'],
                          'old_parent_successes':old['n11']+old['n10'], 'old_child_successes':old['n11']+old['n01'],
                          'old_n':old['valid_pairs'],'old_success_losses':old['n10'],'old_repairs':old['n01'],
                          'total_successes':total['n11']+total['n01'],'total_n':total['valid_pairs'],
                          'old_units_observed_above_tolerance':[g['task'] for g in result['groups'] if g['task'] in pilot['old_tasks'] and g['observed_above_tolerance']],
                          'expert_mse_relative_change':mse['child']/mse['parent']-1})
    result={'completed':True,'scope':'First development batch only. One shared parent lineage and one training seed; no held-out generalisation or method-cost claim.',
            'decision':'UNDECIDED','branches':branches,'table':table,'parent_controls_agree':all(p==parent_controls[0] for p in parent_controls),
            'new_full_rollouts':len(branches)*240,'reserved_confirmation_accessed':False,
            'short_probes_executed':False,'budget_method_validated':False}
    with Path(a.output).open('x') as f:json.dump(result,f,ensure_ascii=False,indent=2,allow_nan=False)
    print(json.dumps({'table':table,'parent_controls_agree':result['parent_controls_agree']},ensure_ascii=False,indent=2))


if __name__=='__main__':main()
