import type {AuthoredDisplayConfig,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,checkAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {sameValue} from './value-equality.js';

type Json=Record<string,any>;
export interface BindingChange {viewId:string;displayId:string;branchId:string;relationId:string;participantId:string;nodeDisplayId:string;
  participantChanged:boolean;displayChanged:boolean;relationChanged:boolean;}
/** Borrow the checked display only during synchronous structural analysis.
 * No config, display or branch object is stored on the returned plan. */
export function structuralDisplay(view:ViewDefinition):AuthoredDisplayConfig|undefined{
  if(!Object.hasOwn(view,AUTHORED_DISPLAY_KEY))return;
  const value=view[AUTHORED_DISPLAY_KEY];
  return checkAuthoredDisplay(value)?value:undefined;
}
/** Find unknown metadata which may describe a binding whose branch identity survives.
 * Known text, typed fields, archives and other identity domains are classified by
 * the same workspace scanner used for deletions. */
export function analyzeRetainedBindings(before:Json,candidate:Json,viewId:string):{changes:BindingChange[];blockers:string[]}{
  const oldView=(before.views as ViewDefinition[]).find(v=>v.id===viewId),newView=(candidate.views as ViewDefinition[]).find(v=>v.id===viewId);
  if(!oldView||!newView)return {changes:[],blockers:[]};
  const old=structuralDisplay(oldView),next=structuralDisplay(newView);
  if(!old||!next)return {changes:[],blockers:[]};
  return compareDisplayBindings(before,candidate,newView,old,next);
}

/** Both display configurations have already been checked for this view. */
export function compareDisplayBindings(before:Json,candidate:Json,newView:ViewDefinition,
  old:AuthoredDisplayConfig,next:AuthoredDisplayConfig):{changes:BindingChange[];blockers:string[]}{
  const viewId=newView.id;
  const changes:BindingChange[]=[];
  for(const display of old.relationDisplays){
    const target=next.relationDisplays.find(item=>item.id===display.id);if(!target)continue;
    for(const branch of display.branches){
      const newBranch=target.branches.find(item=>item.id===branch.id);if(!newBranch)continue;
      if(display.relationId!==target.relationId||branch.role!==newBranch.role||branch.participantId!==newBranch.participantId||branch.nodeDisplayId!==newBranch.nodeDisplayId)
        changes.push({viewId,displayId:display.id,branchId:branch.id,relationId:display.relationId,participantId:branch.participantId,nodeDisplayId:branch.nodeDisplayId,
          participantChanged:branch.participantId!==newBranch.participantId,displayChanged:branch.nodeDisplayId!==newBranch.nodeDisplayId,relationChanged:display.relationId!==target.relationId});
    }
  }
  const blockers=new Set<string>(),viewIndex=(candidate.views as ViewDefinition[]).findIndex(v=>v.id===viewId);
  const scan=(id:string,kind:'entity'|'display'|'branch')=>{
    const detail:string[][]=[];
    opaqueDeletionReferences(before,candidate,new Set(kind==='entity'?[id]:[]),new Map([[viewId,new Set(kind==='entity'?[]:[id])]]),
      new Set(kind==='branch'?[id]:[]),new Set(kind==='display'?[id]:[]),'',new Set(),detail);
    return detail;
  };
  const common=(a:string[],b:string[])=>{let i=0;while(i<a.length-1&&i<b.length-1&&a[i]===b[i])i++;return a.slice(0,i);};
  const valueAt=(parts:string[])=>parts.slice(1).reduce<unknown>((value,key)=>Array.isArray(value)?value[Number(key)]:value&&typeof value==='object'?(value as Json)[key]:undefined,candidate);
  const specific=(parts:string[])=>{
    if(parts.length<4||!valueAt(parts)||typeof valueAt(parts)!=='object'||Array.isArray(valueAt(parts)))return false;
    const s=parts.join('/');
    return !/^workspace\/(views|records|relations|sources)\/\d+$/.test(s)&&
      !/^workspace\/views\/\d+\/authoredDisplay(?:\/(?:layers|nodeDisplays|relationDisplays|transitions)(?:\/\d+(?:\/branches(?:\/\d+)?)?)?)?$/.test(s)&&
      !/^workspace\/views\/\d+\/authoredStyles(?:\/(?:node|edge)(?:\/(?:defaults|(?:layers|rules|displays)\/\d+(?:\/(?:style|match|branches\/\d+(?:\/style)?))?))?)?$/.test(s)&&
      !/^workspace\/(records|relations)\/\d+\/fields$/.test(s);
  };
  for(const change of changes){
    const displayIndex=next.relationDisplays.findIndex(item=>item.id===change.displayId),branchIndex=next.relationDisplays[displayIndex]!.branches.findIndex(item=>item.id===change.branchId);
    const oldDisplay=old.relationDisplays.find(item=>item.id===change.displayId)!,newDisplay=next.relationDisplays[displayIndex]!;
    const oldBranch=oldDisplay.branches.find(item=>item.id===change.branchId)!,newBranch=newDisplay.branches[branchIndex]!;
    for(const [prior,after,known,where] of [[oldDisplay,newDisplay,['id','relationId','layerId','branches'],'关系显示'],[oldBranch,newBranch,['id','role','participantId','nodeDisplayId'],'关系分支']] as const){
      for(const [key,value] of Object.entries(prior))if(!(known as readonly string[]).includes(key)&&!sameValue(value,(after as Json)[key]))
        blockers.add(`${where}的未知扩展不能在重绑定时被静默改写：${key}`);
    }
    const owner=['workspace','views',String(viewIndex),'authoredDisplay','relationDisplays',String(displayIndex),'branches',String(branchIndex)];
    const displayOwner=owner.slice(0,6),styles=inspectAuthoredStyles(newView);
    const styleDisplayIndex=styles.status==='authored'?(styles.config.edge?.displays??[]).findIndex(item=>item.displayId===change.displayId):-1;
    const styleBranchIndex=styles.status==='authored'&&styleDisplayIndex>=0?(styles.config.edge?.displays?.[styleDisplayIndex]?.branches??[]).findIndex(item=>item.branchId===change.branchId):-1;
    const styleDisplay=['workspace','views',String(viewIndex),'authoredStyles','edge','displays',String(styleDisplayIndex)],styleBranch=[...styleDisplay,'branches',String(styleBranchIndex)];
    const relation=scan(change.relationId,'entity'),branch=scan(change.branchId,'branch'),endpoint=[
      ...(change.participantChanged?scan(change.participantId,'entity'):[]),...(change.displayChanged?scan(change.nodeDisplayId,'display'):[]),...(change.relationChanged?relation:[])];
    for(const path of [...endpoint,...branch])if(owner.every((part,index)=>path[index]===part)&&path.length>owner.length)
      blockers.add(`关系分支的扩展可能仍描述原参与者或显示：${path.join('.')}`);
    for(const path of endpoint){
      if(styles.status==='occupied'&&path[0]==='workspace'&&path[1]==='views'&&path[2]===String(viewIndex)&&path[3]==='authoredStyles')
        blockers.add(`无法识别的样式可能仍描述原参与者或显示：${path.join('.')}`);
      const sameDisplay=displayOwner.every((part,index)=>path[index]===part)&&path.length>displayOwner.length&&!['id','relationId','layerId','branches'].includes(path[displayOwner.length]!);
      const sameStyle=styleDisplayIndex>=0&&styleDisplay.every((part,index)=>path[index]===part)&&
        (path[styleDisplay.length]==='style'||styleBranchIndex>=0&&styleBranch.every((part,index)=>path[index]===part));
      if(sameDisplay||sameStyle)blockers.add(`关系显示或样式的扩展可能仍描述原参与者或显示：${path.join('.')}`);
    }
    for(const a of [...branch,...relation])for(const b of endpoint){
      if(a.length===b.length&&a.every((part,index)=>part===b[index]))continue;
      const prefix=common(a,b);if(specific(prefix))blockers.add(`保留资料可能仍描述原关系分支和参与者：${prefix.join('.')}`);
    }
  }
  return {changes,blockers:[...blockers]};
}
