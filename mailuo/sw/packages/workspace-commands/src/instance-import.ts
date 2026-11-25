import {WorkspaceEditor,type EditOperation} from '../../command-engine/src/index.js';
import type {RecordEntity,RelationEntity,SourceEntity} from '../../core-model/src/index.js';
import {allocateIdentityMap,rewriteDeclaredInstanceFields,rewriteRelationParticipants} from './identity-mapping.js';
import {readFieldSources} from '../../core-model/src/field-sources.js';

export type InstanceIdentityKind='record'|'relation'|'source';
export type InstanceIdFactory=(kind:InstanceIdentityKind,sourceId:string)=>string;
type Entry=Record<string,unknown>&{id:string};
type MappingEntry={sourceId:string;targetId:string};
type Mapping={records:MappingEntry[];relations:MappingEntry[];sources:MappingEntry[]};
export interface InstanceImportPlan {
  format:'mailuo-instance-import-plan';version:1;
  baseline:string;source:{records:Entry[];relations:Entry[];sources:Entry[]};
  mapping:Mapping;counts:{records:number;relations:number;sources:number};operations:EditOperation[];
}

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const nonempty=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&value.trim()===value;
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const randomId:InstanceIdFactory=kind=>{
  if(!globalThis.crypto?.randomUUID)throw Error('无法生成实例标识，请重试');
  return `${kind}:${globalThis.crypto.randomUUID()}`;
};

/** Plan a graph-only import. Source IDs are local keys, never automatic reuse decisions. */
export function planInstanceImport(editor:WorkspaceEditor,input:unknown,createId:InstanceIdFactory=randomId):InstanceImportPlan{
  if(!object(input))throw Error('实例文件应为 JSON 对象');
  const sections=['sources','records','relations'] as const;
  for(const key of Object.keys(input))if(!sections.includes(key as typeof sections[number]))throw Error(`不支持的实例字段 ${key}`);
  const data={sources:[] as Entry[],records:[] as Entry[],relations:[] as Entry[]};
  for(const section of sections){
    const values=Object.hasOwn(input,section)?input[section]:[];
    if(!Array.isArray(values))throw Error(`${section} 应为数组`);
    const ids=new Set<string>();
    values.forEach((value,index)=>{
      const at=`${section}[${index}]`;
      if(!object(value)||!nonempty(value.id))throw Error(`${at}.id 无效`);
      if(ids.has(value.id))throw Error(`${at}.id 在文件内重复：${value.id}`);
      ids.add(value.id);
      if(section==='sources'){
        if(typeof value.title!=='string'||!value.title.trim())throw Error(`${at} 需要标题`);
      }else{
        if(!nonempty(value.typeId)||!Number.isSafeInteger(value.schemaVersion)||!object(value.fields))
          throw Error(`${at} 需要 typeId、schemaVersion 和 fields`);
        if(section==='relations'&&(!object(value.roles)||Object.values(value.roles).some(ids=>!Array.isArray(ids)||
          ids.some(id=>!nonempty(id))||new Set(ids).size!==ids.length)))
          throw Error(`${at}.roles 需要各角色不重复的记录 ID 数组`);
      }
      data[section].push(structuredClone(value) as Entry);
    });
  }
  if(!sections.some(section=>data[section].length))throw Error('没有可导入的记录、关系或来源');
  const baseline=JSON.stringify(editor.exportSession().current),snapshot=editor.snapshot,schema=editor.schema;
  const kinds={sources:'source',records:'record',relations:'relation'} as const;
  const maps={sources:new Map<string,string>(),records:new Map<string,string>(),relations:new Map<string,string>()};
  const sourceIds=new Set(sections.flatMap(section=>data[section].map(item=>item.id))),allocated=new Set<string>();
  for(const section of sections){
    maps[section]=allocateIdentityMap(kinds[section],data[section].map(item=>item.id),[...snapshot[section].keys(),...sourceIds,...allocated],
      (_scope,id)=>createId(kinds[section],id));
    for(const id of maps[section].values())allocated.add(id);
  }
  const operations:EditOperation[]=[];
  for(const item of data.sources)operations.push({type:'source.upsert',value:{...item,id:maps.sources.get(item.id)!} as SourceEntity});
  for(const item of data.records){
    const type=schema.getRecordType(String(item.typeId));
    if(!type)throw Error(`缺少记录类型 ${item.typeId}`);
    const fields=rewriteDeclaredInstanceFields(item.fields as Record<string,unknown>,type.fields,maps,{owner:item.id});
    const value={...item,id:maps.records.get(item.id)!,fields} as unknown as RecordEntity;
    if(item.mailuoFieldSources!==undefined){
      const links=readFieldSources(item.mailuoFieldSources,type.fields);
      if(!links)throw Error('实例的字段文献关联包含无法识别的数据');
      for(const entry of links.fields)entry.sourceIds=entry.sourceIds.map(id=>{const mapped=maps.sources.get(id);if(!mapped)throw Error(`实例关联的来源未在本批导入：${id}`);return mapped;});
      value.mailuoFieldSources=links;
    }
    operations.push({type:'record.upsert',value});
  }
  for(const item of data.relations){
    const type=schema.getRelationType(String(item.typeId));
    if(!type)throw Error(`缺少关系类型 ${item.typeId}`);
    const roles=rewriteRelationParticipants(item.roles as Record<string,string[]>,maps.records,item.id);
    const fields=rewriteDeclaredInstanceFields(item.fields as Record<string,unknown>,type.fields??[],maps,
      {owner:item.id});
    operations.push({type:'relation.upsert',value:{...item,id:maps.relations.get(item.id)!,roles,
      fields} as unknown as RelationEntity});
  }
  // Validate the whole candidate without mutating the live editor or making an undo entry.
  const trial=WorkspaceEditor.restoreSession(editor.exportSession());
  trial.transact(operations);
  const entries=(section:typeof sections[number])=>[...maps[section]].map(([sourceId,targetId])=>({sourceId,targetId}));
  return {format:'mailuo-instance-import-plan',version:1,baseline,source:data,
    mapping:{records:entries('records'),relations:entries('relations'),sources:entries('sources')},
    counts:{records:data.records.length,relations:data.relations.length,sources:data.sources.length},operations};
}

/** Recheck the graph, source, mapping and preview immediately before publication. */
export function verifyInstanceImportPlan(editor:WorkspaceEditor,raw:unknown,sourceInput?:unknown):EditOperation[]{
  if(!object(raw)||raw.format!=='mailuo-instance-import-plan'||raw.version!==1||!object(raw.mapping)||!object(raw.source))
    throw Error('实例导入预览格式无效');
  if(raw.baseline!==JSON.stringify(editor.exportSession().current))throw Error('工作区已变化，请重新预览实例导入');
  const names={record:'records',relation:'relations',source:'sources'} as const;
  const maps={record:new Map<string,string>(),relation:new Map<string,string>(),source:new Map<string,string>()};
  for(const kind of ['record','relation','source'] as const){
    const values=raw.mapping[names[kind]];
    if(!Array.isArray(values))throw Error('实例导入预览映射无效');
    for(const item of values){
      if(!object(item)||!nonempty(item.sourceId)||!nonempty(item.targetId)||maps[kind].has(item.sourceId))
        throw Error('实例导入预览映射无效');
      maps[kind].set(item.sourceId,item.targetId);
    }
  }
  const replay=planInstanceImport(editor,sourceInput??raw.source,(kind,id)=>maps[kind].get(id)??'');
  if(!same(raw,replay))throw Error('实例导入预览已变化，请重新预览');
  return structuredClone(replay.operations);
}
