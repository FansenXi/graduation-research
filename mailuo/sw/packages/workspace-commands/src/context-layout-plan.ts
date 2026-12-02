import type {GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';
import type {ResearchContextDocument} from '../../context-engine/src/index.js';
import type {Position} from '../../layout-engine/src/index.js';
import type {ViewOp} from '../../view-engine/src/index.js';
import {sameValue} from './value-equality.js';

type Layout={algorithm?:string;positions?:Record<string,Position>;fixed?:Record<string,Position>;[key:string]:unknown};
type LayoutWorkspace={views:ViewDefinition[];contexts?:ResearchContextDocument[];graph:GraphSnapshot;tierField:string};
export type ContextLayoutIntent={viewId:string;contextId:string;action:'arrange'|'reset'}|{viewId:string;contextId:string;action:'unpin';recordId:string};
const object=(value:unknown):value is Record<string,any>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Compute the persisted layout from the authoritative view and context. */
export async function planContextLayout(workspace:LayoutWorkspace,intent:ContextLayoutIntent):Promise<{edit:ViewOp;changed:boolean}>{
  const view=workspace.views.find(item=>item.id===intent.viewId),context=workspace.contexts?.find(item=>item.context.id===intent.contextId);
  if(!view||!context)throw Error('专题或视图已不存在，请重新选择。');
  if(!['arrange','reset','unpin'].includes(intent.action))throw Error('专题布局操作无效');
  const raw=view.contextLayouts;
  if(raw!==undefined&&!object(raw))throw Error('专题布局包含无法安全处理的数据');
  const all=(raw??{}) as Record<string,Layout>,current=Object.hasOwn(all,intent.contextId)?all[intent.contextId]:undefined;
  if(current!==undefined&&!object(current)||current?.positions!==undefined&&!object(current.positions)||current?.fixed!==undefined&&!object(current.fixed))throw Error('专题布局包含无法安全处理的数据');
  const fixed={...current?.fixed};
  const semantic=view.semanticProjection as {overviewTiers?:string[];granularityField?:string}|undefined;
  const tierField=semantic?.granularityField??workspace.tierField,overview=semantic?.overviewTiers??['macro'];
  const members=[...new Set(context.memberships.filter(item=>item.status!=='rejected'&&item.subject.kind!=='claim').map(item=>item.subject.id))]
    .filter(id=>{const record=workspace.graph.records.get(id);return !!record&&!overview.includes(String(Object.hasOwn(record.fields,tierField)?record.fields[tierField]:undefined));});
  if(intent.action==='unpin'){
    if(typeof intent.recordId!=='string'||!members.includes(intent.recordId)||!Object.hasOwn(fixed,intent.recordId))throw Error('专题固定位置已变化，请重新选择。');
    delete fixed[intent.recordId];
  }
  let next:Layout;
  const arrange=intent.action==='arrange'||intent.action==='unpin'&&current?.algorithm==='elk-layered';
  if(arrange){
    if(!members.length)throw Error('专题没有可布局的记录。');
    const {layeredLayout}=await import('../../layout-engine/src/local-layout.js'),ids=new Set(members);
    for(const [id,point] of Object.entries(fixed))if(ids.has(id)&&(!object(point)||!Number.isFinite(point.x)||!Number.isFinite(point.y)))throw Error('专题固定坐标无效');
    const edges=[...workspace.graph.relations.values()].flatMap(relation=>{const from=relation.roles.source?.[0],to=relation.roles.target?.[0];return from&&to&&ids.has(from)&&ids.has(to)?[{source:from,target:to}]:[];});
    const anchors=context.context.macroAnchorIds.map(id=>Object.hasOwn(view.positions,id)?view.positions[id]:undefined).filter((point):point is Position=>!!point);
    const center=anchors.reduce((value,point)=>({x:value.x+point.x/anchors.length,y:value.y+point.y/anchors.length}),{x:0,y:0});
    const result=await layeredLayout.layout({nodes:members,edges,constraints:[{kind:'preference',position:center},...Object.entries(fixed).filter(([id])=>ids.has(id)).map(([id,position])=>({kind:'fixed' as const,id,position}))]});
    if(result.conflicts.length)throw Error(result.conflicts.join('；'));
    const positions={...current?.positions};
    for(const [id,point] of Object.entries(result.positions)){
      if(Object.hasOwn(positions,id)&&!object(positions[id]))throw Error('专题布局位置包含无法安全处理的数据');
      Object.defineProperty(positions,id,{value:{...(Object.hasOwn(positions,id)?positions[id]:undefined),x:point.x,y:point.y},enumerable:true,writable:true,configurable:true});
    }
    next={...current,algorithm:layeredLayout.id,positions,fixed};
  }else if(intent.action==='reset'){
    if(!current)throw Error('专题布局不存在');
    const positions:Record<string,Position>={};
    for(const [id,point] of Object.entries(fixed)){
      if(!object(point)||!Number.isFinite(point.x)||!Number.isFinite(point.y))throw Error('专题固定坐标无效');
      const original=current.positions&&Object.hasOwn(current.positions,id)?current.positions[id]:undefined;
      if(original!==undefined&&!object(original))throw Error('专题布局位置包含无法安全处理的数据');
      Object.defineProperty(positions,id,{value:{...original,x:point.x,y:point.y},enumerable:true,writable:true,configurable:true});
    }
    next={...current,algorithm:'existing',positions,fixed};
  }else{
    if(intent.action!=='unpin')throw Error('专题布局操作无效');
    const positions={...current?.positions};delete positions[intent.recordId];
    next={...current,algorithm:current?.algorithm??'existing',positions,fixed};
  }
  const changed=!sameValue(current,next);
  return {edit:{type:'view.setting',key:'contextLayouts',value:{...all,[intent.contextId]:next}},changed};
}
