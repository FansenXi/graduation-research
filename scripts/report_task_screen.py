"""Verify raw parent-only phase evidence before describing task difficulty."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
from task_screen_contract import validate_design,summarise,shortlist,freeze_selection


def digest(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def inspect(folder,design):
    folder=Path(folder);d=validate_design(design);s=json.loads((folder/'session.json').read_text())
    if not s.get('completed') or s['stage']!='complete' or s['child_evaluated'] or s['training_performed'] or s['confirmation_accessed']:
        raise ValueError('Incomplete or out-of-scope session')
    if s['identity']['sha256']!=d['parent_sha256']:raise ValueError('Parent identity mismatch')
    if digest({k:v for k,v in s['execution'].items() if k!='sha256'})!=s['execution']['sha256']:
        raise ValueError('Execution receipt hash mismatch')
    phases={p.stem:json.loads(p.read_text()) for p in (folder/'phases').glob('*.json')}
    def rows_for(name,cases):
        phase=phases[name];jobs={j['id']:j for j in phase['jobs']};results={r['job']:r for r in phase['results']}
        if len(jobs)!=len(phase['jobs']) or len(results)!=len(phase['results']) or jobs.keys()!=results.keys():
            raise ValueError('Incomplete/duplicate job results')
        rows=[]
        for job_id,job in jobs.items():
            rr=results[job_id]['rows']
            if [(r['task'],r['initial_state_id']) for r in rr]!=[(c['task'],c['initial_state_id']) for c in job['cases']]:
                raise ValueError('Job case coverage mismatch')
            rows.extend(rr)
        keys=[(r['task'],r['initial_state_id']) for r in rows]
        if len(keys)!=len(set(keys)) or set(keys)!={(c['task'],c['initial_state_id']) for c in cases}:
            raise ValueError('Phase coverage mismatch')
        for row in rows:
            seed=int(digest([s['execution']['config']['seed'],row['task'],row['initial_state_id']])[:8],16)%(2**31)
            if row['phase']!=name or row['policy_sha256']!=d['parent_sha256'] or row['execution_config_sha256']!=s['execution']['sha256'] or row['seed']!=seed:
                raise ValueError('Raw episode identity mismatch')
            if row['status'] not in ('success','failure') or row['success'] is not (row['status']=='success'):
                raise ValueError('Technical error/inconsistent result cannot claim complete')
            for field in ('trace','diagnostic_inputs'):
                if field not in row:
                    if field=='trace':raise ValueError('Raw action trace missing')
                    continue
                path=Path(row[field]).resolve()
                if not path.is_relative_to(folder.resolve()) or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=row[field+'_sha256']:
                    raise ValueError('Episode artifact missing or changed')
        return rows
    for name in ('profile-serial','profile-serial-repeat','profile-2','profile-4'):rows_for(name,d['profile_cases'])
    names=[t['task'] for t in d['tasks']]
    screen_cases=[{'task':t,'initial_state_id':i} for t in names for i in range(*d['screen_indices'])]
    screen=rows_for('screen',screen_cases)
    summary=summarise(screen,d,names,range(*d['screen_indices']),'screen');candidates=shortlist(d,summary)
    stored=json.loads((folder/'screen-summary.json').read_text())
    if stored['tasks']!=summary or stored['shortlist']!=candidates:raise ValueError('Screen summary differs from raw episodes')
    rounds=[];expected={'profile-serial','profile-serial-repeat','profile-2','profile-4','screen'}
    if candidates:
        cases=[{'task':t['task'],'initial_state_id':i} for t in candidates for i in range(*d['characterise_indices'])]
        for n in (1,2):
            name=f'characterise-{n}';expected.add(name);rounds.append(rows_for(name,cases))
    if phases.keys()!=expected:raise ValueError('Missing/unexpected phases')
    actual=sum(len(result['rows']) for phase in phases.values() for result in phase['results'])
    if actual!=s['rollouts_completed'] or actual>172:raise ValueError('Rollout count mismatch')
    frozen=freeze_selection(d,candidates,rounds);stored=json.loads((folder/'selection.json').read_text())
    if any(stored.get(k)!=v for k,v in frozen.items()) or stored['selected_tasks']!=s['selected_tasks'] or stored['status']!=s['selection_status']:
        raise ValueError('Selection differs from raw parent evidence')
    if stored['execution_sha256']!=s['execution']['sha256'] or stored['parent_sha256']!=d['parent_sha256'] or stored['design_sha256']!=digest_bytes(folder,design):
        raise ValueError('Selection identity mismatch')
    return {'session':s,'screen':summary,'selection':stored,'verified_rollouts':actual,
            'verified_technical_errors':0,'wall_seconds':(datetime.fromisoformat(s['finished_at_utc'])-datetime.fromisoformat(s['started_at_utc'])).total_seconds(),
            'phase_wall_seconds':{name:phase['wall_seconds'] for name,phase in phases.items()},
            'scope':'Parent-only fixed-pool task screening; no child difference or method superiority result'}


def digest_bytes(folder,design):
    # The design is read through the exact saved file by main; canonical dict hashes are not file hashes.
    expected=folder/'design.json'
    if not expected.is_file():raise ValueError('Saved design file missing')
    if json.loads(expected.read_text())!=design:raise ValueError('Saved design content mismatch')
    return hashlib.sha256(expected.read_bytes()).hexdigest()


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('folder');p.add_argument('--design',required=True)
    args=p.parse_args();folder=Path(args.folder);design=json.loads(Path(args.design).read_text())
    raw=Path(args.design).read_bytes();saved=folder/'design.json'
    if saved.exists() and saved.read_bytes()!=raw:raise ValueError('Cannot overwrite a different saved design')
    if not saved.exists():saved.write_bytes(raw)
    report=inspect(folder,design)
    (folder/'report.json').write_text(json.dumps(report,indent=2,allow_nan=False))
    lines=['# 父模型任务筛选结果','',f"完成 {report['verified_rollouts']} 次执行，技术错误0，未训练或评测子模型。确认池未启用。",'',
           '| 任务 | 角色 | 开发池成功 | 成功执行步数中位数 |','|---|---|---:|---:|']
    roles={t['task']:t['role'] for t in design['tasks']}
    for task,stats in report['screen'].items():lines.append(f"| {task} | {roles[task]} | {stats['successes']}/{stats['cases']} | {stats['median_success_steps']} |")
    selected=report['selection']['selected_tasks']
    lines.extend(['','## 冻结结果','',report['selection']['status']])
    if selected:
        for t in selected:lines.append(f"- {t['task']}：{t['mechanism']}，两轮开发初态结果稳定。")
    else:lines.extend(['','本轮没有找到满足预定难度与稳定性条件的名义任务，不强制挑选任务或扩大试验。下一阶段校准受控布局/机器人初态变体，并保留独立确认变体。'])
    lines.extend(['','## 运行与解释','',f"总墙钟 {report['wall_seconds']:.2f} 秒，包含入口/出口身份校验、加载、校准和诊断写盘。正式运行 {report['session']['selected_mode']} 进程。",'',
                  '10个开发初态只用于初筛，60%–90%为工程筛选区间；同初态两轮重复分别统计，不视作新增独立初态。父模型公开训练可能接触过这些任务。', '',
                  '没有比较子模型，不能报告更新导致的差异或验证方法有效。查询帧支持人工诊断，不等于每步录像或已实现的子目标/抓取重试指标。'])
    (folder/'RESULTS.md').write_text('\n'.join(lines)+'\n')
    print(json.dumps({'verified_rollouts':report['verified_rollouts'],'selection_status':report['selection']['status'],'selected_tasks':selected,'wall_seconds':report['wall_seconds']}))


if __name__=='__main__':main()
