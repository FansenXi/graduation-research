/** A restore preview is never valid after another tab changes the workspace. */
export class ContextRestoreConflict extends Error {
  constructor(){super('项目已发生变化，请刷新项目后重新预览。');this.name='ContextRestoreConflict';}
}

export function isContextRestoreConflict(error:unknown):boolean{
  if(!(error instanceof Error))return false;
  return error instanceof ContextRestoreConflict||
    error.message==='history preview is stale: revision or baseline changed'||
    error.message==='工作区已变化，请重新预览'||
    error.message==='工作区或恢复选择已变化，请重新预览。'||
    error.message==='本地工作区或操作历史已被其他标签页修改';
}
