"""Verify a frozen harder-task comparison; retain losses and repairs separately."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
from confirmation_contract import paired_counts,stable_against_reference
from report_task_screen import inspect


def validate_evidence(state, phases):
    if state.get('completed') is not True or state.get('stage')!='complete':
        raise ValueError('Session incomplete')
    expected={'profile-serial','profile-serial-repeat','profile-2','profile-4','repeat-1','repeat-2'}
    if state['confirmation_accessed']:expected.add('confirmation')
    if phases.keys()!=expected:raise ValueError('Missing or unexpected phase')
    expected_formal=120 if state['confirmation_accessed'] else 80
    if state['formal_rollouts']!=expected_formal:raise ValueError('Formal count mismatch')
    repeats={r['round']:r for r in state['repeat_results']}
    if len(state['repeat_results'])!=2 or repeats.keys()!={1,2}:raise ValueError('Incomplete repeat rounds')
    if state['confirmation_accessed'] and not all(c['stable'] for r in repeats.values() for c in r['stability'].values()):
        raise ValueError('Unstable repeats cannot unlock confirmation')
    for name,phase in phases.items():
        jobs={j['id']:j for j in phase['jobs']}
        if len(jobs)!=len(phase['jobs']):raise ValueError('Duplicate jobs')
        results={r['job']:r for r in phase['results']}
        if len(results)!=len(phase['results']) or jobs.keys()!=results.keys():raise ValueError('Missing/duplicate job results')
        grouped={p:[] for p in ('parent','child')}
        for job_id,job in jobs.items():
            rows=results[job_id]['rows'];policy=job['policy']
            if [r['initial_state_id'] for r in rows]!=job['indices']:raise ValueError('Job coverage mismatch')
            for row in rows:
                if (row['phase']!=name or row['task']!=state['execution']['task'] or
                    row['policy_sha256']!=state['identities'][policy]['sha256'] or
                    row['execution_config_sha256']!=state['execution']['sha256'] or row['status']=='error'):
                    raise ValueError('Row identity/error mismatch')
            grouped[policy].extend(rows)
        indices=state['profile_indices'] if name.startswith('profile') else list(range(30,50) if name=='confirmation' else range(10,30))
        if any(sorted(r['initial_state_id'] for r in rows)!=indices for rows in grouped.values()):
            raise ValueError('Phase case coverage mismatch')
        counts=paired_counts(grouped['parent'],grouped['child'])
        if counts!=phase['counts']:raise ValueError('Phase counts differ from raw rows')
        if name.startswith('repeat-'):
            round_id=int(name.split('-')[1])
            if counts!=repeats[round_id]['counts'] or any(r['repeat_id']!=round_id for rows in grouped.values() for r in rows):
                raise ValueError('Repeat summary mismatch')
        if name=='confirmation' and counts!=state['confirmation']['counts']:
            raise ValueError('Confirmation summary mismatch')

def policy_rows(phase):
    jobs={j['id']:j for j in phase['jobs']}
    return {p:[r for result in phase['results'] if jobs[result['job']]['policy']==p for r in result['rows']] for p in ('parent','child')}


def report(folder):
    folder=Path(folder);state=json.loads((folder/'session.json').read_text())
    phases={p.stem:json.loads(p.read_text()) for p in (folder/'phases').glob('*.json')}
    validate_evidence(state,phases)
    screen=folder.parent/'task-screen-20261011'
    parent_report=inspect(screen,json.loads((screen/'design.json').read_text()))
    selection=screen/'selection.json'
    if hashlib.sha256(selection.read_bytes()).hexdigest()!=state['execution']['parent_screen_selection_sha256']:
        raise ValueError('Parent-only frozen selection changed')
    if parent_report['session']['execution']['sha256']!=state['execution']['parent_screen_execution_sha256']:
        raise ValueError('Parent screen execution changed')
    parent_phase=json.loads((screen/'phases/characterise-1.json').read_text())
    reference=[row for r in parent_phase['results'] for row in r['rows'] if row['task']==state['execution']['task']]
    first=policy_rows(phases['repeat-1']);second=policy_rows(phases['repeat-2'])
    recomputed=[{'parent':stable_against_reference(first['parent'],reference),
                 'child':{'stable':True,'changed_initial_states':[],'compared_cases':0,'baseline_established_this_round':True}},
                {'parent':stable_against_reference(second['parent'],reference),'child':stable_against_reference(second['child'],first['child'])}]
    for row,expected in zip(state['repeat_results'],recomputed):
        if row['stability']!=expected:raise ValueError('Stability receipt differs from raw cases')
    episode_count=0;measurements=[]
    for name,phase in sorted(phases.items()):
        grouped=policy_rows(phase);a={r['initial_state_id']:r for r in grouped['parent']};b={r['initial_state_id']:r for r in grouped['child']}
        for rows in grouped.values():
            for row in rows:
                for field in ('trace','diagnostic_inputs'):
                    if field not in row:
                        if field=='trace':raise ValueError('Action trace missing')
                        continue
                    path=Path(row[field]).resolve()
                    if not path.is_relative_to(folder.resolve()) or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=row[field+'_sha256']:
                        raise ValueError('Action trace missing or modified')
        count=len(a)+len(b);episode_count+=count
        measurements.append({'phase':name,'episodes':count,'counts':phase['counts'],'wall_seconds':phase['wall_seconds'],
                             'lost_initial_states':[i for i in sorted(a) if a[i]['success'] and not b[i]['success']],
                             'repaired_initial_states':[i for i in sorted(a) if not a[i]['success'] and b[i]['success']]})
    if episode_count!=state['formal_rollouts']+24:raise ValueError('Calibration/total episode count mismatch')
    result={'session':state,'phase_measurements':measurements,'verified_episode_records':episode_count,
            'comparison_wall_seconds':(datetime.fromisoformat(state['finished_at_utc'])-datetime.fromisoformat(state['started_at_utc'])).total_seconds(),
            'parent_screen_rollouts':parent_report['verified_rollouts'],'parent_screen_wall_seconds':parent_report['wall_seconds'],
            'decision':'UNDECIDED','method_comparison_performed':False,
            'cost_scope':'Both execution sessions include checks/loading/calibration; development and waiting between sessions are not included in these wall times'}
    lines=['# 冻结较难任务上的父子比较','',
           '任务：打开上层抽屉并把碗放进去。父模型独立筛选后冻结，使用此前预选的50%回放、500步候选，没有新增训练或按子模型结果换任务。','',
           '| 阶段 | 父成功 | 子成功 | 成功丢失 / 失败修复 | 墙钟秒 |','|---|---:|---:|---:|---:|']
    for row in measurements:
        c=row['counts'];n=c['valid_pairs']
        lines.append(f"| {row['phase']} | {c['parent_successes']}/{n} | {c['child_successes']}/{n} | {c['n10']} / {c['n01']} | {row['wall_seconds']:.2f} |")
    lines.extend(['','两轮父模型均与冻结筛选参考逐例比较。子模型第一轮建立参考，第二轮才检验复现。同初态重复不作为新增独立样本。',''])
    if state['confirmation_accessed']:
        c=state['confirmation']['counts']
        lines.append(f"未用于本次任务筛选的新池：父{c['parent_successes']}/20，子{c['child_successes']}/20，成功率净变化 {-100*c['observed_net_drop']:+.1f} 个百分点。")
        if c['observed_net_drop']<=0:lines.append('更有压力的任务没有在这个确认池上暴露净下降。任务更难不保证父子差异更大，保留全部失败和修复。')
        else:lines.append('这个固定池出现同方向下降，仍只有一个更新谱系和20个初态，不能宣称总体下降超过10个百分点或方法有效。')
    else:lines.append('执行重复不稳定，确认池保持封存；先检查稳定性，不用新池补救开发结果。')
    lines.extend(['','## 执行范围与成本','',f"父筛选 {result['parent_screen_rollouts']} 次，比较 {episode_count} 次。技术错误0；比较正式{state['formal_rollouts']}次、校准24次。",'',
                  f"父筛选会话 {result['parent_screen_wall_seconds']:.2f} 秒，比较会话 {result['comparison_wall_seconds']:.2f} 秒。均包含校验、加载及校准；会话之间的开发和等待不计入这两个数，不能将它们当作完整租机账单。",'',
                  '任务难度与更新敏感性分别报告。受控扰动只有经审计的元数据清单，尚未执行。方法效果仍需多个谱系及相同全成本基线比较。'])
    (folder/'report.json').write_text(json.dumps(result,indent=2,allow_nan=False))
    (folder/'RESULTS.md').write_text('\n'.join(lines)+'\n')
    return {'verified_episode_records':episode_count,'formal_rollouts':state['formal_rollouts'],'confirmation':state.get('confirmation'),'selected_mode':state['selected_mode']}


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('folder');a=p.parse_args();print(json.dumps(report(a.folder)))


if __name__=='__main__':main()
