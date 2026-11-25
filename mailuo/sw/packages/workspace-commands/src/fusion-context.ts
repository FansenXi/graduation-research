import {prepareContextCommit} from './index.js';
import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {sameValue} from './value-equality.js';
import {readFusionAliases,type FusionIdentityDescription} from './fusion-alias.js';

type Obj=Record<string,any>;
const object=(x:unknown):x is Obj=>!!x&&typeof x==='object'&&!Array.isArray(x);
const clone=structuredClone;
const validId=(x:unknown):x is string=>typeof x==='string'&&!!x.trim();

export type ContextRemap={path:string;from:string;to:string};
export interface ContextRestoreMappingGroup {from:string;to:string;source:FusionIdentityDescription;impacts:{path:string;label:string}[]}

function impactLabel(document:Obj,path:string):string{
  if(path.startsWith('context.focusRecordIds'))return '专题关联对象';
  if(path.startsWith('context.activityRecordIds'))return '专题活动对象';
  if(path.startsWith('context.macroAnchorIds'))return '专题返回区域';
  const match=/^(memberships|anchors|claims)\[(\d+)\](.*)$/.exec(path);
  if(!match)return '专题对象';
  const index=Number(match[2]),part=match[3]??'';
  if(match[1]==='memberships'){
    const member=document.memberships[index],section=document.sections.find((s:Obj)=>s.id===member.sectionId);
    return `成员 ${index+1} · ${section?.label??'未命名单元'} · ${member.role||'未填写角色'}`;
  }
  if(match[1]==='anchors'){
    const anchor=document.anchors[index],basis=anchor.basis==='historical_relation'?'历史关系':anchor.basis==='view_navigation'?'视图导航':'研究者定义';
    return `锚点 ${index+1} · ${basis}${anchor.reason?' · '+anchor.reason:''} · ${part.includes('macroRecordId')?'返回区域':'对象'}`;
  }
  const claim=document.claims[index],statement=typeof claim.statement==='string'?claim.statement.trim():'';
  return `主张 ${index+1}${statement?' · '+statement:''} · ${part.includes('activityIds')?'活动对象':'对象'}`;
}

function groupContextMappings(document:Obj,workspace:Obj,mappings:ContextRemap[]):ContextRestoreMappingGroup[]{
  const aliases=readFusionAliases(workspace.mailuoRecordFusionAliases),groups:ContextRestoreMappingGroup[]=[],byKey=new Map<string,ContextRestoreMappingGroup>();
  for(const mapping of mappings){
    const key=JSON.stringify([mapping.from,mapping.to]);let group=byKey.get(key);
    if(!group){const alias=aliases.find(x=>x.from===mapping.from);if(!alias)throw Error('融合前对象资料不存在。');
      group={from:mapping.from,to:mapping.to,source:clone(alias.source),impacts:[]};byKey.set(key,group);groups.push(group);}
    const label=impactLabel(document,mapping.path);
    if(!group.impacts.some(i=>i.label===label))group.impacts.push({path:mapping.path,label});
  }
  return groups;
}
/** Only declared record-reference locations are transformed. */
export function remapContextDocument(document:Obj,resolve:(id:string,path:string)=>string):{document:Obj;changes:ContextRemap[]}{
  const d=clone(document),changes:ContextRemap[]=[];
  function map(value:string,path:string){const next=resolve(value,path);if(next!==value)changes.push({path,from:value,to:next});return next;}
  function array(owner:Obj,key:string,path:string){if(Array.isArray(owner[key]))owner[key]=[...new Set(owner[key].map((id:string,i:number)=>map(id,`${path}[${i}]`)))];}
  for(const key of ['focusRecordIds','activityRecordIds','macroAnchorIds'])array(d.context,key,`context.${key}`);
  for(const [i,m] of d.memberships.entries())if(m.subject.kind==='record'||m.subject.kind==='activity')m.subject.id=map(m.subject.id,`memberships[${i}].subject.id`);
  for(const [i,a] of d.anchors.entries()){
    if(a.subject.kind==='record'||a.subject.kind==='activity')a.subject.id=map(a.subject.id,`anchors[${i}].subject.id`);
    a.macroRecordId=map(a.macroRecordId,`anchors[${i}].macroRecordId`);
  }
  for(const [i,c] of d.claims.entries())for(const key of ['subjectIds','activityIds'])array(c,key,`claims[${i}].${key}`);
  return {document:d,changes};
}

