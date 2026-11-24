import {decodeWorkspaceVersioned,type PortablePackV2,type PortablePackV3} from '../../package-io/src/index.js';
import {parseCitation,parseSourceVersions,validateCitationResources} from '../../citation-engine/src/index.js';
import {AUTHORED_DISPLAY_KEY,EDGE_STYLE_PROPERTIES,ViewEditor,diagnoseAuthoredDisplay,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import type {AuthoredDisplayConfig,RelationEntity,RelationTypeDefinition} from '../../core-model/src/index.js';
import {declaredSourceIds,sourceReferenceKind,sourceReferenceIssues} from '../../core-model/src/source-references.js';
import {sameValue} from './value-equality.js';
import {reservedWorkspaceStrings} from './copy-citation-transaction.js';

type Workspace=PortablePackV2|PortablePackV3;
export interface RelationReconnectOperation {
  type:'relation.branch.reconnect';viewId:string;displayId:string;branchId:string;targetNodeDisplayId:string;expectedRelationRevision:number;
  expectedPreviewSha256?:string;
  split?:{relationId:string;citationIds:{oldId:string;newId:string}[]};
}
export interface RelationReconnectBlocker {kind:string;message:string;}
export interface RelationReconnectEndpoint {nodeDisplayId:string;entityId:string;label:string;layerId:string;layerLabel:string;}
export interface RelationReconnectCitation {oldId:string;newId?:string;sourceIds:string[];}
export interface RelationReconnectPreview {
  format:'mailuo-relation-reconnect-preview';version:1;operation:RelationReconnectOperation;baseline:Workspace;
  previewSha256:string;
  mode:'display-only'|'in-place'|'split'|'unavailable';viewLabel?:string;relationId?:string;relationLabel?:string;role?:string;
  from?:RelationReconnectEndpoint;to?:RelationReconnectEndpoint;
  otherDisplays:{viewId:string;viewLabel:string;displayId:string;layerId:string;layerLabel:string}[];citations:RelationReconnectCitation[];
  preservedSources:{id:string;label:string}[];
  blockers:RelationReconnectBlocker[];canCommit:boolean;
}
export interface RelationReconnectHistory {
  format:'mailuo-relation-reconnect-history';version:1;before:Workspace;after:Workspace;operation:RelationReconnectOperation;
}

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const label=(v:unknown,id:string)=>text(v)?v:id;
function requireJson(value:unknown,path='value',seen=new Set<object>()):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
  if(!value||typeof value!=='object'||seen.has(value))throw Error(`${path} is not a preservable JSON value`);
  const proto=Object.getPrototypeOf(value);
  if(!Array.isArray(value)&&proto!==Object.prototype&&proto!==null)throw Error(`${path} is not a JSON object`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`${path} contains a symbol`);
  for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    if(Array.isArray(value)&&key==='length')continue;
    if(!descriptor.enumerable||!Object.hasOwn(descriptor,'value'))throw Error(`${path} has a non-data property`);
  }
  seen.add(value);
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`${path} has an unsupported array property`);
    for(let i=0;i<value.length;i++){if(!Object.hasOwn(value,String(i)))throw Error(`${path} has an array hole`);requireJson(value[i],`${path}[${i}]`,seen);}
  }else for(const [key,item] of Object.entries(value))requireJson(item,`${path}.${key}`,seen);
  seen.delete(value);
}
function validOperation(input:unknown):asserts input is RelationReconnectOperation{
  requireJson(input,'operation');
  if(!object(input)||input.type!=='relation.branch.reconnect'||
    Object.keys(input).some(key=>!['type','viewId','displayId','branchId','targetNodeDisplayId','expectedRelationRevision','expectedPreviewSha256','split'].includes(key))||
    !text(input.viewId)||!text(input.displayId)||!text(input.branchId)||!text(input.targetNodeDisplayId)||
    !Number.isSafeInteger(input.expectedRelationRevision)||Number(input.expectedRelationRevision)<0||
    input.expectedPreviewSha256!==undefined&&(typeof input.expectedPreviewSha256!=='string'||!/^[0-9a-f]{64}$/.test(input.expectedPreviewSha256)))throw Error('invalid reconnect operation');
  if(input.split!==undefined){
    const split=input.split;
    if(!object(split)||Object.keys(split).some(key=>!['relationId','citationIds'].includes(key))||!text(split.relationId)||!Array.isArray(split.citationIds)||
      split.citationIds.some(item=>!object(item)||Object.keys(item).some(key=>!['oldId','newId'].includes(key))||!text(item.oldId)||!text(item.newId)))
      throw Error('invalid reconnect split');
  }
}
function includesIdentity(value:unknown,id:string):boolean{
  if(value===id)return true;
  if(Array.isArray(value))return value.some(item=>includesIdentity(item,id));
  return object(value)&&Object.entries(value).some(([key,item])=>key===id||includesIdentity(item,id));
}
function unknownProperties(value:unknown,known:readonly string[],ids:readonly string[]):boolean{
  return object(value)&&Object.entries(value).some(([key,item])=>!known.includes(key)&&
    ids.some(id=>key===id||includesIdentity(item,id)));
}
/** Recognized text and style properties are not identity references; unknown extensions remain opaque. */
function opaqueStyleReferences(view:Parameters<typeof inspectAuthoredStyles>[0],ids:string[],scope?:{displayId:string;layerId:string}):boolean{
  const inspected=inspectAuthoredStyles(view);
  if(inspected.status==='absent')return false;
  if(inspected.status==='occupied')return ids.some(id=>includesIdentity(inspected.value,id));
  const styles=inspected.config as unknown as Record<string,unknown>,edge=styles.edge;
  if(unknownProperties(styles,['format','version','edge','node'],ids)||
    unknownProperties(edge,['defaults','layers','rules','displays'],ids))return true;
  function edgeStyle(value:unknown):boolean{
    if(unknownProperties(value,EDGE_STYLE_PROPERTIES,ids))return true;
    return object(value)&&(unknownProperties(value.widthPx,['fieldId','domain','rangePx','fallback'],ids)||
      unknownProperties(value.direction,['fromRole','toRole'],ids));
  }
  function nodeStyle(value:unknown):boolean{
    if(unknownProperties(value,['shape','fill','stroke','labels'],ids))return true;
    if(!object(value)||!object(value.labels))return false;
    if(unknownProperties(value.labels,['overview','detail','selected'],ids))return true;
    return Object.values(value.labels).some(spec=>object(spec)&&(
      unknownProperties(spec,['fields','separator','fallback'],ids)||
      Array.isArray(spec.fields)&&spec.fields.some(field=>unknownProperties(field,['fieldId','fallback'],ids))));
  }
  function scanScope(value:unknown,kind:'edge'|'node'):boolean{
    if(unknownProperties(value,['defaults','layers','rules','displays'],ids))return true;
    if(!object(value))return false;
    const style=kind==='edge'?edgeStyle:nodeStyle;
    if(style(value.defaults))return true;
    if(Array.isArray(value.layers)&&value.layers.some(item=>object(item)&&(!scope||item.layerId===scope.layerId)&&
      (unknownProperties(item,['layerId','style'],ids)||style(item.style))))return true;
    if(Array.isArray(value.rules)&&value.rules.some(item=>object(item)&&(
      unknownProperties(item,['id','priority','match','style'],ids)||style(item.style)||
      unknownProperties(item.match,['layerId','typeId','field'],ids)||
      object(item.match)&&unknownProperties(item.match.field,['fieldId','equals'],ids))))return true;
    return Array.isArray(value.displays)&&value.displays.some(item=>object(item)&&(!scope||item.displayId===scope.displayId)&&(
      kind==='node'?(unknownProperties(item,['nodeDisplayId','style'],ids)||style(item.style)):
        (unknownProperties(item,['displayId','style','branches'],ids)||style(item.style)||
        Array.isArray(item.branches)&&item.branches.some(branch=>object(branch)&&
          (unknownProperties(branch,['branchId','style'],ids)||style(branch.style))))));
  }
  return scanScope(edge,'edge')||!scope&&scanScope(styles.node,'node');
}
function opaqueCitation(citation:Record<string,unknown>,ids:string[]):boolean{
  if(unknownProperties(citation,['id','target','locator','originalLocator','history','status'],ids)||
    unknownProperties(citation.target,['kind','id'],ids))return true;
  const locators=[citation.locator,citation.originalLocator,...(Array.isArray(citation.history)?citation.history:[])];
  return locators.some(locator=>object(locator)&&(
    unknownProperties(locator,['sourceId','versionId','pageId','range','excerpt'],ids)||
    unknownProperties(locator.range,['start','end'],ids)));
}
/** Conservatively split if live contexts or opaque resources refer to the relation. */
function externallyReferenced(raw:Workspace,relationId:string):boolean{
  if(includesIdentity(raw.contexts,relationId)||includesIdentity(raw.contextVersions,relationId)||includesIdentity(raw.organization,relationId))return true;
  const roots=new Set(['format','formatVersion','id','schema','records','relations','sources','views','exchange','contexts','contextVersions','citations','sourceVersions','organization']);
  if(Object.entries(raw).some(([key,value])=>!roots.has(key)&&(key===relationId||includesIdentity(value,relationId))))return true;
  if((raw.citations??[]).some(item=>object(item)&&opaqueCitation(item,[relationId])))return true;
  if(includesIdentity(raw.schema.presentation,relationId))return true;
  for(const definition of [...raw.schema.recordTypes,...raw.schema.relationTypes]){
    if(unknownProperties(definition,['id','version','label','fields','roles'],[relationId]))return true;
    for(const field of definition.fields??[])if(unknownProperties(field,['id','label','dataType','required','defaultValue','validation','presentation'],[relationId])||
      includesIdentity(field.presentation,relationId))return true;
  }
  for(const version of raw.sourceVersions??[])if(object(version)){
    if(unknownProperties(version,['sourceId','versionId','label','pages'],[relationId]))return true;
    if(Array.isArray(version.pages)&&version.pages.some(page=>unknownProperties(page,['pageId','text'],[relationId])))return true;
  }
  for(const resource of [...raw.records,...raw.relations,...raw.sources]){
    if(!object(resource))continue;
    const typed=text(resource.typeId)&&object(resource.fields);
    for(const [key,value] of Object.entries(resource)){
      if((typed?['id','typeId','schemaVersion','fields','roles','revision']:['id','name','title','note','date','url','uri','evidence_level','archive_id']).includes(key))continue;
      if(key===relationId||includesIdentity(value,relationId))return true;
    }
    if(object(resource.fields)&&text(resource.typeId)){
      const definitions='roles' in resource?raw.schema.relationTypes:raw.schema.recordTypes;
      const type=definitions.find(item=>item.id===resource.typeId);
      for(const field of type?.fields??[]){
        if((field.dataType==='array'||field.dataType==='object')&&!(sourceReferenceKind(field,'roles' in resource?resource.typeId:undefined)==='list')&&
          includesIdentity(resource.fields[field.id],relationId))return true;
      }
    }
  }
  for(const view of raw.views){
    for(const [key,value] of Object.entries(view)){
      if(['id','label','positions','authoredDisplay'].includes(key))continue;
      if(key==='authoredStyles'){
        if(opaqueStyleReferences(view,[relationId]))return true;
        continue;
      }
      if(key===relationId||includesIdentity(value,relationId))return true;
    }
    const inspected=inspectAuthoredDisplay(view);
    if(inspected.status!=='authored'){
      if(includesIdentity(view.authoredDisplay,relationId))return true;
      continue;
    }
    const config=inspected.config as unknown as Record<string,unknown>;
    for(const [key,value] of Object.entries(config)){
      if(['format','version','layers','nodeDisplays','relationDisplays','transitions'].includes(key))continue;
      if(key===relationId||includesIdentity(value,relationId))return true;
    }
    const identity=[relationId];
    for(const layer of inspected.config.layers)if(unknownProperties(layer,['id','name','visible'],identity))return true;
    for(const node of inspected.config.nodeDisplays)if(unknownProperties(node,['id','entityId','layerId','position','fixed'],identity)||
      unknownProperties(node.position,['x','y'],identity))return true;
    for(const display of inspected.config.relationDisplays){
      if(unknownProperties(display,['id','relationId','layerId','branches'],identity))return true;
      if(display.branches.some(branch=>unknownProperties(branch,['id','role','participantId','nodeDisplayId'],identity)))return true;
    }
    for(const route of inspected.config.transitions??[])if(unknownProperties(route,['id','upperNodeDisplayId','lowerNodeDisplayId'],identity))return true;
  }
  return false;
}
function citationSources(citation:Record<string,unknown>):string[]{
  return [...new Set([citation.locator,citation.originalLocator,...(Array.isArray(citation.history)?citation.history:[])]
    .flatMap(item=>object(item)&&text(item.sourceId)?[item.sourceId]:[]))];
}
function replaceParticipant(relation:RelationEntity,type:RelationTypeDefinition,role:string,oldId:string,newId:string,stillShown:boolean){
  const next=structuredClone(relation),old=next.roles[role]!;
  next.roles[role]=[...new Set(old.flatMap(id=>id!==oldId?[id]:stillShown?[id,newId]:[newId]))];
  let worsened=false;
  if(relation.mailuoRelationCompletion){
    const previous=new Map(relation.mailuoRelationCompletion.missing.map(item=>[item.role,item.actual]));
    const missing=Object.entries(type.roles).flatMap(([name,rule])=>{
      const actual=next.roles[name]?.length??0;return actual<rule.min?[{role:name,minimum:rule.min,actual}]:[];
    });
    worsened=missing.some(item=>!previous.has(item.role)||item.actual<previous.get(item.role)!);
    if(missing.length)next.mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',missing};
    else delete next.mailuoRelationCompletion;
  }
  return {next,worsened};
}

