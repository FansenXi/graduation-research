"""Rebuild opening evidence from a bounded, local, weight-free study manifest.

This is an evidence audit, not a model runner, scheduler or statistical release gate.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from policy_verification.storage import load_json, parse_json, write_json_exclusive
from policy_verification.models import ValidationError


def case_key(row):
    return row['task'], row['initial_state_id']


def audit_unit(unit, rows):
    expected = {case_key(row) for row in unit['expected_cases']}
    if len(expected) != len(unit['expected_cases']):
        raise ValidationError('Duplicate expected case: ' + unit['id'])
    observed = {}
    for row in rows:
        key = case_key(row)
        if key in observed:
            raise ValidationError('Duplicate case within execution: ' + unit['id'])
        if row['policy_sha256'] != unit['policy_sha256']:
            raise ValidationError('Policy identity mismatch: ' + unit['id'])
        if row['execution_config_sha256'] != unit['execution_config_sha256']:
            raise ValidationError('Execution identity mismatch: ' + unit['id'])
        status = row['status']
        if status not in ('success', 'failure', 'error'):
            raise ValidationError('Invalid execution status')
        if (status == 'error' and (row['success'] is not None or not row.get('error'))
                or status != 'error' and row['success'] is not (status == 'success')):
            raise ValidationError('Inconsistent outcome/error fields')
        observed[key] = row
    missing = sorted(expected - observed.keys())
    unexpected = sorted(observed.keys() - expected)
    errors = [key for key, row in observed.items() if row['status'] == 'error']
    return {
        'id': unit['id'], 'session': unit['session'], 'phase': unit['phase'],
        'role': unit['role'], 'future_method_role': unit['future_method_role'],
        'expected_records': len(expected), 'observed_records': len(rows),
        'missing': missing, 'unexpected': unexpected, 'technical_errors': errors,
        'source_completed': unit['source_completed'],
        'coverage_complete': not missing and not unexpected and unit['source_completed'],
        'usable_complete': not missing and not unexpected and not errors and unit['source_completed'],
        'cost': unit['cost'],
    }, observed


def pair_units(spec, parent, child):
    groups = {}
    for key in sorted(parent.keys() | child.keys()):
        task, _ = key
        g = groups.setdefault(task, dict(task=task, valid_pairs=0, missing_parent=[],
                                        missing_child=[], technical_error_pairs=[],
                                        n11=0, n10=0, n01=0, n00=0, initial_state_ids=[]))
        a, b = parent.get(key), child.get(key)
        if a is None:
            g['missing_parent'].append(key[1]); continue
        if b is None:
            g['missing_child'].append(key[1]); continue
        for field in ('initial_state_sha256', 'seed', 'execution_config_sha256'):
            if a[field] != b[field]:
                raise ValidationError('Pair identity mismatch: ' + spec['id'] + '/' + field)
        if a['status'] == 'error' or b['status'] == 'error':
            g['technical_error_pairs'].append(key[1]); continue
        g['valid_pairs'] += 1
        g['initial_state_ids'].append(key[1])
        g[f"n{int(a['success'])}{int(b['success'])}"] += 1
    for g in groups.values():
        g['parent_successes'] = g['n11'] + g['n10']
        g['child_successes'] = g['n11'] + g['n01']
        g['net_success_change'] = ((g['n01'] - g['n10']) / g['valid_pairs']
                                   if g['valid_pairs'] else None)
    return {**spec, 'groups': list(groups.values()), 'decision': 'UNDECIDED',
            'scope': 'Separate fixed-pool execution; repetitions are not pooled into independent samples'}


def build(study_path):
    study_path = Path(study_path).resolve()
    root = study_path.parent
    study = load_json(study_path)
    if study['schema_version'] != 1:
        raise ValidationError('Unsupported study schema')
    verified = {}
    for relative, receipt in study['sources'].items():
        path = (root / relative).resolve()
        if not path.is_relative_to(root):
            raise ValidationError('Evidence path escapes study')
        data = path.read_bytes()
        if len(data) != receipt['bytes'] or hashlib.sha256(data).hexdigest() != receipt['sha256']:
            raise ValidationError('Source content changed: ' + relative)
        verified[relative] = data
    protocol = study['protocol']
    protocol_path = (root / protocol['path']).resolve()
    if not protocol_path.is_relative_to(root):
        raise ValidationError('Protocol path escapes study')
    protocol_data = protocol_path.read_bytes()
    if hashlib.sha256(protocol_data).hexdigest() != protocol['sha256']:
        raise ValidationError('Frozen protocol content changed')
    audits, indexed, unit_specs = [], {}, {}
    for unit in study['units']:
        if unit['id'] in indexed:
            raise ValidationError('Duplicate execution unit')
        receipt = parse_json(verified[unit['receipt']].decode(), unit['receipt'])
        if unit['receipt'].endswith('/run.json'):
            if (receipt['identity']['sha256'] != unit['policy_sha256']
                    or receipt['execution_sha256'] != unit['execution_config_sha256']
                    or receipt['completed'] != unit['source_completed']):
                raise ValidationError('Run binding differs from original receipt')
        else:
            session_path = 'records/runs/' + unit['session'] + '/session.json'
            session = parse_json(verified[session_path].decode(), session_path)
            identities = ({'parent': session['identity']} if 'identity' in session
                          else session['identities'])
            policy = unit['id'].rsplit('/', 1)[1]
            if (identities[policy]['sha256'] != unit['policy_sha256']
                    or session['execution']['sha256'] != unit['execution_config_sha256']
                    or session['completed'] != unit['source_completed']):
                raise ValidationError('Phase binding differs from original session')
            jobs = [j for j in receipt['jobs'] if j.get('policy', 'parent') == policy]
            expected = []
            for job in jobs:
                expected.extend(job.get('cases') or [dict(task=session['execution']['task'], initial_state_id=i)
                                                    for i in job['indices']])
            if {case_key(r) for r in expected} != {case_key(r) for r in unit['expected_cases']}:
                raise ValidationError('Expected cases differ from dispatched phase jobs')
        rows = []
        for source in unit['records']:
            if source not in verified:
                raise ValidationError('Unbound record source: ' + source)
            rows.extend(parse_json(line, source) for line in verified[source].decode().splitlines() if line.strip())
        audit, indexed[unit['id']] = audit_unit(unit, rows)
        audits.append(audit)
        unit_specs[unit['id']] = unit
    comparisons = [pair_units(c, indexed[c['parent_unit']], indexed[c['child_unit']])
                   for c in study['comparisons']]
    matrix = []
    for requirement in study['required_matrix']:
        lo, hi = requirement['initial_state_pool']
        wanted = set(range(lo, hi))
        matches = []
        for comparison in comparisons:
            if not comparison['representative_for_matrix']:
                continue
            a, b = (unit_specs[comparison[k]] for k in ('parent_unit', 'child_unit'))
            if (a['policy_sha256'] != study['selected_update']['parent']
                    or b['policy_sha256'] != study['selected_update']['child']):
                continue
            expected_a = {i for task, i in map(case_key, a['expected_cases']) if task == requirement['task']}
            expected_b = {i for task, i in map(case_key, b['expected_cases']) if task == requirement['task']}
            if expected_a != wanted or expected_b != wanted:
                continue
            g = next((g for g in comparison['groups'] if g['task'] == requirement['task']), None)
            matches.append((comparison, g))
        if len(matches) > 1:
            raise ValidationError('Repeated evidence cannot be pooled into matrix')
        entry = {**requirement, 'status': 'UNMEASURED', 'valid_pairs': 0,
                 'missing_pair_ids': sorted(wanted), 'decision': 'UNDECIDED'}
        if matches:
            comparison, g = matches[0]
            if g:
                entry.update(g)
            valid = set(g['initial_state_ids']) if g else set()
            source_ok = all(unit_specs[comparison[k]]['source_completed'] for k in ('parent_unit', 'child_unit'))
            entry.update(status='OBSERVED_COMPLETE' if valid == wanted and source_ok else 'INCOMPLETE',
                         missing_pair_ids=sorted(wanted - valid), comparison_id=comparison['id'],
                         source_role=comparison['role'], future_method_role='development_only')
        matrix.append(entry)
    # Identical copied episode files are aliases, not fresh executions or costs.
    aliases = {}
    for unit in study['units']:
        signature = tuple(study['sources'][r]['sha256'] for r in unit['records'])
        aliases.setdefault(signature, []).append(unit['id'])
    return {
        'study_id': study['study_id'], 'title': study['title'],
        'manifest_sha256': hashlib.sha256(study_path.read_bytes()).hexdigest(),
        'protocol_sha256': protocol['sha256'],
        'source_files_verified': len(verified), 'execution_units': audits,
        'comparisons': comparisons, 'matrix': matrix,
        'matrix_status_counts': dict(Counter(row['status'] for row in matrix)),
        'record_alias_groups': [ids for ids in aliases.values() if len(ids) > 1],
        'session_costs': study['session_costs'],
        'cost_scope': 'Keep run and session receipts separately. Do not sum phase/worker costs or copied aliases; absent costs remain unknown. This report does not establish total method cost.',
        'new_final_test_reserved': study['new_final_test_reserved'],
        'future_data_rule': study['future_data_rule'],
        'decision': 'UNDECIDED', 'method_value_proven': False,
        'scope': study['evidence_scope'],
    }


def markdown(report):
    lines = ['# 开题证据与覆盖复现', '', report['title'], '',
             '从逐次执行记录重新计算；保留会话、历史确认和重复核验身份。结果属于固定初态池描述。', '',
             '| 任务 | 初态池 | 覆盖状态 | 父成功 | 子成功 | 成功丢失 / 失败修复 | 净变化 |',
             '|---|---|---|---:|---:|---:|---:|']
    for r in report['matrix']:
        lo, hi = r['initial_state_pool']; n = r['valid_pairs']
        values = [f"{r['parent_successes']}/{n}", f"{r['child_successes']}/{n}",
                  f"{r['n10']} / {r['n01']}", f"{100*r['net_success_change']:+.1f} pp"] if n else ['未知'] * 4
        lines.append(f"| {r['task']} | [{lo},{hi}) | {r['status']} | " + ' | '.join(values) + ' |')
    lines += ['', '## 完整性与边界', '',
              f"核验 {report['source_files_verified']} 个来源文件、{len(report['execution_units'])} 个执行单元。", '',
              '覆盖目录含5项任务×2个初态池；未测项保持未知，不意味着此前实验违反协议。',
              '重复执行逐项列在JSON报告中，不累计为独立样本。历史确认池已经访问，后续新方法只能将其作为开发证据。',
              '成本按执行回执及会话范围分别保存；缺失成本未知，未进行方法总成本或统计接受判断。', '',
              '## 未完成执行与异常', '']
    incomplete = [u for u in report['execution_units'] if not u['usable_complete']]
    for u in incomplete:
        lines.append(f"- {u['id']}：缺失{len(u['missing'])}，额外{len(u['unexpected'])}，技术错误{len(u['technical_errors'])}，回执完成={u['source_completed']}。")
    if not incomplete:
        lines.append('记录中的执行单元均完整。')
    lines += ['', '## 后续缺口', '',
              '真实信号接入、预算比较程序、计划执行反馈、独立更新族测试、短程探测和正式接受规则留到开题后。', '']
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--study', default='experiments/opening-20261011/study.json')
    parser.add_argument('--output', required=True, help='New directory; existing results are never overwritten')
    args = parser.parse_args()
    report = build(args.study)
    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=False)
    write_json_exclusive(out / 'coverage.json', report)
    (out / 'RESULTS.md').write_text(markdown(report), encoding='utf-8')
    print(json.dumps({'output': str(out), 'source_files_verified': report['source_files_verified'],
                      'matrix_status_counts': report['matrix_status_counts'], 'decision': report['decision']}))


if __name__ == '__main__':
    main()
