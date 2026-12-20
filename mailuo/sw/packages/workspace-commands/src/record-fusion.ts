import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import {retainTopicParents} from '../../view-engine/src/topic-integrity.js';
import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {inspectAuthoredDisplay,inspectAuthoredStyles,ViewEditor} from '../../view-engine/src/index.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {assertNoNewInvalidRelationBranches} from './relation-participant-edit.js';
import {sameValue} from './value-equality.js';
import {requireJsonValue} from './versioned-batch.js';
import {readRecordSeparation} from './record-separation.js';
import {commitContextSet,remapContextDocument} from './fusion-context.js';
import {addFusionAlias,describeFusionRecord} from './fusion-alias.js';
import {resolvePresentation} from '../../presentation-engine/src/index.js';
import {WorkspaceEditor} from '../../command-engine/src/index.js';
import {declaredSourceIds,sourceReferenceKind} from '../../core-model/src/source-references.js';

type Json = Record<string,any>;
const object=(v:unknown):v is Json=>!!v&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const only=(v:Json,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
const copy=<T>(v:T):T=>structuredClone(v);
const contains=(v:unknown,s:string):boolean=>typeof v==='string'?v===s:Array.isArray(v)?v.some(x=>contains(x,s)):object(v)?Object.entries(v).some(([k,x])=>k===s||contains(x,s)):false;

export interface RecordFusionOperation {
  type:'record.fuse';viewId:string;displayIds:[string,string];keepRecordId:string;
  /** Display identity, position and local style are three independent author choices. */
  keepDisplayId:string;positionFromDisplayId:string;styleFromDisplayId:string;
  /** Existing field sources are kept by default. Only explicitly listed source IDs are unlinked. */
  fields:Record<string,unknown>;fieldSourceRemovals?:Record<string,string[]>;
  /** Cross-type fusion requires an explicit destination (or explicit omission) for each populated source field. */
  targetTypeId?:string;fieldMappings?:{recordId:string;fieldId:string;targetFieldId:string|null}[];
  /** Resolve a newly duplicated role in a relation display, including which branch style survives. */
  branchChoices:{viewId:string;displayId:string;role:string;nodeDisplayId?:string;keepBranchId:string}[];
  contextTimestamp?:string;
  contextActivityChoices?:{contextId:string;kind:'record'|'activity'}[];
  layoutChoices?:{viewId:string;contextId?:string;from:'keep'|'remove'}[];
  expectedPreviewSha256?:string;
}
export interface FusionBlocker {kind:string;message:string;resource?:string}
export type FusionFieldValue={present:false}|{present:true;value:unknown};
export interface FusionFieldOrigin {recordId:string;fieldId?:string;value:FusionFieldValue;sourceIds:string[]}
export interface FusionFieldSource {sourceId:string;source:Record<string,unknown>|null;recordIds:string[]}
export interface FusionFieldImpact {fieldId:string;original:FusionFieldOrigin[];finalValue:FusionFieldValue;retainedSources:FusionFieldSource[];removedSources:FusionFieldSource[]}
export interface FusionSeparationEffect {before:string[];after:string[]|null;action:'remove-fused-pair'|'deduplicate'|'inherit'}
export interface FusionSeparationImpact {before:string[][];after:string[][];effects:FusionSeparationEffect[]}
export interface RecordFusionPreview {
  operation:RecordFusionOperation;previewSha256:string;keepRecordId:string;removeRecordId:string;
  records:unknown[];relationCounts:{recordId:string;count:number}[];relations:unknown[];references:unknown[];displays:unknown[];
  citations:unknown[];fieldImpacts:FusionFieldImpact[];separationImpact:FusionSeparationImpact;branchConflicts:unknown[];blockers:FusionBlocker[];canCommit:boolean;
  contextImpacts:unknown[];layoutImpacts:unknown[];unmappedFields:FusionFieldOrigin[];
  baseline:Record<string,unknown>;candidate:Record<string,unknown>;changes:unknown[];
}

/** Project-owned, unordered record pairs. This is a content operation and participates in history. */
export function prepareRecordSeparation(raw:unknown,op:unknown):{workspace:Record<string,unknown>;changes:unknown[]} {
  if(!object(raw)||!object(op)||!only(op,['type','recordIds','separate'])||op.type!=='record.separation.set'||
    !Array.isArray(op.recordIds)||op.recordIds.length!==2||!op.recordIds.every(id)||op.recordIds[0]===op.recordIds[1]||typeof op.separate!=='boolean')throw Error('invalid record separation operation');
  const workspace=copy(raw),pair=[...op.recordIds].sort(),records=workspace.records;
  if(!Array.isArray(records)||pair.some(i=>!records.some((r:Json)=>r.id===i)))throw Error('对象已不存在。');
  const previous=workspace.mailuoRecordSeparation,existing=readRecordSeparation(previous,new Set(records.map((r:Json)=>r.id)));
  const pairs:string[][]=copy(existing??[]),at=pairs.findIndex(p=>sameValue(p,pair));
  if(op.separate&&at<0)pairs.push(pair);else if(!op.separate&&at>=0)pairs.splice(at,1);
  pairs.sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0);
  if(sameValue(pairs,previous?.pairs??[]))return {workspace,changes:[]};
  workspace.mailuoRecordSeparation={format:'mailuo-record-separation',version:1,pairs};
  return {workspace,changes:[{kind:'record-separation',pair,separate:op.separate}]};
}

