"""Validate a completed development branch and emit fixed-pool paired results."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapters.pilot_adapter import convert_run
from policy_verification.models import Registry
from policy_verification.storage import Workspace
from policy_verification.analysis import compare_policies, validate_workspace


def read(path):
    return json.loads(Path(path).read_text())


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def stage_result(progress, name):
    matches = [stage for stage in progress['stages'] if stage['name'] == name]
    if len(matches) != 1 or matches[0].get('status') != 'passed':
        raise ValueError('Missing, duplicated or failed stage: ' + name)
    return matches[0]['result']


def check_evaluation_binding(progress, folder, receipt, policy_id, expected_parent):
    if policy_id == 'parent':
        identity = expected_parent
        stage_name = 'parent_exploratory_80'
    else:
        step = int(policy_id.removeprefix('child'))
        checkpoint = stage_result(progress, f'checkpoint_{step}_final_validation')
        identity = checkpoint['identity']['sha256']
        if receipt['checkpoint'] != checkpoint['checkpoint']:
            raise ValueError('Evaluation checkpoint path differs from validated branch checkpoint')
        stage_name = f'child{step}_exploratory_80'
    if receipt['identity']['sha256'] != identity:
        raise ValueError('Evaluation policy identity differs from this branch')
    binding = stage_result(progress, stage_name)
    if (digest(folder/'run.json') != binding['run_receipt_sha256']
            or digest(folder/'episodes.jsonl') != binding['episodes_sha256']):
        raise ValueError('Evaluation files differ from completed branch stage')


def check_expert_binding(progress, document, step, parent_identity):
    child_identity = stage_result(progress, f'checkpoint_{step}_final_validation')['identity']['sha256']
    if document.get('parent_sha256') != parent_identity or document.get('child_sha256') != child_identity:
        raise ValueError('Expert comparison belongs to different policies')
    if document != stage_result(progress, f'child{step}_expert_error_change'):
        raise ValueError('Expert comparison differs from completed branch stage')


def report_branch(directory, pilot_path, design_path):
    directory = Path(directory)
    design, pilot = read(design_path), read(pilot_path)
    progress = read(directory/'progress.json')
    if progress.get('completed') is not True or progress.get('stage') != 'complete':
        raise ValueError('Branch is not complete; never score partial evaluations')
    if progress['parent_identity']['sha256'] != design['parent_identity_sha256'] or progress['manifest_sha256'] != design['manifest_sha256']:
        raise ValueError('Branch parent/data differs from design')
    train = progress['training']
    if (train['seed'] not in design['seeds'] or train['learning_rate'] not in design['learning_rates']
            or train['replay_fraction'] not in design['replay_fractions']):
        raise ValueError('Branch training settings differ from matrix')
    gate_path = directory/'analysis/zero-gate.json'
    gate = read(gate_path)
    if gate != stage_result(progress, 'zero_gate'):
        raise ValueError('Gate differs from completed branch stage')
    if gate.get('passed') is not True:
        raise ValueError('Missing successful zero-update gate')
    tasks = [pilot['target_task'], *pilot['old_tasks']]
    lo, hi = pilot['initial_state_partition']['exploratory_evaluation']
    expected = {(task, index) for task in tasks for index in range(lo, hi)}
    condition = {task: 'official_nominal_pool' for task in tasks}
    imports, provenance = [], {}
    for name, policy_id in [('parent-explore', 'parent'), ('child100-explore', 'child100'), ('child500-explore', 'child500')]:
        folder = directory/'evaluations'/name
        receipt = read(folder/'run.json')
        check_evaluation_binding(progress, folder, receipt, policy_id, design['parent_identity_sha256'])
        rows = [json.loads(line) for line in (folder/'episodes.jsonl').read_text().splitlines() if line.strip()]
        if (receipt.get('completed') is not True or receipt['execution']['partition'] != 'exploratory_evaluation'
                or receipt['execution']['indices'] != list(range(lo, hi))):
            raise ValueError('Evaluation incomplete or wrong partition')
        if len(rows) != len(expected) or {(r['task'], r['initial_state_id']) for r in rows} != expected:
            raise ValueError('Missing, duplicate or out-of-protocol evaluation cases')
        imports.append(convert_run(folder, policy_id=policy_id, version_id=progress['branch_id']+'-'+policy_id,
                       conditions=condition, evidence_kind='real', parent_policy_id=None if policy_id=='parent' else 'parent'))
        provenance[policy_id] = {'episodes_sha256': digest(folder/'episodes.jsonl'), 'run_sha256': digest(folder/'run.json')}
    workspace = Workspace(Registry.from_dict({'schema_version':1, 'policies':[item.policy.to_dict() for item in imports]}),
                          [row for item in imports for row in item.evidence],
                          [row for item in imports for row in item.costs])
    validate_workspace(workspace)
    reports = {}
    for step in design['checkpoint_steps']:
        child = f'child{step}'
        report = compare_policies(workspace, 'parent', child)
        if not report['aggregate']['complete']:
            raise ValueError('Technical error or incomplete pair: retain as unresolved, do not publish complete report')
        old = [g for g in report['groups'] if g['task'] in pilot['old_tasks']]
        report['old_task_counts'] = {key:sum(g[key] for g in old) for key in ('valid_pairs','n11','n10','n01','n00')}
        for group in report['groups']:
            # Integer counts avoid floating equality errors at the 0.10 boundary.
            from decimal import Decimal
            drop_count = group['n10'] - group['n01']
            group['observed_net_drop'] = drop_count / group['valid_pairs']
            group['observed_above_tolerance'] = Decimal(drop_count) > Decimal(str(design['net_regression_tolerance'])) * group['valid_pairs']
        expert_document = read(directory/f'analysis/child{step}-expert-error.json')
        check_expert_binding(progress, expert_document, step, design['parent_identity_sha256'])
        expert = expert_document['tasks']
        if set(expert) != set(tasks):
            raise ValueError('Expert comparison task coverage differs')
        n = sum(v['input_count'] for v in expert.values())
        report['expert_window_mse'] = {
            'input_count': n,
            'parent': sum(v['input_count']*v['parent_expert_mse'] for v in expert.values())/n,
            'child': sum(v['input_count']*v['child_expert_mse'] for v in expert.values())/n,
            'scope': 'Two windows per validation trajectory, not critical-interval MSE'}
        reports[child] = report
    return {'schema_version':1, 'branch_id':progress['branch_id'], 'training':train,
            'parent_lineage_id':design['parent_lineage_id'], 'split':'development',
            'decision':'UNDECIDED', 'completed':True, 'comparisons':reports,
            'provenance':provenance, 'progress_sha256':digest(directory/'progress.json'),
            'zero_gate_sha256':digest(gate_path), 'design_sha256':digest(design_path),
            'scope':'Fixed-pool descriptive screening. Point estimates above tolerance are not statistical harm classifications.'}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--branch-directory',required=True)
    p.add_argument('--pilot',required=True)
    p.add_argument('--design',required=True)
    p.add_argument('--output',required=True)
    a=p.parse_args()
    report=report_branch(a.branch_directory,a.pilot,a.design)
    with Path(a.output).open('x') as f:
        json.dump(report,f,ensure_ascii=False,indent=2,allow_nan=False)
    print(a.output)


if __name__=='__main__':
    main()