export async function previewRelationReconnect(input:unknown,operation:RelationReconnectOperation):Promise<RelationReconnectPreview>{
  requireJson(input,'workspace');validOperation(operation);
  const captured=structuredClone(input),op=structuredClone(operation);
  const decoded=await decodeWorkspaceVersioned(JSON.stringify(captured)),raw=decoded.raw;
  // Build a stable semantic operation independent of input key order and exclude its own proof.
  const reviewed={type:op.type,viewId:op.viewId,displayId:op.displayId,branchId:op.branchId,
    targetNodeDisplayId:op.targetNodeDisplayId,expectedRelationRevision:op.expectedRelationRevision,
    ...(op.split?{split:{relationId:op.split.relationId,citationIds:op.split.citationIds.map(item=>({oldId:item.oldId,newId:item.newId}))}}:{})};
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['mailuo-relation-reconnect-preview',1,captured,reviewed])));
  const previewSha256=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('reconnect preview is stale: input changed');
  const plan:RelationReconnectPreview={format:'mailuo-relation-reconnect-preview',version:1,operation:op,baseline:raw,previewSha256,
    mode:'unavailable',otherDisplays:[],citations:[],preservedSources:[],blockers:[],canCommit:false};
  const block=(kind:string,message:string)=>{plan.blockers.push({kind,message});return plan;};
  if(op.expectedPreviewSha256!==undefined&&op.expectedPreviewSha256!==previewSha256)
    return block('stale-preview','workspace or operation changed since the previous preview');
  const snapshot=decoded.editor.snapshot,view=decoded.views.find(item=>item.id===op.viewId);
  if(!view)return block('view-missing','view does not exist');
  const inspection=inspectAuthoredDisplay(view);
  if(inspection.status!=='authored')return block('view-unsupported','view has no editable authored displays');
  const config=inspection.config,display=config.relationDisplays.find(item=>item.id===op.displayId);
  if(!display)return block('display-missing','relation display does not exist');
  const branch=display.branches.find(item=>item.id===op.branchId);
  if(!branch)return block('branch-missing','relation branch does not exist');
  const relation=snapshot.relations.get(display.relationId),fromNode=config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
  const target=config.nodeDisplays.find(item=>item.id===op.targetNodeDisplayId);
  if(!relation||!fromNode)return block('source-invalid','source relation or display does not exist');
  if(!target)return block('target-missing','target node display does not exist');
  const oldRecord=snapshot.records.get(branch.participantId),newRecord=snapshot.records.get(target.entityId);
  if(!oldRecord||!newRecord)return block('target-record-missing','source or target object does not exist');
  const endpoint=(node:typeof target,record:typeof oldRecord):RelationReconnectEndpoint=>({nodeDisplayId:node.id,entityId:record.id,
    label:label(record.fields.name,record.id),layerId:node.layerId,layerLabel:label(config.layers.find(item=>item.id===node.layerId)?.name,node.layerId)});
  plan.viewLabel=label(view.label,view.id);plan.relationId=relation.id;plan.relationLabel=label(relation.fields.alias,relation.typeId);plan.role=branch.role;
  plan.from=endpoint(fromNode,oldRecord);plan.to=endpoint(target,newRecord);
  if((relation.revision??0)!==op.expectedRelationRevision)return block('stale-revision','relation revision changed');
  if(target.id===fromNode.id)return block('same-display','the selected branch already uses this display');
  if(!config.layers.some(item=>item.id===target.layerId)||target.layerId!==fromNode.layerId)
    return block('target-layer','target must be in the original endpoint layer');
  const issues=diagnoseAuthoredDisplay(config,snapshot).filter(item=>item.kind==='branch'&&item.displayId===display.id&&item.branchId===branch.id);
  if(issues.length)return block('source-invalid',`source branch has invalid references: ${JSON.stringify(issues)}`);
  const type=decoded.editor.schema.getRelationType(relation.typeId),rule=type?.roles[branch.role];
  if(!type||!rule)return block('role-invalid','the selected role is not defined');
  for(const other of decoded.views){
    const inspected=inspectAuthoredDisplay(other);if(inspected.status!=='authored')continue;
    for(const candidate of inspected.config.relationDisplays)
      if(candidate.relationId===relation.id&&(other.id!==view.id||candidate.id!==display.id))
        plan.otherDisplays.push({viewId:other.id,viewLabel:label(other.label,other.id),displayId:candidate.id,layerId:candidate.layerId,
          layerLabel:label(inspected.config.layers.find(layer=>layer.id===candidate.layerId)?.name,candidate.layerId)});
  }
  const allCitations=Array.isArray(raw.citations)?raw.citations:[];
  const related=allCitations.filter(item=>object(item)&&object(item.target)&&item.target.kind==='relation'&&item.target.id===relation.id) as Record<string,unknown>[];
  const mapping=new Map(op.split?.citationIds.map(item=>[item.oldId,item.newId])??[]);
  plan.citations=related.map(item=>{
    const oldId=text(item.id)?item.id:'unknown';
    return {oldId,...(mapping.has(oldId)?{newId:mapping.get(oldId)!}:{}),sourceIds:citationSources(item)};
  });
  const citationSourceIds=new Set(plan.citations.flatMap(item=>item.sourceIds));
  const sourceIds=new Set(citationSourceIds);
  for(const id of declaredSourceIds(relation.fields,type.fields??[],relation.typeId))sourceIds.add(id);
  for(const issue of sourceReferenceIssues(relation.fields,type.fields??[],snapshot.sources,relation.typeId))plan.blockers.push({kind:'resource-reference',message:issue});
  for(const id of citationSourceIds)if(!snapshot.sources.has(id))plan.blockers.push({kind:'resource-reference',message:`找不到来源：${id}`});
  plan.preservedSources=[...sourceIds].map(id=>({id,label:snapshot.sources.has(id)?label(snapshot.sources.get(id)?.title,id):`找不到来源：${id}`}));
  const marker=raw.mailuoLocalSnapshot;
  if(object(marker)&&marker.format==='mailuo-local-snapshot-session')plan.blockers.push({kind:'named-snapshot',message:'restore named snapshot before editing'});
  if(target.entityId===branch.participantId){
    if(unknownProperties(branch,['id','role','participantId','nodeDisplayId'],[fromNode.id])||
      unknownProperties(display,['id','relationId','layerId','branches'],[fromNode.id]))
      plan.blockers.push({kind:'opaque-display-reference',message:'display metadata still refers to the former endpoint'});
    if(opaqueStyleReferences(view,[fromNode.id],{displayId:display.id,layerId:display.layerId}))
      plan.blockers.push({kind:'opaque-style-reference',message:'style metadata refers to the former endpoint display'});
    plan.mode='display-only';if(op.split)plan.blockers.push({kind:'split-not-needed',message:'same-object reconnection needs no new relation'});
    plan.canCommit=!plan.blockers.length;return plan;
  }
  if(op.expectedRelationRevision>=Number.MAX_SAFE_INTEGER)return block('revision-limit','relation revision cannot advance');
  for(const other of decoded.views)if(other.id!==view.id&&inspectAuthoredDisplay(other).status!=='authored')
    plan.blockers.push({kind:'unscoped-view',message:`view ${other.id} can project the shared graph without explicit display scope`});
  const oldIds=[relation.id,branch.participantId,fromNode.id];
  if(opaqueStyleReferences(view,oldIds,{displayId:display.id,layerId:display.layerId}))
    plan.blockers.push({kind:'opaque-style-reference',message:'style metadata refers to the former relation or endpoint'});
  if(unknownProperties(branch,['id','role','participantId','nodeDisplayId'],oldIds)||
    unknownProperties(display,['id','relationId','layerId','branches'],oldIds))
    plan.blockers.push({kind:'opaque-display-reference',message:'display metadata still refers to the former endpoint'});
  if(unknownProperties(relation,['id','typeId','schemaVersion','roles','fields','revision','mailuoRelationCompletion'],oldIds))
    plan.blockers.push({kind:'opaque-relation-reference',message:'relation metadata refers to the former endpoint'});
  for(const field of type.fields??[]){
    if((field.dataType==='array'||field.dataType==='object')&&sourceReferenceKind(field,relation.typeId)!=='list'&&
      oldIds.some(id=>includesIdentity(relation.fields[field.id],id)))
      plan.blockers.push({kind:'opaque-relation-reference',message:`relation field ${field.id} refers to the former endpoint`});
  }
  if(rule.allowedTypes?.length&&!rule.allowedTypes.includes(newRecord.typeId))return block('target-type','target type is not allowed for this role');
  const oldParticipants=relation.roles[branch.role];
  if(!Array.isArray(oldParticipants)||oldParticipants.filter(id=>id===branch.participantId).length!==1)
    return block('role-ambiguous','source role participant is missing or ambiguous');
  const stillShown=display.branches.some(item=>item.id!==branch.id&&item.role===branch.role&&item.participantId===branch.participantId);
  const {next,worsened}=replaceParticipant(relation,type,branch.role,branch.participantId,target.entityId,stillShown);
  if(worsened)return block('role-cardinality','reconnection cannot create or worsen a required-role shortage');
  const validation=decoded.editor.schema.validateRelation(next,snapshot.records,{allowIncomplete:raw.formatVersion==='0.5.3'});
  if(!validation.ok)return block('role-cardinality',validation.errors.join('; '));
  const needsSplit=plan.otherDisplays.length>0||externallyReferenced(raw,relation.id);
  plan.mode=needsSplit?'split':'in-place';
  const counts=new Map<string,number>();
  for(const item of allCitations)if(object(item)&&text(item.id))counts.set(item.id,(counts.get(item.id)??0)+1);
  for(const item of related){
    if(needsSplit&&(!text(item.id)||counts.get(item.id)!==1))plan.blockers.push({kind:'citation-identity',message:'a related citation lacks a unique ID'});
    if(needsSplit&&opaqueCitation(item,[...oldIds,...(text(item.id)?[item.id]:[])]))
      plan.blockers.push({kind:'opaque-citation-reference',message:'citation metadata refers to the original relation or endpoint'});
  }
  if(needsSplit){
    if(related.length){
      try{
        const versions=parseSourceVersions(raw.sourceVersions??[],'workspace.sourceVersions');
        const citations=related.map((item,index)=>parseCitation(item,`related citations[${index}]`));
        validateCitationResources({recordIds:new Set(snapshot.records.keys()),relationIds:new Set(snapshot.relations.keys()),
          sourceIds:new Set(snapshot.sources.keys())},versions,citations);
      }catch(error){plan.blockers.push({kind:'citation-invalid',message:error instanceof Error?error.message:String(error)});}
    }
    if(!op.split)plan.blockers.push({kind:'split-required',message:'the relation is shared; supply a new relation and citation IDs'});
    else{
      const reserved=reservedWorkspaceStrings(raw);
      if(reserved.has(op.split.relationId))plan.blockers.push({kind:'relation-id-reserved',message:'new relation ID is already used or referenced in the workspace'});
      const oldIds=related.flatMap(item=>text(item.id)?[item.id]:[]),newIds=op.split.citationIds.map(item=>item.newId);
      if(mapping.size!==op.split.citationIds.length||mapping.size!==oldIds.length||oldIds.some(id=>!mapping.has(id))||
        new Set(newIds).size!==newIds.length||newIds.some(id=>reserved.has(id)||id===op.split!.relationId))
        plan.blockers.push({kind:'citation-id-reserved',message:'supply one distinct unreferenced citation ID for each related citation'});
    }
  }else if(op.split)plan.blockers.push({kind:'split-not-needed',message:'this relation has no other live display or reference'});
  plan.canCommit=!plan.blockers.length;
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('reconnect preview is stale: input changed');
  return plan;
}

