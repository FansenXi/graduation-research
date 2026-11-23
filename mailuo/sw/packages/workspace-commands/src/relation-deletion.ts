import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,ViewEditor,inspectAuthoredDisplay,inspectAuthoredStyles} from '../../view-engine/src/index.js';
import type {AuthoredStylesConfig} from '../../core-model/src/index.js';
import {assertDeletionReferences} from './deletion-references.js';
import {opaqueDeletionReferences} from './deletion-opaque-references.js';
import {supportsExistingLayerStyleCopy} from './copy-style-safety.js';
import {sameValue} from './value-equality.js';
import {requireJsonValue} from './versioned-batch.js';

export type RelationDeletionOperation =
  | {type:'relation.display.remove';viewId:string;displayId:string;expectedRelationRevision:number;expectedPreviewSha256?:string}
  | {type:'relation.delete-with-displays';id:string;expectedRelationRevision:number;expectedPreviewSha256?:string};
export interface RelationDeletionBlocker {kind:string;message:string;resource?:string}
export interface RelationDeletionPreview {
  operation:RelationDeletionOperation;previewSha256:string;relationId:string;
  displays:{viewId:string;displayId:string;layerId:string;branchIds:string[]}[];
  citationIds:string[];preservedSourceIds:string[];blockers:RelationDeletionBlocker[];canCommit:boolean;
  baseline:Record<string,unknown>;candidate:Record<string,unknown>;changes:unknown[];
}
const object=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const nonempty=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const extra=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).some(key=>!keys.includes(key));

