import type {Position} from '../../layout-engine/src/index.js';
import type {GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';
import type {ResearchContextDocument} from '../../context-engine/src/index.js';
import type {ViewOp} from '../../view-engine/src/index.js';


export interface LiveContextPin {viewId:string;contextId:string;recordId:string;axis:'x'|'y';rawX:string;rawY:string;focusInitial:string;}
type Layout={algorithm:string;positions:Record<string,Position>;fixed?:Record<string,Position>;[key:string]:unknown};
type Obj=Record<string,unknown>;
const object=(v:unknown):Obj|undefined=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Obj:undefined;
const find=(v:unknown,id:string)=>Array.isArray(v)?v.find(x=>object(x)?.id===id) as Obj|undefined:undefined;

/** The member, view and one axis are the identity of an accepted pin input. */
export function inspectLiveContextPin(raw:Readonly<Obj>,pin:LiveContextPin):unknown{
  const view=find(raw.views,pin.viewId),record=find(raw.records,pin.recordId);
  const context=Array.isArray(raw.contexts)?raw.contexts.find(item=>object(object(item)?.context)?.id===pin.contextId) as Obj|undefined:undefined;
  const members=context&&Array.isArray(context.memberships)?context.memberships.filter(item=>{
    const member=object(item),subject=object(member?.subject);return member?.status!=='rejected'&&subject?.kind!=='claim'&&subject?.id===pin.recordId;
  }):[];
  if(!view||!record||!context||!members.length)throw Error('专题成员或视图已变化，请保留固定位置输入。');
  const layouts=object(view.contextLayouts),layout=object(layouts?.[pin.contextId]),fixed=object(layout?.fixed),point=object(fixed?.[pin.recordId]);
  if(view.contextLayouts!==undefined&&!layouts||layouts?.[pin.contextId]!==undefined&&!layout||layout?.fixed!==undefined&&!fixed||fixed?.[pin.recordId]!==undefined&&!point)throw Error('专题布局包含无法安全处理的数据，请保留输入。');
  const present=!!point&&Object.hasOwn(point,pin.axis);
  return {identity:{viewId:pin.viewId,contextId:pin.contextId,recordId:pin.recordId,typeId:record.typeId,axis:pin.axis,algorithm:layout?.algorithm??'existing'},
    present,...(present?{value:point![pin.axis]}:{})};
}

/** Project an earlier accepted pin for validating later input, without publishing. */
export function projectLiveContextPin(raw:Readonly<Obj>,pin:LiveContextPin):Readonly<Obj>{
  inspectLiveContextPin(raw,pin);
  const value=Number(pin.axis==='x'?pin.rawX:pin.rawY),other=Number(pin.axis==='x'?pin.rawY:pin.rawX);
  if(!(pin.axis==='x'?pin.rawX:pin.rawY).trim()||!(pin.axis==='x'?pin.rawY:pin.rawX).trim()||!Number.isFinite(value)||!Number.isFinite(other))return raw;
  const views=raw.views as unknown[],view=find(views,pin.viewId)!,layouts=object(view.contextLayouts)??{},layout=object(layouts[pin.contextId])??{},fixed=object(layout.fixed)??{},point=object(fixed[pin.recordId])??{};
  const nextPoint={...point,[pin.axis]:value,[pin.axis==='x'?'y':'x']:point[pin.axis==='x'?'y':'x']??other};
  return {...raw,views:views.map(item=>item===view?{...view,contextLayouts:{...layouts,[pin.contextId]:{...layout,fixed:{...fixed,[pin.recordId]:nextPoint}}}}:item)};
}

/** Re-plan from the latest graph and topic; never replay a captured whole layout. */
export async function planLiveContextPin(workspace:{views:ViewDefinition[];contexts?:ResearchContextDocument[];graph:GraphSnapshot;tierField:string},pin:LiveContextPin):Promise<ViewOp>{
  const base=workspace.views.find(item=>item.id===pin.viewId),context=workspace.contexts?.find(item=>item.context.id===pin.contextId);
  if(!base||!context)throw Error('专题或视图已不存在，请保留固定位置输入。');
  const graph=workspace.graph,semantic=base.semanticProjection as {overviewTiers?:string[];granularityField?:string}|undefined;
  inspectLiveContextPin({views:[base],contexts:workspace.contexts,records:[...graph.records.values()]},pin);
  const tierField=semantic?.granularityField??workspace.tierField,overview=semantic?.overviewTiers??['macro'];
  const members=[...new Set(context.memberships.filter(item=>item.status!=='rejected'&&item.subject.kind!=='claim').map(item=>item.subject.id))]
    .filter(id=>{const record=graph.records.get(id);return !!record&&!overview.includes(String(record.fields[tierField]));});
  if(!members.includes(pin.recordId))throw Error('专题成员已变化，请保留固定位置输入。');
  const all=(base.contextLayouts??{}) as Record<string,Layout>,current=all[pin.contextId];
  const x=Number(pin.rawX),y=Number(pin.rawY);if(!pin.rawX.trim()||!pin.rawY.trim()||!Number.isFinite(x)||!Number.isFinite(y))throw Error('请输入有效的坐标。');
  const previous=current?.fixed?.[pin.recordId],point={...previous,x:pin.axis==='x'?x:previous?.x??x,y:pin.axis==='y'?y:previous?.y??y};
  if(Object.entries(current?.fixed??{}).some(([id,value])=>id!==pin.recordId&&value.x===point.x&&value.y===point.y))throw Error('此坐标已由另一条记录固定');
  const fixed={...current?.fixed,[pin.recordId]:point};let next:Layout;
  if(current?.algorithm==='elk-layered'){
    const {layeredLayout}=await import('../../layout-engine/src/local-layout.js'),ids=new Set(members);
    const edges=[...graph.relations.values()].flatMap(relation=>{const from=relation.roles.source?.[0],to=relation.roles.target?.[0];return from&&to&&ids.has(from)&&ids.has(to)?[{source:from,target:to}]:[];});
    const anchors=context.context.macroAnchorIds.map(id=>base.positions[id]).filter((value):value is Position=>!!value);
    const center=anchors.reduce((value,anchor)=>({x:value.x+anchor.x/anchors.length,y:value.y+anchor.y/anchors.length}),{x:0,y:0});
    const result=await layeredLayout.layout({nodes:members,edges,constraints:[{kind:'preference',position:center},...Object.entries(fixed).filter(([id])=>ids.has(id)).map(([id,position])=>({kind:'fixed' as const,id,position}))]});
    if(result.conflicts.length)throw Error(result.conflicts.join('；'));
    const positions={...current?.positions};for(const [id,position] of Object.entries(result.positions))positions[id]={...current?.positions?.[id],x:position.x,y:position.y};
    next={...current,algorithm:layeredLayout.id,positions,fixed};
  }else next={...current,algorithm:current?.algorithm??'existing',positions:{...current?.positions,[pin.recordId]:{...current?.positions?.[pin.recordId],x:point.x,y:point.y}},fixed};
  return {type:'view.setting',key:'contextLayouts',value:{...all,[pin.contextId]:next}};
}