/** Bind the complete workspace and author choices; all effects are derived and rechecked at commit. */
export async function previewRecordFusion(input:unknown,operation:RecordFusionOperation):Promise<RecordFusionPreview>{
  requireJsonValue(input,'workspace');requireJsonValue(operation,'operation');
  if(!object(operation)||!only(operation,['type','viewId','displayIds','keepRecordId','keepDisplayId','positionFromDisplayId','styleFromDisplayId','fields','fieldSourceRemovals','targetTypeId','fieldMappings','branchChoices','contextTimestamp','contextActivityChoices','layoutChoices','expectedPreviewSha256'])||
    operation.type!=='record.fuse'||!id(operation.viewId)||!Array.isArray(operation.displayIds)||operation.displayIds.length!==2||!operation.displayIds.every(id)||operation.displayIds[0]===operation.displayIds[1]||
    !id(operation.keepRecordId)||![operation.keepDisplayId,operation.positionFromDisplayId,operation.styleFromDisplayId].every(v=>operation.displayIds.includes(v))||
    !object(operation.fields)||operation.fieldSourceRemovals!==undefined&&!object(operation.fieldSourceRemovals)||operation.targetTypeId!==undefined&&!id(operation.targetTypeId)||
    operation.fieldMappings!==undefined&&(!Array.isArray(operation.fieldMappings)||operation.fieldMappings.some(m=>!object(m)||!only(m,['recordId','fieldId','targetFieldId'])||!id(m.recordId)||!id(m.fieldId)||m.targetFieldId!==null&&!id(m.targetFieldId)))||!Array.isArray(operation.branchChoices)||
    operation.branchChoices.some(c=>!object(c)||!only(c,['viewId','displayId','role','nodeDisplayId','keepBranchId'])||![c.viewId,c.displayId,c.role,c.keepBranchId].every(id)||c.nodeDisplayId!==undefined&&!id(c.nodeDisplayId))||
    operation.contextTimestamp!==undefined&&(typeof operation.contextTimestamp!=='string'||!Number.isFinite(Date.parse(operation.contextTimestamp)))||
    operation.contextActivityChoices!==undefined&&(!Array.isArray(operation.contextActivityChoices)||operation.contextActivityChoices.some(c=>!object(c)||!only(c,['contextId','kind'])||!id(c.contextId)||!['record','activity'].includes(c.kind)))||
    operation.layoutChoices!==undefined&&(!Array.isArray(operation.layoutChoices)||operation.layoutChoices.some(c=>!object(c)||!only(c,['viewId','contextId','from'])||!id(c.viewId)||c.contextId!==undefined&&!id(c.contextId)||!['keep','remove'].includes(c.from)))||
    operation.expectedPreviewSha256!==undefined&&!/^[a-f0-9]{64}$/.test(operation.expectedPreviewSha256))throw Error('invalid record fusion operation');
  const choiceKey=(c:{viewId:string;displayId:string;role:string;nodeDisplayId?:string})=>JSON.stringify([c.viewId,c.displayId,c.role,c.nodeDisplayId??null]);
  if(new Set(operation.branchChoices.map(choiceKey)).size!==operation.branchChoices.length)throw Error('duplicate branch choice');
  if(new Set((operation.contextActivityChoices??[]).map(c=>c.contextId)).size!==(operation.contextActivityChoices??[]).length)throw Error('duplicate context activity choice');
  if(new Set((operation.layoutChoices??[]).map(c=>JSON.stringify([c.viewId,c.contextId??null]))).size!==(operation.layoutChoices??[]).length)throw Error('duplicate layout choice');
  const captured=copy(input),op=copy(operation),decoded=await decodeWorkspaceV3(JSON.stringify(captured)),raw=decoded.raw as unknown as Json;
  const {expectedPreviewSha256:_,...intent}=op;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['mailuo-record-fusion',1,captured,intent])));
  const previewSha256=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
  const candidate=copy(raw),blockers:FusionBlocker[]=[],relations:unknown[]=[],references:unknown[]=[],displays:unknown[]=[],citations:unknown[]=[],fieldImpacts:FusionFieldImpact[]=[],unmappedFields:FusionFieldOrigin[]=[],branchConflicts:unknown[]=[],contextImpacts:unknown[]=[],layoutImpacts:unknown[]=[],changes:unknown[]=[];
  const block=(kind:string,message:string,resource?:string)=>blockers.push({kind,message,...(resource?{resource}:{})});
  if(op.expectedPreviewSha256!==undefined&&op.expectedPreviewSha256!==previewSha256)block('stale-preview','工作区或融合选择已变化。');
  const view=decoded.views.find(v=>v.id===op.viewId),config=view&&inspectAuthoredDisplay(view);
  if(!view||config?.status!=='authored')throw Error('当前视图没有可编辑的显示。');
  const nodes=op.displayIds.map(n=>config.config.nodeDisplays.find(d=>d.id===n));
  if(nodes.some(n=>!n))throw Error('选中的显示已不存在。');
  const first=nodes[0]!,second=nodes[1]!;
  if(first.entityId===second.entityId||first.layerId!==second.layerId)throw Error('请选择同一图层的两个不同对象。');
  const graph=decoded.editor.snapshot,records=[graph.records.get(first.entityId),graph.records.get(second.entityId)];
  if(records.some(r=>!r)||!records.some(r=>r!.id===op.keepRecordId))throw Error('融合对象已不存在。');
  const keep=records.find(r=>r!.id===op.keepRecordId)!,remove=records.find(r=>r!.id!==op.keepRecordId)!;
  let separationImpact:FusionSeparationImpact={before:[],after:[],effects:[]};
  try{
    const previous=readRecordSeparation(raw.mailuoRecordSeparation,new Set(graph.records.keys()));
    if(previous){
      const pairs:string[][]=[],seen=new Set<string>(),effects:FusionSeparationEffect[]=[];
      for(const pair of previous){
        if(pair.includes(remove.id)&&pair.includes(keep.id)){effects.push({before:pair,after:null,action:'remove-fused-pair'});continue;}
        const mapped=pair.map(value=>value===remove.id?keep.id:value).sort(),key=JSON.stringify(mapped);
        if(seen.has(key)){effects.push({before:pair,after:mapped,action:'deduplicate'});continue;}
        seen.add(key);pairs.push(mapped);
        if(!sameValue(pair,mapped))effects.push({before:pair,after:mapped,action:'inherit'});
      }
      candidate.mailuoRecordSeparation={...copy(raw.mailuoRecordSeparation),pairs};
      separationImpact={before:previous,after:copy(pairs),effects};
    }
  }catch(error){block('separation',error instanceof Error?error.message:String(error),'workspace.mailuoRecordSeparation');}
  const relationCounts=records.map(r=>({recordId:r!.id,count:[...graph.relations.values()].filter(rel=>Object.values(rel.roles).some(ids=>ids.includes(r!.id))).length}));
  if(relationCounts.find(c=>c.recordId===keep.id)!.count<relationCounts.find(c=>c.recordId===remove.id)!.count)block('identity-priority','请保留参与关系较多的对象身份。');
  const crossType=keep.typeId!==remove.typeId||op.targetTypeId!==undefined&&op.targetTypeId!==keep.typeId;
  const type=decoded.editor.schema.getRecordType(op.targetTypeId??keep.typeId);
  if(!type)throw Error('选择的目标类型已不存在。');
  if(crossType&&(!op.targetTypeId||!op.fieldMappings))block('field-mapping','请为不同类型的字段明确选择对应关系。');
  if(!only(remove as unknown as Json,['id','typeId','schemaVersion','fields','revision','mailuoFieldSources','mailuoNote']))block('record-extension','被融合对象含无法安全处理的扩展。',remove.id);
  for(const record of [keep,remove])if(Object.hasOwn(record,'mailuoNote')&&typeof record.mailuoNote!=='string')
    block('record-extension','记录笔记包含无法安全处理的扩展数据。',record.id);
  const fieldIds=new Set(type.fields.map(f=>f.id));
  if(Object.keys(op.fields).some(k=>!fieldIds.has(k))||Object.keys(op.fieldSourceRemovals??{}).some(k=>!fieldIds.has(k)))block('field-mapping','字段选择包含未声明字段。');
  const fieldSources=(r:Json):Map<string,string[]>=>{
    const map=new Map<string,string[]>(),ext=r.mailuoFieldSources;
    if(ext===undefined)return map;
    if(!object(ext)||!only(ext,['format','version','fields'])||ext.format!=='mailuo-field-sources'||ext.version!==1||!Array.isArray(ext.fields)){
      block('field-sources','字段文献扩展无法识别。',r.id);return map;
    }
    const ownFields=new Set(decoded.editor.schema.getRecordType(r.typeId)?.fields.map(f=>f.id)??[]);
    for(const item of ext.fields){
      if(!object(item)||!only(item,['fieldId','sourceIds'])||!ownFields.has(item.fieldId)||map.has(item.fieldId)||!Array.isArray(item.sourceIds)||!item.sourceIds.every(id)||new Set(item.sourceIds).size!==item.sourceIds.length){block('field-sources','字段文献列表无法安全处理。',r.id);continue;}
      map.set(item.fieldId,item.sourceIds);
    }return map;
  };
  const sourcesByRecord=new Map(records.map(r=>[r!.id,fieldSources(r as unknown as Json)]));
  const mapping=new Map<string,string|null>();
  for(const m of op.fieldMappings??[]){
    const owner=records.find(r=>r!.id===m.recordId),key=JSON.stringify([m.recordId,m.fieldId]);
    if(!owner||!decoded.editor.schema.getRecordType(owner.typeId)?.fields.some(f=>f.id===m.fieldId)||mapping.has(key)||m.targetFieldId!==null&&!fieldIds.has(m.targetFieldId))block('field-mapping','字段对应选择无效。',m.fieldId);
    else mapping.set(key,m.targetFieldId);
  }
  if(crossType)for(const r of [keep,remove])for(const f of decoded.editor.schema.getRecordType(r.typeId)!.fields)
    if(Object.hasOwn(r.fields,f.id)||(sourcesByRecord.get(r.id)?.get(f.id)?.length??0)>0){
      const key=JSON.stringify([r.id,f.id]);
      if(!mapping.has(key))block('field-mapping','请明确对应或放弃已有字段及其文献。',`${r.id}/${f.id}`);
      else if(mapping.get(key)===null)unmappedFields.push({recordId:r.id,fieldId:f.id,value:Object.hasOwn(r.fields,f.id)?{present:true,value:copy(r.fields[f.id])}:{present:false},sourceIds:copy(sourcesByRecord.get(r.id)?.get(f.id)??[])});
    }
  const fieldEntries:{fieldId:string;sourceIds:string[]}[]=[];
  for(const f of type.fields){
    const original:FusionFieldOrigin[]=crossType?[keep,remove].flatMap(r=>decoded.editor.schema.getRecordType(r.typeId)!.fields.filter(source=>mapping.get(JSON.stringify([r.id,source.id]))===f.id).map(source=>({recordId:r.id,fieldId:source.id,value:Object.hasOwn(r.fields,source.id)?{present:true as const,value:copy(r.fields[source.id])}:{present:false as const},sourceIds:copy(sourcesByRecord.get(r.id)?.get(source.id)??[])}))):[keep,remove].map(r=>({recordId:r.id,value:Object.hasOwn(r.fields,f.id)?{present:true,value:copy(r.fields[f.id])}:{present:false},sourceIds:copy(sourcesByRecord.get(r.id)?.get(f.id)??[])}));
    const all=[...new Set(original.flatMap(r=>r.sourceIds))],requested=Object.hasOwn(op.fieldSourceRemovals??{},f.id)?op.fieldSourceRemovals![f.id]:[];
    const valid=Array.isArray(requested)&&requested.every(id)&&new Set(requested).size===requested.length&&requested.every(x=>all.includes(x));
    if(!valid)block('field-sources','字段文献移除选择无效。',f.id);
    const selected=valid?requested:[];
    const sourceIds=all.filter(x=>!selected.includes(x));
    const sourceDetails=(ids:string[])=>ids.map(sourceId=>({sourceId,source:copy(graph.sources.get(sourceId)??null),recordIds:original.filter(r=>r.sourceIds.includes(sourceId)).map(r=>r.recordId)}));
    fieldImpacts.push({fieldId:f.id,original,finalValue:{present:false},retainedSources:sourceDetails(sourceIds),removedSources:sourceDetails(all.filter(x=>selected.includes(x)))});
    if(sourceIds.length)fieldEntries.push({fieldId:f.id,sourceIds});
  }
  const merged={...copy(keep),typeId:type.id,schemaVersion:type.version,fields:copy(op.fields)} as Json;
  const keepNote=keep.mailuoNote,removeNote=remove.mailuoNote;
  if(typeof keepNote==='string'&&typeof removeNote==='string')
    merged.mailuoNote=keepNote&&removeNote&&keepNote!==removeNote?`${keepNote}\n\n${removeNote}`:keepNote||removeNote;
  else if(removeNote!==undefined&&typeof removeNote==='string')merged.mailuoNote=removeNote;
  if((keep as unknown as Json).mailuoFieldSources!==undefined||(remove as unknown as Json).mailuoFieldSources!==undefined||fieldEntries.length)merged.mailuoFieldSources={format:'mailuo-field-sources',version:1,fields:fieldEntries};
  const graphOps:Json[]=[{type:'record.upsert',value:merged,expectedRevision:keep.revision??0}];
  const owners=[...[...graph.records.values()].map(owner=>({owner,isRelation:false})),...[...graph.relations.values()].map(owner=>({owner,isRelation:true}))];
  for(const {owner,isRelation} of owners){
    const definition=isRelation?decoded.editor.schema.getRelationType(owner.typeId):decoded.editor.schema.getRecordType(owner.typeId);
    if(!isRelation&&(owner.id===keep.id||owner.id===remove.id))continue;
    const value=copy(owner) as Json;let changed=false;
    for(const f of definition?.fields??[])if(f.dataType==='record-reference'&&value.fields[f.id]===remove.id){value.fields[f.id]=keep.id;changed=true;references.push({kind:isRelation?'relation-field':'record-field',id:owner.id,fieldId:f.id});}
    if(isRelation){
      const before=copy(value.roles),semanticsBefore=copy(value.mailuoSemantics);
      for(const role of Object.keys(value.roles))if(value.roles[role].includes(remove.id)){
        value.roles[role]=[...new Set(value.roles[role].map((x:string)=>x===remove.id?keep.id:x))];changed=true;
      }
      const baseRoleChanged=Object.values(before as Record<string,string[]>).some(ids=>ids.includes(keep.id)||ids.includes(remove.id));
      const relationType=decoded.editor.schema.getRelationType(owner.typeId);
      if(Object.entries(value.roles as Record<string,string[]>).some(([role,ids])=>ids.includes(keep.id)&&relationType?.roles[role]?.allowedTypes?.length&&!relationType.roles[role]!.allowedTypes!.includes(type.id)))
        block('relation-type','关系的参与角色不接受所选目标类型，请先调整关系或选择其他类型。',owner.id);
      // Semantic assertions carry their own role assignments and typed record references.
      // Record fusion must remap them alongside the compatibility/base relation fields.
      if(value.mailuoSemantics){
        for(const semantic of value.mailuoSemantics.items){
          for(const role of Object.keys(semantic.roles)){
            if(semantic.roles[role].includes(remove.id)){
              semantic.roles[role]=[...new Set(semantic.roles[role].map((id:string)=>id===remove.id?keep.id:id))];
              changed=true;
            }
          }
          const semanticType=decoded.editor.schema.getRelationType(semantic.relationTypeId);
          for(const field of semanticType?.fields??[])if(field.dataType==='record-reference'&&semantic.fields[field.id]===remove.id){
            semantic.fields[field.id]=keep.id;changed=true;
          }
        }
      }
      if(baseRoleChanged||JSON.stringify(semanticsBefore)!==JSON.stringify(value.mailuoSemantics))
        relations.push({id:owner.id,relation:copy(owner),before,after:copy(value.roles),semanticsBefore,semanticsAfter:copy(value.mailuoSemantics)});
    }
    if(changed)graphOps.push({type:isRelation?'relation.upsert':'record.upsert',value,expectedRevision:owner.revision??0});
  }
  // A chosen field may itself reference either of the two records.
  for(const f of type.fields)if(f.dataType==='record-reference'&&merged.fields[f.id]===remove.id){merged.fields[f.id]=keep.id;references.push({kind:'record-field',id:keep.id,fieldId:f.id});}
  for(const impact of fieldImpacts)impact.finalValue=Object.hasOwn(merged.fields,impact.fieldId)?{present:true,value:copy(merged.fields[impact.fieldId])}:{present:false};
  graphOps.push({type:'record.delete',id:remove.id,expectedRevision:remove.revision??0});
  // Only references already attached to a mapped source field may carry an
  // unresolved source into the fused record. The temporary editor is detached
  // from the workspace and is used solely to validate this fusion candidate.
  let stagedEditor=decoded.editor;
  const inheritedMissing=new Set<string>();
  for(const f of type.fields.filter(sourceReferenceKind)){
    const selected=declaredSourceIds(merged.fields,[f]);
    const allowed=new Set([keep,remove].flatMap(r=>decoded.editor.schema.getRecordType(r.typeId)!.fields
      .filter(source=>!!sourceReferenceKind(source)&&(crossType?mapping.get(JSON.stringify([r.id,source.id]))===f.id:source.id===f.id))
      .flatMap(source=>declaredSourceIds(r.fields,[source]))));
    for(const sourceId of selected)if(!graph.sources.has(sourceId)){if(!allowed.has(sourceId))block('field-sources','新选择的来源不存在。',f.id);else inheritedMissing.add(sourceId);}
  }
  for(const entry of fieldEntries)for(const sourceId of entry.sourceIds)if(!graph.sources.has(sourceId))inheritedMissing.add(sourceId);
  if(inheritedMissing.size&&!blockers.some(b=>b.kind==='field-sources'||b.kind==='field-mapping')){
    const detached=decoded.editor.snapshot,previous=detached.records.get(keep.id)!;
    detached.records.set(keep.id,{...previous,typeId:merged.typeId,schemaVersion:merged.schemaVersion,fields:copy(merged.fields),
      ...(merged.mailuoFieldSources!==undefined?{mailuoFieldSources:copy(merged.mailuoFieldSources)}:{})});
    stagedEditor=new WorkspaceEditor(detached,decoded.editor.schema,{allowIncompleteRelations:true});
  }
  try{stagedEditor.transact(graphOps as any);}catch(error){block('graph-constraint',error instanceof Error?error.message:String(error));}
  const afterGraph=stagedEditor.snapshot;
  candidate.records=raw.records.filter((r:Json)=>r.id!==remove.id).map((r:Json)=>copy(afterGraph.records.get(r.id)??r));
  candidate.relations=raw.relations.map((r:Json)=>copy(afterGraph.relations.get(r.id)??r));
  try{
    const presentation=resolvePresentation(decoded.editor.schema.toJSON(),view),description=describeFusionRecord(remove,decoded.editor.schema.getRecordType(remove.typeId),presentation);
    const sourceDisplay=nodes.find(n=>n!.entityId===remove.id)!;
    const layer=config.config.layers.find(l=>l.id===sourceDisplay.layerId);
    addFusionAlias(candidate,remove.id,keep.id,{...description,
      display:{viewName:typeof view.label==='string'&&view.label.trim()?view.label.trim():'未命名视图',layerName:layer?.name?.trim()||'未命名图层',position:sourceDisplay.position?{x:sourceDisplay.position.x,y:sourceDisplay.position.y}:null}});
  }catch(error){block('fusion-alias',String(error),'workspace.mailuoRecordFusionAliases');}
  const usedActivity=new Set<string>();
  try{
    const next=(raw.contexts??[]).map((original:Json)=>{
      const result=remapContextDocument(original,(value)=>value===remove.id?keep.id:value);
      if(!result.changes.length)return original;
      const next=result.document,contextId=original.context.id;
      const flags=[keep.id,remove.id].map(value=>(original.context.activityRecordIds??[]).includes(value));
      let mentionsKeep=false;remapContextDocument(original,value=>{if(value===keep.id)mentionsKeep=true;return value;});
      const kinds=[...new Set(original.memberships.filter((m:Json)=>['record','activity'].includes(m.subject.kind)&&[keep.id,remove.id].includes(m.subject.id)).map((m:Json)=>m.subject.kind))];
      const conflicting=mentionsKeep&&(flags[0]!==flags[1]||kinds.length>1);
      const choice=op.contextActivityChoices?.find(c=>c.contextId===contextId);
      const names=new Map([keep,remove].map(record=>[record.id,describeFusionRecord(record,decoded.editor.schema.getRecordType(record.typeId)!,resolvePresentation(decoded.editor.schema.toJSON(),view)).name||'未命名对象']));
      const occurrences=[
        ...original.memberships.filter((m:Json)=>['record','activity'].includes(m.subject.kind)&&[keep.id,remove.id].includes(m.subject.id)).map((m:Json)=>({
          resource:'membership',id:m.id,recordId:m.subject.id,object:m.subject.id===keep.id?'keep':'remove',recordName:names.get(m.subject.id),beforeKind:m.subject.kind,section:original.sections.find((s:Json)=>s.id===m.sectionId)?.label??'未命名单元',role:m.role})),
        ...original.anchors.filter((a:Json)=>['record','activity'].includes(a.subject.kind)&&[keep.id,remove.id].includes(a.subject.id)).map((a:Json)=>({
          resource:'anchor',id:a.id,recordId:a.subject.id,object:a.subject.id===keep.id?'keep':'remove',recordName:names.get(a.subject.id),beforeKind:a.subject.kind,basis:a.basis,reason:a.reason??''})),
      ];
      const kindLabel=(kind:string)=>kind==='activity'?'活动对象':'普通对象';
      const kindChanges=(kind:'record'|'activity')=>occurrences.filter(x=>x.beforeKind!==kind).map(x=>{
        const owner=x.object==='keep'?'保留对象':'被并入对象';
        const scope=x.resource==='membership'?`单元「${x.section}」的成员（${x.role||'未填写角色'}）`:
          `锚点（${x.basis==='historical_relation'?'历史关系':x.basis==='view_navigation'?'视图导航':'研究者定义'}${x.reason?' · '+x.reason:''}）`;
        return {...x,afterKind:kind,summary:`${scope}：${owner}「${x.recordName}」从${kindLabel(x.beforeKind)}改为${kindLabel(kind)}`};
      });
      contextImpacts.push({contextId,contextLabel:original.context.label,changes:result.changes,activity:{keep:flags[0],remove:flags[1],kinds,choice:choice?.kind??null,
        occurrences,options:conflicting?{record:{resultIsActivity:false,kindChanges:kindChanges('record')},activity:{resultIsActivity:true,kindChanges:kindChanges('activity')}}:null}});
      if(conflicting){
        if(!choice)block('context-activity-choice','专题中两个对象的活动标记不同，请明确选择融合后的状态。',contextId);
        else{
          usedActivity.add(contextId);
          const activities=next.context.activityRecordIds??[];
          if(choice.kind==='record')next.context.activityRecordIds=activities.filter((x:string)=>x!==keep.id);
          else if(!activities.includes(keep.id))next.context.activityRecordIds=[...activities,keep.id];
          for(const m of next.memberships)if(['record','activity'].includes(m.subject.kind)&&m.subject.id===keep.id)m.subject.kind=choice.kind;
          for(const a of next.anchors)if(['record','activity'].includes(a.subject.kind)&&a.subject.id===keep.id)a.subject.kind=choice.kind;
        }
      }
      // Relation roles are validated by the graph schema. The current context
      // contract requires an existing relation, not a fabricated two-role rule.
      if(!op.contextTimestamp){block('context-timestamp','专题改接需要明确的提交时间。',contextId);return next;}
      const versions=(raw.contextVersions??[]).filter((x:Json)=>x.context.id===contextId);
      const revision=Math.max(original.context.version,...versions.map((x:Json)=>x.context.version))+1;
      const prior=[original,...versions].sort((a:Json,b:Json)=>b.context.version-a.context.version)[0];
      Object.assign(next.context,{version:revision,updatedAt:op.contextTimestamp,revisionHistory:[...prior.context.revisionHistory,{revision,author:next.context.author,at:op.contextTimestamp,summary:'融合对象并更新专题引用',ops:1}]});
      return next;
    });
    for(const choice of op.contextActivityChoices??[])if(!usedActivity.has(choice.contextId))block('context-activity-choice','活动状态选择未对应需要处理的专题。',choice.contextId);
    if(contextImpacts.length&&!blockers.some(b=>b.kind.startsWith('context-')))commitContextSet(candidate,next);
  }catch(error){block('context-constraint',error instanceof Error?error.message:String(error));}
  const removedDisplay=op.displayIds.find(x=>x!==op.keepDisplayId)!,removedByView=new Map<string,Set<string>>(),removedBranches=new Set<string>(),usedChoices=new Set<string>();
  const usedLayouts=new Set<string>();
  for(const v of decoded.views){
    const viewCopy=copy(v) as Json;
    const migratePosition=(positions:Json,fixed:Json|undefined,contextId?:string)=>{
      if(!object(positions)||fixed!==undefined&&!object(fixed)){block('layout-format','位置数据结构无法识别。',`${v.id}/${contextId??'positions'}`);return;}
      const has=(x:Json|undefined,key:string)=>!!x&&Object.hasOwn(x,key);
      const from=(key:string)=>({position:has(positions,key)?{present:true,value:copy(positions[key])}:{present:false},fixed:has(fixed,key)?{present:true,value:copy(fixed![key])}:{present:false}});
      const a=from(keep.id),b=from(remove.id);
      if(!b.position.present&&!b.fixed.present)return;
      const both=a.position.present||a.fixed.present,conflict=both&&!sameValue(a,b);
      const selection=op.layoutChoices?.find(c=>c.viewId===v.id&&c.contextId===contextId);
      const key=JSON.stringify([v.id,contextId??null]);
      layoutImpacts.push({viewId:v.id,contextId:contextId??null,keep:a,remove:b,conflict,choice:selection?.from??null});
      if(conflict&&!selection){block('layout-choice','两个对象在同一布局的位置或固定状态不同，请明确选择。',`${v.id}/${contextId??'positions'}`);return;}
      if(selection)usedLayouts.add(key);
      const chosen=selection?.from==='keep'?a:b,discarded=selection?.from==='keep'?b:a;
      if(!sameValue(chosen,discarded))for(const entry of [discarded.position,discarded.fixed])if(entry.present&&object(entry.value)&&!only(entry.value,['x','y']))block('layout-extension','被舍弃的位置含无法安全处理的扩展。',`${v.id}/${contextId??'positions'}`);
      delete positions[remove.id];if(fixed)delete fixed[remove.id];
      if(chosen.position.present)Object.defineProperty(positions,keep.id,{value:copy(chosen.position.value),enumerable:true,writable:true,configurable:true});else delete positions[keep.id];
      if(fixed){if(chosen.fixed.present)Object.defineProperty(fixed,keep.id,{value:copy(chosen.fixed.value),enumerable:true,writable:true,configurable:true});else delete fixed[keep.id];}
    };
    migratePosition(viewCopy.positions,undefined);
    if(viewCopy.contextLayouts!==undefined){
      if(!object(viewCopy.contextLayouts)){if(contains(viewCopy.contextLayouts,remove.id))block('layout-format','受影响的专题布局结构无法识别。',v.id);}
      else for(const [contextId,layout] of Object.entries(viewCopy.contextLayouts)){
        if(!object(layout)||!object(layout.positions)||layout.fixed!==undefined&&!object(layout.fixed)){if(contains(layout,remove.id))block('layout-format','受影响的专题布局结构无法识别。',`${v.id}/${contextId}`);continue;}
        migratePosition(layout.positions,layout.fixed,contextId);
      }
    }
    candidate.views=candidate.views.map((x:Json)=>x.id===v.id?viewCopy:x);
    const inspected=inspectAuthoredDisplay(v);
    if(inspected.status!=='authored'){
      if(Object.hasOwn(v,'authoredDisplay'))block('view-format','视图显示结构无法识别。',v.id);
      continue;
    }
    const cfg=copy(inspected.config) as any,affected=cfg.nodeDisplays.filter((n:Json)=>n.entityId===remove.id||v.id===op.viewId&&op.displayIds.includes(n.id));
    const affectedRelations=cfg.relationDisplays.filter((d:Json)=>d.branches.some((b:Json)=>b.participantId===remove.id||v.id===op.viewId&&b.nodeDisplayId===removedDisplay));
    if(!affected.length&&!affectedRelations.length)continue;
    const styles=inspectAuthoredStyles(v);
    if(styles.status==='occupied')block('view-style','视图样式无法识别。',v.id);
    const style=styles.status==='authored'?copy(styles.config) as any:undefined;
    if(v.id===op.viewId&&style){
      const entries=style.node?.displays?.filter((s:Json)=>op.displayIds.includes(s.nodeDisplayId))??[];
      for(const entry of entries)if(!supportsExistingLayerStyleCopy({format:'mailuo-authored-styles',version:1,node:{displays:[entry]}}))
        block('view-style','选中的节点显示样式含无法安全处理的扩展。',`${v.id}/${entry.nodeDisplayId}`);
    }
    for(const n of affected){
      displays.push({viewId:v.id,id:n.id,entityId:n.entityId,layerId:n.layerId,layerName:cfg.layers.find((layer:Json)=>layer.id===n.layerId)?.name??'未命名图层',position:copy(n.position??null),style:copy(style?.node?.displays?.find((s:Json)=>s.nodeDisplayId===n.id)?.style??null)});
      if(!only(n,['id','entityId','layerId','position','fixed','mailuoParentDisplayId','mailuoCollapsed','mailuoTopicSide'])||n.position&&!only(n.position,['x','y']))block('display-extension','节点显示含未知扩展。',`${v.id}/${n.id}`);
      if(n.entityId===remove.id)n.entityId=keep.id;
    }
    if(v.id===op.viewId){
      const survivor=cfg.nodeDisplays.find((n:Json)=>n.id===op.keepDisplayId),position=cfg.nodeDisplays.find((n:Json)=>n.id===op.positionFromDisplayId);
      if(Object.hasOwn(position,'position'))survivor.position=copy(position.position);else delete survivor.position;
      if(Object.hasOwn(position,'fixed'))survivor.fixed=position.fixed;else delete survivor.fixed;
      cfg.nodeDisplays=preserveTopicSides(cfg.nodeDisplays,retainTopicParents(cfg.nodeDisplays.filter((n:Json)=>n.id!==removedDisplay)),cfg.layers);
      if(style?.node?.displays){
        const original=style.node.displays.find((s:Json)=>s.nodeDisplayId===op.styleFromDisplayId);
        style.node.displays=style.node.displays.filter((s:Json)=>!op.displayIds.includes(s.nodeDisplayId));
        if(original)style.node.displays.push({...copy(original),nodeDisplayId:op.keepDisplayId});
      }
      removedByView.set(v.id,new Set([removedDisplay]));
      for(const t of cfg.transitions??[])if(t.upperNodeDisplayId===removedDisplay||t.lowerNodeDisplayId===removedDisplay){
        if(!only(t,['id','upperNodeDisplayId','lowerNodeDisplayId'])){block('transition-extension','层间对应含未知扩展。',`${v.id}/${t.id}`);continue;}
        if(t.upperNodeDisplayId===removedDisplay)t.upperNodeDisplayId=op.keepDisplayId;
        if(t.lowerNodeDisplayId===removedDisplay)t.lowerNodeDisplayId=op.keepDisplayId;
        const a=cfg.nodeDisplays.find((n:Json)=>n.id===t.upperNodeDisplayId),b=cfg.nodeDisplays.find((n:Json)=>n.id===t.lowerNodeDisplayId);
        if(!a||!b||a.id===b.id||a.layerId===b.layerId||cfg.transitions.some((x:Json)=>x.id!==t.id&&x.upperNodeDisplayId===t.upperNodeDisplayId&&x.lowerNodeDisplayId===t.lowerNodeDisplayId))block('transition','层间对应改接后无法安全保留。',`${v.id}/${t.id}`);
      }
    }
    for(const d of affectedRelations){
      if(!only(d,['id','relationId','layerId','branches','mailuoVisibleSemanticIds'])||d.branches.some((b:Json)=>!only(b,['id','role','participantId','nodeDisplayId','semanticId'])))block('branch-extension','关系显示或分支含未知扩展。',`${v.id}/${d.id}`);
      const originalParticipants=new Map<string,string>(d.branches.map((b:Json)=>[b.id,b.participantId]));
      for(const b of d.branches){if(b.participantId===remove.id)b.participantId=keep.id;if(v.id===op.viewId&&b.nodeDisplayId===removedDisplay)b.nodeDisplayId=op.keepDisplayId;}
      const groups=new Map<string,Json[]>();
      for(const b of d.branches){const key=JSON.stringify([b.semanticId,b.role,b.participantId,b.nodeDisplayId]),list=groups.get(key)??[];list.push(b);groups.set(key,list);}
      for(const group of groups.values())if(group.length>1&&group.some(b=>originalParticipants.get(b.id)===remove.id)&&group.some(b=>originalParticipants.get(b.id)===keep.id)){
        const choice=op.branchChoices.find(c=>c.viewId===v.id&&c.displayId===d.id&&c.role===group[0].role&&(c.nodeDisplayId===undefined||c.nodeDisplayId===group[0].nodeDisplayId)&&group.some(b=>b.id===c.keepBranchId));
        if(choice)usedChoices.add(choiceKey(choice));
        branchConflicts.push({viewId:v.id,displayId:d.id,relationId:d.relationId,role:group[0].role,nodeDisplayId:group[0].nodeDisplayId,branchIds:group.map(b=>b.id),styles:group.map(b=>({branchId:b.id,originalParticipantId:originalParticipants.get(b.id),style:style?.edge?.displays?.find((s:Json)=>s.displayId===d.id)?.branches?.find((s:Json)=>s.branchId===b.id)?.style??null}))});
        if(!choice||!group.some(b=>b.id===choice.keepBranchId)){block('branch-choice','融合后的重复角色分支需要明确选择。',`${v.id}/${d.id}/${group[0].role}`);continue;}
        const removed=group.filter(b=>b.id!==choice.keepBranchId).map(b=>b.id);for(const id of removed)removedBranches.add(id);
        const entry=style?.edge?.displays?.find((s:Json)=>s.displayId===d.id);
        const removedStyles=entry?.branches?.filter((b:Json)=>removed.includes(b.branchId))??[];
        for(const branchStyle of removedStyles)if(!supportsExistingLayerStyleCopy({format:'mailuo-authored-styles',version:1,edge:{displays:[{displayId:d.id,branches:[branchStyle]}]}}))
          block('view-style','要移除的关系分支样式含无法安全处理的扩展。',`${v.id}/${d.id}/${branchStyle.branchId}`);
        const scoped=removedByView.get(v.id)??new Set<string>();removed.forEach(id=>scoped.add(id));removedByView.set(v.id,scoped);
        d.branches=d.branches.filter((b:Json)=>!removed.includes(b.id));
        if(entry?.branches)entry.branches=entry.branches.filter((b:Json)=>!removed.includes(b.branchId));
      }
    }
    try{
      const editor=new ViewEditor(viewCopy as any),edits:any[]=[{type:'view.setting',key:'authoredDisplay',value:cfg}];if(style&&!sameValue(style,styles.status==='authored'?styles.config:undefined))edits.push({type:'view.setting',key:'authoredStyles',value:style});
      editor.transact(edits,afterGraph);candidate.views=candidate.views.map((x:Json)=>x.id===v.id?editor.view:x);
    }catch(error){block('view-constraint',error instanceof Error?error.message:String(error),v.id);}
  }
  for(const choice of op.layoutChoices??[])if(!usedLayouts.has(JSON.stringify([choice.viewId,choice.contextId??null])))block('layout-choice','位置选择未对应受影响布局。',`${choice.viewId}/${choice.contextId??'positions'}`);
  for(const choice of op.branchChoices)if(!usedChoices.has(choiceKey(choice)))block('branch-choice','所选分支不对应需要归并的角色。',`${choice.viewId}/${choice.displayId}/${choice.role}`);
  for(const c of candidate.citations??[])if(c.target?.kind==='record'&&(c.target.id===remove.id||c.target.id===keep.id)){
    citations.push({citation:copy(c),from:c.target.id,to:keep.id});if(c.target.id===remove.id)c.target.id=keep.id;
  }
  const removedNonBranch=new Set([remove.id,removedDisplay]);
  const incomplete=new Set(['graph-constraint','view-format','view-style','view-constraint','branch-choice','branch-multiplicity','transition','separation','layout-choice','layout-format','context-constraint','context-activity-choice','context-timestamp']);
  const opaque=blockers.some(b=>incomplete.has(b.kind))?[]:opaqueDeletionReferences(raw,candidate,new Set([remove.id]),removedByView,removedBranches,removedNonBranch,remove.id);
  for(const resource of opaque){
    const context=resource.startsWith('workspace.contexts.'),organization=resource.startsWith('workspace.organization.');
    block(context?'context-reference':organization?'organization-reference':'opaque-reference',
      context?'专题仍引用被融合对象，需明确如何改接。':organization?'组织资料仍引用被融合对象，需明确如何改接。':'其他资料仍引用被融合对象或被移除显示。',resource);
  }
  if(!blockers.length){
    try{assertNoNewInvalidRelationBranches(raw,candidate,new Set(relations.map((r:any)=>r.id)));await decodeWorkspaceV3(JSON.stringify(candidate));}
    catch(error){block('validation',error instanceof Error?error.message:String(error));}
  }
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('工作区或融合选择在预览时变化。');
  changes.push({kind:'record-fusion',keepRecordId:keep.id,removeRecordId:remove.id});
  return {operation:op,previewSha256,keepRecordId:keep.id,removeRecordId:remove.id,records:records.map(copy),relationCounts,relations,references,displays,citations,fieldImpacts,unmappedFields,separationImpact,branchConflicts,contextImpacts,layoutImpacts,blockers,canCommit:!blockers.length,baseline:raw,candidate,changes};
}
export function publicRecordFusionPreview(plan:RecordFusionPreview){const {baseline:_,candidate:__,changes:___,...result}=plan;return copy(result);}