export function publicRelationReconnectPreview(plan:RelationReconnectPreview){
  const {baseline:_,...summary}=plan;return structuredClone(summary);
}

export async function stageRelationReconnect(input:unknown,preview:RelationReconnectPreview){
  requireJson(input,'workspace');requireJson(preview,'reconnect preview');
  if(!sameValue(input,preview?.baseline))throw Error('reconnect preview is stale: workspace changed');
  const captured=structuredClone(input),provided=structuredClone(preview),plan=await previewRelationReconnect(captured,provided.operation);
  if(!sameValue(plan,provided))throw Error('reconnect preview changed');
  if(!plan.canCommit||!plan.from||!plan.to||!plan.relationId||!plan.role)throw Error('reconnect preview has unresolved conflicts');
  const decoded=await decodeWorkspaceVersioned(JSON.stringify(captured)),result=structuredClone(decoded.raw);
  const editor=decoded.editor,snapshot=editor.snapshot,old=snapshot.relations.get(plan.relationId)!;
  const view=decoded.views.find(item=>item.id===plan.operation.viewId)!,inspection=inspectAuthoredDisplay(view);
  if(inspection.status!=='authored')throw Error('reconnect view became unavailable');
  const config=structuredClone(inspection.config) as AuthoredDisplayConfig;
  const display=config.relationDisplays.find(item=>item.id===plan.operation.displayId)!,branch=display.branches.find(item=>item.id===plan.operation.branchId)!;
  const relationBefore=structuredClone(old);let graph=snapshot,relationAfter:RelationEntity|undefined;
  if(plan.mode!=='display-only'){
    const stillShown=display.branches.some(item=>item.id!==branch.id&&item.role===branch.role&&item.participantId===branch.participantId);
    const type=editor.schema.getRelationType(old.typeId);if(!type)throw Error('relation type became unavailable');
    const {next,worsened}=replaceParticipant(old,type,branch.role,branch.participantId,plan.to.entityId,stillShown);
    if(worsened)throw Error('reconnection cannot worsen a required-role shortage');
    if(plan.mode==='split')next.id=plan.operation.split!.relationId;
    if(plan.mode==='split'&&next.mailuoRelationCompletion){
      editor.transact([{type:'relation.copy-incomplete',sourceId:old.id,id:next.id,expectedRevision:plan.operation.expectedRelationRevision},
        {type:'relation.upsert',value:next,expectedRevision:1}]);
      graph=editor.snapshot;relationAfter=graph.relations.get(next.id)!;
      result.relations=[...result.relations,structuredClone(relationAfter)];
    }else{
      editor.transact([{type:'relation.upsert',...(plan.mode==='in-place'?{expectedRevision:plan.operation.expectedRelationRevision}:{}),value:next}]);
      graph=editor.snapshot;relationAfter=graph.relations.get(next.id)!;
      result.relations=plan.mode==='split'?[...result.relations,structuredClone(relationAfter)]:
        result.relations.map(item=>item.id===old.id?structuredClone(relationAfter!):item);
    }
    if(plan.mode==='split'){
      display.relationId=next.id;
      if(plan.citations.length){
        const originals=(result.citations??[]) as Record<string,unknown>[];
        result.citations=[...originals,...plan.citations.map(item=>{
          const original=originals.find(entry=>object(entry)&&entry.id===item.oldId);
          if(!original||!object(original.target)||!item.newId)throw Error('source citation became unavailable');
          return {...structuredClone(original),id:item.newId,target:{...structuredClone(original.target),id:next.id}};
        })];
      }
    }
    branch.participantId=plan.to.entityId;
  }
  branch.nodeDisplayId=plan.to.nodeDisplayId;
  const viewEditor=new ViewEditor(view);viewEditor.transact([{type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:config}],graph);
  result.views=result.views.map(item=>item.id===view.id?viewEditor.view:item);
  const checked=(await decodeWorkspaceVersioned(JSON.stringify(result))).raw;
  if(!sameValue(input,captured)||!sameValue(preview,provided))throw Error('reconnect preview is stale: input changed');
  const history:RelationReconnectHistory={format:'mailuo-relation-reconnect-history',version:1,before:structuredClone(decoded.raw),
    after:structuredClone(checked),operation:structuredClone(plan.operation)};
  const changes:unknown[]=[{kind:'view',id:view.id,before:{present:true,value:structuredClone(view)},after:{present:true,value:structuredClone(viewEditor.view)}}];
  if(relationAfter)changes.unshift({kind:'relation',id:relationAfter.id,before:plan.mode==='split'?{present:false}:{present:true,value:relationBefore},
    after:{present:true,value:structuredClone(relationAfter)}});
  for(const citation of plan.citations)if(plan.mode==='split'){
    const value=(checked.citations as Record<string,unknown>[]).find(item=>item.id===citation.newId);
    changes.push({kind:'citation',id:citation.newId,before:{present:false},after:{present:true,value:structuredClone(value)}});
  }
  return {workspace:checked,changes,history};
}

async function restore(input:unknown,history:RelationReconnectHistory,direction:'undo'|'redo'){
  requireJson(input,'workspace');requireJson(history,'history');
  if(!history||history.format!=='mailuo-relation-reconnect-history'||history.version!==1)throw Error('invalid reconnect history');
  const captured=structuredClone(input),stored=structuredClone(history),expected=direction==='undo'?stored.after:stored.before;
  if(!sameValue(captured,expected))throw Error('reconnect history is stale: workspace changed');
  const plan=await previewRelationReconnect(stored.before,stored.operation),replay=await stageRelationReconnect(stored.before,plan);
  if(!sameValue(replay.workspace,stored.after))throw Error('reconnect history was altered');
  if(!sameValue(input,captured)||!sameValue(history,stored))throw Error('reconnect history is stale: input changed');
  return structuredClone(direction==='undo'?stored.before:stored.after);
}
export const undoRelationReconnect=(input:unknown,history:RelationReconnectHistory)=>restore(input,history,'undo');
export const redoRelationReconnect=(input:unknown,history:RelationReconnectHistory)=>restore(input,history,'redo');
