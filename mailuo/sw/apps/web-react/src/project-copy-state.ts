import {sameValue} from '../../../packages/workspace-commands/src/value-equality.ts';

type Contents=Readonly<Record<string,unknown>>;
export type ProjectCopyState={name:string;status:'current'|'changed'|'pending'};

/** The exported document contains the workspace, not its undo stack. A redo may
 * restore the exact export at a later service revision. Compare immutable
 * snapshots once per change, never once per animation or editor render. */
export function trackProjectCopy(name:string,exported:Contents){
  let last=exported,current=true;
  return (workspace:Contents,pending:boolean):ProjectCopyState=>{
    if(pending)return {name,status:'pending'};
    if(workspace!==last){
      current=sameValue(exported,workspace);
      last=workspace;
    }
    return {name,status:current?'current':'changed'};
  };
}

export function projectTransferLabel(copy:ProjectCopyState|undefined,hasSource:boolean){
  if(copy?.status==='pending')return '修改待确认';
  if(copy?.status==='changed')return '副本请求后有改动';
  if(copy?.status==='current')return hasSource?'已请求副本 · 原文件未写回':'已请求当前副本';
  return '项目修改尚未保存';
}
