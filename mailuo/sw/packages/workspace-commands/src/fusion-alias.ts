import type {RecordEntity,TypeDefinition} from '../../core-model/src/index.js';
import {resolveRecordLabel,type PresentationConfig} from '../../presentation-engine/src/index.js';

type Obj=Record<string,any>;
const object=(x:unknown):x is Obj=>!!x&&typeof x==='object'&&!Array.isArray(x);
const validId=(x:unknown):x is string=>typeof x==='string'&&!!x.trim();

/** Project-owned identity evidence created only by an explicit fusion. */
export interface FusionIdentityDescription {
  name:string;typeLabel:string;
  display:{viewName:string;layerName:string;position:{x:number;y:number}|null};
}
export interface FusionAlias {from:string;to:string;source:FusionIdentityDescription}
/** Human-readable evidence captured independently of the record identity. */
export function describeFusionRecord(record:RecordEntity,type:TypeDefinition|undefined,presentation:PresentationConfig):Pick<FusionIdentityDescription,'name'|'typeLabel'>{
  const resolved=resolveRecordLabel(record,presentation),title=typeof record.fields.title==='string'?record.fields.title.trim():'';
  const name=resolved===record.id?title:resolved;
  return {name,typeLabel:(presentation.typeLabels[record.typeId]??type?.label)?.trim()||'对象'};
}
export function readFusionAliases(value:unknown):FusionAlias[]{
  if(value===undefined)return [];
  if(!object(value)||value.format!=='mailuo-record-fusion-aliases'||value.version!==2||
    Object.keys(value).some(k=>!['format','version','aliases'].includes(k))||!Array.isArray(value.aliases))throw Error('融合身份记录格式无法识别。');
  const seen=new Set<string>();
  for(const item of value.aliases){
    const source=object(item)?item.source:undefined,display=object(source)?source.display:undefined;
    if(!object(item)||Object.keys(item).some(k=>!['from','to','source'].includes(k))||!validId(item.from)||!validId(item.to)||item.from===item.to||seen.has(item.from)||
      !object(source)||Object.keys(source).some(k=>!['name','typeLabel','display'].includes(k))||typeof source.name!=='string'||!validId(source.typeLabel)||
      !object(display)||Object.keys(display).some(k=>!['viewName','layerName','position'].includes(k))||!validId(display.viewName)||!validId(display.layerName)||
      display.position!==null&&(!object(display.position)||Object.keys(display.position).some(k=>!['x','y'].includes(k))||!Number.isFinite(display.position.x)||!Number.isFinite(display.position.y)))throw Error('融合身份记录有冲突。');
    seen.add(item.from);
  }
  const edges=new Map(value.aliases.map((x:Obj)=>[x.from,x.to]));
  for(const from of seen){const chain=new Set<string>();let current:string=from;while(edges.has(current)){if(chain.has(current))throw Error('融合身份记录存在循环。');chain.add(current);current=edges.get(current) as string;}}
  return structuredClone(value.aliases);
}

export function addFusionAlias(workspace:Obj,from:string,to:string,source:FusionIdentityDescription):void{
  const aliases=readFusionAliases(workspace.mailuoRecordFusionAliases);
  if(aliases.some(x=>x.from===from||x.from===to))throw Error('融合身份与已有映射冲突。');
  for(const alias of aliases)if(alias.to===from)alias.to=to;
  aliases.push({from,to,source:structuredClone(source)});
  workspace.mailuoRecordFusionAliases={format:'mailuo-record-fusion-aliases',version:2,aliases};
  readFusionAliases(workspace.mailuoRecordFusionAliases);
}
