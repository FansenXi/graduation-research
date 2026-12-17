import {existingSemantics} from '../dist/core-model/src/relation-semantics.js';
import {sourceReferenceIssues} from '../dist/core-model/src/source-references.js';
import {deriveRelationType,reclassifySemantic} from '../dist/workspace-commands/src/relation-reclassification.js';
import {sameValue} from '../dist/workspace-commands/src/value-equality.js';
import {changeOperations} from './project-client/change-schema.mjs';

// Translate narrow authoring operations only. The normal history planner
// owns schema validation, graph uniqueness, display binding and undo.
export function planChangeSet(workspace, input) {
  const edits=changeOperations.parse(input);
  const types=[...workspace.schema.relationTypes];
  const relations=new Map(workspace.relations.map(item=>[item.id,item]));
  const reserved=new Set(workspace.relations.flatMap(r=>[r.id,...r.mailuoSemantics?.sourceRelationIds??[]]));
  const sources=new Map(workspace.sources.map(item=>[item.id,item]));
  const notes=new Set(), touched=new Map(), operations=[], additions=new Map();
  const typeFor=id=>{
    const type=types.find(item=>item.id===id);
    if(!type)throw Error('找不到关系类型 '+id);
    return type;
  };
  for(const edit of edits) {
    if(edit.type==='relation-type.derive'){
      const value=deriveRelationType(types,edit.fromTypeId,edit.id,edit.label);
      types.push(value);
      operations.push({type:'schema.relation.publish',value});
      continue;
    }
    if(edit.type==='record.note.set'){
      const record=workspace.records.find(item=>item.id===edit.recordId);
      if(!record||notes.has(record.id))throw Error('请为每条已有记录提供一次完整笔记。');
      if(record.mailuoNote!==undefined&&typeof record.mailuoNote!=='string')throw Error('无法识别原笔记格式。');
      if((record.mailuoNote??'')===edit.note)throw Error('笔记未变化，请移除此操作。');
      notes.add(record.id);
      operations.push({type:'record.upsert',expectedRevision:record.revision??0,value:{...record,mailuoNote:edit.note}});
      continue;
    }
    if(edit.type==='node-display.add'||edit.type==='relation-display.add'){
      const {viewId,...addition}=edit;
      if(edit.type==='relation-display.add'&&!relations.has(edit.relationId))throw Error('请先创建关系，再添加显示。');
      if(!additions.has(viewId))additions.set(viewId,[]);
      additions.get(viewId).push(addition);
      continue;
    }
    const type=typeFor(edit.typeId);
    if(edit.type==='relation.create'||edit.type==='semantic.add'){
      for(const id of Object.keys(edit.fields))if(!type.fields.some(field=>field.id===id))throw Error('关系类型没有该字段 '+id);
      const issues=sourceReferenceIssues(edit.fields,type.fields,sources);
      if(issues.length)throw Error(issues.join('、'));
    }
    if(edit.type==='relation.create'){
      const {id,typeId,roles,fields}=edit;
      if(reserved.has(id))throw Error('关系 ID 已在使用 '+id);
      reserved.add(id);
      const value={id,typeId,roles,fields,schemaVersion:type.version};
      operations.push({type:'relation.upsert',value});
      relations.set(id,{...value,revision:1});
      continue;
    }
    const {relationId,semanticId}=edit, relation=relations.get(relationId);
    if(!relation)throw Error('语义编辑需要一条已存在的关系。');
    const seen=touched.get(relationId)??new Set();
    if(seen.has(semanticId))throw Error('同一项语义只需指定一次最终修改。');
    const old=existingSemantics(relation).find(item=>item.id===semanticId);
    let value;
    if(edit.type==='semantic.reclassify'){
      if(!old)throw Error('找不到原语义 '+semanticId);
      value=reclassifySemantic(old,typeFor(old.relationTypeId),type);
    }else{
      if(old)throw Error('语义 ID 已在使用 '+semanticId);
      value={id:semanticId,relationTypeId:type.id,schemaVersion:type.version,roles:edit.roles,fields:edit.fields};
    }
    operations.push({type:'relation.semantic.upsert',relationId,expectedRevision:(relation.revision??0)+seen.size,value});
    touched.set(relationId,seen.add(semanticId));
  }
  for(const [viewId,items] of additions)operations.push({type:'view.edit',viewId,operations:items});
  return {kind:'edit',operations};
}

// Report the staged result, including semantic synchronization outside
// the explicitly targeted view. Omit unchanged displays and unrelated prose.
export function changeSummary(changes){
  return changes.map(({kind,id,before,after})=>{
    const a=before.value,b=after.value;
    if(kind!=='view')return {kind,id,before:a??null,after:b??null};
    const changed={kind,id,before:{},after:{}};
    for(const key of ['nodeDisplays','relationDisplays']){
      const previous=a?.authoredDisplay?.[key]??[], next=b?.authoredDisplay?.[key]??[];
      const byId=new Map(previous.map(item=>[item.id,item]));
      const delta=next.filter(item=>!sameValue(item,byId.get(item.id)));
      const ids=new Set(delta.map(item=>item.id));
      changed.before[key]=previous.filter(item=>ids.has(item.id));
      changed.after[key]=delta;
    }
    return changed;
  });
}
