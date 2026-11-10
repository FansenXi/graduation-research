"""Maintain a single structured task ledger and its readable checklist."""
from __future__ import annotations
import argparse
from datetime import datetime, timezone, timedelta
import json
import os
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
LABELS={'todo':'待开始','running':'执行中','done':'完成','blocked':'受阻','deferred':'推迟'}


def now():
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds')


def render(data, from_dir=None):
    from_dir=from_dir or ROOT/'progress'
    required=[t for t in data['tasks'] if t.get('required',True)]
    complete=sum(t['status']=='done' for t in required)
    lines=['# 任务清单','',f"更新时间：{data['updated_at']}。必需任务完成 {complete}/{len(required)}。",'',
           '状态与证据以 `tasks.json` 为主记录。本表由 `tools/progress.py` 生成。','']
    for task in data['tasks']:
        check='x' if task['status']=='done' else ' '
        optional='（条件触发）' if not task.get('required',True) else ''
        acceptance=task['acceptance']
        if isinstance(acceptance,list):acceptance='；'.join(acceptance)
        lines += [f"- [{check}] **{task['id']} {task['title']}{optional}**：{LABELS[task['status']]}",
                  f"  - 验收：{acceptance}",f"  - 当前：{task.get('note','待按验收项推进')}"]
        if task.get('owner'):
            owner = '主线程' if task['owner']=='root' else f"`{task['owner']}`"
            batch = f"，批次 `{Path(task['batch']).name}`" if task.get('batch') else ''
            lines.append(f'  - 负责：{owner}{batch}')
        if task.get('evidence'):
            lines.append('  - 证据：'+'，'.join(f'[{Path(p).name}]({Path(os.path.relpath(ROOT/p,from_dir)).as_posix()})' for p in task['evidence']))
        if task.get('next_action'):
            lines.append('  - 下一步：'+task['next_action'])
        lines.append('')
    return '\n'.join(lines).rstrip()+'\n'


def save(data, path=None):
    path=path or ROOT/'progress/tasks.json'
    if 'completed' in data:data['completed']=sum(t['status']=='done' for t in data['tasks'])
    if 'total' in data:data['total']=len(data['tasks'])
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n','utf-8')
    temp.replace(path)
    (path.parent/'任务清单.md').write_text(render(data,path.parent),'utf-8')
    state_path=ROOT/'progress/goal_state.json'
    if path.resolve()==(ROOT/'progress/tasks.json').resolve() and state_path.is_file():
        state=json.loads(state_path.read_text('utf-8'))
        required=[t for t in data['tasks'] if t.get('required',True)]
        state.update(updated_at=data['updated_at'],required_done=sum(t['status']=='done' for t in required),
                     required_total=len(required))
        temp=state_path.with_suffix('.tmp')
        temp.write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n','utf-8')
        temp.replace(state_path)


def validate(data):
    tasks={t['id']:t for t in data['tasks']}
    if len(tasks)!=len(data['tasks']):
        raise ValueError('Task identifiers must be unique')
    for task in data['tasks']:
        if task['status'] not in LABELS:
            raise ValueError('Unknown task status: '+task['id'])
        for dep in task.get('dependencies',[]):
            if dep not in tasks or dep==task['id']:
                raise ValueError('Invalid task dependency: '+task['id'])
        if task['status']=='done':
            if not task.get('evidence'):
                raise ValueError('Completed task has missing evidence: '+task['id'])
            if any(tasks[dep]['status']!='done' for dep in task.get('dependencies',[])):
                raise ValueError('Completed task has unfinished dependencies: '+task['id'])
        for rel in task.get('evidence',[]):
            target=(ROOT/rel).resolve()
            if not target.is_relative_to(ROOT.resolve()) or not target.is_file():
                raise ValueError('Evidence must be a readable project file: '+rel)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('command',choices=['render','set','check'])
    parser.add_argument('task',nargs='?')
    parser.add_argument('status',nargs='?',choices=list(LABELS))
    parser.add_argument('--note')
    parser.add_argument('--next-action')
    parser.add_argument('--evidence',action='append',default=[])
    parser.add_argument('--ledger',default='progress/tasks.json',help='Project-relative task ledger')
    args=parser.parse_args()
    ledger=(ROOT/args.ledger).resolve()
    if not ledger.is_relative_to(ROOT.resolve()):
        raise ValueError('Task ledger must stay inside the project')
    data=json.loads(ledger.read_text('utf-8'))
    if args.command=='set':
        if args.task is None or args.status is None or not args.note:
            parser.error('set requires task, status and --note')
        task=next((t for t in data['tasks'] if t['id']==args.task),None)
        if task is None:
            parser.error('Unknown task: '+args.task)
        evidence=args.evidence or task.get('evidence',[])
        if args.status=='done' and not evidence:
            raise ValueError('Completed tasks require evidence')
        for rel in evidence:
            target=(ROOT/rel).resolve()
            if not target.is_relative_to(ROOT.resolve()) or not target.is_file():
                raise ValueError('Evidence must be a readable project file: '+rel)
        old=task['status']
        task.update(status=args.status,note=args.note,evidence=evidence,updated_at=now())
        if args.next_action is not None:
            task['next_action']=args.next_action
        data['updated_at']=now()
        validate(data)
        with (ledger.parent/'events.jsonl').open('a',encoding='utf-8') as log:
            log.write(json.dumps({'at':data['updated_at'],'task':task['id'],'from':old,
                'to':task['status'],'note':task['note'],'evidence':evidence},ensure_ascii=False)+'\n')
    validate(data)
    if args.command!='check':
        save(data,ledger)
    print(json.dumps({'tasks':len(data['tasks']),'done':sum(t['status']=='done' for t in data['tasks']),
        'checked':True},ensure_ascii=False))


if __name__=='__main__':
    main()
