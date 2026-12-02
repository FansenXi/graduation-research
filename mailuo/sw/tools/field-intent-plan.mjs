import {sameValue} from '../dist/workspace-commands/src/value-equality.js';

/** Prepare field edits from a trusted workspace; the history engine validates the result. */
export function planFieldIntent(workspace, intent) {
  if (!intent || !Array.isArray(intent.edits) || !intent.edits.length) throw Error('字段操作无效');
  const records=new Map((workspace.records??[]).map(item=>[item.id,item]));
  const relations=new Map((workspace.relations??[]).map(item=>[item.id,item]));
  const sources=new Map((workspace.sources??[]).map(item=>[item.id,item]));
  const changed=new Map();
  for (const edit of intent.edits) {
    if (!edit || !['record','relation','source'].includes(edit.kind) || typeof edit.id!=='string' || typeof edit.field!=='string' || !edit.field || !['set','remove','add-source','remove-source'].includes(edit.op)) throw Error('字段操作无效');
    const key=JSON.stringify([edit.kind,edit.id]);
    const collection=edit.kind==='record'?records:edit.kind==='relation'?relations:sources;
    const initial=collection.get(edit.id);if(!initial)throw Error('字段目标已不存在');
    const value=changed.get(key)??structuredClone(initial);
    if(edit.kind==='source'){
      if(!['title','uri','url','archive_id'].includes(edit.field)||edit.op!=='set'||typeof edit.value!=='string'||edit.field==='title'&&!edit.value.trim())throw Error('来源字段输入无效');
      Object.defineProperty(value,edit.field,{value:edit.value,enumerable:true,configurable:true,writable:true});
    } else {
      const type=(edit.kind==='record'?workspace.schema.recordTypes:workspace.schema.relationTypes).find(item=>item.id===value.typeId);
      const field=type?.fields?.find(item=>item.id===edit.field);if(!field)throw Error('字段定义已变化');
      if(edit.definition&&!sameValue(field,edit.definition))throw Error('字段定义已变化');
      if(edit.typeId&&edit.typeId!==value.typeId)throw Error('字段所属类型已变化');
      const fields={...value.fields};
      if(edit.op==='remove')delete fields[edit.field];
      else if(edit.op==='set')Object.defineProperty(fields,edit.field,{value:structuredClone(edit.value),enumerable:true,configurable:true,writable:true});
      else {
        if(field.dataType!=='source-reference-list'||typeof edit.value!=='string'||!(workspace.sources??[]).some(item=>item.id===edit.value))throw Error('来源列表或来源无效');
        const old=Object.hasOwn(fields,edit.field)?fields[edit.field]:undefined;if(old!=null&&(!Array.isArray(old)||old.some(item=>typeof item!=='string')))throw Error('来源列表格式无效');
        const list=old??[];const next=edit.op==='add-source'?(list.includes(edit.value)?list:[...list,edit.value]):list.filter(item=>item!==edit.value);
        if(old!==undefined||next.length)Object.defineProperty(fields,edit.field,{value:next,enumerable:true,configurable:true,writable:true});
      }
      value.fields=fields;
    }
    changed.set(key,value);
  }
  return [...changed].flatMap(([key,value])=>{const [kind,id]=JSON.parse(key);const original=(kind==='record'?records:kind==='relation'?relations:sources).get(id);if(sameValue(original,value))return [];return [kind==='source'?{type:'source.upsert',value}:{type:`${kind}.upsert`,expectedRevision:original.revision??0,value}];});
}

/** Create a source or change the title and locator of the identified source. */
export function planSourceSave(workspace,intent,allocatedId){
  if(!intent||typeof intent.title!=='string'||!intent.title.trim()||typeof intent.locator!=='string'||!['uri','url','archive_id'].includes(intent.locator)||typeof intent.location!=='string')throw Error('来源输入无效');
  const id=intent.id??allocatedId;if(typeof id!=='string'||!id)throw Error('来源身份无效');
  const original=(workspace.sources??[]).find(item=>item.id===id);
  if(intent.id&&!original)throw Error('该来源已被撤销或移除');
  if(!intent.id&&original)throw Error('来源身份冲突');
  return {operations:[{type:'source.upsert',value:{...(original??{reviewStatus:'unverified'}),id,title:intent.title.trim(),[intent.locator]:intent.location.trim()}}],summary:{sourceIds:[id],sourceId:id,created:!original}};
}
