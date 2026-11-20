import type {AuthoredDisplayConfig,AuthoredLayer,AuthoredNodeStyle,AuthoredRelationDisplay,AuthoredStylesConfig,FieldDefinition,RecordEntity,RelationEntity,SourceEntity} from '../../core-model/src/index.js';
import {decodeExchangeBytes,decodeWorkspaceV3,type PortablePackV3} from '../../package-io/src/index.js';
import {decodeProject,encodeProject,replaceProjectWorkspace,type ProjectResourceDescriptor} from '../../project-files/src/index.js';
import {parseCitations,parseSourceVersions,validateCitationResources,type CitationLocator} from '../../citation-engine/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_LAYER_DEPTH_KEY,AUTHORED_STYLES_KEY,ViewEditor,inspectAuthoredDisplay,inspectAuthoredLayerDepths,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import {assertPreservableCopyJson,reservedWorkspaceStrings} from './copy-citation-transaction.js';
import {isFullySelectedRelationDisplay} from './copy-selection.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {sameValue} from './value-equality.js';

export type CrossProjectCopyIdKind='record'|'relation'|'source'|'citation'|'node-display'|'relation-display'|'branch'|'transition'|'node-style-rule'|'edge-style-rule';
export type CrossProjectCopyIdFactory=(kind:CrossProjectCopyIdKind,sourceId:string)=>string;
export interface CrossProjectCopyRequest {
  sourceViewId:string;targetViewId:string;selectedNodeDisplayIds:string[];
  targets:({sourceLayerId:string;existingLayerId:string;newLayer?:never}|{sourceLayerId:string;newLayer:AuthoredLayer;existingLayerId?:never})[];
  recordResolutions?:Record<string,{kind:'copy'}|{kind:'reuse';targetRecordId:string}>;
  /** Explicit choice is required when the source project has attachments. */
  attachments?:{sourcePath:string;kind:'copy'|'reuse'}[];
  /** Acknowledge omission of source exchange originals that cannot yet be mapped. */
  exchangeResources?:'exclude';
  /** Acknowledge omission of other source container resources that cannot yet be mapped. */
  otherResources?:'exclude';
}
export interface CrossProjectCopyConflict {kind:string;detail?:string;sourceRecordId?:string;sourcePath?:string;}
interface Allocation {kind:CrossProjectCopyIdKind;sourceId:string;id:string;}
export interface CrossProjectCopyPlan {
  format:'mailuo-cross-project-copy-preview';version:1;sourceSha256:string;targetSha256:string;
  sourceProjectId:string;targetProjectId:string;request:CrossProjectCopyRequest;allocations:Allocation[];
  records:{sourceRecordId:string;targetRecordId:string;mode:'copy'|'reuse';sourceLabel:string;targetLabel?:string}[];
  nodes:{sourceDisplayId:string;targetDisplayId:string;targetRecordId:string;targetLayerId:string}[];
  relations:{sourceDisplayId:string;sourceRelationId:string;targetRelationId:string;targetDisplayId:string;
    sourceLayerId:string;targetLayerId:string;typeId:string;label:string}[];
  transitions:{sourceTransitionId:string;targetTransitionId:string;sourceUpperDisplayId:string;sourceLowerDisplayId:string;
    targetUpperDisplayId:string;targetLowerDisplayId:string}[];
  sources:{sourceSourceId:string;targetSourceId:string;label:string;versionIds:string[]}[];
  citations:{sourceCitationId:string;targetCitationId:string;targetKind:'record'|'relation';targetId:string;
    locator:CitationLocator;originalLocator:CitationLocator;history?:CitationLocator[];status:'unverified'|'verified';evidence?:unknown}[];
  attachments:{sourcePath:string;targetPath:string;kind:'copy'|'reuse';sha256:string}[];
  availableAttachments:{path:string;size:number;sha256:string}[];
  availableExchangeResources:{kind:string;path:string;size?:number;sha256?:string}[];
  availableOtherResources:{kind:string;path:string;size:number;sha256:string}[];
  styleEffects:{targets:{sourceLayerId:string;targetLayerId:string;inheritance:'source-layer-and-rules'|'target-layer-and-rules'}[];
    nodeOverrides:{sourceDisplayId:string;targetDisplayId:string}[];relationOverrides:{sourceDisplayId:string;targetDisplayId:string}[]};
  excludedRelationDisplayIds:string[];conflicts:CrossProjectCopyConflict[];canCommit:boolean;
}
export interface CrossProjectCopyHistory {
  format:'mailuo-cross-project-copy-history';version:1;source:string;before:string;after:string;plan:CrossProjectCopyPlan;
}