/** Capture the complete workspace and intent; the digest binds a later commit to both. */
export async function previewRelationDeletion(input:unknown,operation:RelationDeletionOperation):Promise<RelationDeletionPreview>{
  requireJsonValue(input,'workspace');requireJsonValue(operation,'operation');
  if(!object(operation)||!['relation.display.remove','relation.delete-with-displays'].includes(operation.type)||
    !Number.isSafeInteger(operation.expectedRelationRevision)||operation.expectedRelationRevision<0||
    operation.expectedPreviewSha256!==undefined&&!/^[0-9a-f]{64}$/.test(operation.expectedPreviewSha256))
    throw Error('invalid relation deletion operation');
  const local=operation.type==='relation.display.remove';
  if(local ? !nonempty(operation.viewId)||!nonempty(operation.displayId)||
      extra(operation,['type','viewId','displayId','expectedRelationRevision','expectedPreviewSha256'])
    : !nonempty(operation.id)||extra(operation,['type','id','expectedRelationRevision','expectedPreviewSha256']))
    throw Error('invalid relation deletion operation');
  const captured=structuredClone(input),op=structuredClone(operation);
  const decoded=await decodeWorkspaceV3(JSON.stringify(captured)),raw=decoded.raw;
  const {expectedPreviewSha256:_,...intent}=op;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['mailuo-relation-deletion',1,captured,intent])));
  const previewSha256=[...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('relation deletion input changed');
  const candidate=structuredClone(raw),blockers:RelationDeletionBlocker[]=[],changes:unknown[]=[];
  const block=(kind:string,message:string,resource?:string)=>blockers.push({kind,message,...(resource?{resource}:{})});
  if(object(raw.mailuoLocalSnapshot)&&raw.mailuoLocalSnapshot.format==='mailuo-local-snapshot-session')
    block('named-snapshot','restore the named snapshot before editing');
  if(op.expectedPreviewSha256!==undefined&&op.expectedPreviewSha256!==previewSha256)block('stale-preview','workspace or intent changed since preview');
  const localOp=op.type==='relation.display.remove'?op:undefined;
  let relationId=op.type==='relation.delete-with-displays'?op.id:'';
  if(localOp){
    const view=decoded.views.find(v=>v.id===localOp.viewId),display=view&&inspectAuthoredDisplay(view);
    if(!view||display?.status!=='authored')throw Error('view has no editable authored displays');
    const selected=display.config.relationDisplays.find(d=>d.id===localOp.displayId);
    if(!selected)throw Error('relation display does not exist');
    relationId=selected.relationId;
  }
  const graph=decoded.editor.snapshot,relation=graph.relations.get(relationId);
  if(!relation)throw Error('relation does not exist');
  if((relation.revision??0)!==op.expectedRelationRevision)block('stale-revision','relation revision changed');
  const displays:RelationDeletionPreview['displays']=[],removedByView=new Map<string,Set<string>>();
  const allDisplayIds=new Set<string>(),allBranchIds=new Set<string>();
  for(const view of decoded.views){
    if(localOp&&view.id!==localOp.viewId)continue;
    const inspected=inspectAuthoredDisplay(view);
    if(inspected.status!=='authored'){
      if(!local&&Object.hasOwn(view,AUTHORED_DISPLAY_KEY))block('unsupported-view','cannot safely inspect display configuration',view.id);
      continue;
    }
    const removed=inspected.config.relationDisplays.filter(d=>localOp?d.id===localOp.displayId:d.relationId===relationId);
    if(!removed.length)continue;
    const ids=new Set(removed.map(d=>d.id)),branches=new Set(removed.flatMap(d=>d.branches.map(b=>b.id)));
    for(const d of removed){
      displays.push({viewId:view.id,displayId:d.id,layerId:d.layerId,branchIds:d.branches.map(b=>b.id)});
      allDisplayIds.add(d.id);for(const b of d.branches)allBranchIds.add(b.id);
      if(extra(d as unknown as Record<string,unknown>,['id','relationId','layerId','branches'])||
        d.branches.some(b=>extra(b as unknown as Record<string,unknown>,['id','role','participantId','nodeDisplayId'])))
        block('opaque-display','display or branch contains unrecognized metadata',`${view.id}/${d.id}`);
    }
    removedByView.set(view.id,new Set([...ids,...branches]));
    const edits:{type:'view.setting';key:string;value:unknown}[]=[{type:'view.setting',key:AUTHORED_DISPLAY_KEY,
      value:{...inspected.config,relationDisplays:inspected.config.relationDisplays.filter(d=>!ids.has(d.id))}}];
    const styles=inspectAuthoredStyles(view);
    if(styles.status==='authored'){
      for(const style of styles.config.edge?.displays??[])if(ids.has(style.displayId)){
        const selected:AuthoredStylesConfig={format:'mailuo-authored-styles',version:1,edge:{displays:[style]}};
        if(!supportsExistingLayerStyleCopy(selected))block('opaque-style','display style contains unrecognized metadata',`${view.id}/${style.displayId}`);
      }
      if(styles.config.edge?.displays){
        const next={...styles.config,edge:{...styles.config.edge,displays:styles.config.edge.displays.filter(s=>!ids.has(s.displayId))}};
        if(!sameValue(next,styles.config))edits.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:next});
      }
    }else if(Object.hasOwn(view,AUTHORED_STYLES_KEY))block('unsupported-style','cannot safely inspect display styles',view.id);
    const viewEditor=new ViewEditor(view);viewEditor.transact(edits,graph);
    candidate.views=candidate.views.map(v=>v.id===view.id?viewEditor.view:v);
    changes.push({kind:'view',id:view.id,before:{present:true,value:structuredClone(view)},after:{present:true,value:structuredClone(viewEditor.view)}});
  }
  const citations=(raw.citations??[]).filter((c):c is Record<string,any>=>object(c)&&object(c.target)&&c.target.kind==='relation'&&c.target.id===relationId);
  const citationIds:string[]=[];
  for(const citation of citations){
    if(!nonempty(citation.id)||(raw.citations??[]).filter(c=>object(c)&&c.id===citation.id).length!==1)block('citation-identity','direct citation lacks a unique identity');
    else citationIds.push(citation.id);
  }
  const preservedSources=new Set(citations.flatMap(c=>[c.locator,c.originalLocator,...(Array.isArray(c.history)?c.history:[])]
    .flatMap(l=>object(l)&&nonempty(l.sourceId)?[l.sourceId]:[])));
  for(const field of decoded.editor.schema.getRelationType(relation.typeId)?.fields??[]){
    const value=relation.fields[field.id];
    if(field.dataType==='source-reference'&&nonempty(value))preservedSources.add(value);
    if(field.id==='source_ids'&&field.dataType==='array'&&Array.isArray(value))
      for(const id of value)if(nonempty(id))preservedSources.add(id);
  }
  const preservedSourceIds=[...preservedSources].filter(id=>graph.sources.has(id));
  if(!local){
    try{decoded.editor.transact([{type:'relation.delete',id:relationId,expectedRevision:op.expectedRelationRevision}]);}
    catch(error){block('graph-reference',error instanceof Error?error.message:String(error));}
    candidate.relations=candidate.relations.filter(r=>r.id!==relationId);
    if(candidate.citations)candidate.citations=candidate.citations.filter(c=>!object(c)||!citationIds.includes(c.id));
    const remaining={...graph,relations:new Map(graph.relations)};remaining.relations.delete(relationId);
    try{assertDeletionReferences(candidate as unknown as Record<string,unknown>,remaining,[{type:'relation.delete',id:relationId}]);}
    catch(error){block('resource-reference',error instanceof Error?error.message:String(error));}
    changes.unshift({kind:'relation',id:relationId,before:{present:true,value:structuredClone(raw.relations.find(r=>r.id===relationId))},after:{present:false}});
    for(const c of citations)changes.push({kind:'citation',id:c.id,before:{present:true,value:structuredClone(c)},after:{present:false}});
  }
  const removedEntities=new Set(local?[]:[relationId]),removedCitations=new Set(local?[]:citationIds);
  const nonBranch=new Set([...allDisplayIds,...removedEntities,...removedCitations]);
  for(const resource of opaqueDeletionReferences(raw as unknown as Record<string,unknown>,candidate as unknown as Record<string,unknown>,
    removedEntities,removedByView,allBranchIds,nonBranch,'',removedCitations))
    block('opaque-reference','remaining resource references removed identity',resource);
  if(!local&&Array.isArray(raw.contextVersions)){
    const archived={...candidate,contexts:raw.contextVersions};
    for(const resource of opaqueDeletionReferences(raw as unknown as Record<string,unknown>,archived as unknown as Record<string,unknown>,
      removedEntities,new Map(),new Set(),new Set([relationId,...removedCitations]),'',removedCitations))
      if(resource.startsWith('workspace.contexts.'))block('archived-reference','archived context references the relation',resource.replace('workspace.contexts.','workspace.contextVersions.'));
  }
  if(!blockers.length)await decodeWorkspaceV3(JSON.stringify(candidate));
  if(!sameValue(input,captured)||!sameValue(operation,op))throw Error('relation deletion input changed');
  return {operation:op,previewSha256,relationId,displays,citationIds:local?[]:citationIds,preservedSourceIds,
    blockers,canCommit:blockers.length===0,baseline:raw as unknown as Record<string,unknown>,
    candidate:candidate as unknown as Record<string,unknown>,changes};
}

export function publicRelationDeletionPreview(plan:RelationDeletionPreview){
  const {baseline:_,candidate:__,changes:___,...summary}=plan;return structuredClone(summary);
}
