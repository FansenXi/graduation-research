import type {ViewDefinition} from '../../core-model/src/index.js';
import type {DecodedWorkspaceV3} from '../../package-io/src/index.js';
import {createInitialAuthoredLayer,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {indexWorkspaceIdentityOccurrences,opaqueDeletionReferences} from './deletion-opaque-references.js';
import {workspaceStartingViews} from './structural-view-plan.js';
import {viewCollectionCommands} from './registry.js';

export type ViewCollectionOperation =
  | {type:'view.create';viewId:string;label:string}
  | {type:'view.copy';viewId:string;label:string;sourceViewId:string}
  | {type:'view.rename';viewId:string;label:string}
  | {type:'view.delete';viewId:string};

function requireOperation(input:Record<string,unknown>):asserts input is ViewCollectionOperation {
  const command=viewCollectionCommands[input.type as keyof typeof viewCollectionCommands];
  if(!command||Object.keys(input).some(key=>!Object.hasOwn(command.input.properties,key))||
    command.input.required.some(key=>typeof input[key]!=='string'||!input[key].trim()))
    throw Error('视图操作缺少名称、标识或包含不支持的字段。');
}

export function viewTitle(view:ViewDefinition,index:number):string{
  return typeof view.label==='string'&&view.label.trim()?view.label.trim():'视图 '+(index+1);
}

export function viewNameTaken(views:readonly ViewDefinition[],label:string,exceptId?:string):boolean{
  const name=label.trim().normalize();
  return views.some((view,index)=>view.id!==exceptId&&viewTitle(view,index).normalize()===name);
}

function protectOutsideReferences(input:Record<string,unknown>,next:Record<string,unknown>,view:ViewDefinition){
  const targets=new Set<string>();
  const display=inspectAuthoredDisplay(view),styles=inspectAuthoredStyles(view);
  if(display.status==='authored'){
    const config=display.config;
    for(const list of [config.layers,config.nodeDisplays,config.relationDisplays,config.transitions??[]])
      for(const item of list)targets.add(item.id);
    for(const item of config.relationDisplays)for(const branch of item.branches)targets.add(branch.id);
  }
  if(styles.status==='authored')for(const section of [styles.config.node,styles.config.edge])
    for(const rule of section?.rules??[])targets.add(rule.id);
  // Display identities are local to their owning view. Other views can have
  // equal local IDs, but extensions that point to the removed view must block.
  const refs=opaqueDeletionReferences(input,next,new Set([view.id]),new Map([[view.id,targets]]),new Set(),targets,'');
  if(refs.length)throw Error('其他项目数据仍引用此视图或其中的显示，无法删除。');
}

/** Operate on the original JSON, preserving every extension. Local layer,
 * display, branch and route IDs remain stable under the new owning view ID. */
export function planViewCollection(decoded:DecodedWorkspaceV3,input:Record<string,unknown>){
  requireOperation(input);
  const {raw}=decoded;
  const workspace=structuredClone(raw);
  const {type,viewId}=input;
  const implicit=raw.views.length===0;
  const views=[...workspaceStartingViews(workspace.views)];
  const current=views.find(view=>view.id===viewId);
  if(type==='view.delete'){
    if(!current)throw Error('视图已不存在。');
    if(views.length===1)throw Error('项目至少需要保留一个视图。');
    workspace.views=views.filter(view=>view.id!==viewId);
    protectOutsideReferences(raw,workspace,current);
  }else{
    const label=input.label.trim();
    const replacesStart=implicit&&!raw.records.length&&type==='view.create';
    if(!replacesStart&&viewNameTaken(views,label,type==='view.rename'?viewId:undefined))
      throw Error('已有同名视图，请换一个名称。');
    if(type==='view.rename'){
      if(!current)throw Error('视图已不存在。');
      current.label=label;
      workspace.views=views;
    }else{
      const identities=indexWorkspaceIdentityOccurrences(raw);
      if(current||identities.has(viewId,{domain:'view'}))
        throw Error('视图标识已被使用，请重新创建。');
      let next:ViewDefinition;
      if(type==='view.copy'){
        const source=views.find(view=>view.id===input.sourceViewId);
        if(!source)throw Error('要复制的视图已不存在。');
        next={...structuredClone(source),id:viewId,label};
      }else{
        next={id:viewId,label,positions:{}};
        next.authoredDisplay=createInitialAuthoredLayer(next,decoded.editor.snapshot,{nodes:[],edges:[]},kind=>{
          const id=kind+':'+viewId;
          if(identities.has(id,{domain:'layer',viewId}))throw Error('图层标识已被使用，请重新创建。');
          return id;
        },{v3:true});
      }
      // The empty start screen is virtual, not another saved blank canvas.
      workspace.views=replacesStart?[next]:[...views,next];
    }
  }
  const before=raw.views.find(view=>view.id===viewId);
  const after=workspace.views.find(view=>view.id===viewId);
  const presence=(view?:ViewDefinition)=>view?{present:true,value:structuredClone(view)}:{present:false};
  const changes=[{kind:'view',id:viewId,before:presence(before),after:presence(after)}];
  if(implicit&&viewId!=='default'&&workspace.views.length>1)
    changes.unshift({kind:'view',id:'default',before:presence(),after:presence(views[0])});
  return {workspace,changes};
}