export function resolveContextAliases(document:Obj,workspace:Obj):{document:Obj;changes:ContextRemap[]}{
  const aliases=readFusionAliases(workspace.mailuoRecordFusionAliases),edges=new Map(aliases.map(x=>[x.from,x.to]));
  const records=new Set((workspace.records??[]).map((r:Obj)=>r.id));
  return remapContextDocument(document,(id)=>{
    const source=aliases.find(alias=>alias.from===id),label=source?.source.name.trim()||'未命名对象';
    const display=source?.source.display,position=display?.position?`（${display.position.x}, ${display.position.y}）`:'';
    const identity=`历史对象「${label}」${display?`（融合前显示：${display.viewName} · ${display.layerName}${position}）`:''}`;
    if(records.has(id)){if(edges.has(id))throw Error(`${identity}的身份标识已被当前对象占用，无法确定恢复目标。`);return id;}
    let current=id;const seen=new Set<string>();
    while(edges.has(current)){if(seen.has(current))throw Error(`${identity}的融合身份存在循环。`);seen.add(current);current=edges.get(current)!;}
    if(current===id||!records.has(current))throw Error(source?`${identity}已不存在，且没有可确认的融合目标。`:`历史专题引用的对象已不存在，且没有可确认的融合目标（对象标识：${id}）。`);
    return current;
  });
}

export function commitContextSet(workspace:Obj,next:Obj[]):void{
  const refs={recordIds:new Set<string>((workspace.records??[]).map((r:Obj)=>r.id)),relationIds:new Set<string>((workspace.relations??[]).map((r:Obj)=>r.id)),sourceIds:new Set<string>((workspace.sources??[]).map((r:Obj)=>r.id))};
  const result=prepareContextCommit(next,workspace.contexts??[],workspace.contextVersions??[],refs);
  workspace.contexts=result.contexts;workspace.contextVersions=result.contextVersions;
}

export interface RestoreContextVersionOperation {type:'context.version.restore';contextId:string;version:number;timestamp:string;expectedPreviewSha256?:string}
export async function previewContextVersionRestore(input:unknown,operation:RestoreContextVersionOperation){
  if(!object(input)||!object(operation)||Object.keys(operation).some(k=>!['type','contextId','version','timestamp','expectedPreviewSha256'].includes(k))||
    operation.type!=='context.version.restore'||!validId(operation.contextId)||!Number.isInteger(operation.version)||operation.version<1||
    typeof operation.timestamp!=='string'||!Number.isFinite(Date.parse(operation.timestamp))||
    operation.expectedPreviewSha256!==undefined&&!/^[a-f0-9]{64}$/.test(operation.expectedPreviewSha256))throw Error('专题版本恢复请求无效。');
  const captured=clone(input),op=clone(operation),{expectedPreviewSha256:_,...intent}=op;
  await decodeWorkspaceV3(JSON.stringify(captured));
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['mailuo-context-restore',1,captured,intent])));
  const previewSha256=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
  const candidate=clone(captured),blockers:string[]=[];let mappings:ContextRemap[]=[],mappingGroups:ContextRestoreMappingGroup[]=[];
  if(op.expectedPreviewSha256&&op.expectedPreviewSha256!==previewSha256)blockers.push('工作区或恢复选择已变化，请重新预览。');
  try{
    const archived=(candidate.contextVersions??[]).filter((d:Obj)=>d.context.id===op.contextId&&d.context.version===op.version);
    const current=(candidate.contexts??[]).find((d:Obj)=>d.context.id===op.contextId);
    if(archived.length!==1||!current)throw Error('专题或指定版本已不存在，无法恢复。');
    const result=resolveContextAliases(archived[0],candidate);mappings=result.changes;mappingGroups=groupContextMappings(archived[0],candidate,mappings);
    const versions=(candidate.contextVersions??[]).filter((d:Obj)=>d.context.id===op.contextId);
    const prior=[current,...versions].sort((a:Obj,b:Obj)=>b.context.version-a.context.version)[0];
    const revision=prior.context.version+1;
    Object.assign(result.document.context,{version:revision,createdAt:current.context.createdAt,updatedAt:op.timestamp,
      revisionHistory:[...prior.context.revisionHistory,{revision,author:result.document.context.author,at:op.timestamp,summary:`从版本 ${op.version} 恢复`,ops:1}]});
    commitContextSet(candidate,candidate.contexts.map((d:Obj)=>d.context.id===op.contextId?result.document:d));
    await decodeWorkspaceV3(JSON.stringify(candidate));
  }catch(error){blockers.push(error instanceof Error?error.message:String(error));}
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('恢复预览期间输入已变化。');
  return {operation:op,previewSha256,mappings,mappingGroups,blockers,canCommit:!blockers.length,candidate};
}
