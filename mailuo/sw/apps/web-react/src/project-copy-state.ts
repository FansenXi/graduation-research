import {sameValue} from '../../../packages/workspace-commands/src/value-equality.ts';

type Contents=Readonly<Record<string,unknown>>;
export type ProjectCopyState={name:string;status:'current'|'changed'|'pending';visibilityOnly?:true};
export type FileWriteIssue='changed'|'missing'|'unknown';

type Change='same'|'visibility'|'other';
type Compare=(a:unknown,b:unknown)=>Change;
const record=(value:unknown):value is Contents=>!!value&&typeof value==='object'&&!Array.isArray(value);

// The only special path is views[].authoredDisplay.layers[].visible.
// Compare every sibling (including extensions) normally in the same pass.
function field(name:string,compare:Compare):Compare{
  return (a,b)=>{
    if(a===b)return 'same';
    if(!record(a)||!record(b))return 'other';
    const keys=Object.keys(a);
    if(keys.length!==Object.keys(b).length)return 'other';
    let result:Change='same';
    for(const key of keys){
      if(!Object.hasOwn(b,key))return 'other';
      if(key===name)result=compare(a[key],b[key]);
      else if(!sameValue(a[key],b[key]))return 'other';
      if(result==='other')break;
    }
    return result;
  };
}
function rows(compare:Compare):Compare{
  return (a,b)=>{
    if(a===b)return 'same';
    if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return 'other';
    let result:Change='same';
    for(let i=0;i<a.length;i++){
      const change=compare(a[i],b[i]);
      if(change==='other')return change;
      if(change==='visibility')result=change;
    }
    return result;
  };
}
const layerChange=field('visible',(a,b)=>a===b?'same':
  typeof a==='boolean'&&typeof b==='boolean'?'visibility':'other');
const viewChange=field('authoredDisplay',field('layers',rows(layerChange)));
const workspaceChange=field('views',rows(viewChange));

/** Undo can restore file contents at a later revision. The source and last
 * download have independent baselines. Compare each immutable snapshot once. */
export function trackFileChanges(exported:Contents){
  let last=exported,current:Change='same';
  return (workspace:Contents):Change=>{
    if(workspace!==last){
      current=workspaceChange(exported,workspace);
      last=workspace;
    }
    return current;
  };
}

export function trackFileContents(exported:Contents){
  const changes=trackFileChanges(exported);
  return (workspace:Contents)=>changes(workspace)==='same';
}

export function trackProjectCopy(name:string,exported:Contents){
  const changes=trackFileChanges(exported);
  return (workspace:Contents,pending:boolean,renamed=false):ProjectCopyState=>{
    if(pending)return {name,status:'pending'};
    const change=renamed?'other':changes(workspace);
    return {name,status:change==='same'?'current':'changed',...(change==='visibility'?{visibilityOnly:true}:{})};
  };
}

export const visibilityWriteback='仅图层显隐未写回';
export function copyChangeLabel(copy:ProjectCopyState){
  return copy.visibilityOnly?'仅图层显隐有改动':'请求下载后有改动';
}

export function projectSaveAction(binding:{canSave:boolean}|undefined):'write'|'download'{
  return binding?.canSave?'write':'download';
}

export function projectTransferLabel(copy:ProjectCopyState|undefined,hasSource:boolean|'detached',issue?:FileWriteIssue,sourceDirty=true,visibilityOnly=false,canSave=true){
  if(copy?.status==='pending')return '修改待确认';
  if(issue){
    const source=issue==='unknown'?'写回结果待核对':issue==='missing'?'找不到原文件':'原文件已变更';
    const status=copy?.status==='current'?'已请求副本 · '+source:copy?.status==='changed'?'副本后有改动 · '+source:source;
    return canSave?status:status+' · 可下载副本';
  }
  if(hasSource==='detached'){
    const local=copy?.status==='current'?'已请求副本':copy?.status==='changed'?'副本请求后有改动':'已存本机';
    return local+' · 原文件未连接'+(canSave?'':' · 可下载副本');
  }
  if(copy?.status==='changed'){
    const status=copy.visibilityOnly?'已存本机 · 仅图层显隐与副本不同':'已存本机 · 副本请求后有改动';
    return canSave?status:status+' · 可下载副本';
  }
  if(!canSave){
    const source=hasSource?(sourceDirty?(visibilityOnly?' · 仅图层显隐与原文件不同':' · 与原文件不同'):' · 与原文件内容相同'):'';
    return (copy?.status==='current'?'已请求副本':'已存本机')+source+' · 可下载副本';
  }
  const source=sourceDirty?(visibilityOnly?visibilityWriteback:'原文件未写回'):'与原文件内容相同';
  if(copy?.status==='current')return hasSource?'已存本机 · 已请求副本 · '+source:'已存本机 · 已请求当前副本';
  return hasSource?'已存本机 · '+source:'已存本机 · 可从首页继续';
}
