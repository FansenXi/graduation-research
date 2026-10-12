"""Describe repeatability and confirmation separately; never pool repeated states."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import statistics
from confirmation_contract import paired_counts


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
        indices=[14,20,29] if name.startswith('profile') else list(range(30,50) if name=='confirmation' else range(10,30))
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


def report(folder):
    folder=Path(folder);state=json.loads((folder/'session.json').read_text())
    phases={p.stem:json.loads(p.read_text()) for p in (folder/'phases').glob('*.json')}
    validate_evidence(state,phases)
    rows=[]
    for name,phase in sorted(phases.items()):
        flat=[r for result in phase['results'] for r in result['rows']]
        rows.append({'phase':name,'episodes':len(flat),'wall_seconds':phase['wall_seconds'],
                     'counts':phase['counts'],'technical_errors':sum(r['status']=='error' for r in flat),
                     'sum_reset_seconds':sum(r['reset_seconds'] for r in flat),
                     'sum_inference_seconds':sum(r['inference_seconds'] for r in flat),
                     'sum_environment_seconds':sum(r['environment_seconds'] for r in flat),
                     'sum_worker_cpu_seconds':sum(r['cpu_seconds'] for r in phase['results'])})
    telemetry=[]
    for line in (folder/'gpu-telemetry.csv').read_text().splitlines():
        try:
            fields=line.split(',');telemetry.append((float(fields[1].strip().split()[0]),float(fields[2].strip().split()[0])))
        except (ValueError,IndexError):continue
    baseline=next(p['wall_seconds'] for p in state['profiles'] if p['mode']==1)
    chosen=next(p for p in state['profiles'] if p['mode']==state['selected_mode'])
    result={'session':state,'phase_measurements':rows,
            'total_session_wall_seconds':(datetime.fromisoformat(state['finished_at_utc'])-datetime.fromisoformat(state['started_at_utc'])).total_seconds(),
            'selected_calibration_speedup':baseline/chosen['wall_seconds'],
            'gpu_after_model_loading':{'samples':len(telemetry),'mean_utilisation_percent':statistics.mean(x[0] for x in telemetry) if telemetry else None,
                'median_utilisation_percent':statistics.median(x[0] for x in telemetry) if telemetry else None,
                'peak_used_mib':max((x[1] for x in telemetry),default=None)},
            'decision':'UNDECIDED','method_comparison_performed':False,
            'limitations':['Repeated executions are the same initial states and seeds; they are not new independent samples.',
                           'One parent, one selected update lineage and one task; no update-population generalisation.',
                           'Initial-state holdout separates local development only, not parent pretraining.',
                           'Calibration speedup is a small warm-model measurement; total cost includes loading and calibration.',
                           'No finite-probe versus full-rollout budget comparison has been performed.']}
    (folder/'report.json').write_text(json.dumps(result,indent=2,allow_nan=False))
    lines=['# 局部退化复核结果','',f"正式执行 {state['formal_rollouts']} 次，校准执行 {sum(r['episodes'] for r in rows if r['phase'].startswith('profile'))} 次。没有新增训练。",'',
           '| 阶段 | 父模型成功 | 子模型成功 | 成功丢失 / 失败修复 | 技术错误 | 墙钟秒 |',
           '|---|---:|---:|---:|---:|---:|']
    for r in rows:
        c=r['counts'];n=c['valid_pairs']
        lines.append(f"| {r['phase']} | {c['parent_successes']}/{n} | {c['child_successes']}/{n} | {c['n10']} / {c['n01']} | {r['technical_errors']} | {r['wall_seconds']:.2f} |")
    lines.extend(['','## 重复稳定性',''])
    for repeat in state['repeat_results']:
        for policy,check in repeat['stability'].items():
            lines.append(f"- 第 {repeat['round']} 轮 {policy}：变化初态 {check['changed_initial_states']}，检查 {check['compared_cases']} 个。")
    if not state['confirmation_accessed']:
        lines.extend(['','确认池没有启用。旧池存在不稳定结果，先检查重复性，保留新初态用于后续确认。'])
    else:
        c=state['confirmation']['counts']
        lines.extend(['',f"新初态父模型 {c['parent_successes']}/20，子模型 {c['child_successes']}/20，固定池成功率净变化 {-100*c['observed_net_drop']:+.1f} 个百分点。这个点估计不构成总体退化或部署接受的统计保证。"])
        if c['observed_net_drop']<=0:
            lines.extend(['','确认池没有重现探索池的净下降。当前证据支持特定初态上的稳定成功丢失，并显示不同初态池的影响方向可能相反；不能把探索池的15个百分点下降推广为任务整体的稳定退化。保留全部失败与修复，不追加筛选有利初态。'])
    lines.extend(['','## 运行效率','',f"正式模式：{state['selected_mode']} 进程。选中模式的小组校准加速比 {result['selected_calibration_speedup']:.3f}。",'',
                  f"本次会话总墙钟 {result['total_session_wall_seconds']:.2f} 秒，包含入口/出口文件校验、模型加载及校准。",'',
                  '各执行的 reset / inference / environment 时间相加会包含并发重叠，不能当成会话墙钟时间。完整时延与遥测在 report.json 和 gpu-telemetry.csv。', '',
                  '串行重复或并行轨迹不一致时，不放宽数值阈值来宣称加速成立。', '',
                  '## 对研究问题的意义','',
                  '这轮仅检查已选候选的重复性与保留初态上的局部表现。它能决定是否继续构造局部退化案例，还不能证明有限闭环探测或预算分配方法有效。方法验证仍需冻结多个更新谱系、局部条件及评测预算，并与相同总成本的随机或固定分配基线比较。'])
    (folder/'RESULTS.md').write_text('\n'.join(lines)+'\n')
    return {'formal_rollouts':state['formal_rollouts'],'confirmation_accessed':state['confirmation_accessed'],'selected_mode':state['selected_mode'],'total_session_wall_seconds':result['total_session_wall_seconds']}


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('folder');a=p.parse_args();print(json.dumps(report(a.folder)))


if __name__=='__main__':main()