const encoder=new TextEncoder();
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const clone=<T>(value:T):T=>structuredClone(value);
const bytesEqual=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
async function hash(bytes:Uint8Array):Promise<string>{
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes)))].map(value=>value.toString(16).padStart(2,'0')).join('');
}
function requireBytes(value:unknown,where:string):asserts value is Uint8Array{
  if(!(value instanceof Uint8Array))throw Error(`${where} must be project bytes`);
}
function requireRequest(value:unknown):asserts value is CrossProjectCopyRequest{
  assertPreservableCopyJson(value,'cross-project request');
  if(!object(value)||Object.keys(value).some(k=>!['sourceViewId','targetViewId','selectedNodeDisplayIds','targets','recordResolutions','attachments','exchangeResources','otherResources'].includes(k))||
    !text(value.sourceViewId)||!text(value.targetViewId)||!Array.isArray(value.selectedNodeDisplayIds)||!value.selectedNodeDisplayIds.length||
    value.selectedNodeDisplayIds.some(id=>!text(id))||new Set(value.selectedNodeDisplayIds).size!==value.selectedNodeDisplayIds.length||!Array.isArray(value.targets))
    throw Error('invalid cross-project copy request');
  if(value.exchangeResources!==undefined&&value.exchangeResources!=='exclude')throw Error('invalid exchange resource choice');
  if(value.otherResources!==undefined&&value.otherResources!=='exclude')throw Error('invalid other resource choice');
  for(const target of value.targets){
    if(!object(target)||Object.keys(target).some(k=>!['sourceLayerId','existingLayerId','newLayer'].includes(k))||!text(target.sourceLayerId)||
      (text(target.existingLayerId)===object(target.newLayer)))throw Error('invalid copy target');
  }
  if(value.recordResolutions!==undefined){
    if(!object(value.recordResolutions))throw Error('invalid record resolutions');
    for(const [key,item] of Object.entries(value.recordResolutions)){
      if(!text(key)||!object(item)||item.kind==='copy'&&Object.keys(item).some(k=>k!=='kind')||
        item.kind==='reuse'&&(!text(item.targetRecordId)||Object.keys(item).some(k=>k!=='kind'&&k!=='targetRecordId'))||
        item.kind!=='copy'&&item.kind!=='reuse')throw Error('invalid record resolution');
    }
  }
  if(value.attachments!==undefined){
    if(!Array.isArray(value.attachments)||value.attachments.some(item=>!object(item)||!text(item.sourcePath)||
      !['copy','reuse'].includes(String(item.kind))||Object.keys(item).some(k=>k!=='sourcePath'&&k!=='kind'))||
      new Set(value.attachments.map(item=>(item as {sourcePath:string}).sourcePath)).size!==value.attachments.length)
      throw Error('invalid attachment selections');
  }
}
function hasIdentity(value:unknown,identities:ReadonlySet<string>):boolean{
  if(typeof value==='string')return identities.has(value);
  if(Array.isArray(value))return value.some(item=>hasIdentity(item,identities));
  return object(value)&&Object.entries(value).some(([key,item])=>identities.has(key)||hasIdentity(item,identities));
}
function referenceLike(value:unknown):boolean{
  if(Array.isArray(value))return value.some(referenceLike);
  if(!object(value))return false;
  return Object.entries(value).some(([key,item])=>{
    const referenceKey=/(?:^id$|(?:id|ids|ref|refs|reference|references)$)/i.test(key);
    return referenceKey&&(typeof item==='string'||Array.isArray(item)||object(item))||referenceLike(item);
  });
}
function unknownIdentity(value:unknown,known:readonly string[],identities:ReadonlySet<string>):boolean{
  return object(value)&&Object.entries(value).some(([key,item])=>!known.includes(key)&&
    (identities.has(key)||hasIdentity(item,identities)||referenceLike({[key]:item})));
}
function strings(value:unknown,out=new Set<string>()):Set<string>{
  if(typeof value==='string')out.add(value);
  else if(Array.isArray(value))for(const item of value)strings(item,out);
  else if(object(value))for(const [key,item] of Object.entries(value)){out.add(key);strings(item,out);}
  return out;
}
function declaredIds(value:unknown,out:Set<string>):void{
  if(Array.isArray(value)){for(const item of value)declaredIds(item,out);return;}
  if(!object(value))return;
  if(text(value.id))out.add(value.id);
  for(const item of Object.values(value))declaredIds(item,out);
}
function explicitResourcePaths(value:unknown,out=new Set<string>()):Set<string>{
  if(Array.isArray(value)){for(const item of value)explicitResourcePaths(item,out);return out;}
  if(!object(value))return out;
  for(const [key,item] of Object.entries(value)){
    if(['attachmentPath','resourcePath'].includes(key)&&text(item))out.add(item);
    if(['attachmentPaths','resourcePaths'].includes(key)&&Array.isArray(item))for(const path of item)if(text(path))out.add(path);
    explicitResourcePaths(item,out);
  }
  return out;
}
function label(record:RecordEntity):string{
  return typeof record.fields.name==='string'?record.fields.name.trim().normalize('NFC'):'';
}
function metadataHasReference(value:unknown,known:readonly string[],identities:ReadonlySet<string>):boolean{
  return unknownIdentity(value,known,identities);
}
function schemaFieldHasUnknownReference(field:FieldDefinition,identities:ReadonlySet<string>):boolean{
  const typedReference=field.dataType==='record-reference'||field.dataType==='source-reference';
  if(typedReference&&(text(field.defaultValue)||Array.isArray(field.validation?.choices)&&field.validation.choices.some(text)))return true;
  if(metadataHasReference(field,['id','label','dataType','required','defaultValue','validation','presentation'],identities)||
    hasIdentity(field.defaultValue,identities)||referenceLike(field.defaultValue))return true;
  const validation=field.validation as unknown,presentation=field.presentation as unknown;
  if(unknownIdentity(validation,['min','max','minLength','maxLength','choices'],identities)||
    unknownIdentity(presentation,['editorId','rendererId','group','order'],identities))return true;
  if(object(validation))for(const [key,value] of Object.entries(validation)){
    if(key==='choices'&&Array.isArray(value)){
      if(value.some(item=>(object(item)||Array.isArray(item))&&(hasIdentity(item,identities)||referenceLike(item))))return true;
    }else if(['min','max','minLength','maxLength'].includes(key)&&typeof value!=='number'&&
      (hasIdentity(value,identities)||referenceLike(value)))return true;
  }
  if(object(presentation))for(const [key,value] of Object.entries(presentation)){
    if(['editorId','rendererId','group'].includes(key)&&typeof value!=='string'&&
      (hasIdentity(value,identities)||referenceLike(value)))return true;
    if(key==='order'&&typeof value!=='number'&&(hasIdentity(value,identities)||referenceLike(value)))return true;
  }
  return false;
}
const sourceIdList=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(text);
function fieldsHaveUnknownReference(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],identities:ReadonlySet<string>):boolean{
  const known=new Map(definitions.map(item=>[item.id,item]));
  for(const [key,value] of Object.entries(fields)){
    const field=known.get(key);
    if(field?.dataType==='array'&&key==='source_ids'){
      if(value!==undefined&&value!==null&&!sourceIdList(value))return true;
      continue;
    }
    if(field?.dataType==='quantity'||field?.dataType==='date-range'){
      const knownParts=field.dataType==='quantity'?['value','unit']:['start','end'];
      if(unknownIdentity(value,knownParts,identities))return true;
      continue;
    }
    if(!field||field.dataType==='object'||field.dataType==='array'&&key!=='source_ids'){
      if(identities.has(key)||hasIdentity(value,identities)||referenceLike({[key]:value}))return true;
    }
  }
  return false;
}
function fieldDependencies(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],recordIds:Set<string>,sourceIds:Set<string>):void{
  for(const field of definitions){
    const value=fields[field.id];
    if(field.dataType==='record-reference'&&text(value))recordIds.add(value);
    if(field.dataType==='source-reference'&&text(value))sourceIds.add(value);
    if(field.id==='source_ids'&&field.dataType==='array'&&sourceIdList(value))for(const id of value)sourceIds.add(id);
  }
}
function rewriteFields(fields:Record<string,unknown>,definitions:readonly FieldDefinition[],records:ReadonlyMap<string,string>,sources:ReadonlyMap<string,string>):Record<string,unknown>{
  const next=clone(fields);
  for(const field of definitions){
    const value=next[field.id];
    if(field.dataType==='record-reference'&&text(value)&&records.has(value))next[field.id]=records.get(value);
    if(field.dataType==='source-reference'&&text(value)&&sources.has(value))next[field.id]=sources.get(value);
    if(field.id==='source_ids'&&field.dataType==='array'&&sourceIdList(value))next[field.id]=value.map(id=>sources.get(id)??id);
  }
  return next;
}
function rewrittenLocator(value:unknown,sources:ReadonlyMap<string,string>):unknown{
  if(!object(value))return clone(value);
  return {...clone(value),...(text(value.sourceId)&&sources.has(value.sourceId)?{sourceId:sources.get(value.sourceId)}:{})};
}
function safeByteArray(value:unknown,where:string):Uint8Array{
  if(typeof value!=='string'||value.length>Math.ceil(64*1024*1024/3)*4)throw Error(`invalid ${where} bytes`);
  return decodeExchangeBytes(value,where);
}
function base64(bytes:Uint8Array):string{
  let binary='';
  for(let offset=0;offset<bytes.length;offset+=0x8000)binary+=String.fromCharCode(...bytes.subarray(offset,offset+0x8000));
  return btoa(binary);
}

