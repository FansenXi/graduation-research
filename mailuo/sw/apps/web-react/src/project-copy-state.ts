import {sameValue} from '../../../packages/workspace-commands/src/value-equality.ts';

type Contents=Readonly<Record<string,unknown>>;
export type ProjectCopyState={name:string;status:'current'|'changed'|'pending'};
export type FileWriteIssue='changed'|'missing'|'unknown';

/** Files contain workspace data, not service revisions. Both the loaded file
 * and a download can match again after undo. Cache against immutable snapshots
 * so camera moves and renders do not compare the whole project. */
export function trackFileContents(exported:Contents){
  let last=exported,current=true;
  return (workspace:Contents):boolean=>{
    if(workspace!==last){
      current=workspace===exported||sameValue(exported,workspace);
      last=workspace;
    }
    return current;
  };
}

export function trackProjectCopy(name:string,exported:Contents){
  const matches=trackFileContents(exported);
  return (workspace:Contents,pending:boolean):ProjectCopyState=>({
    name,status:pending?'pending':matches(workspace)?'current':'changed',
  });
}

export function projectTransferLabel(copy:ProjectCopyState|undefined,hasSource:boolean|'detached',issue?:FileWriteIssue,sourceDirty=true){
  if(copy?.status==='pending')return '修改待确认';
  if(issue){
    const source=issue==='unknown'?'写回结果待核对':issue==='missing'?'找不到原文件':'原文件已变更';
    return copy?.status==='current'?'已请求副本 · '+source:copy?.status==='changed'?'副本后有改动 · '+source:source;
  }
  if(hasSource==='detached'){
    const local=copy?.status==='current'?'已请求副本':copy?.status==='changed'?'副本请求后有改动':'已存本机';
    return local+' · 原文件未连接';
  }
  if(copy?.status==='changed')return '已存本机 · 副本请求后有改动';
  if(copy?.status==='current')return hasSource?(sourceDirty?'已存本机 · 已请求副本 · 原文件未写回':'已存本机 · 已请求副本 · 原文件已同步'):'已存本机 · 已请求当前副本';
  return hasSource?(sourceDirty?'已存本机 · 原文件未写回':'已存本机 · 原文件已同步'):'已存本机 · 可从首页继续';
}