async function build(sourceBytes:Uint8Array,targetBytes:Uint8Array,request:CrossProjectCopyRequest,createId:CrossProjectCopyIdFactory){
  requireBytes(sourceBytes,'source');requireBytes(targetBytes,'target');requireRequest(request);
  if(typeof createId!=='function')throw Error('cross-project ID factory is required');
  const sourceInput=Uint8Array.from(sourceBytes),targetInput=Uint8Array.from(targetBytes),captured=clone(request);
  const [sourceProject,targetProject,sourceSha256,targetSha256]=await Promise.all([
    decodeProject(sourceInput),decodeProject(targetInput),hash(sourceInput),hash(targetInput),
  ]);
  if(sourceProject.workspace.formatVersion!=='0.5.3'||targetProject.workspace.formatVersion!=='0.5.3')
    throw Error('cross-project copy requires V3 workspaces; migrate a copy first');
  const source=sourceProject.workspace,target=targetProject.workspace;
  if(source.id===target.id)throw Error('source and target are the same project; use same-project copy');
  const [sourceDecoded,targetDecoded]=await Promise.all([decodeWorkspaceV3(JSON.stringify(source)),decodeWorkspaceV3(JSON.stringify(target))]);
  const sourceView=sourceDecoded.views.find(view=>view.id===captured.sourceViewId),targetView=targetDecoded.views.find(view=>view.id===captured.targetViewId);
  if(!sourceView||!targetView)throw Error('source or target view is missing');
  const sourceDisplay=inspectAuthoredDisplay(sourceView),targetDisplay=inspectAuthoredDisplay(targetView);
  if(sourceDisplay.status!=='authored'||targetDisplay.status!=='authored')throw Error('source and target require editable authored layers');
  const src=sourceDisplay.config,dst=targetDisplay.config,srcGraph=sourceDecoded.editor.snapshot;
  const selected=captured.selectedNodeDisplayIds.map(id=>src.nodeDisplays.find(item=>item.id===id));
  if(selected.some(item=>!item))throw Error('selected node display is missing');
  const selectedNodes=selected.map(item=>item!),selectedIds=new Set(captured.selectedNodeDisplayIds);
  const conflicts:CrossProjectCopyConflict[]=[],allocations:Allocation[]=[],reserved=reservedWorkspaceStrings(target),sourceReserved=reservedWorkspaceStrings(source);
  reservedWorkspaceStrings(targetProject.manifest,reserved);
  const allocation=(kind:CrossProjectCopyIdKind,sourceId:string)=>{
    const id=createId(kind,sourceId);if(!text(id))throw Error(`invalid ${kind} identity`);
    if(reserved.has(id)||sourceReserved.has(id))conflicts.push({kind:'identity-conflict',detail:`${kind}: ${id}`});
    reserved.add(id);allocations.push({kind,sourceId,id});return id;
  };
  const targetLayers=new Map<string,{layer:AuthoredLayer;isNew:boolean}>(),newLayers:AuthoredLayer[]=[];
  for(const choice of captured.targets){
    if(!src.layers.some(layer=>layer.id===choice.sourceLayerId)||targetLayers.has(choice.sourceLayerId))throw Error('unknown or duplicate source layer');
    if(choice.newLayer){
      const layer=choice.newLayer as AuthoredLayer;
      if(!text(layer.id)||!text(layer.name)||typeof layer.visible!=='boolean')throw Error('invalid new target layer');
      if(reserved.has(layer.id)||sourceReserved.has(layer.id))conflicts.push({kind:'identity-conflict',detail:`layer: ${layer.id}`});
      reserved.add(layer.id);
      if(!Object.hasOwn(layer,AUTHORED_LAYER_DEPTH_KEY))conflicts.push({kind:'new-layer-depth-required',detail:layer.id});
      else if(inspectAuthoredLayerDepths({format:'mailuo-authored-display',version:1,layers:[layer],nodeDisplays:[],relationDisplays:[]}).issues.length)
        conflicts.push({kind:'new-layer-depth-invalid',detail:layer.id});
      newLayers.push(clone(layer));targetLayers.set(choice.sourceLayerId,{layer:clone(layer),isNew:true});
    }else{
      const layer=dst.layers.find(item=>item.id===choice.existingLayerId);if(!layer)throw Error('target layer is missing');
      targetLayers.set(choice.sourceLayerId,{layer:clone(layer),isNew:false});
    }
  }
  if(new Set(selectedNodes.map(node=>node.layerId)).size!==targetLayers.size||selectedNodes.some(node=>!targetLayers.has(node.layerId)))
    throw Error('each selected source layer needs one target');
  const sourceIdentities=new Set<string>([source.id,...source.records.map(item=>item.id),...source.relations.map(item=>item.id),...source.sources.map(item=>item.id),
    ...source.views.map(item=>item.id),...source.schema.recordTypes.map(item=>item.id),...source.schema.relationTypes.map(item=>item.id),
    ...target.records.map(item=>item.id),...target.relations.map(item=>item.id),...target.sources.map(item=>item.id),...target.views.map(item=>item.id),
    ...(source.citations??[]).filter(object).flatMap(item=>text(item.id)?[item.id]:[]),
    ...(target.citations??[]).filter(object).flatMap(item=>text(item.id)?[item.id]:[])]);
  declaredIds(source.contexts,sourceIdentities);declaredIds(source.contextVersions,sourceIdentities);declaredIds(source.organization,sourceIdentities);
  for(const sourceView of source.views){
    const inspected=inspectAuthoredDisplay(sourceView);
    if(inspected.status==='authored'){
      for(const layer of inspected.config.layers)sourceIdentities.add(layer.id);
      for(const node of inspected.config.nodeDisplays)sourceIdentities.add(node.id);
      for(const display of inspected.config.relationDisplays){sourceIdentities.add(display.id);for(const branch of display.branches)sourceIdentities.add(branch.id);}
      for(const transition of inspected.config.transitions??[])sourceIdentities.add(transition.id);
    }
    const inspectedStyles=inspectAuthoredStyles(sourceView);
    if(inspectedStyles.status==='authored')for(const kind of ['node','edge'] as const)
      for(const rule of inspectedStyles.config[kind]?.rules??[])sourceIdentities.add(rule.id);
  }
  const sourceStyles=inspectAuthoredStyles(sourceView),targetStyles=inspectAuthoredStyles(targetView);
  if(sourceStyles.status==='occupied'||sourceStyles.status==='authored'&&!supportsExistingLayerStyleCopy(sourceStyles.config)||
    targetStyles.status==='occupied'||targetStyles.status==='authored'&&!supportsExistingLayerStyleCopy(targetStyles.config))
    conflicts.push({kind:'style-copy-not-supported',detail:'source or target styles contain unknown data'});
  if(targetProject.unverifiedResources.length)conflicts.push({kind:'target-snapshot-unverified',detail:targetProject.unverifiedResources[0]});

  const records:CrossProjectCopyPlan['records']=[],recordMap=new Map<string,string>();
  const selectedRecordIds=[...new Set(selectedNodes.map(node=>node.entityId))];
  if(captured.recordResolutions)for(const id of Object.keys(captured.recordResolutions))if(!selectedRecordIds.includes(id))throw Error(`resolution refers to unselected record ${id}`);
  for(const sourceId of selectedRecordIds){
    const record=srcGraph.records.get(sourceId);if(!record)throw Error(`selected record ${sourceId} is missing`);
    const sourceLabel=label(record),matches=target.records.filter(item=>item.id===sourceId||sourceLabel&&label(item)===sourceLabel);
    const resolution=captured.recordResolutions&&Object.hasOwn(captured.recordResolutions,sourceId)?captured.recordResolutions[sourceId]:undefined;
    if(matches.length&&!resolution)conflicts.push({kind:'record-name-conflict',sourceRecordId:sourceId,detail:matches.map(item=>item.id).join(', ')});
    let targetId:string,mode:'copy'|'reuse'='copy',targetLabel:string|undefined;
    if(resolution?.kind==='reuse'){
      const existing=target.records.find(item=>item.id===resolution.targetRecordId);
      if(!existing)throw Error(`chosen target record ${resolution.targetRecordId} is missing`);
      if(existing.typeId!==record.typeId)conflicts.push({kind:'record-type-conflict',sourceRecordId:sourceId,detail:existing.typeId});
      targetId=existing.id;mode='reuse';targetLabel=label(existing);
    }else targetId=allocation('record',sourceId);
    recordMap.set(sourceId,targetId);
    records.push({sourceRecordId:sourceId,targetRecordId:targetId,mode,sourceLabel,...(targetLabel!==undefined?{targetLabel}:{})});
  }
  const nodes:CrossProjectCopyPlan['nodes']=[],nodeMap=new Map<string,string>();
  for(const node of selectedNodes){
    const targetLayer=targetLayers.get(node.layerId)!;const targetId=allocation('node-display',node.id);
    nodeMap.set(node.id,targetId);nodes.push({sourceDisplayId:node.id,targetDisplayId:targetId,
      targetRecordId:recordMap.get(node.entityId)!,targetLayerId:targetLayer.layer.id});
    if(metadataHasReference(node,['id','entityId','layerId','position','fixed'],sourceIdentities)||
      metadataHasReference(node.position,['x','y'],sourceIdentities))conflicts.push({kind:'opaque-reference',detail:`node display ${node.id}`});
    if(!targetLayer.isNew&&node.position&&Object.keys(node.position).some(key=>!['x','y'].includes(key)))
      conflicts.push({kind:'position-metadata-not-supported',detail:node.id});
  }
  const relations:CrossProjectCopyPlan['relations']=[],excludedRelationDisplayIds:string[]=[],includedDisplays:AuthoredRelationDisplay[]=[];
  const relationMap=new Map<string,string>(),branchMaps=new Map<string,Map<string,string>>();
  for(const display of src.relationDisplays){
    if(!display.branches.some(branch=>selectedIds.has(branch.nodeDisplayId)))continue;
    const relation=srcGraph.relations.get(display.relationId);if(!relation)throw Error(`source relation ${display.relationId} is missing`);
    for(const branch of display.branches){
      const node=src.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
      if(!node||node.entityId!==branch.participantId)throw Error(`source branch ${branch.id} has a mismatched participant`);
    }
    if(!isFullySelectedRelationDisplay(display,relation,selectedIds)){excludedRelationDisplayIds.push(display.id);continue;}
    if(!targetLayers.has(display.layerId)){
      conflicts.push({kind:'relation-layer-unmapped',detail:display.id});continue;
    }
    const newRelationId=allocation('relation',relation.id),newDisplayId=allocation('relation-display',display.id),branches=new Map<string,string>();
    for(const branch of display.branches)branches.set(branch.id,allocation('branch',`${display.id}/${branch.id}`));
    relationMap.set(display.id,newRelationId);branchMaps.set(display.id,branches);includedDisplays.push(display);
    relations.push({sourceDisplayId:display.id,sourceRelationId:relation.id,targetRelationId:newRelationId,targetDisplayId:newDisplayId,
      sourceLayerId:display.layerId,targetLayerId:targetLayers.get(display.layerId)!.layer.id,typeId:relation.typeId,
      label:text(relation.fields.alias)?relation.fields.alias:relation.typeId});
    if(metadataHasReference(display,['id','relationId','layerId','branches'],sourceIdentities)||
      display.branches.some(branch=>metadataHasReference(branch,['id','role','participantId','nodeDisplayId'],sourceIdentities)))
      conflicts.push({kind:'opaque-reference',detail:`relation display ${display.id}`});
  }
  const transitions:CrossProjectCopyPlan['transitions']=[];
  for(const route of src.transitions??[]){
    if(!selectedIds.has(route.upperNodeDisplayId)||!selectedIds.has(route.lowerNodeDisplayId))continue;
    const upper=nodes.find(node=>node.sourceDisplayId===route.upperNodeDisplayId)!,lower=nodes.find(node=>node.sourceDisplayId===route.lowerNodeDisplayId)!;
    if(upper.targetLayerId===lower.targetLayerId)conflicts.push({kind:'transition-same-target',detail:route.id});
    if(metadataHasReference(route,['id','upperNodeDisplayId','lowerNodeDisplayId'],sourceIdentities))conflicts.push({kind:'opaque-reference',detail:`transition ${route.id}`});
    transitions.push({sourceTransitionId:route.id,targetTransitionId:allocation('transition',route.id),
      sourceUpperDisplayId:route.upperNodeDisplayId,sourceLowerDisplayId:route.lowerNodeDisplayId,
      targetUpperDisplayId:upper.targetDisplayId,targetLowerDisplayId:lower.targetDisplayId});
  }
  const styleEffects:CrossProjectCopyPlan['styleEffects']={targets:[...targetLayers].map(([sourceLayerId,target])=>({
    sourceLayerId,targetLayerId:target.layer.id,inheritance:target.isNew?'source-layer-and-rules':'target-layer-and-rules'})),
    nodeOverrides:[],relationOverrides:[]};
  let nextStyles:AuthoredStylesConfig|undefined;
  if(sourceStyles.status==='authored'&&supportsExistingLayerStyleCopy(sourceStyles.config)&&targetStyles.status!=='occupied'&&
    (targetStyles.status==='absent'||supportsExistingLayerStyleCopy(targetStyles.config))){
    const original=sourceStyles.config;
    const destination:AuthoredStylesConfig=targetStyles.status==='authored'?clone(targetStyles.config):{format:'mailuo-authored-styles',version:1};
    if(original.node){
      const incoming=original.node,existing=clone(destination.node??{}),layers=[...existing.layers??[]],rules=[...existing.rules??[]],displays=[...existing.displays??[]];
      for(const [sourceLayerId,mapping] of targetLayers)if(mapping.isNew){
        const local=incoming.layers?.find(item=>item.layerId===sourceLayerId)?.style;
        const inherited:AuthoredNodeStyle={...clone(incoming.defaults??{}),...clone(local??{})};
        if(incoming.defaults?.labels||local?.labels)inherited.labels={...clone(incoming.defaults?.labels??{}),...clone(local?.labels??{})};
        if(Object.keys(inherited).length)layers.push({layerId:mapping.layer.id,style:inherited});
        for(const rule of incoming.rules??[]){
          if(rule.match.layerId&&rule.match.layerId!==sourceLayerId)continue;
          if(hasIdentity(rule.match.field?.equals,sourceIdentities))conflicts.push({kind:'style-copy-not-supported',detail:`rule ${rule.id} contains an identity reference`});
          rules.push({...clone(rule),id:allocation('node-style-rule',`${sourceLayerId}/${rule.id}`),match:{...clone(rule.match),layerId:mapping.layer.id}});
        }
      }
      for(const entry of incoming.displays??[]){
        const mapping=nodes.find(item=>item.sourceDisplayId===entry.nodeDisplayId);if(!mapping)continue;
        displays.push({...clone(entry),nodeDisplayId:mapping.targetDisplayId});
        styleEffects.nodeOverrides.push({sourceDisplayId:entry.nodeDisplayId,targetDisplayId:mapping.targetDisplayId});
      }
      destination.node={...existing,...(layers.length?{layers}:{}),...(rules.length?{rules}:{}),...(displays.length?{displays}:{})};
    }
    if(original.edge){
      const incoming=original.edge,existing=clone(destination.edge??{}),layers=[...existing.layers??[]],rules=[...existing.rules??[]],displays=[...existing.displays??[]];
      for(const [sourceLayerId,mapping] of targetLayers)if(mapping.isNew){
        const local=incoming.layers?.find(item=>item.layerId===sourceLayerId)?.style;
        const inherited={...clone(incoming.defaults??{}),...clone(local??{})};
        if(Object.keys(inherited).length)layers.push({layerId:mapping.layer.id,style:inherited});
        for(const rule of incoming.rules??[]){
          if(rule.match.layerId&&rule.match.layerId!==sourceLayerId)continue;
          if(hasIdentity(rule.match.field?.equals,sourceIdentities))conflicts.push({kind:'style-copy-not-supported',detail:`rule ${rule.id} contains an identity reference`});
          rules.push({...clone(rule),id:allocation('edge-style-rule',`${sourceLayerId}/${rule.id}`),match:{...clone(rule.match),layerId:mapping.layer.id}});
        }
      }
      for(const entry of incoming.displays??[]){
        const mapping=relations.find(item=>item.sourceDisplayId===entry.displayId);if(!mapping)continue;
        const branches=branchMaps.get(entry.displayId)!;
        if(entry.branches?.some(branch=>!branches.has(branch.branchId))){
          conflicts.push({kind:'style-copy-not-supported',detail:`style branch for ${entry.displayId} is missing`});continue;
        }
        displays.push({...clone(entry),displayId:mapping.targetDisplayId,...(entry.branches?{branches:entry.branches.map(branch=>({...clone(branch),branchId:branches.get(branch.branchId)!}))}:{})});
        styleEffects.relationOverrides.push({sourceDisplayId:entry.displayId,targetDisplayId:mapping.targetDisplayId});
      }
      destination.edge={...existing,...(layers.length?{layers}:{}),...(rules.length?{rules}:{}),...(displays.length?{displays}:{})};
    }
    nextStyles=destination;
  }
  const recordTypes=new Map(source.schema.recordTypes.map(type=>[type.id,type]));
  const relationTypes=new Map(source.schema.relationTypes.map(type=>[type.id,type]));
  const schema=clone(target.schema),requiredRecords=new Set<string>(),requiredSources=new Set<string>();
  const checkedRecordTypes=new Set<string>(),checkedRelationTypes=new Set<string>();
  function ensureRecordType(id:string,role?:string){
    const type=recordTypes.get(id);
    if(!type){
      if(role){conflicts.push({kind:'allowed-type-missing',detail:`${role}: record type ${id}`});return undefined;}
      throw Error(`source record type ${id} is missing`);
    }
    if(checkedRecordTypes.has(id))return type;
    checkedRecordTypes.add(id);
    const existing=schema.recordTypes.find(item=>item.id===id);
    if(existing&&!sameValue(existing,type))conflicts.push({kind:'schema-conflict',detail:`record type ${id}`});
    if(metadataHasReference(type,['id','version','label','fields'],sourceIdentities)||
      type.fields.some(field=>schemaFieldHasUnknownReference(field,sourceIdentities)))
      conflicts.push({kind:'opaque-reference',detail:`record type ${id}`});
    if(!existing)schema.recordTypes.push(clone(type));
    return type;
  }
  function ensureRelationType(id:string){
    const type=relationTypes.get(id);if(!type)throw Error(`source relation type ${id} is missing`);
    if(checkedRelationTypes.has(id))return type;
    checkedRelationTypes.add(id);
    const existing=schema.relationTypes.find(item=>item.id===id);
    if(existing&&!sameValue(existing,type))conflicts.push({kind:'schema-conflict',detail:`relation type ${id}`});
    if(metadataHasReference(type,['id','version','label','fields','roles'],sourceIdentities)||
      (type.fields??[]).some(field=>schemaFieldHasUnknownReference(field,sourceIdentities))||
      Object.values(type.roles).some(rule=>metadataHasReference(rule,['min','max','allowedTypes','label'],sourceIdentities)))
      conflicts.push({kind:'opaque-reference',detail:`relation type ${id}`});
    if(!existing)schema.relationTypes.push(clone(type));
    for(const [role,rule] of Object.entries(type.roles)){
      for(const allowedType of rule.allowedTypes??[])ensureRecordType(allowedType,`relation type ${id} role ${role}`);
    }
    return type;
  }
  for(const mapping of records){
    const record=srcGraph.records.get(mapping.sourceRecordId)!,type=ensureRecordType(record.typeId)!;
    if(mapping.mode==='reuse')continue;
    if(metadataHasReference(record,['id','typeId','schemaVersion','fields','revision'],sourceIdentities)||
      fieldsHaveUnknownReference(record.fields,type.fields,sourceIdentities))
      conflicts.push({kind:'opaque-reference',detail:`record ${record.id}`});
    fieldDependencies(record.fields,type.fields,requiredRecords,requiredSources);
  }
  for(const display of includedDisplays){
    const relation=srcGraph.relations.get(display.relationId)!,type=ensureRelationType(relation.typeId);
    if(metadataHasReference(relation,['id','typeId','schemaVersion','roles','fields','revision','mailuoRelationCompletion'],sourceIdentities)||
      fieldsHaveUnknownReference(relation.fields,type.fields??[],sourceIdentities))
      conflicts.push({kind:'opaque-reference',detail:`relation ${relation.id}`});
    fieldDependencies(relation.fields,type.fields??[],requiredRecords,requiredSources);
    for(const ids of Object.values(relation.roles)){
      const rewritten=ids.map(id=>recordMap.get(id));
      if(rewritten.some(id=>!id))conflicts.push({kind:'reference-outside-selection',detail:`relation ${relation.id}`});
      else if(new Set(rewritten).size!==rewritten.length)conflicts.push({kind:'role-identity-conflict',detail:`relation ${relation.id}`});
    }
  }
  for(const id of requiredRecords)if(!recordMap.has(id))conflicts.push({kind:'reference-outside-selection',detail:`record ${id}`});
  const parsedVersions=parseSourceVersions(source.sourceVersions??[],'source.sourceVersions');
  const parsedCitations=parseCitations(source.citations??[],'source.citations');
  validateCitationResources({recordIds:new Set(srcGraph.records.keys()),relationIds:new Set(srcGraph.relations.keys()),
    sourceIds:new Set(srcGraph.sources.keys())},parsedVersions,parsedCitations);
  const targetGraph=targetDecoded.editor.snapshot;
  validateCitationResources({recordIds:new Set(targetGraph.records.keys()),relationIds:new Set(targetGraph.relations.keys()),
    sourceIds:new Set(targetGraph.sources.keys())},parseSourceVersions(target.sourceVersions??[],'target.sourceVersions'),
    parseCitations(target.citations??[],'target.citations'));
  const citations:CrossProjectCopyPlan['citations']=[];
  for(const citation of parsedCitations){
    const destinations:{kind:'record'|'relation';id:string}[]=[];
    if(citation.target.kind==='record'&&recordMap.has(citation.target.id))destinations.push({kind:'record',id:recordMap.get(citation.target.id)!});
    if(citation.target.kind==='relation')for(const rel of relations)if(rel.sourceRelationId===citation.target.id)
      destinations.push({kind:'relation',id:rel.targetRelationId});
    for(const destination of destinations){
      citations.push({sourceCitationId:citation.id,targetCitationId:allocation('citation',`${citation.id}/${destination.id}`),
        targetKind:destination.kind,targetId:destination.id,locator:clone(citation.locator),originalLocator:clone(citation.originalLocator),
        ...(citation.history?{history:clone(citation.history)}:{}),status:citation.status,
        ...(Object.hasOwn(citation,'evidence')?{evidence:clone(citation.evidence)}:{})});
      for(const locator of [citation.locator,citation.originalLocator,...citation.history??[]])requiredSources.add(locator.sourceId);
      if(metadataHasReference(citation,['id','target','locator','originalLocator','history','status'],sourceIdentities)||
        metadataHasReference(citation.target,['kind','id'],sourceIdentities)||
        [citation.locator,citation.originalLocator,...citation.history??[]].some(locator=>
          metadataHasReference(locator,['sourceId','versionId','pageId','range','excerpt'],sourceIdentities)||
          metadataHasReference(locator.range,['start','end'],sourceIdentities)))
        conflicts.push({kind:'opaque-reference',detail:`citation ${citation.id}`});
    }
  }
  const sources:CrossProjectCopyPlan['sources']=[],sourceMap=new Map<string,string>();
  for(const sourceId of requiredSources){
    const item=srcGraph.sources.get(sourceId);
    if(!item){conflicts.push({kind:'source-missing',detail:sourceId});continue;}
    const targetSourceId=allocation('source',sourceId);sources.push({sourceSourceId:sourceId,targetSourceId,
      label:text(item.title)?item.title:text(item.name)?item.name:sourceId,
      versionIds:parsedVersions.filter(version=>version.sourceId===sourceId).map(version=>version.versionId)});sourceMap.set(sourceId,targetSourceId);
    if(metadataHasReference(item,['id','title','name','note','date','url','uri','evidence_level','archive_id'],sourceIdentities))
      conflicts.push({kind:'opaque-reference',detail:`source ${sourceId}`});
  }
  const copiedVersions=parsedVersions.filter(version=>sourceMap.has(version.sourceId));
  for(const version of copiedVersions){
    if(metadataHasReference(version,['sourceId','versionId','label','pages'],sourceIdentities)||
      (version.pages??[]).some(page=>metadataHasReference(page,['pageId','text'],sourceIdentities)))
      conflicts.push({kind:'opaque-reference',detail:`source version ${version.sourceId}/${version.versionId}`});
  }
  const rawCitations=(source.citations??[]).filter(object),rawVersions=(source.sourceVersions??[]).filter(object);
  const evidenceValues:unknown[]=[...records.filter(item=>item.mode==='copy').map(item=>srcGraph.records.get(item.sourceRecordId)),
    ...selectedNodes,...includedDisplays,...includedDisplays.map(item=>srcGraph.relations.get(item.relationId)),
    ...sources.map(item=>srcGraph.sources.get(item.sourceSourceId)),...rawVersions.filter(item=>text(item.sourceId)&&sourceMap.has(item.sourceId)),
    ...rawCitations.filter(item=>text(item.id)&&citations.some(copy=>copy.sourceCitationId===item.id))];
  const stringValues=strings(evidenceValues),explicitPaths=explicitResourcePaths(evidenceValues),
    sourceAttachments=sourceProject.manifest.resources.filter(item=>item.kind==='attachment');
  const availableAttachments=sourceAttachments.map(item=>({path:item.path,size:item.size,sha256:item.sha256}));
  const availableOtherResources=sourceProject.manifest.resources.filter(item=>item.kind!=='workspace'&&item.kind!=='attachment')
    .map(item=>({kind:item.kind,path:item.path,size:item.size,sha256:item.sha256}));
  if(availableOtherResources.length&&captured.otherResources!=='exclude')
    conflicts.push({kind:'other-resource-selection-required',detail:'review source originals, snapshots and other resources before excluding them'});
  const availableExchangeResources:CrossProjectCopyPlan['availableExchangeResources']=[];
  const addExchange=(item:NonNullable<typeof source.exchange.origin>)=>{
    if(item.kind==='directory')for(const file of item.files)availableExchangeResources.push({kind:'directory-file',path:file.path,size:file.size,sha256:file.sha256});
    else availableExchangeResources.push({kind:item.kind,path:item.name,size:item.size,sha256:item.sha256});
  };
  if(source.exchange.origin)addExchange(source.exchange.origin);
  if(source.exchange.directory)addExchange(source.exchange.directory);
  for(const key of Object.keys(source.exchange))if(!['format','version','origin','directory'].includes(key))
    availableExchangeResources.push({kind:'opaque-exchange',path:`exchange.${key}`});
  if(availableExchangeResources.length&&captured.exchangeResources!=='exclude')
    conflicts.push({kind:'exchange-resource-selection-required',detail:'review source exchange resources and choose whether to omit them'});
  for(const item of availableExchangeResources)if(item.kind!=='opaque-exchange'&&stringValues.has(item.path))
    conflicts.push({kind:'exchange-resource-copy-not-supported',sourcePath:item.path});
  if(sourceAttachments.length&&captured.attachments===undefined)conflicts.push({kind:'attachment-selection-required',detail:'select relevant source attachments'});
  const chosen=new Map((captured.attachments??[]).map(item=>[item.sourcePath,item]));
  for(const value of stringValues){
    const descriptor=sourceProject.manifest.resources.find(item=>item.path===value);
    if(descriptor?.kind==='attachment'&&!chosen.has(value))conflicts.push({kind:'attachment-selection-required',sourcePath:value});
    else if(descriptor&&descriptor.kind!=='attachment'&&descriptor.kind!=='workspace')
      conflicts.push({kind:'unsupported-resource-reference',sourcePath:value});
    else if(!descriptor&&(value.startsWith('attachments/')||explicitPaths.has(value)))conflicts.push({kind:'attachment-reference-missing',sourcePath:value});
  }
  const attachments:CrossProjectCopyPlan['attachments']=[],addedDescriptors:ProjectResourceDescriptor[]=[];
  const folded=(value:string)=>value.normalize('NFC').toLowerCase();
  for(const choice of captured.attachments??[]){
    const descriptor=sourceAttachments.find(item=>item.path===choice.sourcePath);
    if(!descriptor)throw Error(`selected attachment ${choice.sourcePath} is missing`);
    if(metadataHasReference(descriptor,['kind','path','size','sha256','required'],sourceIdentities))
      conflicts.push({kind:'opaque-reference',detail:`attachment descriptor ${descriptor.path}`});
    const existing=targetProject.manifest.resources.find(item=>folded(item.path)===folded(descriptor.path));
    if(choice.kind==='copy'){
      if(existing||reserved.has(descriptor.path))conflicts.push({kind:'attachment-path-conflict',sourcePath:descriptor.path});
      else addedDescriptors.push(clone(descriptor));
    }else if(!existing||existing.path!==descriptor.path||!sameValue(existing,descriptor)||
      !bytesEqual(sourceProject.resources.get(descriptor.path)!,targetProject.resources.get(descriptor.path)!))
      conflicts.push({kind:'attachment-reuse-conflict',sourcePath:descriptor.path});
    attachments.push({sourcePath:descriptor.path,targetPath:descriptor.path,kind:choice.kind,sha256:descriptor.sha256});
  }
  const plan:CrossProjectCopyPlan={format:'mailuo-cross-project-copy-preview',version:1,sourceSha256,targetSha256,
    sourceProjectId:source.id,targetProjectId:target.id,request:captured,allocations,records,nodes,relations,transitions,sources,citations,
    attachments,availableAttachments,availableExchangeResources,availableOtherResources,styleEffects,excludedRelationDisplayIds,conflicts,canCommit:conflicts.length===0};
  const assertUnchanged=()=>{
    requireRequest(request);
    if(!bytesEqual(sourceBytes,sourceInput)||!bytesEqual(targetBytes,targetInput)||!sameValue(request,captured))
      throw Error('cross-project copy preview is stale: source, target or request changed');
  };
  if(!plan.canCommit){assertUnchanged();return {plan};}

  const result:PortablePackV3=clone(target);result.schema=schema;
  for(const mapping of records){
    if(mapping.mode==='reuse')continue;
    const original=srcGraph.records.get(mapping.sourceRecordId)!,type=recordTypes.get(original.typeId)!;
    result.records.push({...clone(original),id:mapping.targetRecordId,revision:1,
      fields:rewriteFields(original.fields,type.fields,recordMap,sourceMap)});
  }
  for(const mapping of sources){
    const original=srcGraph.sources.get(mapping.sourceSourceId)!;
    result.sources.push({...clone(original),id:mapping.targetSourceId} as SourceEntity);
  }
  for(const mapping of relations){
    const original=srcGraph.relations.get(mapping.sourceRelationId)!,type=relationTypes.get(original.typeId)!;
    const roles=Object.fromEntries(Object.entries(original.roles).map(([role,ids])=>[role,ids.map(id=>recordMap.get(id)!)]));
    result.relations.push({...clone(original),id:mapping.targetRelationId,revision:1,roles,
      fields:rewriteFields(original.fields,type.fields??[],recordMap,sourceMap)} as RelationEntity);
  }
  if(sources.length){
    result.sourceVersions=[...clone(result.sourceVersions??[]),...rawVersions.filter(item=>text(item.sourceId)&&sourceMap.has(item.sourceId))
      .map(item=>({...clone(item),sourceId:sourceMap.get(item.sourceId as string)}))];
  }
  if(citations.length){
    result.citations=[...clone(result.citations??[]),...citations.map(mapping=>{
      const original=rawCitations.find(item=>item.id===mapping.sourceCitationId)!;
      const next:Record<string,unknown>={...clone(original),id:mapping.targetCitationId,
        target:{...clone(original.target as Record<string,unknown>),kind:mapping.targetKind,id:mapping.targetId}};
      if(Object.hasOwn(original,'locator'))next.locator=rewrittenLocator(original.locator,sourceMap);
      if(Object.hasOwn(original,'originalLocator'))next.originalLocator=rewrittenLocator(original.originalLocator,sourceMap);
      if(Array.isArray(original.history))next.history=original.history.map(item=>rewrittenLocator(item,sourceMap));
      return next;
    })];
  }
  const newNodes=selectedNodes.map(node=>{
    const mapping=nodes.find(item=>item.sourceDisplayId===node.id)!,layer=targetLayers.get(node.layerId)!;
    const copy=clone(node);
    if(layer.isNew)return {...copy,id:mapping.targetDisplayId,entityId:mapping.targetRecordId,layerId:mapping.targetLayerId};
    const {position:_,...rest}=copy;
    return {...rest,id:mapping.targetDisplayId,entityId:mapping.targetRecordId,layerId:mapping.targetLayerId,fixed:false};
  });
  const newDisplays=includedDisplays.map(display=>{
    const mapping=relations.find(item=>item.sourceDisplayId===display.id)!,branches=branchMaps.get(display.id)!;
    return {...clone(display),id:mapping.targetDisplayId,relationId:mapping.targetRelationId,
      layerId:targetLayers.get(display.layerId)!.layer.id,branches:display.branches.map(branch=>({...clone(branch),
        id:branches.get(branch.id)!,participantId:recordMap.get(branch.participantId)!,nodeDisplayId:nodeMap.get(branch.nodeDisplayId)!}))};
  });
  const newTransitions=transitions.map(mapping=>{
    const original=src.transitions!.find(item=>item.id===mapping.sourceTransitionId)!;
    return {...clone(original),id:mapping.targetTransitionId,upperNodeDisplayId:nodeMap.get(original.upperNodeDisplayId)!,
      lowerNodeDisplayId:nodeMap.get(original.lowerNodeDisplayId)!};
  });
  const config:AuthoredDisplayConfig={...clone(dst),layers:[...dst.layers,...newLayers],nodeDisplays:[...dst.nodeDisplays,...newNodes],
    relationDisplays:[...dst.relationDisplays,...newDisplays],
    ...(dst.transitions!==undefined||newTransitions.length?{transitions:[...dst.transitions??[],...newTransitions]}:{})};
  const graph=(await decodeWorkspaceV3(JSON.stringify(result))).editor.snapshot;
  const viewEditor=new ViewEditor(targetView);
  viewEditor.transact([{type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:config},
    ...(nextStyles?[{type:'view.setting' as const,key:AUTHORED_STYLES_KEY,value:nextStyles}]:[])],graph,{authoredLayerDepth:'v3'});
  result.views=result.views.map(view=>view.id===targetView.id?viewEditor.view:view);
  const checked=(await decodeWorkspaceV3(JSON.stringify(result))).raw;
  validateCitationResources({recordIds:new Set(checked.records.map(item=>item.id)),relationIds:new Set(checked.relations.map(item=>item.id)),
    sourceIds:new Set(checked.sources.map(item=>item.id))},parseSourceVersions(checked.sourceVersions??[],'result.sourceVersions'),
    parseCitations(checked.citations??[],'result.citations'));
  const output=await replaceProjectWorkspace(targetProject,encoder.encode(JSON.stringify(checked)));
  for(const descriptor of addedDescriptors){
    output.manifest.resources.push(descriptor);
    output.resources.set(descriptor.path,Uint8Array.from(sourceProject.resources.get(descriptor.path)!));
  }
  const projectBytes=await encodeProject(output);assertUnchanged();
  return {plan,projectBytes};
}

/** Build a reviewable plan from two immutable project snapshots. */
export async function planCrossProjectSelectionCopy(source:Uint8Array,target:Uint8Array,request:CrossProjectCopyRequest,createId:CrossProjectCopyIdFactory):Promise<CrossProjectCopyPlan>{
  return (await build(source,target,request,createId)).plan;
}

/** Recompute the complete plan before returning one new target project. */
export async function commitCrossProjectSelectionCopy(source:Uint8Array,target:Uint8Array,plan:CrossProjectCopyPlan){
  requireBytes(source,'source');requireBytes(target,'target');assertPreservableCopyJson(plan,'cross-project preview');
  const originalSource=Uint8Array.from(source),originalTarget=Uint8Array.from(target),captured=clone(plan);
  if(!captured||captured.format!=='mailuo-cross-project-copy-preview'||captured.version!==1||!Array.isArray(captured.allocations))
    throw Error('invalid cross-project preview');
  if(await hash(originalSource)!==captured.sourceSha256||await hash(originalTarget)!==captured.targetSha256)
    throw Error('cross-project preview is stale: source or target changed');
  let index=0;
  const replay:CrossProjectCopyIdFactory=(kind,sourceId)=>{
    const item=captured.allocations[index++];
    if(!item||item.kind!==kind||item.sourceId!==sourceId)throw Error('cross-project preview allocations changed');
    return item.id;
  };
  const rebuilt=await build(originalSource,originalTarget,captured.request,replay);
  if(index!==captured.allocations.length||!sameValue(rebuilt.plan,captured))throw Error('cross-project preview changed');
  if(!rebuilt.plan.canCommit||!rebuilt.projectBytes)throw Error('cross-project preview has unresolved conflicts');
  if(!bytesEqual(source,originalSource)||!bytesEqual(target,originalTarget)||!sameValue(plan,captured))
    throw Error('cross-project preview is stale: input changed');
  const history:CrossProjectCopyHistory={format:'mailuo-cross-project-copy-history',version:1,
    source:base64(originalSource),before:base64(originalTarget),after:base64(rebuilt.projectBytes),plan:captured};
  return {projectBytes:rebuilt.projectBytes,history};
}

/** Verify the stored operation before restoring the target as a single step. */
export async function restoreCrossProjectSelectionCopy(target:Uint8Array,history:CrossProjectCopyHistory,direction:'undo'|'redo'):Promise<Uint8Array>{
  requireBytes(target,'target');assertPreservableCopyJson(history,'cross-project history');
  if(!history||history.format!=='mailuo-cross-project-copy-history'||history.version!==1||!['undo','redo'].includes(direction))
    throw Error('invalid cross-project history');
  const captured=clone(history),current=Uint8Array.from(target),source=safeByteArray(captured.source,'source'),
    before=safeByteArray(captured.before,'before'),after=safeByteArray(captured.after,'after');
  if(!bytesEqual(current,direction==='undo'?after:before))throw Error('cross-project history is stale: target changed');
  const replay=await commitCrossProjectSelectionCopy(source,before,captured.plan);
  if(!bytesEqual(replay.projectBytes,after))throw Error('cross-project history does not match its preview');
  if(!bytesEqual(target,current)||!sameValue(history,captured))throw Error('cross-project history is stale: input changed');
  return Uint8Array.from(direction==='undo'?before:after);
}
